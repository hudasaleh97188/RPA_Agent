"""SQLite store: events (the running log), raw items, runs, per-source watermarks."""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from .models import Event, RawItem, RunReport, SourceHealth

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL,
  last_updated TEXT NOT NULL,
  domain TEXT NOT NULL,
  hazard TEXT NOT NULL,
  hazard_category TEXT,
  product TEXT,
  species TEXT,
  origin_country TEXT,
  affected_countries TEXT,
  uae_relevance TEXT NOT NULL,
  relevance_reason TEXT,
  summary_en TEXT,
  summary_ar TEXT,
  analyst_status TEXT NOT NULL DEFAULT 'New',
  analyst_note TEXT DEFAULT '',
  group_key TEXT NOT NULL,
  source_ids TEXT,
  item_count INTEGER DEFAULT 0,
  last_run_id TEXT,
  first_run_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_group ON events(group_key, last_updated);
CREATE INDEX IF NOT EXISTS idx_events_updated ON events(last_updated);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_name TEXT,
  title TEXT,
  url TEXT,
  text TEXT,
  lang TEXT,
  published_at TEXT,
  fetched_at TEXT,
  event_id TEXT,
  run_id TEXT,
  kept INTEGER DEFAULT 0,
  filter_reason TEXT,
  classification TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_event ON items(event_id);
CREATE INDEX IF NOT EXISTS idx_items_run ON items(run_id);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT,
  report TEXT
);

CREATE TABLE IF NOT EXISTS source_state (
  source_id TEXT PRIMARY KEY,
  last_success_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_items INTEGER DEFAULT 0,
  consecutive_failures INTEGER DEFAULT 0,
  method TEXT
);

CREATE TABLE IF NOT EXISTS event_seq (day TEXT PRIMARY KEY, n INTEGER NOT NULL);
"""


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def _dt(s: Optional[str]) -> Optional[datetime]:
    return datetime.fromisoformat(s) if s else None


class Store:
    def __init__(self, path: Path | str):
        self.path = Path(path)
        if str(path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.executescript(SCHEMA)

    # ── helpers ──
    def _q(self, sql: str, args: Iterable[Any] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self.conn.execute(sql, tuple(args)).fetchall()

    def _x(self, sql: str, args: Iterable[Any] = ()) -> None:
        with self._lock:
            self.conn.execute(sql, tuple(args))
            self.conn.commit()

    # ── watermarks (FR-03) ──
    def source_state(self, source_id: str) -> dict[str, Any] | None:
        rows = self._q("SELECT * FROM source_state WHERE source_id=?", [source_id])
        return dict(rows[0]) if rows else None

    def all_source_state(self) -> dict[str, dict[str, Any]]:
        return {r["source_id"]: dict(r) for r in self._q("SELECT * FROM source_state")}

    def update_source_state(self, h: SourceHealth, at: datetime) -> None:
        prev = self.source_state(h.source_id) or {}
        ok = h.status in ("ok", "fallback")
        self._x(
            """INSERT INTO source_state(source_id,last_success_at,last_run_at,last_status,last_error,last_items,consecutive_failures,method)
               VALUES(?,?,?,?,?,?,?,?)
               ON CONFLICT(source_id) DO UPDATE SET last_success_at=excluded.last_success_at, last_run_at=excluded.last_run_at,
                 last_status=excluded.last_status, last_error=excluded.last_error, last_items=excluded.last_items,
                 consecutive_failures=excluded.consecutive_failures, method=excluded.method""",
            [
                h.source_id,
                _iso(at) if ok else prev.get("last_success_at"),
                _iso(at),
                h.status,
                h.error,
                h.items,
                0 if ok else int(prev.get("consecutive_failures") or 0) + 1,
                h.method,
            ],
        )

    def known_item_ids(self, ids: list[str]) -> set[str]:
        if not ids:
            return set()
        out: set[str] = set()
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            rows = self._q(f"SELECT id FROM items WHERE id IN ({','.join('?' * len(chunk))})", chunk)
            out.update(r["id"] for r in rows)
        return out

    # ── items ──
    def save_item(self, item: RawItem, run_id: str, kept: bool, reason: str, classification: dict | None = None, event_id: str | None = None) -> None:
        self._x(
            """INSERT OR REPLACE INTO items(id,source_id,source_name,title,url,text,lang,published_at,fetched_at,event_id,run_id,kept,filter_reason,classification)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [
                item.id, item.source_id, item.source_name, item.title, item.url, item.text[:20000], item.lang,
                _iso(item.published_at), _iso(item.fetched_at), event_id, run_id, int(kept), reason,
                json.dumps(classification, ensure_ascii=False) if classification else None,
            ],
        )

    def items_for_event(self, event_id: str) -> list[dict[str, Any]]:
        rows = self._q("SELECT * FROM items WHERE event_id=? ORDER BY published_at DESC, fetched_at DESC", [event_id])
        out = []
        for r in rows:
            d = dict(r)
            d["classification"] = json.loads(d["classification"]) if d.get("classification") else None
            d["text"] = (d.get("text") or "")[:1200]
            out.append(d)
        return out

    def run_item_stats(self, run_id: str) -> dict[str, Any]:
        rows = self._q("SELECT source_id, COUNT(*) n, SUM(kept) kept FROM items WHERE run_id=? GROUP BY source_id", [run_id])
        return {r["source_id"]: {"items": r["n"], "kept": r["kept"] or 0} for r in rows}

    # ── events ──
    def next_event_id(self, day: datetime) -> str:
        key = day.strftime("%Y-%m-%d")
        with self._lock:
            row = self.conn.execute("SELECT n FROM event_seq WHERE day=?", [key]).fetchone()
            n = (row["n"] if row else 0) + 1
            self.conn.execute("INSERT INTO event_seq(day,n) VALUES(?,?) ON CONFLICT(day) DO UPDATE SET n=excluded.n", [key, n])
            self.conn.commit()
        return f"EVT-{key}-{n:03d}"

    def find_event_for_group(self, group_key: str, since: datetime) -> Optional[Event]:
        rows = self._q(
            "SELECT * FROM events WHERE group_key=? AND last_updated>=? ORDER BY last_updated DESC LIMIT 1",
            [group_key, _iso(since)],
        )
        return self._event(rows[0]) if rows else None

    def upsert_event(self, e: Event, run_id: str) -> None:
        self._x(
            """INSERT INTO events(event_id,first_seen,last_updated,domain,hazard,hazard_category,product,species,origin_country,
                 affected_countries,uae_relevance,relevance_reason,summary_en,summary_ar,analyst_status,analyst_note,group_key,
                 source_ids,item_count,last_run_id,first_run_id)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(event_id) DO UPDATE SET last_updated=excluded.last_updated, domain=excluded.domain, hazard=excluded.hazard,
                 hazard_category=excluded.hazard_category, product=excluded.product, species=excluded.species,
                 origin_country=excluded.origin_country, affected_countries=excluded.affected_countries,
                 uae_relevance=excluded.uae_relevance, relevance_reason=excluded.relevance_reason,
                 summary_en=excluded.summary_en, summary_ar=excluded.summary_ar, source_ids=excluded.source_ids,
                 item_count=excluded.item_count, last_run_id=excluded.last_run_id""",
            [
                e.event_id, _iso(e.first_seen), _iso(e.last_updated), e.domain, e.hazard, e.hazard_category, e.product,
                e.species, e.origin_country, json.dumps(e.affected_countries, ensure_ascii=False), e.uae_relevance,
                e.relevance_reason, e.summary_en, e.summary_ar, e.analyst_status, e.analyst_note, e.group_key,
                json.dumps(e.source_ids), e.item_count, run_id, run_id,
            ],
        )

    def set_analyst(self, event_id: str, status: Optional[str] = None, note: Optional[str] = None) -> Optional[Event]:
        if status is not None:
            self._x("UPDATE events SET analyst_status=? WHERE event_id=?", [status, event_id])
        if note is not None:
            self._x("UPDATE events SET analyst_note=? WHERE event_id=?", [note, event_id])
        return self.get_event(event_id)

    def _event(self, r: sqlite3.Row) -> Event:
        d = dict(r)
        return Event(
            event_id=d["event_id"], first_seen=_dt(d["first_seen"]), last_updated=_dt(d["last_updated"]),
            domain=d["domain"], hazard=d["hazard"], hazard_category=d.get("hazard_category") or "other",
            product=d.get("product"), species=d.get("species"), origin_country=d.get("origin_country"),
            affected_countries=json.loads(d.get("affected_countries") or "[]"), uae_relevance=d["uae_relevance"],
            relevance_reason=d.get("relevance_reason") or "", summary_en=d.get("summary_en") or "",
            summary_ar=d.get("summary_ar") or "", analyst_status=d.get("analyst_status") or "New",
            analyst_note=d.get("analyst_note") or "", group_key=d["group_key"],
            source_ids=json.loads(d.get("source_ids") or "[]"), item_count=d.get("item_count") or 0,
            last_run_id=d.get("last_run_id"), is_new_in_run=d.get("first_run_id") == d.get("last_run_id"),
        )

    def get_event(self, event_id: str) -> Optional[Event]:
        rows = self._q("SELECT * FROM events WHERE event_id=?", [event_id])
        return self._event(rows[0]) if rows else None

    def list_events(
        self,
        relevance: Optional[list[str]] = None,
        domain: Optional[str] = None,
        status: Optional[str] = None,
        q: Optional[str] = None,
        country: Optional[str] = None,
        run_id: Optional[str] = None,
        since: Optional[datetime] = None,
        limit: int = 500,
    ) -> list[Event]:
        where, args = [], []
        if relevance:
            where.append(f"uae_relevance IN ({','.join('?' * len(relevance))})")
            args += relevance
        if domain:
            where.append("domain=?")
            args.append(domain)
        if status:
            where.append("analyst_status=?")
            args.append(status)
        if run_id:
            where.append("last_run_id=?")
            args.append(run_id)
        if since:
            where.append("last_updated>=?")
            args.append(_iso(since))
        if country:
            where.append("(origin_country=? OR affected_countries LIKE ?)")
            args += [country, f'%"{country}"%']
        if q:
            where.append("(hazard LIKE ? OR product LIKE ? OR species LIKE ? OR summary_en LIKE ? OR summary_ar LIKE ? OR event_id LIKE ? OR analyst_note LIKE ?)")
            args += [f"%{q}%"] * 7
        sql = "SELECT * FROM events"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY CASE uae_relevance WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, last_updated DESC LIMIT ?"
        args.append(limit)
        return [self._event(r) for r in self._q(sql, args)]

    def facet_counts(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for col in ("uae_relevance", "domain", "analyst_status"):
            out[col] = {r[0]: r[1] for r in self._q(f"SELECT {col}, COUNT(*) FROM events GROUP BY {col}")}
        out["origins"] = [
            {"country": r[0], "n": r[1]}
            for r in self._q("SELECT origin_country, COUNT(*) n FROM events WHERE origin_country IS NOT NULL GROUP BY origin_country ORDER BY n DESC LIMIT 12")
        ]
        out["total"] = self._q("SELECT COUNT(*) FROM events")[0][0]
        return out

    def daily_counts(self, days: int = 14) -> list[dict[str, Any]]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        rows = self._q(
            "SELECT substr(first_seen,1,10) d, uae_relevance r, COUNT(*) n FROM events WHERE first_seen>=? GROUP BY d, r ORDER BY d",
            [_iso(since)],
        )
        by_day: dict[str, dict[str, int]] = {}
        for r in rows:
            by_day.setdefault(r["d"], {"High": 0, "Medium": 0, "Low": 0})[r["r"]] = r["n"]
        out = []
        for i in range(days - 1, -1, -1):
            d = (datetime.now(timezone.utc) - timedelta(days=i)).strftime("%Y-%m-%d")
            out.append({"date": d, **by_day.get(d, {"High": 0, "Medium": 0, "Low": 0})})
        return out

    # ── runs ──
    def save_run(self, report: RunReport) -> None:
        self._x(
            """INSERT INTO runs(run_id,started_at,finished_at,status,report) VALUES(?,?,?,?,?)
               ON CONFLICT(run_id) DO UPDATE SET finished_at=excluded.finished_at, status=excluded.status, report=excluded.report""",
            [report.run_id, _iso(report.started_at), _iso(report.finished_at), report.status, report.model_dump_json()],
        )

    def list_runs(self, limit: int = 30) -> list[RunReport]:
        rows = self._q("SELECT report FROM runs ORDER BY started_at DESC LIMIT ?", [limit])
        return [RunReport.model_validate_json(r["report"]) for r in rows]

    def get_run(self, run_id: str) -> Optional[RunReport]:
        rows = self._q("SELECT report FROM runs WHERE run_id=?", [run_id])
        return RunReport.model_validate_json(rows[0]["report"]) if rows else None

    def latest_run(self, finished_only: bool = True) -> Optional[RunReport]:
        sql = "SELECT report FROM runs"
        if finished_only:
            sql += " WHERE status='succeeded'"
        rows = self._q(sql + " ORDER BY started_at DESC LIMIT 1")
        return RunReport.model_validate_json(rows[0]["report"]) if rows else None

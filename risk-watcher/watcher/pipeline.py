"""The daily run: ingest → normalise → classify → group → summarise → publish."""

from __future__ import annotations

import asyncio
import dataclasses
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Optional

from . import catalogue
from .adapters import FetchContext, SourceError, adapter_for, enrich, make_http_client
from .config import Settings, settings as default_settings
from .digest import build_digest
from .grouping import group_key, merge_into, new_event, window_start
from .llm import LLM, make_llm, rule_summary
from .models import Classification, Event, RawItem, RunReport, SourceHealth, utcnow
from .publish import sheets, teams
from .relevance import score
from .store import Store
from .taxonomy import passes_filter

log = logging.getLogger("watcher.pipeline")

Emit = Callable[[dict[str, Any]], Awaitable[None]]
STAGES = ["ingest", "normalise", "classify", "group", "summarise", "publish"]


async def _noop(_: dict[str, Any]) -> None:
    return None


class Pipeline:
    def __init__(self, store: Store, settings: Settings | None = None, llm: LLM | None = None):
        self.store = store
        self.settings = settings or default_settings
        self.llm = llm
        self._lock = asyncio.Lock()
        self.current: Optional[RunReport] = None

    @property
    def busy(self) -> bool:
        return self._lock.locked()

    # ── ingest ─────────────────────────────────────────────────────────────
    async def _fetch_source(self, cfg: dict[str, Any], ctx: FetchContext, emit: Emit) -> tuple[SourceHealth, list[RawItem]]:
        t0 = time.monotonic()
        state = self.store.source_state(cfg["id"]) or {}
        since = datetime.fromisoformat(state["last_success_at"]) if state.get("last_success_at") else utcnow() - timedelta(days=int(cfg.get("lookback_days") or 3))
        local = dataclasses.replace(ctx, since=since)  # shares the browser and caches

        attempts: list[tuple[str, dict[str, Any]]] = [("ok", cfg), ("ok", cfg)]  # FR-04: retry once
        if cfg.get("fallback"):
            attempts.append(("fallback", cfg["fallback"]))
        last_err = ""
        for i, (status, attempt) in enumerate(attempts):
            try:
                items = await asyncio.wait_for(adapter_for(attempt)(attempt, local), timeout=float(attempt.get("timeout") or 30) * 6 + 60)
                h = SourceHealth(source_id=cfg["id"], name=cfg["name"], status=status, items=len(items), duration_s=round(time.monotonic() - t0, 1), method=attempt["method"],
                                 error=(f"primary failed: {last_err}" if status == "fallback" else ""))
                return h, items
            except SourceError as exc:
                last_err = str(exc)
                # Configuration errors (inbox not set up) are not worth retrying.
                if "not configured" in last_err:
                    break
            except Exception as exc:  # noqa: BLE001
                last_err = f"{type(exc).__name__}: {exc}".splitlines()[0][:300]
            if i == 0:
                await asyncio.sleep(2)
        return SourceHealth(source_id=cfg["id"], name=cfg["name"], status="failed", error=last_err[:400], duration_s=round(time.monotonic() - t0, 1), method=cfg["method"]), []

    async def _ingest(self, ctx: FetchContext, report: RunReport, emit: Emit, only: Optional[set[str]]) -> list[RawItem]:
        cfgs = [c for c in catalogue.sources() if c.get("enabled", True) and (not only or c["id"] in only)]
        skipped = [c for c in catalogue.sources() if not c.get("enabled", True) and (not only or c["id"] in only)]
        sem = asyncio.Semaphore(6)
        results: list[RawItem] = []

        async def one(cfg: dict[str, Any]) -> None:
            async with sem:
                await emit({"type": "source", "source_id": cfg["id"], "name": cfg["name"], "status": "running"})
                h, items = await self._fetch_source(cfg, ctx, emit)
                self.store.update_source_state(h, utcnow())
                report.health.append(h)
                results.extend(items)
                await emit({"type": "source", **h.model_dump()})

        await asyncio.gather(*(one(c) for c in cfgs))
        for c in skipped:
            report.health.append(SourceHealth(source_id=c["id"], name=c["name"], status="skipped", error="disabled in sources.yaml", method=c["method"]))
        order = {c["id"]: i for i, c in enumerate(catalogue.sources())}
        report.health.sort(key=lambda h: order.get(h.source_id, 999))
        report.sources_ok = sum(1 for h in report.health if h.status in ("ok", "fallback"))
        report.sources_failed = sum(1 for h in report.health if h.status == "failed")
        return results

    # ── main ───────────────────────────────────────────────────────────────
    async def run(self, trigger: str = "manual", publish: bool = True, emit: Emit = _noop, only: Optional[set[str]] = None, items: Optional[list[RawItem]] = None) -> RunReport:
        if self._lock.locked():
            raise RuntimeError("a run is already in progress")
        async with self._lock:
            llm = self.llm or make_llm(self.settings)
            report = RunReport(run_id=f"RUN-{utcnow():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}", started_at=utcnow(), trigger=trigger, llm=llm.name)
            self.current = report
            self.store.save_run(report)
            await emit({"type": "run", "status": "running", "run_id": report.run_id, "llm": llm.name})
            ctx = FetchContext(settings=self.settings, since=utcnow(), http=make_http_client(self.settings))

            async def stage(name: str, status: str, detail: str = "") -> None:
                await emit({"type": "stage", "stage": name, "status": status, "detail": detail})

            try:
                # FR-15: read analyst marks made in the sheet since the last run.
                if sheets.enabled(self.settings):
                    try:
                        n = await sheets.pull_marks(self.settings, self.store)
                        await emit({"type": "log", "message": f"Read {n} analyst marks from Google Sheets"})
                    except Exception as exc:  # noqa: BLE001
                        await emit({"type": "log", "level": "warn", "message": f"Could not read analyst marks from Sheets: {exc}"})

                # 1. Ingest
                await stage("ingest", "running")
                fetched = items if items is not None else await self._ingest(ctx, report, emit, only)
                if items is not None:
                    report.sources_ok = len({i.source_id for i in items})
                elif report.sources_ok == 0 and report.sources_failed > 0:
                    # Nothing reachable: do not publish an "all clear" digest.
                    self.store.save_run(report)
                    raise RuntimeError("No source could be fetched. Check network access and the run-health details.")
                report.items_fetched = len(fetched)
                await stage("ingest", "done", f"{len(fetched)} items from {report.sources_ok} sources")

                # 2. Normalise: de-duplicate against everything already stored (FR-03).
                await stage("normalise", "running")
                unique: dict[str, RawItem] = {}
                for it in fetched:
                    unique.setdefault(it.id, it)
                known = self.store.known_item_ids(list(unique))
                fresh = [i for i in unique.values() if i.id not in known]
                await stage("normalise", "done", f"{len(fresh)} new · {len(known)} already seen")

                # 3. Classify: keyword filter first (FR-06), then enrich and classify (FR-07/08).
                await stage("classify", "running")
                kept: list[RawItem] = []
                for it in fresh:
                    ok, reason = passes_filter(it)
                    if ok:
                        kept.append(it)
                    else:
                        self.store.save_item(it, report.run_id, False, reason)
                await emit({"type": "log", "message": f"Keyword filter kept {len(kept)} of {len(fresh)} items"})
                enrich_cfg = {c["id"]: bool(c.get("enrich")) for c in catalogue.sources()}
                to_enrich = [i for i in kept if enrich_cfg.get(i.source_id) or len(i.text) < 120]
                if to_enrich and items is None:
                    try:
                        n = await enrich(to_enrich, ctx, self.settings.enrich_limit)
                        await emit({"type": "log", "message": f"Crawl4AI fetched full text for {n} articles"})
                    except Exception as exc:  # noqa: BLE001
                        await emit({"type": "log", "level": "warn", "message": f"Article enrichment skipped: {type(exc).__name__}: {str(exc)[:160]}"})
                classes = await llm.classify(kept) if kept else {}
                risks: list[tuple[RawItem, Classification]] = []
                for it in kept:
                    c = classes.get(it.id)
                    if c is None or not c.is_risk or c.domain is None:
                        self.store.save_item(it, report.run_id, False, "not an in-scope risk", c.model_dump() if c else None)
                        continue
                    risks.append((it, c))
                report.items_kept = len(risks)
                await stage("classify", "done", f"{len(risks)} risk signals ({llm.name})")

                # 4. Group into events (FR-09).
                await stage("group", "running")
                touched: dict[str, Event] = {}
                risks.sort(key=lambda p: p[0].published_at or p[0].fetched_at)
                for it, c in risks:
                    s = score(c)
                    when = min(it.published_at or it.fetched_at, utcnow())
                    key = group_key(c)
                    ev = next((e for e in touched.values() if e.group_key == key), None)
                    if ev is None:
                        ev = self.store.find_event_for_group(key, window_start(when, self.settings.group_window_days))
                    if ev is None:
                        ev = new_event(self.store.next_event_id(when.astimezone(timezone.utc)), it, c, s, when)
                        ev.is_new_in_run = True
                        report.events_created += 1
                    else:
                        if ev.event_id not in touched:
                            report.events_updated += 1
                        ev = merge_into(ev, it, c, s, when)
                    touched[ev.event_id] = ev
                    self.store.save_item(it, report.run_id, True, "risk", c.model_dump(), ev.event_id)
                await stage("group", "done", f"{report.events_created} new · {report.events_updated} updated")

                # 5. Summarise (FR-10). Claude for High/Medium; Low events get a template line.
                await stage("summarise", "running")
                pairs = [(e, self.store.items_for_event(e.event_id)) for e in touched.values()]
                important = [(e, its) for e, its in pairs if e.uae_relevance in ("High", "Medium") and e.analyst_status != "False positive"]
                summaries = await llm.summarise(important) if important else {}
                for e, its in pairs:
                    e.summary_en, e.summary_ar = summaries.get(e.event_id) or rule_summary(e, its)
                    e.item_count = len(its)
                    e.source_ids = list(dict.fromkeys(i["source_id"] for i in its))
                    self.store.upsert_event(e, report.run_id)
                    report.counts[e.uae_relevance] += 1
                await stage("summarise", "done", f"{len(important)} bilingual summaries")

                # 6. Publish (FR-11–FR-14).
                await stage("publish", "running")
                report.status = "succeeded"
                report.finished_at = utcnow()
                self.store.save_run(report)
                notes = []
                if publish and sheets.enabled(self.settings):
                    try:
                        n = await sheets.push(self.settings, self.store, report.run_id)
                        notes.append(f"Sheets: {n} rows")
                    except Exception as exc:  # noqa: BLE001
                        notes.append("Sheets failed")
                        await emit({"type": "log", "level": "warn", "message": f"Google Sheets sync failed: {exc}"})
                if publish and self.settings.teams_webhook_url:
                    try:
                        await teams.post(self.settings.teams_webhook_url, build_digest(self.store, report), self.settings.dashboard_url)
                        report.published_teams = True
                        notes.append("Teams posted")
                    except Exception as exc:  # noqa: BLE001
                        notes.append("Teams failed")
                        await emit({"type": "log", "level": "warn", "message": f"Teams post failed: {exc}"})
                if getattr(llm, "failures", None):
                    report.error = f"{len(llm.failures)} Claude call(s) fell back to rules: {llm.failures[0]}"
                self.store.save_run(report)
                await stage("publish", "done", " · ".join(notes) or "digest ready (no outputs configured)")
            except Exception as exc:  # noqa: BLE001
                log.exception("run failed")
                report.status = "failed"
                report.error = f"{type(exc).__name__}: {exc}"[:500]
                report.finished_at = utcnow()
                self.store.save_run(report)
                await emit({"type": "log", "level": "error", "message": report.error})
            finally:
                await ctx.close()
                await ctx.http.aclose()
                self.current = None
            await emit({"type": "done", "report": report.model_dump(mode="json")})
            return report

    async def test_source(self, source_id: str) -> dict[str, Any]:
        """Dry-run one source (no watermark, nothing stored), for tuning adapters."""
        cfg = catalogue.source_by_id(source_id)
        if not cfg:
            raise KeyError(source_id)
        ctx = FetchContext(settings=self.settings, since=utcnow() - timedelta(days=int(cfg.get("lookback_days") or 3)), http=make_http_client(self.settings))
        try:
            h, items = await self._fetch_source(cfg, ctx, _noop)
        finally:
            await ctx.close()
            await ctx.http.aclose()
        sample = []
        for it in items[:15]:
            ok, reason = passes_filter(it)
            sample.append({**it.model_dump(mode="json", include={"title", "url", "published_at", "lang"}), "passes_filter": ok, "filter_reason": reason})
        return {"health": h.model_dump(), "items": sample}

"""Google Sheets log (FR-11, FR-15): one row per event, raw items on a second sheet.

Optional: install with `pip install -e .[sheets]`, share the spreadsheet with the
service account, and set GOOGLE_SHEETS_ID and GOOGLE_SERVICE_ACCOUNT_FILE.
Analysts edit `analyst_status` / `analyst_note` in the sheet, and the next run reads
them back before it scores anything.
"""

from __future__ import annotations

import asyncio
from typing import Any

from ..config import Settings
from ..models import Event
from ..store import Store

EVENT_COLUMNS = [
    "event_id", "first_seen", "last_updated", "domain", "hazard", "product", "species", "origin_country",
    "affected_countries", "uae_relevance", "relevance_reason", "sources", "summary_ar", "summary_en",
    "analyst_status", "analyst_note",
]
ITEM_COLUMNS = ["event_id", "item_id", "source", "published_at", "title", "url", "lang"]
VALID_STATUS = {"New", "Follow-up", "False positive", "Closed"}


def enabled(s: Settings) -> bool:
    return bool(s.sheets_id and s.sheets_credentials)


def _open(s: Settings):
    import gspread  # optional dependency

    gc = gspread.service_account(filename=s.sheets_credentials)
    sh = gc.open_by_key(s.sheets_id)

    def ws(title: str, header: list[str]):
        try:
            w = sh.worksheet(title)
        except gspread.WorksheetNotFound:
            w = sh.add_worksheet(title=title, rows=1000, cols=len(header))
            w.append_row(header)
        return w

    return ws("Events", EVENT_COLUMNS), ws("Items", ITEM_COLUMNS)


def _row(e: Event, store: Store) -> list[str]:
    items = store.items_for_event(e.event_id)
    names = list(dict.fromkeys(i["source_name"] for i in items))
    return [
        e.event_id, e.first_seen.date().isoformat(), e.last_updated.date().isoformat(), e.domain, e.hazard,
        e.product or "", e.species or "", e.origin_country or "", ", ".join(e.affected_countries), e.uae_relevance,
        e.relevance_reason, f"{len(names)} ({', '.join(names)})", e.summary_ar, e.summary_en, e.analyst_status, e.analyst_note,
    ]


def _pull_marks_sync(s: Settings, store: Store) -> int:
    events_ws, _ = _open(s)
    n = 0
    for rec in events_ws.get_all_records():
        eid = str(rec.get("event_id") or "")
        status = str(rec.get("analyst_status") or "")
        note = str(rec.get("analyst_note") or "")
        current = store.get_event(eid) if eid else None
        if not current:
            continue
        if (status in VALID_STATUS and status != current.analyst_status) or note != current.analyst_note:
            store.set_analyst(eid, status if status in VALID_STATUS else None, note)
            n += 1
    return n


def _push_sync(s: Settings, store: Store, run_id: str) -> int:
    events_ws, items_ws = _open(s)
    existing = {str(r[0]): idx + 1 for idx, r in enumerate(events_ws.get_all_values()) if r}
    events = store.list_events(run_id=run_id, limit=5000)
    appends, item_rows = [], []
    for e in events:
        row = _row(e, store)
        if e.event_id in existing:
            idx = existing[e.event_id]
            events_ws.update(range_name=f"A{idx}", values=[row])
        else:
            appends.append(row)
        for it in store.items_for_event(e.event_id):
            if it.get("run_id") == run_id:
                item_rows.append([e.event_id, it["id"], it["source_name"], it.get("published_at") or "", it["title"], it["url"], it.get("lang") or ""])
    if appends:
        events_ws.append_rows(appends, value_input_option="RAW")
    if item_rows:
        items_ws.append_rows(item_rows, value_input_option="RAW")
    return len(events)


async def pull_marks(s: Settings, store: Store) -> int:
    return await asyncio.to_thread(_pull_marks_sync, s, store)


async def push(s: Settings, store: Store, run_id: str) -> int:
    return await asyncio.to_thread(_push_sync, s, store, run_id)


def export_rows(store: Store) -> list[dict[str, Any]]:
    """Same columns as the sheet, for the CSV export."""
    out = []
    for e in store.list_events(limit=100000):
        out.append(dict(zip(EVENT_COLUMNS, _row(e, store))))
    return out


__all__ = ["enabled", "pull_marks", "push", "export_rows", "EVENT_COLUMNS"]

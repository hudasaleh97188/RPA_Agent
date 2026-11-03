"""Builds the daily digest (FR-12–FR-14), shared by Teams and the dashboard."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from . import catalogue
from .config import settings
from .models import Event, RunReport
from .store import Store
from .taxonomy import country_ar, hazard_ar, product_ar

NO_RISKS_EN = "No new UAE-relevant risks today."
NO_RISKS_AR = "لا توجد مخاطر جديدة ذات صلة بالإمارات اليوم."


def health_line(r: RunReport) -> str:
    total = r.sources_ok + r.sources_failed
    line = f"Sources {r.sources_ok}/{total} ok · {r.items_fetched} items fetched · {r.events_created} new events · {r.events_updated} updated"
    failed = [h.name for h in r.health if h.status == "failed"]
    if failed:
        line += f" · failed: {', '.join(failed[:6])}" + (" …" if len(failed) > 6 else "")
    return line


def labels_ar(e: Event) -> dict[str, str]:
    """Arabic display names for the dashboard's Arabic mode."""
    subject = e.product or e.species
    return {
        "hazard": hazard_ar(e.hazard),
        "subject": product_ar(subject) if subject else "",
        "origin": country_ar(e.origin_country) if e.origin_country else "",
    }


def event_json(e: Event) -> dict[str, Any]:
    d = e.model_dump(mode="json")
    d["labels_ar"] = labels_ar(e)
    return d


def _closeness(reason: str) -> int:
    if reason.startswith("UAE"):
        return 0
    if reason.startswith("GCC"):
        return 1
    return 2


def _event_dict(e: Event, store: Store) -> dict[str, Any]:
    d = event_json(e)
    items = store.items_for_event(e.event_id)
    seen, links = set(), []
    for it in items:
        if it["url"] and it["url"] not in seen:
            seen.add(it["url"])
            links.append({"source": it["source_name"], "url": it["url"], "title": it["title"]})
    d["links"] = links[:5]
    return d


def build_digest(store: Store, run: Optional[RunReport]) -> dict[str, Any]:
    tz = ZoneInfo(settings.timezone)
    if run is None:
        return {"run": None, "date": datetime.now(tz).strftime("%Y-%m-%d"), "high": [], "medium": [], "low_count": 0, "counts": {"High": 0, "Medium": 0, "Low": 0}, "health": "", "empty": True}
    events = [e for e in store.list_events(run_id=run.run_id, limit=1000) if e.analyst_status != "False positive"]
    high = [_event_dict(e, store) for e in events if e.uae_relevance == "High"]
    medium = [_event_dict(e, store) for e in events if e.uae_relevance == "Medium"]
    low = [e for e in events if e.uae_relevance == "Low"]
    # Within each level: analyst follow-ups, then UAE, then GCC, then the rest; newest first.
    key = lambda d: (d["analyst_status"] != "Follow-up", _closeness(d["relevance_reason"]), not d["is_new_in_run"], d["event_id"])  # noqa: E731
    high.sort(key=key)
    medium.sort(key=key)
    return {
        "run": run.model_dump(mode="json"),
        "date": run.started_at.astimezone(tz).strftime("%Y-%m-%d"),
        "high": high,
        "medium": medium,
        "low_count": len(low),
        "counts": {"High": len(high), "Medium": len(medium), "Low": len(low)},
        "health": health_line(run),
        "empty": not high and not medium,
    }


def source_names() -> dict[str, str]:
    return {s["id"]: s["name"] for s in catalogue.sources()}

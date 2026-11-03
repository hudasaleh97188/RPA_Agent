"""FastAPI server: JSON API for the dashboard, live run progress (SSE), static UI."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__, catalogue
from .config import UI_DIST, settings
from .digest import build_digest, event_json
from .models import AnalystStatus, utcnow
from .pipeline import STAGES, Pipeline
from .publish import sheets, teams
from .store import Store

log = logging.getLogger("watcher.server")


class Hub:
    """Fans run-progress events out to every connected dashboard, with replay."""

    def __init__(self) -> None:
        self.buffer: list[dict[str, Any]] = []
        self.subscribers: set[asyncio.Queue] = set()

    async def emit(self, event: dict[str, Any]) -> None:
        event = {**event, "ts": utcnow().isoformat()}
        if event.get("type") == "run" and event.get("status") == "running":
            self.buffer = []
        self.buffer.append(event)
        for q in list(self.subscribers):
            q.put_nowait(event)


store = Store(settings.db_path)
pipeline = Pipeline(store)
hub = Hub()


async def _start_run(trigger: str, publish: bool, only: Optional[set[str]] = None) -> None:
    try:
        await pipeline.run(trigger=trigger, publish=publish, emit=hub.emit, only=only)
    except RuntimeError as exc:
        log.warning("run not started: %s", exc)


def _next_run(now: datetime) -> datetime:
    hh, mm = (int(x) for x in settings.schedule_time.split(":"))
    cand = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if cand <= now:
        cand += timedelta(days=1)
    while cand.weekday() not in settings.working_day_set:
        cand += timedelta(days=1)
    return cand


async def _scheduler() -> None:
    """FR-01: daily run at 06:00 GST on working days (when RW_SCHEDULE=true)."""
    tz = ZoneInfo(settings.timezone)
    while True:
        nxt = _next_run(datetime.now(tz))
        log.info("next scheduled run at %s", nxt.isoformat())
        await asyncio.sleep(max(1.0, (nxt - datetime.now(tz)).total_seconds()))
        await _start_run("schedule", publish=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    task = asyncio.create_task(_scheduler()) if settings.schedule else None
    yield
    if task:
        task.cancel()


app = FastAPI(title="Risk Watcher", version=__version__, lifespan=lifespan)


# ── overview ──────────────────────────────────────────────────────────────
@app.get("/api/overview")
def overview() -> dict[str, Any]:
    run = store.latest_run()
    tz = ZoneInfo(settings.timezone)
    state = store.all_source_state()
    srcs = catalogue.sources()
    return {
        "version": __version__,
        "now": datetime.now(tz).isoformat(),
        "timezone": settings.timezone,
        "llm": "claude" if settings.use_claude else "rules",
        "model": settings.model if settings.use_claude else None,
        "outputs": {"teams": bool(settings.teams_webhook_url), "sheets": sheets.enabled(settings)},
        "schedule": {"enabled": settings.schedule, "time": settings.schedule_time, "next": _next_run(datetime.now(tz)).isoformat()},
        "running": pipeline.busy,
        "digest": build_digest(store, run),
        "facets": store.facet_counts(),
        "trend": store.daily_counts(14),
        "sources": {
            "total": len(srcs),
            "enabled": sum(1 for s in srcs if s.get("enabled", True)),
            "failing": sum(1 for s in srcs if (state.get(s["id"]) or {}).get("last_status") == "failed"),
        },
    }


# ── events ────────────────────────────────────────────────────────────────
@app.get("/api/events")
def events(
    relevance: Optional[str] = None,
    domain: Optional[str] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    country: Optional[str] = None,
    days: Optional[int] = None,
    limit: int = Query(300, le=2000),
) -> dict[str, Any]:
    rel = [r for r in (relevance or "").split(",") if r] or None
    since = utcnow() - timedelta(days=days) if days else None
    rows = store.list_events(relevance=rel, domain=domain, status=status, q=q, country=country, since=since, limit=limit)
    return {"events": [event_json(e) for e in rows], "facets": store.facet_counts()}


@app.get("/api/events/{event_id}")
def event(event_id: str) -> dict[str, Any]:
    e = store.get_event(event_id)
    if not e:
        raise HTTPException(404, "event not found")
    return {"event": event_json(e), "items": store.items_for_event(event_id)}


class AnalystPatch(BaseModel):
    analyst_status: Optional[AnalystStatus] = None
    analyst_note: Optional[str] = None


@app.patch("/api/events/{event_id}")
def patch_event(event_id: str, body: AnalystPatch) -> dict[str, Any]:
    e = store.set_analyst(event_id, body.analyst_status, body.analyst_note)
    if not e:
        raise HTTPException(404, "event not found")
    return {"event": event_json(e)}


@app.get("/api/export.csv")
def export_csv() -> StreamingResponse:
    buf = io.StringIO()
    buf.write("﻿")  # BOM so Excel opens Arabic correctly
    w = csv.DictWriter(buf, fieldnames=sheets.EVENT_COLUMNS)
    w.writeheader()
    w.writerows(sheets.export_rows(store))
    buf.seek(0)
    name = f"risk-watcher-log-{utcnow():%Y%m%d}.csv"
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ── sources ───────────────────────────────────────────────────────────────
@app.get("/api/sources")
def sources() -> dict[str, Any]:
    state = store.all_source_state()
    out = []
    for s in catalogue.sources():
        st = state.get(s["id"]) or {}
        out.append({
            "id": s["id"], "name": s["name"], "domain": s.get("domain"), "lang": s.get("lang"), "priority": s.get("priority"),
            "method": s["method"], "access": s.get("access", ""), "enabled": s.get("enabled", True),
            "url": s.get("url") or (s.get("urls") or [""])[0], "has_fallback": bool(s.get("fallback")),
            "prefiltered": s.get("prefiltered", False), "state": st,
        })
    return {"sources": out}


@app.post("/api/sources/{source_id}/test")
async def test_source(source_id: str) -> dict[str, Any]:
    try:
        return await pipeline.test_source(source_id)
    except KeyError:
        raise HTTPException(404, "unknown source")


# ── runs ──────────────────────────────────────────────────────────────────
class RunRequest(BaseModel):
    publish: bool = True
    sources: Optional[list[str]] = None


@app.post("/api/runs", status_code=202)
async def start_run(body: RunRequest) -> dict[str, Any]:
    if pipeline.busy:
        raise HTTPException(409, "a run is already in progress")
    asyncio.create_task(_start_run("manual", body.publish, set(body.sources) if body.sources else None))
    await asyncio.sleep(0.05)
    return {"started": True, "stages": STAGES}


@app.get("/api/runs")
def runs(limit: int = 30) -> dict[str, Any]:
    return {"runs": [r.model_dump(mode="json") for r in store.list_runs(limit)], "running": pipeline.busy}


@app.get("/api/runs/live")
async def live() -> StreamingResponse:
    q: asyncio.Queue = asyncio.Queue()
    replay = list(hub.buffer) if pipeline.busy else []
    hub.subscribers.add(q)

    async def gen():
        try:
            yield f"event: hello\ndata: {json.dumps({'running': pipeline.busy, 'stages': STAGES})}\n\n"
            for ev in replay:
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            hub.subscribers.discard(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/runs/{run_id}")
def run_detail(run_id: str) -> dict[str, Any]:
    r = store.get_run(run_id)
    if not r:
        raise HTTPException(404, "run not found")
    return {"run": r.model_dump(mode="json"), "digest": build_digest(store, r), "items": store.run_item_stats(run_id)}


@app.get("/api/runs/{run_id}/teams")
def teams_card(run_id: str) -> dict[str, Any]:
    r = store.get_run(run_id)
    if not r:
        raise HTTPException(404, "run not found")
    return teams.message(build_digest(store, r), settings.dashboard_url)


@app.post("/api/runs/{run_id}/publish")
async def publish_run(run_id: str) -> dict[str, Any]:
    r = store.get_run(run_id)
    if not r:
        raise HTTPException(404, "run not found")
    if not settings.teams_webhook_url:
        raise HTTPException(400, "TEAMS_WEBHOOK_URL is not set")
    try:
        await teams.post(settings.teams_webhook_url, build_digest(store, r), settings.dashboard_url)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, str(exc))
    r.published_teams = True
    store.save_run(r)
    return {"published": True}


# ── static UI ─────────────────────────────────────────────────────────────
if UI_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=UI_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        target = UI_DIST / path
        if path and target.is_file():
            return FileResponse(target)
        return FileResponse(UI_DIST / "index.html")
else:

    @app.get("/", include_in_schema=False)
    def no_ui() -> JSONResponse:
        return JSONResponse({"message": "UI not built. Run `npm run build -w risk-watcher/ui`, or use the Vite dev server on :5174."})

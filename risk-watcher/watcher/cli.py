"""Command line: `watcher run | serve | sources | test-source | digest`."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from typing import Any

from . import catalogue
from .config import settings
from .digest import build_digest
from .pipeline import Pipeline
from .publish import teams
from .store import Store


async def _print(ev: dict[str, Any]) -> None:
    t = ev.get("type")
    if t == "stage":
        mark = "▶" if ev["status"] == "running" else "✓"
        print(f"{mark} {ev['stage']:<10} {ev.get('detail', '')}")
    elif t == "source" and ev.get("status") != "running":
        icon = {"ok": "✓", "fallback": "↺", "failed": "✗", "skipped": "–"}.get(ev["status"], "?")
        err = f"  ({ev['error']})" if ev.get("error") else ""
        print(f"   {icon} {ev['name']:<38} {ev.get('items', 0):>4} items  {ev.get('duration_s', 0):>5}s{err}")
    elif t == "log":
        print(f"   · {ev['message']}")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="watcher", description="Food & Animal Risk Watcher")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run the daily pipeline once")
    r.add_argument("--no-publish", action="store_true", help="skip Teams and Sheets")
    r.add_argument("--sources", help="comma-separated source ids to run")
    r.add_argument("--trigger", default="manual")
    s = sub.add_parser("serve", help="start the dashboard and API")
    s.add_argument("--port", type=int, default=settings.port)
    s.add_argument("--host", default="127.0.0.1")
    sub.add_parser("sources", help="list the source catalogue")
    t = sub.add_parser("test-source", help="dry-run one source adapter")
    t.add_argument("source_id")
    d = sub.add_parser("digest", help="print the latest digest as a Teams Adaptive Card")
    d.add_argument("--run", help="run id (default: latest)")
    a = p.parse_args(argv)

    logging.basicConfig(level=logging.INFO if a.cmd == "serve" else logging.WARNING, format="%(levelname)s %(name)s: %(message)s")

    if a.cmd == "serve":
        import uvicorn

        uvicorn.run("watcher.server:app", host=a.host, port=a.port)
        return 0
    if a.cmd == "sources":
        for src in catalogue.sources():
            flag = "" if src.get("enabled", True) else "  [disabled]"
            print(f"{src['priority']}  {src['id']:<20} {src['method']:<6} {src['name']}{flag}")
        return 0

    store = Store(settings.db_path)
    pipe = Pipeline(store)
    if a.cmd == "test-source":
        out = asyncio.run(pipe.test_source(a.source_id))
        print(json.dumps(out, indent=2, ensure_ascii=False, default=str))
        return 0 if out["health"]["status"] != "failed" else 1
    if a.cmd == "digest":
        run = store.get_run(a.run) if a.run else store.latest_run()
        print(json.dumps(teams.message(build_digest(store, run), settings.dashboard_url), indent=2, ensure_ascii=False))
        return 0

    only = set(a.sources.split(",")) if a.sources else None
    print(f"Risk Watcher run · LLM: {'Claude ' + settings.model if settings.use_claude else 'rules (no LLM credentials)'}")
    report = asyncio.run(pipe.run(trigger=a.trigger, publish=not a.no_publish, emit=_print, only=only))
    c = report.counts
    print(f"\n{report.status.upper()}  {report.run_id}  High {c['High']} · Medium {c['Medium']} · Low {c['Low']}")
    if report.error:
        print(f"note: {report.error}")
    return 0 if report.status == "succeeded" else 1


if __name__ == "__main__":
    sys.exit(main())

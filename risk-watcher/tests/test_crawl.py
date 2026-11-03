"""Crawl4AI integration test against a local, JavaScript-rendered listing page.

Needs a Playwright Chromium (`playwright install chromium`); skipped otherwise.
"""

import functools
import http.server
import socketserver
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

from watcher.adapters import FetchContext
from watcher.adapters.crawl import enrich, fetch_listing
from watcher.config import Settings

SITE = Path(__file__).parent / "fixtures" / "site"


def _browser_available() -> bool:
    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            p.chromium.launch(args=["--no-sandbox"]).close()
        return True
    except Exception:  # noqa: BLE001
        return False


pytestmark = pytest.mark.skipif(not _browser_available(), reason="Playwright Chromium not installed")


@pytest.fixture(scope="module")
def site_url():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(SITE))
    handler.log_message = lambda *a, **k: None  # type: ignore[attr-defined]
    with socketserver.TCPServer(("127.0.0.1", 0), handler) as srv:
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        yield f"http://127.0.0.1:{srv.server_address[1]}"
        srv.shutdown()


async def test_listing_and_enrichment(site_url):
    s = Settings()
    s.browser_no_sandbox = True
    s.respect_robots = False
    ctx = FetchContext(settings=s, since=datetime.now(timezone.utc) - timedelta(days=30), http=httpx.AsyncClient())
    cfg = {"id": "sfda_local", "name": "Local SFDA", "method": "crawl", "url": f"{site_url}/en/warnings/",
           "link_pattern": r"/warnings/\d+", "lang": ["ar", "en"], "country": "Saudi Arabia", "prefiltered": True}
    try:
        items = await fetch_listing(cfg, ctx)
        titles = sorted(i.title for i in items)
        # JS-rendered links are found; the short anchor and the nav link are dropped.
        assert len(items) == 2, titles
        assert any("frozen chicken" in t for t in titles)
        assert any(i.lang == "ar" for i in items)

        chicken = next(i for i in items if "chicken" in i.title)
        assert await enrich([chicken], ctx, limit=5) == 1
        assert "batch 2231" in chicken.text
        assert "Privacy" not in chicken.text  # footer pruned by PruningContentFilter
        assert chicken.published_at is not None and chicken.published_at.date().isoformat() == "2026-11-02"
    finally:
        await ctx.close()
        await ctx.http.aclose()


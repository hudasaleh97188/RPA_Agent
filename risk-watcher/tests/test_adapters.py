import json
from email.utils import format_datetime
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

from watcher import catalogue
from watcher.adapters import FetchContext
from watcher.adapters.feeds import fetch_gdelt, fetch_json, fetch_rss
from watcher.config import Settings

FIX = Path(__file__).parent / "fixtures"


def ctx_with(handler, since_days: int = 3) -> FetchContext:
    s = Settings()
    s.respect_robots = False
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return FetchContext(settings=s, since=datetime.now(timezone.utc) - timedelta(days=since_days), http=http)


async def test_json_adapter_maps_fields_and_applies_watermark():
    today = datetime.now(timezone.utc)
    payload = {"items": [
        {"notation": "FSA-PRIN-01-2026", "title": "Recall of chicken tikka because of Salmonella", "created": today.strftime("%Y-%m-%d"), "alertURL": "https://www.food.gov.uk/news-alerts/alert/fsa-prin-01-2026", "shortTitle": "Salmonella"},
        {"notation": "FSA-OLD", "title": "Old alert", "created": "2020-01-01", "alertURL": "https://x", "shortTitle": ""},
    ]}
    ctx = ctx_with(lambda req: httpx.Response(200, json=payload))
    cfg = catalogue.source_by_id("uk_fsa")
    items = await fetch_json(cfg, ctx)
    assert len(items) == 1
    it = items[0]
    assert it.title.startswith("Recall of chicken tikka")
    assert it.url.endswith("fsa-prin-01-2026")
    assert it.reporting_country == "United Kingdom" and it.prefiltered


async def test_json_adapter_filter_and_root_list():
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    payload = [
        {"NID": "1", "Title": "Certain hummus recalled due to Listeria", "URL": "https://recalls-rappels.canada.ca/en/alert-recall/1", "Last updated": today, "Category": "Food", "Issue": "Microbial", "Product": "Hummus"},
        {"NID": "2", "Title": "Car seat recall", "URL": "https://x/2", "Last updated": today, "Category": "Vehicle", "Issue": "", "Product": ""},
    ]
    ctx = ctx_with(lambda req: httpx.Response(200, json=payload))
    items = await fetch_json(catalogue.source_by_id("canada_recalls"), ctx)
    assert [i.title for i in items] == ["Certain hummus recalled due to Listeria"]
    assert items[0].text == "Microbial — Hummus"


async def test_rss_adapter_fans_out_queries_and_dedupes():
    now = format_datetime(datetime.now(timezone.utc), usegmt=True)
    xml = (FIX / "google_news.xml").read_text(encoding="utf-8").replace("__NOW__", now).encode()
    seen = []

    def handler(req):
        seen.append(str(req.url))
        return httpx.Response(200, content=xml, headers={"content-type": "application/rss+xml"})

    cfg = {**catalogue.source_by_id("google_news_ar"), "queries": ["a", "b"]}
    items = await fetch_rss(cfg, ctx_with(handler))
    assert len(seen) == 2
    assert len(items) == 2  # same entries from both feeds are de-duplicated
    assert items[0].lang == "ar"


async def test_rss_adapter_raises_when_every_feed_fails():
    from watcher.adapters import SourceError

    with pytest.raises(SourceError):
        await fetch_rss(catalogue.source_by_id("food_safety_news"), ctx_with(lambda req: httpx.Response(503)))


async def test_gdelt_adapter():
    now = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    body = {"articles": [{"url": "https://news.example/a", "title": "Hungary culls 40,000 ducks after bird flu outbreak", "seendate": now, "domain": "news.example", "language": "English", "sourcecountry": "Hungary"}]}
    cfg = {**catalogue.source_by_id("gdelt"), "queries": ["q1"], "min_interval": 0}
    items = await fetch_gdelt(cfg, ctx_with(lambda req: httpx.Response(200, text=json.dumps(body))))
    assert len(items) == 1 and items[0].published_at is not None

from datetime import datetime, timedelta, timezone

from watcher.digest import build_digest
from watcher.llm import RulesLLM
from watcher.models import RawItem
from watcher.pipeline import Pipeline
from watcher.publish.teams import build_card


def mk(source: str, title: str, text: str = "", hours_ago: int = 2, **kw) -> RawItem:
    return RawItem(
        id=f"{source}-{abs(hash(title)) % 10**8}", source_id=source, source_name=source.upper(), title=title,
        url=f"https://{source}.example/{abs(hash(title)) % 10**6}", text=text,
        published_at=datetime.now(timezone.utc) - timedelta(hours=hours_ago), **kw,
    )


DAY1 = [
    mk("cidrap", "Brazil reports HPAI H5N1 in commercial poultry flock in Rio Grande do Sul"),
    mk("gdelt", "Brazil bird flu: H5N1 confirmed at poultry farm, exports to some markets halted"),
    mk("uk_fsa", "Listeria monocytogenes found in smoked salmon", reporting_country="United Kingdom", prefiltered=True),
    mk("google_news_ar", "الإمارات: سحب منتج حليب أطفال احترازياً بسبب الكرونوباكتر"),
    mk("gdelt", "Tech stocks rally as markets close higher"),
]


async def test_end_to_end_grouping_digest_and_feedback(store, rules_settings):
    pipe = Pipeline(store, rules_settings, llm=RulesLLM())
    events = []

    async def emit(ev):
        events.append(ev)

    r1 = await pipe.run(publish=False, emit=emit, items=DAY1)
    assert r1.status == "succeeded", r1.error
    assert r1.items_fetched == 5
    assert r1.items_kept == 4  # the stock-market story fails the keyword filter
    assert r1.events_created == 3  # the two Brazil HPAI reports are one event
    stages = [e["stage"] for e in events if e.get("type") == "stage" and e["status"] == "done"]
    assert stages == ["ingest", "normalise", "classify", "group", "summarise", "publish"]

    hpai = next(e for e in store.list_events() if e.hazard == "HPAI H5N1")
    assert hpai.item_count == 2 and set(hpai.source_ids) == {"cidrap", "gdelt"}
    assert hpai.uae_relevance == "High" and "import partner" in hpai.relevance_reason
    assert hpai.event_id.startswith("EVT-")
    uae = next(e for e in store.list_events() if e.hazard == "Cronobacter")
    assert uae.uae_relevance == "High" and uae.relevance_reason == "UAE affected"
    assert uae.summary_ar  # bilingual template summary in rules mode

    d = build_digest(store, r1)
    assert d["counts"]["High"] == 2 and not d["empty"]
    card = build_card(d)
    assert card["type"] == "AdaptiveCard" and "Food & Animal Risk Watch" in str(card)

    # Analyst marks the HPAI event a false positive (FR-15).
    store.set_analyst(hpai.event_id, "False positive", "duplicate of last week")

    # Day 2: one repeat item (already stored), one new report of the same incident.
    day2 = [DAY1[0], mk("woah_wahis", "HPAI H5N1 poultry Brazil — follow-up report", prefiltered=True)]
    r2 = await pipe.run(publish=False, items=day2)
    assert r2.items_fetched == 2
    assert r2.events_created == 0 and r2.events_updated == 1
    again = store.get_event(hpai.event_id)
    assert again.item_count == 3 and again.analyst_status == "False positive"
    d2 = build_digest(store, r2)
    assert d2["empty"] and d2["counts"]["High"] == 0  # false positives stay out of the digest
    assert "No new UAE-relevant risks" in str(build_card(d2))


async def test_run_lock(store, rules_settings):
    pipe = Pipeline(store, rules_settings, llm=RulesLLM())
    assert not pipe.busy
    await pipe.run(publish=False, items=[])
    assert store.latest_run().status == "succeeded"


async def test_all_sources_failing_fails_the_run(store, rules_settings, monkeypatch):
    from watcher import catalogue
    from watcher.models import SourceHealth

    pipe = Pipeline(store, rules_settings, llm=RulesLLM())

    async def failing(cfg, ctx, emit):
        return SourceHealth(source_id=cfg["id"], name=cfg["name"], status="failed", error="net::ERR_TUNNEL_CONNECTION_FAILED", method=cfg["method"]), []

    monkeypatch.setattr(pipe, "_fetch_source", failing)
    monkeypatch.setattr(catalogue, "sources", lambda: [{"id": "a", "name": "A", "method": "rss", "enabled": True}])
    r = await pipe.run(publish=True)
    assert r.status == "failed" and "No source could be fetched" in r.error
    assert r.sources_failed == 1 and not r.published_teams

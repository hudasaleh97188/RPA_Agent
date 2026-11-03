from datetime import datetime, timezone

from watcher.adapters.base import parse_date, render
from watcher.models import Classification, RawItem
from watcher.relevance import score
from watcher.taxonomy import canonical_country, find_countries, passes_filter, rule_classify


def item(title: str, text: str = "", **kw) -> RawItem:
    return RawItem(id=title[:16], source_id=kw.pop("source_id", "test"), source_name="Test", title=title, url="https://example.org/a", text=text, **kw)


def test_filter_english_and_arabic():
    assert passes_filter(item("Poland confirms bird flu on a turkey farm"))[0]
    assert passes_filter(item("السعودية: رصد حالات إنفلونزا الطيور في مزرعة دواجن"))[0]
    # Diacritics and hamza variants are normalised.
    assert passes_filter(item("تفشّي الحمّى القلاعية في المواشي"))[0]
    ok, reason = passes_filter(item("Stock markets close higher on tech rally"))
    assert not ok and reason == "no taxonomy keyword"


def test_prefiltered_sources_skip_keyword_filter():
    ok, reason = passes_filter(item("Notification 2026.1234", prefiltered=True))
    assert ok and reason == "official alert source"


def test_turkey_the_bird_is_not_a_country():
    assert find_countries("Salmonella in ground turkey from Iowa") == []
    assert find_countries("Avian influenza in Türkiye and Poland") == ["Turkey", "Poland"]
    assert canonical_country("uae") == "United Arab Emirates"
    assert canonical_country("الإمارات") == "United Arab Emirates"


def test_rule_classify_animal_disease():
    c = rule_classify(item("Brazil reports HPAI H5N1 outbreak in commercial poultry"))
    assert c.domain == "Animal"
    assert c.hazard == "HPAI H5N1"
    assert c.species == "Poultry" and c.product is None
    assert c.origin_country == "Brazil"


def test_rule_classify_food_recall_uses_reporting_country():
    c = rule_classify(item("Listeria monocytogenes in soft cheese", reporting_country="United Kingdom"))
    assert c.domain == "Food" and c.hazard == "Listeria monocytogenes"
    assert c.product == "Dairy"
    assert "United Kingdom" in c.affected_countries


def test_relevance_levels():
    high_uae = score(Classification(domain="Food", hazard="Salmonella", affected_countries=["United Arab Emirates"]))
    assert high_uae.relevance == "High" and high_uae.reason == "UAE affected"
    high_partner = score(Classification(domain="Animal", hazard="HPAI H5N1", species="Poultry", origin_country="Brazil"))
    assert high_partner.relevance == "High" and "import partner" in high_partner.reason
    medium = score(Classification(domain="Food", hazard="Aflatoxins", product="Nuts and seeds", origin_country="Egypt"))
    assert medium.relevance == "Medium"
    low = score(Classification(domain="Plant", hazard="Fruit fly", product="Fresh produce", origin_country="Chile"))
    assert low.relevance == "Low"


def test_render_templates_and_dates():
    rec = {"a": {"b": "x"}, "Last updated": "2026-11-02", "n": None}
    assert render("{a.b} / {Last updated}", rec) == "x / 2026-11-02"
    assert render("{n} — {a.b}", rec) == "x"
    since = datetime(2026, 11, 1, tzinfo=timezone.utc)
    assert render("{since:%Y%m%d}", {}, {"since": since}) == "20261101"
    assert parse_date("20261103T051500Z") == datetime(2026, 11, 3, 5, 15, tzinfo=timezone.utc)
    assert parse_date("20261029").date().isoformat() == "2026-10-29"
    assert parse_date("Mon, 02 Nov 2026 10:00:00 GMT").hour == 10
    assert parse_date("not a date") is None


def test_crawl_error_is_condensed():
    from watcher.adapters.crawl import crawl_error

    raw = "Unexpected error in _crawl_web at line 779\nError: Failed on navigating ACS-GOTO:\nPage.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://x\nCall log:\n"
    assert crawl_error(raw) == "net::ERR_TUNNEL_CONNECTION_FAILED"

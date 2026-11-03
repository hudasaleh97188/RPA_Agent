import asyncio

from fastapi.testclient import TestClient

from watcher import server
from watcher.llm import RulesLLM
from watcher.pipeline import Pipeline
from watcher.store import Store
from tests.test_pipeline import DAY1


def client_with_data() -> TestClient:
    st = Store(":memory:")
    server.store = st
    server.pipeline = Pipeline(st, llm=RulesLLM())
    asyncio.run(server.pipeline.run(publish=False, items=DAY1))
    return TestClient(server.app)


def test_api_roundtrip():
    c = client_with_data()
    ov = c.get("/api/overview").json()
    assert ov["digest"]["counts"]["High"] == 2
    assert len(ov["trend"]) == 14
    assert ov["sources"]["total"] >= 20

    evs = c.get("/api/events", params={"relevance": "High"}).json()["events"]
    assert {e["uae_relevance"] for e in evs} == {"High"}
    eid = evs[0]["event_id"]
    detail = c.get(f"/api/events/{eid}").json()
    assert detail["items"] and detail["event"]["event_id"] == eid

    upd = c.patch(f"/api/events/{eid}", json={"analyst_status": "Follow-up", "analyst_note": "check permits"}).json()
    assert upd["event"]["analyst_status"] == "Follow-up"
    assert c.patch(f"/api/events/{eid}", json={"analyst_status": "Bogus"}).status_code == 422

    runs = c.get("/api/runs").json()["runs"]
    card = c.get(f"/api/runs/{runs[0]['run_id']}/teams").json()
    assert card["attachments"][0]["content"]["type"] == "AdaptiveCard"

    csv = c.get("/api/export.csv")
    assert csv.status_code == 200 and "event_id" in csv.text

    srcs = c.get("/api/sources").json()["sources"]
    assert any(s["id"] == "rasff" and s["priority"] == "P1" for s in srcs)

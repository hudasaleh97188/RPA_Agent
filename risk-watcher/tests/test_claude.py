"""ClaudeLLM mapping and fallback behaviour, with the SDK client stubbed out."""

from types import SimpleNamespace

from watcher.config import Settings
from watcher.llm import ClaudeLLM, _ClassifyOut, _ItemOut, _SummariesOut, _SummaryOut
from watcher.models import Event, RawItem
from datetime import datetime, timezone


class FakeMessages:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    async def parse(self, **kw):
        self.calls.append(kw)
        r = self.responses.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def resp(parsed, stop="end_turn"):
    return SimpleNamespace(parsed_output=parsed, stop_reason=stop, usage=SimpleNamespace(input_tokens=100, output_tokens=20, cache_read_input_tokens=80))


def make(responses) -> tuple[ClaudeLLM, FakeMessages]:
    s = Settings()
    s.claude_fallbacks = True
    llm = ClaudeLLM.__new__(ClaudeLLM)
    import anthropic

    llm._anthropic = anthropic
    llm.settings = s
    from watcher.llm import RulesLLM

    llm.rules = RulesLLM()
    llm.usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
    llm.failures = []
    fake = FakeMessages(responses)
    llm.client = SimpleNamespace(beta=SimpleNamespace(messages=fake))
    return llm, fake


ITEM = RawItem(id="i1", source_id="sfda", source_name="SFDA", title="تحذير من دجاج مجمد ملوث بالسالمونيلا", url="https://x", reporting_country="Saudi Arabia")


async def test_classify_maps_output_and_sends_fallbacks():
    out = _ClassifyOut(items=[_ItemOut(item_id="i1", is_risk=True, domain="Food", hazard="Salmonella", hazard_category="pathogen",
                                       product="Poultry", species=None, origin_country="Brazil", affected_countries=[], confidence=0.9)])
    llm, fake = make([resp(out)])
    got = await llm.classify([ITEM])
    c = got["i1"]
    assert c.method == "claude" and c.hazard == "Salmonella" and c.origin_country == "Brazil"
    assert "Saudi Arabia" in c.affected_countries  # reporting country added
    call = fake.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["fallbacks"] == "default" and call["betas"] == ["server-side-fallback-2026-07-01"]
    assert call["output_format"] is _ClassifyOut
    assert call["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert '<item id="i1"' in call["messages"][0]["content"]


async def test_refusal_and_errors_fall_back_to_rules():
    llm, _ = make([resp(None, stop="refusal")])
    got = await llm.classify([ITEM])
    assert got["i1"].method == "rules" and got["i1"].hazard == "Salmonella"
    assert llm.failures and "declined" in llm.failures[0]


async def test_summarise_uses_model_output_or_template():
    now = datetime.now(timezone.utc)
    e1 = Event(event_id="EVT-1", first_seen=now, last_updated=now, domain="Food", hazard="Salmonella", uae_relevance="High", relevance_reason="GCC affected")
    e2 = e1.model_copy(update={"event_id": "EVT-2"})
    items = [{"source_id": "sfda", "source_name": "SFDA", "url": "https://x", "title": "t", "text": "", "published_at": None}]
    out = _SummariesOut(summaries=[_SummaryOut(event_id="EVT-1", summary_en="English.", summary_ar="عربي.")])
    llm, _ = make([resp(out)])
    got = await llm.summarise([(e1, items), (e2, items)])
    assert got["EVT-1"] == ("English.", "عربي.")
    assert got["EVT-2"][1]  # missing from the model output: template summary

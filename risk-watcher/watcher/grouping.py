"""FR-09: group items about the same incident into one event with a stable id."""

from __future__ import annotations

from datetime import datetime, timedelta

from .models import Classification, Event, RawItem, Scored
from .taxonomy import canonical_country, normalise

_RANK = {"High": 0, "Medium": 1, "Low": 2}

# Hazard families that describe the same incident at different precision.
_FAMILIES = {
    "hpai h5n1": "avian influenza", "hpai h5n8": "avian influenza", "avian influenza": "avian influenza",
    "foodborne outbreak": "foodborne outbreak",
}


def _family(hazard: str) -> str:
    h = normalise(hazard)
    return _FAMILIES.get(h, h)


def _is_specific(hazard: str) -> bool:
    """True when the name is more precise than its family (HPAI H5N1 vs Avian influenza)."""
    return _family(hazard) != normalise(hazard)


def group_key(c: Classification) -> str:
    hazard = _family(c.hazard or "unknown")
    subject = normalise(c.product or c.species or "")
    origin = normalise(canonical_country(c.origin_country) or "")
    return f"{(c.domain or 'Food').lower()}|{hazard}|{subject}|{origin}"


def best(a: str, b: str) -> str:
    return a if _RANK[a] <= _RANK[b] else b


def merge_into(event: Event, item: RawItem, c: Classification, s: Scored, when: datetime) -> Event:
    """Fold a new item into an existing event."""
    event.last_updated = max(event.last_updated, when)
    event.affected_countries = list(dict.fromkeys(event.affected_countries + [canonical_country(a) or a for a in c.affected_countries]))
    if item.source_id not in event.source_ids:
        event.source_ids.append(item.source_id)
    event.item_count += 1
    # Prefer the more specific hazard name (e.g. "HPAI H5N1" over "Avian influenza").
    if c.hazard and _is_specific(c.hazard) and not _is_specific(event.hazard) and _family(c.hazard) == _family(event.hazard):
        event.hazard = c.hazard
    better = _RANK[s.relevance] < _RANK[event.uae_relevance]
    same_but_closer = s.relevance == event.uae_relevance and "affected" in s.reason and "affected" not in event.relevance_reason
    if better or same_but_closer:
        event.uae_relevance, event.relevance_reason = s.relevance, s.reason
    if event.analyst_status == "Closed":
        event.analyst_status = "New"  # new reports re-open a closed event
    return event


def new_event(event_id: str, item: RawItem, c: Classification, s: Scored, when: datetime) -> Event:
    return Event(
        event_id=event_id,
        first_seen=when,
        last_updated=when,
        domain=c.domain or "Food",
        hazard=c.hazard or "Unspecified hazard",
        hazard_category=c.hazard_category,
        product=c.product,
        species=c.species,
        origin_country=canonical_country(c.origin_country),
        affected_countries=list(dict.fromkeys(canonical_country(a) or a for a in c.affected_countries)),
        uae_relevance=s.relevance,
        relevance_reason=s.reason,
        group_key=group_key(c),
        source_ids=[item.source_id],
        item_count=1,
    )


def window_start(when: datetime, days: int) -> datetime:
    return when - timedelta(days=days)

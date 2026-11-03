"""FR-08 UAE relevance scoring (the rules behind the `relevance-scoring` skill).

high   = UAE/GCC affected, or origin is a known UAE import partner for that product
medium = MENA or a major trade partner involved
low    = everything else
"""

from __future__ import annotations

from . import catalogue
from .models import Classification, Scored
from .taxonomy import canonical_country, category_label, country_meta, product_meta

_SPECIES_CATEGORY = {"chicken": "poultry", "ducks": "poultry", "birds": "poultry", "cows": "bovine", "goats": "small_ruminants", "sheep": "small_ruminants", "swine": "pork"}


def _regions(country: str | None) -> set[str]:
    meta = country_meta(country)
    return set(meta.get("regions", [])) if meta else set()


def product_category(c: Classification) -> str | None:
    if c.product_category:
        return c.product_category
    for name in (c.product, c.species):
        meta = product_meta(name)
        if meta:
            return meta.get("category")
        if name and name.lower() in _SPECIES_CATEGORY:
            return _SPECIES_CATEGORY[name.lower()]
    return None


def score(c: Classification) -> Scored:
    tp = catalogue.trade_partners()
    origin = canonical_country(c.origin_country)
    affected = [canonical_country(a) for a in c.affected_countries if a]
    involved = [x for x in dict.fromkeys([origin, *affected]) if x]

    gcc = [x for x in involved if "GCC" in _regions(x)]
    if gcc:
        uae = "United Arab Emirates" in gcc
        return Scored(relevance="High", reason=("UAE affected" if uae else f"GCC affected ({', '.join(gcc)})"))

    cat = product_category(c)
    partners = tp.get("partners", {}).get(cat or "", []) if cat else []
    if origin and origin in partners:
        return Scored(relevance="High", reason=f"{origin} is a UAE import partner for {category_label(cat)}")
    partner_hit = [x for x in affected if x in partners]
    if partner_hit and c.domain in ("Animal", "Plant"):
        return Scored(relevance="High", reason=f"{partner_hit[0]} (UAE import partner for {category_label(cat)}) affected")

    mena = [x for x in involved if "MENA" in _regions(x)]
    if mena:
        return Scored(relevance="Medium", reason=f"MENA country involved ({', '.join(mena[:3])})")
    major = [x for x in involved if x in tp.get("major_partners", [])]
    if major or partner_hit:
        who = (major or partner_hit)[0]
        return Scored(relevance="Medium", reason=f"Major UAE trade partner involved ({who})")
    return Scored(relevance="Low", reason="No UAE, GCC, MENA or trade-partner link found")

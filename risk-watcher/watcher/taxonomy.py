"""Bilingual keyword matching: the FR-06 fast filter and the rule-based classifier."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Optional

from . import catalogue
from .models import Classification, RawItem

_ARABIC = re.compile(r"[؀-ۿ]")
_TASHKEEL = re.compile(r"[ً-ْٰـ]")  # harakat, superscript alef, tatweel


def normalise(text: str) -> str:
    """Lower-case, strip Arabic diacritics and unify common Arabic letter variants."""
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = _TASHKEEL.sub("", text)
    return (
        text.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
        .replace("ى", "ي").replace("ة", "ه")
    )


def is_arabic(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return False
    return sum(1 for c in letters if _ARABIC.match(c)) / len(letters) > 0.3


@dataclass(frozen=True)
class Matcher:
    """Compiled keyword matcher. English = word boundary, Arabic = substring."""

    pattern: re.Pattern[str]

    @classmethod
    def build(cls, keywords: list[str]) -> "Matcher":
        parts = []
        for kw in sorted({normalise(k) for k in keywords if k}, key=len, reverse=True):
            esc = re.escape(kw)
            parts.append(esc if _ARABIC.search(kw) else rf"(?<![\w]){esc}(?![\w])")
        return cls(re.compile("|".join(parts) if parts else r"(?!x)x"))

    def find(self, text: str) -> Optional[re.Match[str]]:
        return self.pattern.search(text)


@dataclass(frozen=True)
class Entry:
    name: str
    ar: str
    matcher: Matcher
    meta: dict[str, Any]


@lru_cache(maxsize=1)
def _hazards() -> list[Entry]:
    out = []
    for h in catalogue.taxonomy()["hazards"]:
        out.append(Entry(h["name"], h.get("ar", ""), Matcher.build(h.get("en", []) + h.get("ar_kw", [])), h))
    return out


@lru_cache(maxsize=1)
def _products() -> list[Entry]:
    out = []
    for p in catalogue.taxonomy()["products"]:
        out.append(Entry(p["name"], p.get("ar", ""), Matcher.build(p.get("en", []) + p.get("ar_kw", [])), p))
    return out


@lru_cache(maxsize=1)
def _triggers() -> Matcher:
    t = catalogue.taxonomy()["triggers"]
    return Matcher.build(t.get("en", []) + t.get("ar", []))


@lru_cache(maxsize=1)
def _countries() -> list[Entry]:
    out = []
    for c in catalogue.countries():
        kws = ([c["name"]] if c.get("match_name", True) else []) + c.get("aliases", []) + c.get("ar_aliases", []) + [c.get("ar", "")]
        out.append(Entry(c["name"], c.get("ar", ""), Matcher.build(kws), c))
    return out


def clear_caches() -> None:
    for fn in (_hazards, _products, _triggers, _countries):
        fn.cache_clear()


def hazard_names() -> list[str]:
    return [h.name for h in _hazards()]


def product_names() -> list[tuple[str, str]]:
    return [(p.name, p.meta.get("category", "other")) for p in _products()]


def hazard_meta(name: str | None) -> dict[str, Any] | None:
    if not name:
        return None
    key = normalise(name)
    return next((h.meta for h in _hazards() if normalise(h.name) == key), None)


def product_meta(name: str | None) -> dict[str, Any] | None:
    """Look up a product by product name or species name (Beef / Cattle)."""
    if not name:
        return None
    key = normalise(name)
    return next((p.meta for p in _products() if key in (normalise(p.name), normalise(p.meta.get("species", "")))), None)


def country_meta(name: str | None) -> dict[str, Any] | None:
    if not name:
        return None
    key = normalise(name)
    for c in _countries():
        if normalise(c.name) == key or c.matcher.pattern.fullmatch(key):
            return c.meta
    return None


def canonical_country(name: str | None) -> Optional[str]:
    meta = country_meta(name)
    return meta["name"] if meta else (name.strip() if name else None)


def country_ar(name: str | None) -> str:
    meta = country_meta(name)
    return meta.get("ar", name or "") if meta else (name or "")


def hazard_ar(name: str | None) -> str:
    meta = hazard_meta(name)
    return meta.get("ar", name or "") if meta else (name or "")


def product_ar(name: str | None) -> str:
    meta = product_meta(name)
    if not meta:
        return name or ""
    if name and normalise(name) == normalise(meta.get("species", "")) and meta.get("species_ar"):
        return meta["species_ar"]
    return meta.get("ar", name or "")


CATEGORY_LABELS = {
    "poultry": "poultry", "eggs": "eggs", "bovine": "beef and cattle", "small_ruminants": "sheep and goats",
    "camels": "camels", "equine": "horses", "dairy": "dairy", "seafood": "seafood", "grains": "grains",
    "fruit_veg": "fruit and vegetables", "nuts_spices": "nuts and spices", "pork": "pork", "other": "other foods",
}


def category_label(cat: str | None) -> str:
    return CATEGORY_LABELS.get(cat or "", (cat or "").replace("_", " "))


def item_text(item: RawItem) -> str:
    return normalise(f"{item.title}\n{item.text[:4000]}")


def passes_filter(item: RawItem) -> tuple[bool, str]:
    """FR-06: keep an item only if it matches a hazard keyword or a generic trigger."""
    if item.prefiltered:
        return True, "official alert source"
    text = item_text(item)
    for h in _hazards():
        m = h.matcher.find(text)
        if m:
            return True, f"hazard:{h.name}"
    m = _triggers().find(text)
    if m:
        return True, f"trigger:{m.group(0)}"
    return False, "no taxonomy keyword"


def find_countries(text: str) -> list[str]:
    """Countries mentioned in the text, ordered by first appearance."""
    norm = normalise(text)
    hits: list[tuple[int, str]] = []
    for c in _countries():
        m = c.matcher.find(norm)
        if m:
            hits.append((m.start(), c.name))
    return [name for _, name in sorted(hits)]


def rule_classify(item: RawItem) -> Classification:
    """Deterministic classifier used when no LLM is configured or a call fails."""
    text = item_text(item)
    title = normalise(item.title)
    hazard = None
    for h in _hazards():
        if h.matcher.find(text):
            hazard = h
            break
    product = None
    best = None
    for p in _products():
        m = p.matcher.find(text)
        if m and (best is None or m.start() < best):
            product, best = p, m.start()

    # Prefer countries named in the title for origin; otherwise first in the body.
    title_countries = find_countries(item.title)
    body_countries = find_countries(f"{item.title}\n{item.text[:4000]}")
    origin = title_countries[0] if title_countries else (body_countries[0] if body_countries else None)
    affected = list(dict.fromkeys(body_countries + ([item.reporting_country] if item.reporting_country else [])))
    if origin is None and item.reporting_country:
        origin = item.reporting_country

    if hazard:
        domain = hazard.meta["domain"]
        category = hazard.meta.get("category", "other")
        name = hazard.name
    else:
        # Trigger-only item: infer the domain from the product.
        animal_cats = {"poultry", "bovine", "small_ruminants", "camels", "pork", "equine"}
        domain = "Animal" if product and product.meta.get("category") in animal_cats and "recall" not in title else "Food"
        category = "regulatory" if re.search(r"ban|حظر|وقف", text) else "other"
        name = "Import restriction" if category == "regulatory" else ("Food recall" if domain == "Food" else "Animal health event")

    is_animal_product = domain == "Animal" and product is not None
    return Classification(
        is_risk=hazard is not None or item.prefiltered,
        domain=domain,  # type: ignore[arg-type]
        hazard=name,
        hazard_category=category,  # type: ignore[arg-type]
        product=None if is_animal_product else (product.name if product else None),
        product_category=product.meta.get("category") if product else None,
        species=(product.meta.get("species") or product.name) if is_animal_product else None,
        origin_country=origin,
        affected_countries=affected,
        confidence=0.6 if hazard else 0.35,
        method="rules",
    )

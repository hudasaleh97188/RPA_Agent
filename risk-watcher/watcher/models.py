"""Common data model (PRD § Data model)."""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field

Domain = Literal["Food", "Animal", "Plant"]
Relevance = Literal["High", "Medium", "Low"]
AnalystStatus = Literal["New", "Follow-up", "False positive", "Closed"]
HazardCategory = Literal["disease", "pest", "pathogen", "chemical", "allergen", "physical", "fraud", "regulatory", "other"]


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def item_id(source_id: str, key: str) -> str:
    return hashlib.sha1(f"{source_id}|{key}".encode("utf-8")).hexdigest()[:16]


class RawItem(BaseModel):
    """One record from one source, normalised (FR-05). Original-language text is kept."""

    id: str
    source_id: str
    source_name: str
    title: str
    url: str
    text: str = ""
    lang: str = "en"
    published_at: Optional[datetime] = None
    fetched_at: datetime = Field(default_factory=utcnow)
    reporting_country: Optional[str] = None
    prefiltered: bool = False


class Classification(BaseModel):
    """FR-07 output for one item."""

    is_risk: bool = True
    domain: Optional[Domain] = None
    hazard: Optional[str] = None
    hazard_category: HazardCategory = "other"
    product: Optional[str] = None
    product_category: Optional[str] = None
    species: Optional[str] = None
    origin_country: Optional[str] = None
    affected_countries: list[str] = Field(default_factory=list)
    confidence: float = 0.5
    method: str = "rules"


class Scored(BaseModel):
    relevance: Relevance
    reason: str


class Event(BaseModel):
    """One row of the running log: a group of items about the same incident (FR-09)."""

    event_id: str
    first_seen: datetime
    last_updated: datetime
    domain: Domain
    hazard: str
    hazard_category: str = "other"
    product: Optional[str] = None
    species: Optional[str] = None
    origin_country: Optional[str] = None
    affected_countries: list[str] = Field(default_factory=list)
    uae_relevance: Relevance = "Low"
    relevance_reason: str = ""
    summary_en: str = ""
    summary_ar: str = ""
    analyst_status: AnalystStatus = "New"
    analyst_note: str = ""
    group_key: str = ""
    source_ids: list[str] = Field(default_factory=list)
    item_count: int = 0
    last_run_id: Optional[str] = None
    is_new_in_run: bool = False


class SourceHealth(BaseModel):
    source_id: str
    name: str
    status: Literal["ok", "failed", "skipped", "fallback"]
    items: int = 0
    error: str = ""
    duration_s: float = 0.0
    method: str = ""


class RunReport(BaseModel):
    run_id: str
    started_at: datetime
    finished_at: Optional[datetime] = None
    trigger: str = "manual"
    status: Literal["running", "succeeded", "failed"] = "running"
    llm: str = "rules"
    sources_ok: int = 0
    sources_failed: int = 0
    items_fetched: int = 0
    items_kept: int = 0
    events_created: int = 0
    events_updated: int = 0
    counts: dict[str, int] = Field(default_factory=lambda: {"High": 0, "Medium": 0, "Low": 0})
    health: list[SourceHealth] = Field(default_factory=list)
    published_teams: bool = False
    error: str = ""

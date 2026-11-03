"""Adapter registry (FR-02): one adapter per access method, driven by sources.yaml."""

from __future__ import annotations

from typing import Any, Awaitable, Callable

from ..models import RawItem
from .base import FetchContext, SourceError, make_http_client
from .crawl import enrich, fetch_listing
from .feeds import fetch_gdelt, fetch_json, fetch_rss
from .inbox import fetch_inbox

Adapter = Callable[[dict[str, Any], FetchContext], Awaitable[list[RawItem]]]

ADAPTERS: dict[str, Adapter] = {
    "json": fetch_json,
    "rss": fetch_rss,
    "gdelt": fetch_gdelt,
    "crawl": fetch_listing,
    "inbox": fetch_inbox,
}


def adapter_for(cfg: dict[str, Any]) -> Adapter:
    try:
        return ADAPTERS[cfg["method"]]
    except KeyError as exc:
        raise SourceError(f"unknown method '{cfg.get('method')}'") from exc


__all__ = ["ADAPTERS", "FetchContext", "SourceError", "adapter_for", "enrich", "make_http_client"]

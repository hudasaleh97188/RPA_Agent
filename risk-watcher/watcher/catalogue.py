"""Loads the YAML configuration: sources, taxonomy, countries, trade partners."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

from .config import CONFIG_DIR


def _read(name: str, base: Path | None = None) -> Any:
    path = (base or CONFIG_DIR) / name
    with path.open(encoding="utf-8") as fh:
        return yaml.safe_load(fh)


@lru_cache(maxsize=1)
def sources_config() -> dict[str, Any]:
    raw = _read("sources.yaml")
    defaults = raw.get("defaults", {})
    merged = []
    for src in raw.get("sources", []):
        cfg = {**defaults, **src}
        cfg.setdefault("enabled", True)
        cfg.setdefault("prefiltered", False)
        if "fallback" in cfg and cfg["fallback"]:
            # A fallback inherits the identity of its parent source.
            fb = {**defaults, **{k: v for k, v in cfg.items() if k not in {"fallback", "url", "urls", "method", "fields", "items", "queries", "http_method", "body", "filter", "link_pattern", "wait_for"}}, **cfg["fallback"]}
            cfg["fallback"] = fb
        merged.append(cfg)
    return {"defaults": defaults, "sources": merged}


def sources() -> list[dict[str, Any]]:
    return sources_config()["sources"]


def source_by_id(source_id: str) -> dict[str, Any] | None:
    return next((s for s in sources() if s["id"] == source_id), None)


@lru_cache(maxsize=1)
def taxonomy() -> dict[str, Any]:
    return _read("taxonomy.yaml")


@lru_cache(maxsize=1)
def countries() -> list[dict[str, Any]]:
    return _read("countries.yaml")


@lru_cache(maxsize=1)
def trade_partners() -> dict[str, Any]:
    return _read("trade_partners.yaml")


def reload() -> None:
    for fn in (sources_config, taxonomy, countries, trade_partners):
        fn.cache_clear()

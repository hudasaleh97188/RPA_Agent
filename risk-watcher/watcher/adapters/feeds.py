"""API and feed adapters: generic JSON, RSS/Atom, GDELT DOC 2.0."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote_plus

import feedparser

from ..models import RawItem
from .base import FetchContext, SourceError, is_new, lookup, make_item, render


def _extra(ctx: FetchContext) -> dict[str, Any]:
    return {"since": ctx.since, "today": datetime.now(timezone.utc)}


async def fetch_json(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    url = render(cfg["url"], {}, _extra(ctx)) if "{" in cfg["url"] else cfg["url"]
    method = (cfg.get("http_method") or "GET").upper()
    kw: dict[str, Any] = {"method": method}
    if method == "POST" and cfg.get("body") is not None:
        kw["json"] = cfg["body"]
    resp = await ctx.get(url, cfg, **kw)
    try:
        data = resp.json()
    except ValueError as exc:
        raise SourceError(f"invalid JSON: {exc}") from exc
    path = cfg.get("items") or ""
    records = lookup(data, path) if path else data
    if not isinstance(records, list):
        raise SourceError(f"expected a list at '{path or '<root>'}', got {type(records).__name__}")

    filt = cfg.get("filter") or {}
    fields = cfg.get("fields") or {}
    out: list[RawItem] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        if any(str(lookup(rec, k)) != str(v) for k, v in filt.items()):
            continue
        published = render(fields.get("published", ""), rec) or None
        item = make_item(
            cfg,
            key=render(fields.get("id", ""), rec) or render(fields.get("url", ""), rec),
            title=render(fields.get("title", "{title}"), rec),
            url=render(fields.get("url", "{url}"), rec),
            text=render(fields.get("summary", ""), rec),
            published=published,
        )
        if is_new(item.published_at, ctx.since):
            out.append(item)
    out.sort(key=lambda i: i.published_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    return out[: int(cfg.get("max_items") or 80)]


def _feed_urls(cfg: dict[str, Any]) -> list[str]:
    if cfg.get("queries"):
        return [cfg["url"].replace("{q}", quote_plus(q)) for q in cfg["queries"]]
    return list(cfg.get("urls") or [cfg["url"]])


async def fetch_rss(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    out: dict[str, RawItem] = {}
    errors: list[str] = []
    urls = _feed_urls(cfg)
    for url in urls:
        try:
            resp = await ctx.get(url, cfg)
        except Exception as exc:  # noqa: BLE001 - one failing keyword feed must not sink the source
            errors.append(str(exc))
            continue
        feed = await asyncio.to_thread(feedparser.parse, resp.content)
        if feed.bozo and not feed.entries:
            errors.append(f"unparseable feed at {url}")
            continue
        for e in feed.entries:
            published = e.get("published") or e.get("updated")
            parsed = e.get("published_parsed") or e.get("updated_parsed")
            if parsed:
                published = datetime(*parsed[:6], tzinfo=timezone.utc)
            summary = e.get("summary") or ""
            if e.get("content"):
                summary = e["content"][0].get("value") or summary
            title = e.get("title", "")
            # Google News appends " - Outlet" to titles; keep it, it is useful provenance.
            item = make_item(cfg, key=e.get("id") or e.get("link") or title, title=title, url=e.get("link", ""), text=summary, published=published)
            if is_new(item.published_at, ctx.since) and item.id not in out:
                out[item.id] = item
    if not out and errors and len(errors) == len(urls):
        raise SourceError("; ".join(dict.fromkeys(errors))[:400])
    items = sorted(out.values(), key=lambda i: i.published_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    return items[: int(cfg.get("max_items") or 80)]


GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc"


async def fetch_gdelt(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    """GDELT DOC 2.0 ArtList. Queries are spaced by `min_interval` (≈1 per 5 s)."""
    out: dict[str, RawItem] = {}
    errors: list[str] = []
    for q in cfg.get("queries") or []:
        params = {"query": q, "mode": "artlist", "format": "json", "maxrecords": "75", "sort": "datedesc", "timespan": cfg.get("timespan", "1d")}
        try:
            resp = await ctx.get(GDELT_URL, cfg, params=params)
            data = resp.json() if resp.content.strip() else {}
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))
            continue
        for a in data.get("articles") or []:
            item = make_item(
                cfg,
                key=a.get("url", ""),
                title=a.get("title", ""),
                url=a.get("url", ""),
                text=f"{a.get('domain', '')} · {a.get('sourcecountry', '')} · {a.get('language', '')}",
                published=a.get("seendate"),
            )
            if a.get("language", "").lower() == "arabic":
                item.lang = "ar"
            if is_new(item.published_at, ctx.since) and item.id not in out:
                out[item.id] = item
    if not out and errors:
        raise SourceError("; ".join(dict.fromkeys(errors))[:400])
    return list(out.values())[: int(cfg.get("max_items") or 80)]

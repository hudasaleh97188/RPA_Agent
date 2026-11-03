"""Crawl4AI adapter: listing pages, JS-rendered portals and article enrichment.

Crawl4AI is used where plain HTTP is not enough:

* Regulator and news listing pages (SFDA, MOCCAE, WAM, ADAFSA, DM, ADPHC, IPPC,
  EPPO, UAE outlets). Many are rendered client-side, so a real browser is needed.
  Crawl4AI renders the page, checks robots.txt, and returns every link with its
  anchor text. A `link_pattern` regex picks out the article links. If a source
  needs more precision, it can declare a `schema` for Crawl4AI's
  JsonCssExtractionStrategy (no LLM involved).
* Enrichment: for items that passed the keyword filter, Crawl4AI fetches the
  article and returns its main text as "fit markdown" (PruningContentFilter
  strips navigation, footers and ads). That text is what Claude classifies and
  summarises, so it gets far more context than a headline.
"""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urljoin, urlsplit

from ..models import RawItem
from .base import FetchContext, SourceError, is_new, make_item, parse_date

_DATE_META = ("article:published_time", "og:published_time", "article:modified_time", "og:updated_time", "date", "pubdate", "dc.date")


def _run_config(ctx: FetchContext, cfg: dict[str, Any] | None = None, *, content: bool = False, schema: dict | None = None):
    from crawl4ai import CacheMode, CrawlerRunConfig, DefaultMarkdownGenerator, JsonCssExtractionStrategy, PruningContentFilterLXML

    cfg = cfg or {}
    kw: dict[str, Any] = dict(
        cache_mode=CacheMode.BYPASS,
        check_robots_txt=ctx.settings.respect_robots,
        page_timeout=int(float(cfg.get("timeout") or 30) * 1000) + 15000,
        remove_overlay_elements=True,
        verbose=False,
    )
    if cfg.get("wait_for"):
        kw["wait_for"] = cfg["wait_for"]
    if content:
        kw["markdown_generator"] = DefaultMarkdownGenerator(content_filter=PruningContentFilterLXML(threshold=0.45, threshold_type="dynamic"))
        kw["excluded_tags"] = ["nav", "footer", "header", "aside", "form"]
        kw["word_count_threshold"] = 8
    if schema:
        kw["extraction_strategy"] = JsonCssExtractionStrategy(schema)
    return CrawlerRunConfig(**kw)


def _published_from_meta(meta: dict[str, Any] | None) -> Any:
    if not meta:
        return None
    for k in _DATE_META:
        if meta.get(k):
            return meta[k]
    return None


def crawl_error(message: str | None) -> str:
    """Reduce Crawl4AI's multi-line error report to the part a person needs."""
    msg = message or "crawl failed"
    for pat in (r"net::ERR_[A-Z_]+", r"Timeout \d+ms exceeded", r"[Bb]locked by robots\.txt[^\n]*", r"HTTP \d{3}[^\n]*"):
        m = re.search(pat, msg)
        if m:
            return m.group(0)
    lines = [l.strip() for l in msg.splitlines() if l.strip() and not l.strip().startswith(("Unexpected error", "Code context", "Call log", "→")) and not re.match(r"^\d+\s", l.strip())]
    return (lines[0] if lines else msg.splitlines()[0])[:160]


def _clean_title(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text or "")  # markdown images
    text = re.sub(r"\s+", " ", text).strip(" -|·•")
    return text


async def fetch_listing(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    crawler = await ctx.crawler()
    urls = list(cfg.get("urls") or [cfg["url"]])
    pattern = re.compile(cfg["link_pattern"]) if cfg.get("link_pattern") else None
    min_chars = int(cfg.get("min_title_chars") or 20)
    schema = cfg.get("schema")
    found: dict[str, RawItem] = {}
    errors: list[str] = []

    for page_url in urls:
        await ctx.throttle(cfg["id"], float(cfg.get("min_interval") or 0))
        result = await crawler.arun(page_url, config=_run_config(ctx, cfg, schema=schema))
        if not result.success:
            errors.append(f"{urlsplit(page_url).netloc}: {crawl_error(result.error_message)}")
            continue

        if schema and result.extracted_content:
            try:
                rows = json.loads(result.extracted_content)
            except ValueError:
                rows = []
            for row in rows:
                href = urljoin(page_url, row.get("url") or "")
                title = _clean_title(row.get("title") or "")
                if not href or len(title) < min_chars:
                    continue
                item = make_item(cfg, key=href, title=title, url=href, text=row.get("summary") or "", published=row.get("date"))
                found.setdefault(item.id, item)
            continue

        links = (result.links or {}).get("internal", []) + (result.links or {}).get("external", [])
        for link in links:
            href = urljoin(page_url, link.get("href") or "")
            if not href.startswith("http") or (pattern and not pattern.search(href)):
                continue
            title = _clean_title(link.get("text") or link.get("title") or "")
            if len(title) < min_chars:
                continue
            item = make_item(cfg, key=href.split("#")[0], title=title, url=href)
            found.setdefault(item.id, item)

    if not found and errors:
        raise SourceError("; ".join(errors)[:400])
    items = [i for i in found.values() if is_new(i.published_at, ctx.since)]
    return items[: int(cfg.get("max_items") or 80)]


async def enrich(items: list[RawItem], ctx: FetchContext, limit: int) -> int:
    """Fetch article bodies for items whose text is thin. Returns the number enriched."""
    from crawl4ai import RateLimiter, SemaphoreDispatcher

    targets = [i for i in items if i.url.startswith("http") and len(i.text) < 400][:limit]
    if not targets:
        return 0
    crawler = await ctx.crawler()
    dispatcher = SemaphoreDispatcher(
        semaphore_count=ctx.settings.crawl_concurrency,
        rate_limiter=RateLimiter(base_delay=(0.5, 1.5), max_delay=20.0, max_retries=1),
    )
    results = await crawler.arun_many([t.url for t in targets], config=_run_config(ctx, content=True), dispatcher=dispatcher)
    by_url = {}
    for r in results:
        by_url[r.url] = r
        if getattr(r, "redirected_url", None):
            by_url[r.redirected_url] = r
    n = 0
    for item in targets:
        r = by_url.get(item.url)
        if r is None or not r.success:
            continue
        md = r.markdown
        body = (getattr(md, "fit_markdown", None) or getattr(md, "raw_markdown", None) or str(md or "")).strip()
        if body:
            item.text = body[:8000]
            n += 1
        if item.published_at is None:
            item.published_at = parse_date(_published_from_meta(r.metadata))
    return n

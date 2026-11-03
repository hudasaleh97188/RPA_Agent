"""Shared adapter plumbing: HTTP client, robots.txt, rate limits, templates, dates."""

from __future__ import annotations

import asyncio
import html
import re
import time
import urllib.robotparser
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import urlsplit

import httpx

from ..config import Settings
from ..models import RawItem, item_id

LogFn = Callable[[str], Awaitable[None] | None]


class SourceError(RuntimeError):
    """A source could not be fetched (network, parse, robots.txt)."""


@dataclass
class Shared:
    """State shared by every source in one run: the browser, robots.txt cache, throttles."""

    crawler: Any = None
    crawler_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    robots: dict[str, Optional[urllib.robotparser.RobotFileParser]] = field(default_factory=dict)
    last_request: dict[str, float] = field(default_factory=dict)


@dataclass
class FetchContext:
    settings: Settings
    since: datetime
    http: httpx.AsyncClient
    log: LogFn = lambda msg: None
    shared: Shared = field(default_factory=Shared)

    async def emit(self, msg: str) -> None:
        res = self.log(msg)
        if asyncio.iscoroutine(res):
            await res

    async def crawler(self):
        """One shared Crawl4AI browser for the whole run, started on first use."""
        sh = self.shared
        async with sh.crawler_lock:
            if sh.crawler is None:
                from crawl4ai import AsyncWebCrawler, BrowserConfig

                extra = ["--no-sandbox"] if self.settings.browser_no_sandbox else []
                cfg = BrowserConfig(
                    headless=self.settings.headless,
                    verbose=False,
                    user_agent=self.settings.user_agent,
                    extra_args=extra,
                    text_mode=False,
                )
                crawler = AsyncWebCrawler(config=cfg)
                await crawler.start()
                sh.crawler = crawler
            return sh.crawler

    async def close(self) -> None:
        if self.shared.crawler is not None:
            try:
                await self.shared.crawler.close()
            finally:
                self.shared.crawler = None

    async def throttle(self, key: str, min_interval: float) -> None:
        if min_interval <= 0:
            return
        last = self.shared.last_request.get(key)
        if last is not None:
            wait = min_interval - (time.monotonic() - last)
            if wait > 0:
                await asyncio.sleep(wait)
        self.shared.last_request[key] = time.monotonic()

    async def allowed(self, url: str) -> bool:
        """FR-04: respect robots.txt for plain HTTP fetches (Crawl4AI checks its own)."""
        if not self.settings.respect_robots:
            return True
        parts = urlsplit(url)
        host = f"{parts.scheme}://{parts.netloc}"
        if host not in self.shared.robots:
            rp: Optional[urllib.robotparser.RobotFileParser] = urllib.robotparser.RobotFileParser()
            try:
                r = await self.http.get(f"{host}/robots.txt", timeout=10)
                if r.status_code >= 400:
                    rp = None  # no robots.txt: everything allowed
                else:
                    rp.parse(r.text.splitlines())
            except httpx.HTTPError:
                rp = None
            self.shared.robots[host] = rp
        rp = self.shared.robots[host]
        return True if rp is None else rp.can_fetch(self.settings.user_agent, url)

    async def get(self, url: str, cfg: dict[str, Any], **kw: Any) -> httpx.Response:
        if not await self.allowed(url):
            raise SourceError(f"robots.txt disallows {url}")
        await self.throttle(cfg["id"], float(cfg.get("min_interval") or 0))
        method = kw.pop("method", "GET")
        resp = await self.http.request(method, url, timeout=float(cfg.get("timeout") or 30), **kw)
        if resp.status_code >= 400:
            raise SourceError(f"HTTP {resp.status_code} from {urlsplit(url).netloc}")
        return resp


def make_http_client(settings: Settings) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        headers={"User-Agent": settings.user_agent, "Accept": "application/json, application/xml, text/html;q=0.9, */*;q=0.8"},
        follow_redirects=True,
        timeout=30,
    )


# ── templates ──────────────────────────────────────────────────────────────
_TPL = re.compile(r"\{([^{}:]+)(?::([^{}]+))?\}")


def lookup(record: Any, path: str) -> Any:
    cur = record
    for part in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit():
            idx = int(part)
            cur = cur[idx] if idx < len(cur) else None
        else:
            return None
        if cur is None:
            return None
    return cur


def render(template: str, record: Any, extra: dict[str, Any] | None = None) -> str:
    extra = extra or {}

    def sub(m: re.Match[str]) -> str:
        key, fmt = m.group(1), m.group(2)
        val = extra[key] if key in extra else lookup(record, key)
        if val is None:
            return ""
        if fmt and isinstance(val, datetime):
            return val.strftime(fmt)
        if isinstance(val, list):
            return ", ".join(str(v) for v in val if v is not None)
        return str(val)

    out = _TPL.sub(sub, template)
    # Clean dangling separators left by empty fields ("X — ; hazard ").
    out = re.sub(r"\s*[—;:,]\s*(?=[—;:,]|$)", "", out).strip(" —;,:")
    return out


# ── text and dates ─────────────────────────────────────────────────────────
_TAGS = re.compile(r"<[^>]+>")


def strip_html(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAGS.sub(" ", s or ""))).strip()


_FORMATS = ["%Y%m%dT%H%M%SZ", "%Y%m%d", "%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%d %B %Y", "%B %d, %Y", "%d %b %Y", "%b %d, %Y", "%Y-%m-%d %H:%M:%S"]


def parse_date(value: Any) -> Optional[datetime]:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, (int, float)):
        ts = value / 1000 if value > 1e11 else value
        dt = datetime.fromtimestamp(ts, tz=timezone.utc)
    else:
        s = str(value).strip()
        dt = None
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            pass
        if dt is None:
            try:
                dt = parsedate_to_datetime(s)
            except (TypeError, ValueError, IndexError):
                dt = None
        if dt is None:
            for candidate in dict.fromkeys([s, s[:19], s[:10], s[:8]]):
                for fmt in _FORMATS:
                    try:
                        dt = datetime.strptime(candidate, fmt)
                        break
                    except ValueError:
                        continue
                if dt is not None:
                    break
        if dt is None:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def is_new(published: Optional[datetime], since: datetime) -> bool:
    """FR-03 watermark: undated items are kept here and de-duplicated by id later."""
    return published is None or published > since - timedelta(minutes=5)


def guess_lang(cfg: dict[str, Any], text: str) -> str:
    from ..taxonomy import is_arabic

    if is_arabic(text):
        return "ar"
    langs = cfg.get("lang") or ["en"]
    return "en" if "en" in langs or langs == ["multi"] else langs[0]


def make_item(cfg: dict[str, Any], *, key: str, title: str, url: str, text: str = "", published: Any = None) -> RawItem:
    title = strip_html(title)[:400]
    text = strip_html(text) if "<" in (text or "") else (text or "").strip()
    return RawItem(
        id=item_id(cfg["id"], key or url or title),
        source_id=cfg["id"],
        source_name=cfg["name"],
        title=title or url,
        url=url,
        text=text,
        lang=guess_lang(cfg, f"{title} {text[:300]}"),
        published_at=parse_date(published),
        reporting_country=cfg.get("country"),
        prefiltered=bool(cfg.get("prefiltered")),
    )

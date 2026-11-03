"""IMAP adapter for the WOAH WAHIS alert mailing list (no public API)."""

from __future__ import annotations

import asyncio
import email
import imaplib
from email.header import decode_header, make_header
from email.message import Message
from typing import Any

from ..models import RawItem
from .base import FetchContext, SourceError, make_item, strip_html


def _decode(value: str | None) -> str:
    return str(make_header(decode_header(value))) if value else ""


def _body(msg: Message) -> str:
    plain, html = "", ""
    for part in msg.walk() if msg.is_multipart() else [msg]:
        ctype = part.get_content_type()
        if part.get_content_disposition() == "attachment":
            continue
        payload = part.get_payload(decode=True)
        if not payload:
            continue
        text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
        if ctype == "text/plain" and not plain:
            plain = text
        elif ctype == "text/html" and not html:
            html = text
    return plain or strip_html(html)


def _fetch_sync(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    s = ctx.settings
    if not (s.imap_host and s.imap_user and s.imap_password):
        raise SourceError("inbox not configured (set IMAP_HOST, IMAP_USER, IMAP_PASSWORD)")
    since = ctx.since.strftime("%d-%b-%Y")
    out: list[RawItem] = []
    with imaplib.IMAP4_SSL(s.imap_host) as m:
        m.login(s.imap_user, s.imap_password)
        m.select(cfg.get("folder", "INBOX"), readonly=True)
        criteria = ["SINCE", since]
        if cfg.get("from_filter"):
            criteria += ["FROM", cfg["from_filter"]]
        status, data = m.search(None, *criteria)
        if status != "OK":
            raise SourceError(f"IMAP search failed: {status}")
        for num in data[0].split()[-int(cfg.get("max_items") or 80):]:
            status, msg_data = m.fetch(num, "(RFC822)")
            if status != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                continue
            msg = email.message_from_bytes(msg_data[0][1])
            subject = _decode(msg.get("Subject"))
            body = _body(msg)
            link = next((w for w in body.split() if w.startswith("https://wahis.woah.org")), "https://wahis.woah.org/#/event-management")
            out.append(make_item(cfg, key=msg.get("Message-ID") or subject, title=subject, url=link, text=body[:8000], published=msg.get("Date")))
    return out


async def fetch_inbox(cfg: dict[str, Any], ctx: FetchContext) -> list[RawItem]:
    return await asyncio.to_thread(_fetch_sync, cfg, ctx)

"""Teams digest as an Adaptive Card, posted to an incoming webhook (FR-12–FR-14).

Works with both the legacy Office 365 connector webhooks and Teams "Workflows"
(Power Automate) webhooks, which both accept a message with an Adaptive Card
attachment.
"""

from __future__ import annotations

from typing import Any

import httpx

from ..digest import NO_RISKS_AR, NO_RISKS_EN
from ..taxonomy import country_ar, hazard_ar, product_ar

_DOMAIN_AR = {"Food": "الغذاء", "Animal": "الثروة الحيوانية", "Plant": "النبات"}


def _facts(e: dict[str, Any]) -> list[dict[str, str]]:
    facts = [{"title": "Domain / المجال", "value": f"{e['domain']} · {_DOMAIN_AR.get(e['domain'], '')}"}]
    subject = e.get("product") or e.get("species")
    if subject:
        facts.append({"title": "Product / المنتج", "value": f"{subject} · {product_ar(subject)}"})
    if e.get("origin_country"):
        facts.append({"title": "Origin / المنشأ", "value": f"{e['origin_country']} · {country_ar(e['origin_country'])}"})
    facts.append({"title": "Why / السبب", "value": e.get("relevance_reason", "")})
    return facts


def _high_card(e: dict[str, Any]) -> dict[str, Any]:
    badge = "🔁 Follow-up · " if e.get("analyst_status") == "Follow-up" else ("🆕 " if e.get("is_new_in_run") else "↻ Updated · ")
    links = " · ".join(f"[{l['source']}]({l['url']})" for l in e.get("links", [])[:4])
    return {
        "type": "Container",
        "style": "attention",
        "spacing": "Medium",
        "separator": True,
        "items": [
            {"type": "TextBlock", "text": f"{badge}{e['hazard']}", "weight": "Bolder", "size": "Medium", "wrap": True},
            {"type": "TextBlock", "text": hazard_ar(e["hazard"]), "wrap": True, "isSubtle": True, "horizontalAlignment": "Right"},
            {"type": "FactSet", "facts": _facts(e)},
            {"type": "Container", "rtl": True, "items": [{"type": "TextBlock", "text": e.get("summary_ar", ""), "wrap": True}]},
            {"type": "TextBlock", "text": e.get("summary_en", ""), "wrap": True},
            {"type": "TextBlock", "text": f"{e['event_id']} · {links}", "wrap": True, "size": "Small", "isSubtle": True},
        ],
    }


def build_card(digest: dict[str, Any], dashboard_url: str = "") -> dict[str, Any]:
    c = digest["counts"]
    body: list[dict[str, Any]] = [
        {
            "type": "ColumnSet",
            "columns": [
                {"type": "Column", "width": "stretch", "items": [
                    {"type": "TextBlock", "text": "Food & Animal Risk Watch", "weight": "Bolder", "size": "Large"},
                    {"type": "TextBlock", "text": f"Daily digest · {digest['date']} (GST)", "isSubtle": True, "spacing": "None"},
                ]},
                {"type": "Column", "width": "auto", "items": [
                    {"type": "TextBlock", "text": "رصد المخاطر الغذائية والحيوانية", "weight": "Bolder", "horizontalAlignment": "Right"},
                ]},
            ],
        },
        {"type": "TextBlock", "text": f"🔴 High {c['High']}   🟠 Medium {c['Medium']}   ⚪ Low {c['Low']} (log only)", "spacing": "Small", "wrap": True},
    ]
    if digest["empty"]:
        body.append({"type": "TextBlock", "text": f"✅ {NO_RISKS_EN}", "wrap": True, "weight": "Bolder", "spacing": "Large"})
        body.append({"type": "Container", "rtl": True, "items": [{"type": "TextBlock", "text": NO_RISKS_AR, "wrap": True}]})
    if digest["high"]:
        body.append({"type": "TextBlock", "text": "High relevance · أولوية عالية", "weight": "Bolder", "size": "Medium", "spacing": "Large", "color": "Attention"})
        body += [_high_card(e) for e in digest["high"]]
    if digest["medium"]:
        body.append({"type": "TextBlock", "text": "Medium relevance · أولوية متوسطة", "weight": "Bolder", "size": "Medium", "spacing": "Large", "color": "Warning"})
        for e in digest["medium"]:
            subject = e.get("product") or e.get("species") or ""
            origin = e.get("origin_country") or ""
            link = e["links"][0]["url"] if e.get("links") else ""
            label = " · ".join(x for x in (e["hazard"], subject, origin) if x)
            text = f"• [{label}]({link})" if link else f"• {label}"
            body.append({"type": "TextBlock", "text": f"{text} — {e['event_id']}", "wrap": True, "spacing": "Small"})
    body.append({"type": "TextBlock", "text": digest["health"], "size": "Small", "isSubtle": True, "wrap": True, "separator": True, "spacing": "Large"})
    card: dict[str, Any] = {
        "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
        "type": "AdaptiveCard",
        "version": "1.5",
        "msteams": {"width": "Full"},
        "body": body,
    }
    if dashboard_url:
        card["actions"] = [{"type": "Action.OpenUrl", "title": "Open full log · السجل الكامل", "url": dashboard_url}]
    return card


def message(digest: dict[str, Any], dashboard_url: str = "") -> dict[str, Any]:
    return {
        "type": "message",
        "attachments": [{"contentType": "application/vnd.microsoft.card.adaptive", "contentUrl": None, "content": build_card(digest, dashboard_url)}],
    }


async def post(webhook_url: str, digest: dict[str, Any], dashboard_url: str = "") -> None:
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.post(webhook_url, json=message(digest, dashboard_url))
        if r.status_code >= 300:
            raise RuntimeError(f"Teams webhook returned HTTP {r.status_code}: {r.text[:200]}")

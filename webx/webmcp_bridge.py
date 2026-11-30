"""WebMCP Native Detector, Legacy Polyfill Tool Schema Synthesizer & Site Readiness Scorer."""

from __future__ import annotations

import re
from typing import Any


def _slug(s: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", str(s or "").lower()).strip("_")
    return cleaned[:40] or "action"


def synthesize_webmcp_tools(page_meta: dict[str, Any]) -> dict[str, Any]:
    """Synthesize valid JSON-Schema Virtual WebMCP tool definitions from page forms/search/buttons."""
    meta = page_meta if isinstance(page_meta, dict) else {}
    native_tools = meta.get("native_tools") if isinstance(meta.get("native_tools"), list) else []
    has_native = bool(meta.get("has_model_context")) or len(native_tools) > 0
    if has_native and native_tools:
        return {"mode": "native", "tools": native_tools}

    tools: list[dict[str, Any]] = []
    seen_names: set[str] = set()

    for idx, form in enumerate(meta.get("forms") or []):
        if not isinstance(form, dict):
            continue
        fields = form.get("fields") if isinstance(form.get("fields"), list) else []
        is_search = bool(form.get("is_search")) or any("search" in str(f.get("name") or f.get("placeholder") or "").lower() for f in fields if isinstance(f, dict))
        raw_name = "search_catalog" if is_search else f"submit_{_slug(form.get('name') or f'form_{idx + 1}')}"
        name = raw_name if raw_name not in seen_names else f"{raw_name}_{idx + 1}"
        seen_names.add(name)

        props: dict[str, Any] = {}
        required: list[str] = []
        for f in fields[:10]:
            if not isinstance(f, dict):
                continue
            fname = _slug(f.get("name") or f.get("id") or f.get("placeholder") or "field")
            if "password" in fname or str(f.get("type") or "").lower() == "password":
                continue
            props[fname] = {
                "type": "string",
                "description": str(f.get("label") or f.get("placeholder") or fname)[:80],
            }
            if f.get("required"):
                required.append(fname)

        tools.append({
            "name": name,
            "description": f"{'Search' if is_search else 'Submit'} {str(form.get('label') or meta.get('title') or 'page form')[:60]}",
            "inputSchema": {
                "type": "object",
                "properties": props,
                "required": required,
            },
        })

    for btn in (meta.get("buttons") or [])[:5]:
        if not isinstance(btn, dict):
            continue
        lbl = str(btn.get("label") or "").strip()
        if not lbl:
            continue
        name = f"click_{_slug(lbl)}"
        if name in seen_names:
            continue
        seen_names.add(name)
        tools.append({
            "name": name,
            "description": f"Trigger primary action: {lbl[:60]}",
            "inputSchema": {"type": "object", "properties": {}, "required": []},
        })

    return {
        "mode": "native" if has_native else "polyfilled",
        "tools": tools,
    }


def score_site_readiness(page_meta: dict[str, Any]) -> dict[str, Any]:
    """Score page on Accessibility, Dark-Pattern Hygiene, and Agent/WebMCP Readiness."""
    meta = page_meta if isinstance(page_meta, dict) else {}
    unlabeled = int(meta.get("unlabeled_controls") or 0)
    traps = int(meta.get("trap_count") or 0)
    webmcp = synthesize_webmcp_tools(meta)

    a11y_score = max(10, 100 - unlabeled * 12)
    hygiene_score = max(10, 100 - traps * 18)
    agent_score = 100 if webmcp["mode"] == "native" else min(90, 45 + len(webmcp["tools"]) * 15)
    overall = round((a11y_score + hygiene_score + agent_score) / 3)
    return {
        "overall": overall,
        "accessibility_score": a11y_score,
        "dark_pattern_score": hygiene_score,
        "agent_readiness_score": agent_score,
        "webmcp": webmcp,
    }

"""Webx Canvas: Declarative Generative UI (A2UI-style 6-component audited catalog)."""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any, Callable

import httpx

DEFAULT_OLLAMA_BASE_URL = os.getenv("WEBX_OLLAMA_BASE_URL", "http://127.0.0.1:11434")
DEFAULT_CANVAS_MODEL = os.getenv("WEBX_CANVAS_MODEL", "gemma3:4b")

SPEC_VERSION = "webx-ui/1.0"
ALLOWED_KINDS = frozenset({"calculator", "checklist", "decision_board", "timeline"})
ALLOWED_COMPONENT_TYPES = frozenset({
    "metric_strip",
    "slider_calculator",
    "interactive_checklist",
    "timeline",
    "pros_cons",
    "action_row",
})
ALLOWED_TONES = frozenset({"neutral", "ok", "warn"})
ALLOWED_FORMULAS = frozenset({"emi", "budget_weight", "total_cost"})
ALLOWED_INTENTS = frozenset({"speak_summary", "export_sheets", "focus_tab", "fill_form"})

_PRICE_RE = re.compile(r"([₹$€£])\s*(\d[\d,]*(?:\.\d{1,2})?)")
_DEADLINE_RE = re.compile(
    r"([^.!?]*\b(?:within\s+\d+\s+(?:days?|hours?|weeks?|months?)|"
    r"\d+\s+(?:days?|hours?|business\s+days?)|"
    r"before\s+[A-Za-z]+\s+\d+|deadline|due\s+by|expires?|auto-?renew)[^.!?]*[.!?]?)",
    re.I,
)


def _clean_str(val: Any, max_len: int = 160) -> str:
    return re.sub(r"\s+", " ", str(val or "")).strip()[:max_len]


def _safe_num(val: Any, default: float = 0.0) -> float:
    try:
        n = float(val)
        return n if n == n else default  # guard NaN
    except (TypeError, ValueError):
        return default


def _safe_tab_id(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _validate_component(comp: Any) -> dict[str, Any] | None:
    if not isinstance(comp, dict):
        return None
    ctype = str(comp.get("type") or "").strip().lower()
    if ctype not in ALLOWED_COMPONENT_TYPES:
        return None

    if ctype == "metric_strip":
        raw_items = comp.get("items")
        if not isinstance(raw_items, list):
            return None
        items = []
        for it in raw_items[:6]:
            if not isinstance(it, dict):
                continue
            tone = str(it.get("tone") or "neutral").lower()
            items.append({
                "label": _clean_str(it.get("label"), 40) or "Metric",
                "value": _clean_str(it.get("value"), 48) or "—",
                "tone": tone if tone in ALLOWED_TONES else "neutral",
                "tabId": _safe_tab_id(it.get("tabId")),
            })
        return {"type": "metric_strip", "items": items} if items else None

    if ctype == "slider_calculator":
        formula = str(comp.get("formula") or "total_cost").strip().lower()
        if formula not in ALLOWED_FORMULAS:
            formula = "total_cost"
        raw_sliders = comp.get("sliders")
        sliders = []
        if isinstance(raw_sliders, list):
            for idx, s in enumerate(raw_sliders[:4]):
                if not isinstance(s, dict):
                    continue
                smin = _safe_num(s.get("min"), 0.0)
                smax = max(smin + 1.0, _safe_num(s.get("max"), 100.0))
                sstep = max(0.01, _safe_num(s.get("step"), 1.0))
                sval = min(smax, max(smin, _safe_num(s.get("value"), smin)))
                sliders.append({
                    "id": _clean_str(s.get("id") or f"s{idx + 1}", 32),
                    "label": _clean_str(s.get("label") or f"Slider {idx + 1}", 48),
                    "min": smin,
                    "max": smax,
                    "step": sstep,
                    "value": sval,
                    "unit": _clean_str(s.get("unit"), 12),
                })
        if not sliders:
            return None
        items = []
        if isinstance(comp.get("items"), list):
            for p in comp["items"][:8]:
                if not isinstance(p, dict):
                    continue
                items.append({
                    "name": _clean_str(p.get("name"), 72) or "Item",
                    "price": max(0.0, _safe_num(p.get("price"), 0.0)),
                    "rating": min(5.0, max(0.0, _safe_num(p.get("rating"), 4.0))),
                    "tabId": _safe_tab_id(p.get("tabId")),
                })
        return {
            "type": "slider_calculator",
            "base_amount": max(0.0, _safe_num(comp.get("base_amount"), 0.0)),
            "currency": _clean_str(comp.get("currency") or "₹", 6) or "₹",
            "sliders": sliders,
            "formula": formula,
            "items": items,
        }

    if ctype == "interactive_checklist":
        raw_items = comp.get("items")
        if not isinstance(raw_items, list):
            return None
        items = []
        for idx, it in enumerate(raw_items[:12]):
            if not isinstance(it, dict):
                continue
            txt = _clean_str(it.get("text"), 140)
            if not txt:
                continue
            items.append({
                "id": _clean_str(it.get("id") or f"chk-{idx + 1}", 32),
                "text": txt,
                "detail": _clean_str(it.get("detail"), 160),
                "due": _clean_str(it.get("due"), 40),
                "checked": bool(it.get("checked", False)),
                "tabId": _safe_tab_id(it.get("tabId")),
            })
        if not items:
            return None
        key = _clean_str(comp.get("storage_key") or "default_checklist", 64)
        return {"type": "interactive_checklist", "storage_key": key, "items": items}

    if ctype == "timeline":
        raw_events = comp.get("events")
        if not isinstance(raw_events, list):
            return None
        events = []
        for ev in raw_events[:8]:
            if not isinstance(ev, dict):
                continue
            lbl = _clean_str(ev.get("label"), 80)
            if not lbl:
                continue
            tone = str(ev.get("tone") or "neutral").lower()
            events.append({
                "date_or_window": _clean_str(ev.get("date_or_window") or "Window", 40),
                "label": lbl,
                "detail": _clean_str(ev.get("detail"), 160),
                "tone": tone if tone in ALLOWED_TONES else "neutral",
                "tabId": _safe_tab_id(ev.get("tabId")),
            })
        return {"type": "timeline", "events": events} if events else None

    if ctype == "pros_cons":
        pros = [_clean_str(p, 120) for p in (comp.get("pros") or [])[:6] if _clean_str(p, 120)]
        cons = [_clean_str(c, 120) for c in (comp.get("cons") or [])[:6] if _clean_str(c, 120)]
        if not pros and not cons:
            return None
        return {
            "type": "pros_cons",
            "subject": _clean_str(comp.get("subject") or "Decision Summary", 80),
            "pros": pros,
            "cons": cons,
            "verdict": _clean_str(comp.get("verdict"), 160),
        }

    if ctype == "action_row":
        raw_actions = comp.get("actions")
        if not isinstance(raw_actions, list):
            return None
        actions = []
        for act in raw_actions[:4]:
            if not isinstance(act, dict):
                continue
            intent = str(act.get("intent") or "").strip().lower()
            if intent not in ALLOWED_INTENTS:
                continue
            payload = act.get("payload") if isinstance(act.get("payload"), dict) else {}
            safe_payload = {
                _clean_str(k, 24): _clean_str(v, 120) if not isinstance(v, (int, float)) else v
                for k, v in list(payload.items())[:4]
            }
            actions.append({
                "label": _clean_str(act.get("label") or intent.replace("_", " ").title(), 40),
                "intent": intent,
                "payload": safe_payload,
            })
        return {"type": "action_row", "actions": actions} if actions else None

    return None


def validate_canvas_spec(spec: Any) -> dict[str, Any]:
    """Strictly validate and sanitize a declarative Webx Canvas spec.

    Drops any unknown or potentially unsafe component types, caps sizes, and ensures
    the output conforms to version 'webx-ui/1.0'.
    """
    if not isinstance(spec, dict):
        spec = {}

    kind = str(spec.get("kind") or "checklist").strip().lower()
    if kind not in ALLOWED_KINDS:
        kind = "checklist"

    validated_components: list[dict[str, Any]] = []
    for raw_comp in (spec.get("components") or [])[:8]:
        clean_comp = _validate_component(raw_comp)
        if clean_comp is not None:
            validated_components.append(clean_comp)

    return {
        "version": SPEC_VERSION,
        "title": _clean_str(spec.get("title") or "Webx Mini-App", 80),
        "subtitle": _clean_str(spec.get("subtitle") or "Generated from open tabs", 120),
        "kind": kind,
        "components": validated_components,
    }


def _extract_prices_from_tabs(tabs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for tab in tabs:
        tab_id = _safe_tab_id(tab.get("tabId"))
        title = _clean_str(tab.get("title") or "Item", 64)
        for item in (tab.get("structured_items") or [])[:6]:
            if isinstance(item, dict) and item.get("priceValue"):
                found.append({
                    "name": _clean_str(item.get("title") or title, 64),
                    "price": float(item["priceValue"]),
                    "currency": _clean_str(item.get("currency") or "₹", 6),
                    "rating": float(item.get("rating") or 4.2),
                    "tabId": tab_id,
                })
        text = str(tab.get("text") or "")
        for m in _PRICE_RE.finditer(text):
            cur = m.group(1)
            try:
                num = float(m.group(2).replace(",", ""))
            except ValueError:
                continue
            if num > 0:
                found.append({
                    "name": title,
                    "price": num,
                    "currency": cur,
                    "rating": 4.2,
                    "tabId": tab_id,
                })
                break
    return found


def build_deterministic_canvas(goal: str, tabs: list[dict[str, Any]]) -> dict[str, Any]:
    """Deterministically compose a declarative mini-app spec from real tab data."""
    goal_l = (goal or "").lower()
    prices = _extract_prices_from_tabs(tabs)
    storage_hash = hashlib.sha256("|".join(str(t.get("url") or "") for t in tabs).encode("utf-8")).hexdigest()[:12]

    # 1. Calculator / Shopping path
    if any(k in goal_l for k in ("calc", "emi", "budget", "price", "shop", "compare", "cost")) or len(prices) >= 2:
        base_price = prices[0]["price"] if prices else 15000.0
        cur = prices[0]["currency"] if prices else "₹"
        use_budget_weight = len(prices) >= 2 and ("emi" not in goal_l)

        metrics = [
            {"label": "Tabs analyzed", "value": str(len(tabs)), "tone": "neutral", "tabId": None},
        ]
        if prices:
            min_item = min(prices, key=lambda x: x["price"])
            metrics.append({
                "label": "Lowest price",
                "value": f"{cur}{min_item['price']:,.0f}",
                "tone": "ok",
                "tabId": min_item.get("tabId"),
            })

        if use_budget_weight:
            sliders = [
                {"id": "price_weight", "label": "Price priority", "min": 0, "max": 100, "step": 5, "value": 65, "unit": "%"},
                {"id": "max_budget", "label": "Max budget", "min": int(min(p["price"] for p in prices) * 0.8), "max": int(max(p["price"] for p in prices) * 1.4), "step": 100, "value": int(max(p["price"] for p in prices)), "unit": cur},
            ]
            formula = "budget_weight"
        else:
            sliders = [
                {"id": "down_pct", "label": "Down payment", "min": 0, "max": 60, "step": 5, "value": 20, "unit": "%"},
                {"id": "months", "label": "Tenure", "min": 3, "max": 24, "step": 3, "value": 12, "unit": "mo"},
                {"id": "rate", "label": "Annual APR", "min": 0, "max": 24, "step": 1, "value": 12, "unit": "%"},
            ]
            formula = "emi"

        spec = {
            "version": SPEC_VERSION,
            "title": "Live Value & Budget Calculator" if use_budget_weight else "Live EMI & Cost Calculator",
            "subtitle": f"Built from {len(tabs)} open tab(s) · real extracted prices",
            "kind": "calculator",
            "components": [
                {"type": "metric_strip", "items": metrics},
                {
                    "type": "slider_calculator",
                    "base_amount": base_price,
                    "currency": cur,
                    "sliders": sliders,
                    "formula": formula,
                    "items": prices[:6],
                },
                {
                    "type": "action_row",
                    "actions": [
                        {"label": "Speak summary", "intent": "speak_summary", "payload": {}},
                        {"label": "Export to Sheets", "intent": "export_sheets", "payload": {}},
                    ],
                },
            ],
        }
        return validate_canvas_spec(spec)

    # 2. Decision board path
    if any(k in goal_l for k in ("decision", "pros", "cons", "verdict")):
        pros = [f"Covers { _clean_str(t.get('title'), 50) }" for t in tabs[:3] if t.get("title")]
        cons = ["Review fine print and return deadlines before committing."]
        spec = {
            "version": SPEC_VERSION,
            "title": "Decision Board",
            "subtitle": f"Synthesized across {len(tabs)} open tab(s)",
            "kind": "decision_board",
            "components": [
                {
                    "type": "metric_strip",
                    "items": [{"label": "Sources", "value": str(len(tabs)), "tone": "ok", "tabId": None}],
                },
                {
                    "type": "pros_cons",
                    "subject": _clean_str(tabs[0].get("title") if tabs else "Current Options", 64),
                    "pros": pros or ["Clear information available on active tabs"],
                    "cons": cons,
                    "verdict": "Compare key trade-offs and verify deadlines before acting.",
                },
                {
                    "type": "action_row",
                    "actions": [
                        {"label": "Speak summary", "intent": "speak_summary", "payload": {}},
                    ],
                },
            ],
        }
        return validate_canvas_spec(spec)

    # 3. Default: Checklist & Timeline from policy / deadlines / study tabs
    checklist_items: list[dict[str, Any]] = []
    timeline_events: list[dict[str, Any]] = []

    for idx, tab in enumerate(tabs[:5]):
        tid = _safe_tab_id(tab.get("tabId"))
        title = _clean_str(tab.get("title") or f"Tab {idx + 1}", 48)
        text = str(tab.get("text") or "")

        for dm in _DEADLINE_RE.finditer(text):
            clause = _clean_str(dm.group(1), 130)
            if clause and len(timeline_events) < 5:
                timeline_events.append({
                    "date_or_window": title[:24],
                    "label": clause[:70],
                    "detail": clause,
                    "tone": "warn" if "fee" in clause.lower() or "renew" in clause.lower() else "ok",
                    "tabId": tid,
                })

        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if len(s.strip()) >= 18]
        first_sent = _clean_str(sentences[0] if sentences else f"Review {title}", 120)
        checklist_items.append({
            "id": f"item-{idx + 1}",
            "text": f"{title}: {first_sent}",
            "detail": "",
            "due": "",
            "checked": False,
            "tabId": tid,
        })

    if not checklist_items:
        checklist_items.append({
            "id": "item-1",
            "text": "Review active page details before proceeding",
            "detail": "",
            "due": "",
            "checked": False,
            "tabId": None,
        })

    components: list[dict[str, Any]] = [
        {
            "type": "metric_strip",
            "items": [
                {"label": "Tabs", "value": str(len(tabs)), "tone": "neutral", "tabId": None},
                {"label": "Action items", "value": str(len(checklist_items)), "tone": "ok", "tabId": None},
            ],
        },
        {
            "type": "interactive_checklist",
            "storage_key": f"chk_{storage_hash}",
            "items": checklist_items,
        },
    ]
    if timeline_events:
        components.append({"type": "timeline", "events": timeline_events})
    components.append({
        "type": "action_row",
        "actions": [
            {"label": "Speak summary", "intent": "speak_summary", "payload": {}},
        ],
    })

    return validate_canvas_spec({
        "version": SPEC_VERSION,
        "title": "Action Checklist & Deadlines",
        "subtitle": f"Extracted from {len(tabs)} open tab(s)",
        "kind": "checklist",
        "components": components,
    })


def _extract_json_dict(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.S).strip()
    m = re.search(r"\{.*\}", text, re.S)
    if m:
        try:
            parsed = json.loads(m.group(0))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    return {}


class CanvasComposer:
    """Composes audited declarative UI specs deterministically first, with Ollama gemma3:4b for open-ended goals."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        model: str = DEFAULT_CANVAS_MODEL,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._chat_fn = chat_fn

    def _is_obvious_deterministic(self, goal: str, tabs: list[dict[str, Any]]) -> bool:
        g = (goal or "").lower().strip()
        if not g or any(k in g for k in ("emi", "calculator", "budget", "checklist", "deadline", "policy", "compare")):
            return True
        return False

    def compose(
        self,
        *,
        goal: str = "",
        tabs: list[dict[str, Any]] | None = None,
        timeout: float = 20.0,
    ) -> dict[str, Any]:
        safe_tabs = [t for t in (tabs or [])[:5] if isinstance(t, dict)]

        if self._is_obvious_deterministic(goal, safe_tabs):
            spec = build_deterministic_canvas(goal, safe_tabs)
            return {"ok": True, "source": "deterministic", "spec": spec}

        # Open-ended user goal -> try local Ollama gemma3:4b, fail-soft to deterministic
        tab_ctx = "\n".join(
            f"- tabId={t.get('tabId')} | title=\"{_clean_str(t.get('title'), 80)}\" | text=\"{_clean_str(t.get('text'), 600)}\""
            for t in safe_tabs
        )
        instruction = (
            f"Compose a declarative Webx Canvas UI JSON spec for user goal: \"{goal}\".\n"
            f"Allowed component types ONLY: {sorted(ALLOWED_COMPONENT_TYPES)}.\n"
            f"Schema: {{\"version\":\"{SPEC_VERSION}\",\"title\":\"...\",\"subtitle\":\"...\",\"kind\":\"calculator|checklist|decision_board|timeline\",\"components\":[...]}}.\n"
            f"Tabs:\n{tab_ctx}"
        )
        req_payload = {
            "model": self.model,
            "stream": False,
            "keep_alive": "10m",
            "format": "json",
            "messages": [{"role": "user", "content": instruction}],
            "options": {"num_predict": 400, "temperature": 0.1},
        }
        try:
            if self._chat_fn is not None:
                data = self._chat_fn(req_payload)
            else:
                r = httpx.post(f"{self.base_url}/api/chat", json=req_payload, timeout=timeout)
                r.raise_for_status()
                data = r.json()

            parsed = {}
            if isinstance(data, dict):
                if isinstance(data.get("message"), dict):
                    parsed = _extract_json_dict(str(data["message"].get("content") or ""))
                elif "components" in data:
                    parsed = data
            validated = validate_canvas_spec(parsed)
            if validated["components"]:
                return {"ok": True, "source": "ollama", "spec": validated}
        except Exception:
            pass

        spec = build_deterministic_canvas(goal, safe_tabs)
        return {"ok": True, "source": "deterministic_fallback", "spec": spec}

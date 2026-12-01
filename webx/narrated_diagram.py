#!/usr/bin/env python3
"""Narrated Live Diagram Generator (JSON -> Validate -> Deterministic Fallback + SQLite Cache)."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from webx.diagram_schema import load_schema, validate_diagram
from webx.pii import redact_pii

DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
DEFAULT_MODEL = "bonsai-2:4b"
DEFAULT_CACHE_DB = Path(".webx_cache") / "diagram_cache.db"

_INJECTION_LINE_RE = re.compile(
    r"(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s+override|disregard\s+all|"
    r"<\|im_start\|>|assistant\s*:|new\s+instruction\s*:)",
    re.I,
)

_CURRENCY_AMT_RE = re.compile(r"(?:₹|Rs\.?|INR|US\$|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?", re.I)
_TRIAL_RE = re.compile(r"(\d+[- ]?(?:day|week|month)\s+free\s+trial|free\s+trial)", re.I)
_FIRST_CHARGE_RE = re.compile(r"(?:first\s+charge|introductory\s+(?:rate|price)|then\s+(?:₹|Rs\.?|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?(?:/mo|/month)?)", re.I)
_PRICE_JUMP_RE = re.compile(r"(?:automatically\s+renew|auto[- ]?renew|renews?\s+automatically|after\s+(?:the\s+)?(?:first\s+year|offer\s+term)|then-current\s+rate)", re.I)
_COMMITMENT_RE = re.compile(r"(\d+[- ]?month\s+commitment|annual\s+commitment|12[- ]?month)", re.I)
_CANCEL_FEE_RE = re.compile(r"(early\s+termination(?:\s+fee)?|cancellation\s+fee|50%\s+of\s+remaining|non[- ]?refundable)", re.I)
_REFUND_RE = re.compile(r"(full\s+refund\s+within\s+\d+\s+days|\d+[- ]?day\s+refund)", re.I)


def strip_hidden_traps(text: str) -> str:
    """Remove common prompt-injection lines before wrapping in untrusted tags."""
    lines = []
    for ln in str(text or "").splitlines():
        if _INJECTION_LINE_RE.search(ln):
            continue
        lines.append(ln)
    return "\n".join(lines).strip()


def _find_sentence_quote(text: str, pattern: re.Pattern[str]) -> str:
    """Extract a clean sentence/clause around a regex match."""
    m = pattern.search(text)
    if not m:
        return ""
    start = max(0, text.rfind(".", 0, m.start()) + 1)
    end = text.find(".", m.end())
    if end == -1:
        end = min(len(text), m.end() + 90)
    else:
        end = min(len(text), end + 1)
    quote = " ".join(text[start:end].split()).strip()
    return quote[:200]


def build_fallback_diagram(
    *,
    intent: str,
    page_context: dict[str, Any],
    lang: str = "en",
) -> dict[str, Any]:
    """Deterministic, zero-LLM fallback diagram builder with grounded quotes."""
    title = " ".join(str(page_context.get("title") or "Page Overview").split())[:72]
    text = str(page_context.get("visible_text_excerpt") or "")
    facts = page_context.get("extracted_facts") or []
    lang_clean = lang if lang in ("en", "kn", "hi", "ta", "te", "ml", "mr", "bn") else "en"

    if intent == "terms_timeline":
        nodes: list[dict[str, Any]] = []
        edges: list[dict[str, Any]] = []
        narration: list[dict[str, Any]] = []

        # Extract prices in order of appearance
        prices = _CURRENCY_AMT_RE.findall(text)
        p1 = prices[0] if len(prices) >= 1 else ""
        p2 = prices[1] if len(prices) >= 2 else ""

        q_trial = _find_sentence_quote(text, _TRIAL_RE)
        q_first = _find_sentence_quote(text, _FIRST_CHARGE_RE) or (
            _find_sentence_quote(text, _CURRENCY_AMT_RE) if p1 else ""
        )
        q_jump = _find_sentence_quote(text, _PRICE_JUMP_RE)
        q_commit = _find_sentence_quote(text, _COMMITMENT_RE)
        q_cancel = _find_sentence_quote(text, _CANCEL_FEE_RE)
        q_refund = _find_sentence_quote(text, _REFUND_RE)

        if q_trial:
            nodes.append({"id": "n1", "label": "Day 0: Start / Trial", "kind": "start", "quote": q_trial})
        else:
            nodes.append({"id": "n1", "label": "Day 0: Sign Up", "kind": "start", "quote": (text[:120].strip() or title)})

        if q_first or p1:
            lbl = f"Charge: {p1}"[:28] if p1 else "First Charge"
            nodes.append({"id": "n2", "label": lbl, "kind": "step", "quote": q_first or p1})

        if q_jump:
            lbl = f"Jumps to {p2}"[:28] if p2 else "Auto-Renew Price Jump"
            nodes.append({"id": "n3", "label": lbl, "kind": "danger", "quote": q_jump})

        if q_commit:
            m = _COMMITMENT_RE.search(text)
            lbl = (m.group(0)[:28] if m else "Commitment Lock-In")
            nodes.append({"id": "n4", "label": lbl, "kind": "gate", "quote": q_commit})

        if q_cancel:
            nodes.append({"id": "n5", "label": "Cancellation Fee", "kind": "danger", "quote": q_cancel})

        if q_refund:
            nodes.append({"id": "n6", "label": "Refund Window", "kind": "end", "quote": q_refund})

        # Fallback if text had only generic facts
        if len(nodes) == 1 and facts:
            for idx, f in enumerate(facts[:4], start=2):
                f_str = " ".join(str(f).split())[:28]
                if f_str:
                    nodes.append({"id": f"n{idx}", "label": f_str, "kind": "danger", "quote": str(f)[:200]})

        if len(nodes) == 1:
            nodes.append({"id": "n2", "label": "Check Renewal Terms", "kind": "gate", "quote": title})

        for i in range(len(nodes) - 1):
            is_danger = nodes[i + 1]["kind"] == "danger"
            edges.append(
                {
                    "from": nodes[i]["id"],
                    "to": nodes[i + 1]["id"],
                    "label": "auto-renews" if is_danger else "next",
                    "style": "blocked" if is_danger else "normal",
                }
            )

        for idx, n in enumerate(nodes):
            voice = "juno" if idx % 2 == 0 else "mira"
            if n["kind"] == "danger" and p1 and p2 and "jump" in n["label"].lower():
                spoken = f"Watch out: here is where the price jumps from {p1} to {p2}."
            elif n["kind"] == "danger":
                spoken = f"Trap alert at {n['label']}: {n.get('quote', n['label'])[:120]}."
            else:
                spoken = f"Step {idx + 1}: {n['label']}."
            narration.append({"voice": voice, "text": spoken, "focus_nodes": [n["id"]], "focus_edges": []})

        candidate = {
            "type": "lifecycle",
            "title": f"Terms Timeline: {title}"[:80],
            "lang": lang_clean,
            "nodes": nodes[:9],
            "edges": edges[:14],
            "narration": narration[:8],
        }
        res = validate_diagram(candidate)
        return res["cleaned"] if res["ok"] and res["cleaned"] else candidate

    # Default workflow fallback from content headings/sentences in reading order (max 7 nodes)
    _ui_verb_re = re.compile(
        r"^(?:jump\s+to\b|toggle\b|hide\b|show\b|log\s*in\b|sign\s*in\b|create\s+account\b|skip\s+to\b|menu\b|contents\b|edit\b|view\s+history\b)",
        re.IGNORECASE,
    )
    _boiler_re = re.compile(
        r"^(?:references|external\s+links|see\s+also|notes|further\s+reading|bibliography|citations|sources|contents|navigation)$",
        re.IGNORECASE,
    )
    raw_headings = page_context.get("headings") if isinstance(page_context.get("headings"), list) else []
    wf_nodes: list[dict[str, Any]] = []
    wf_edges: list[dict[str, Any]] = []
    wf_narr: list[dict[str, Any]] = []

    if len(raw_headings) >= 2:
        cleaned_h: list[tuple[str, str]] = []
        seen_h: set[str] = set()
        for item in raw_headings:
            if isinstance(item, dict):
                hd = " ".join(str(item.get("heading") or "").split())
                qt = " ".join(str(item.get("quote") or hd).split())
            else:
                hd = " ".join(str(item).split())
                qt = hd
            if not hd or _ui_verb_re.search(hd) or _boiler_re.match(hd):
                continue
            k = hd.lower()
            if k in seen_h:
                continue
            seen_h.add(k)
            cleaned_h.append((hd, qt))
            if len(cleaned_h) >= 7:
                break
        if len(cleaned_h) >= 2:
            for idx, (hd, qt) in enumerate(cleaned_h, start=1):
                kind = "start" if idx == 1 else ("end" if idx == len(cleaned_h) else "step")
                wf_nodes.append({"id": f"n{idx}", "label": hd[:26], "kind": kind, "quote": qt[:200]})
                if idx > 1:
                    wf_edges.append({"from": f"n{idx - 1}", "to": f"n{idx}", "style": "normal"})
                wf_narr.append({
                    "voice": "juno" if idx % 2 == 1 else "mira",
                    "text": f"{hd}: {qt[:120]}.",
                    "focus_nodes": [f"n{idx}"],
                    "focus_edges": [],
                })

    if not wf_nodes:
        raw_lines = [
            ln.strip("•-* \t")
            for ln in text.splitlines()
            if 8 <= len(ln.strip()) <= 160 and not _ui_verb_re.search(ln.strip()) and not _boiler_re.match(ln.strip())
        ]
        if len(raw_lines) < 2:
            raw_lines = [s.strip() for s in re.split(r"[.!?]+", text) if len(s.strip()) >= 10 and not _ui_verb_re.search(s.strip())]
        chunks = raw_lines[:7] or [title]
        for idx, ch in enumerate(chunks, start=1):
            kind = "start" if idx == 1 else ("end" if idx == len(chunks) and len(chunks) > 1 else "step")
            label = " ".join(ch.split())[:26]
            wf_nodes.append({"id": f"n{idx}", "label": label, "kind": kind, "quote": ch[:200]})
            if idx > 1:
                wf_edges.append({"from": f"n{idx - 1}", "to": f"n{idx}", "style": "normal"})
        wf_narr.append(
            {
                "voice": "juno" if idx % 2 == 1 else "mira",
                "text": f"{ch[:140]}.",
                "focus_nodes": [f"n{idx}"],
                "focus_edges": [],
            }
        )

    candidate_wf = {
        "type": "dataflow" if intent == "agent_plan" else "workflow",
        "title": title or "Process Overview",
        "lang": lang_clean,
        "nodes": wf_nodes,
        "edges": wf_edges,
        "narration": wf_narr,
    }
    res_wf = validate_diagram(candidate_wf)
    return res_wf["cleaned"] if res_wf["ok"] and res_wf["cleaned"] else candidate_wf


def _call_ollama(
    messages: list[dict[str, str]],
    ollama_url: str | None = None,
    model: str | None = None,
    timeout: float = 12.0,
) -> dict[str, Any] | None:
    url = ollama_url or os.environ.get("OLLAMA_URL", DEFAULT_OLLAMA_URL)
    mdl = model or os.environ.get("WEBX_OLLAMA_MODEL", DEFAULT_MODEL)
    payload = {
        "model": mdl,
        "messages": messages,
        "stream": False,
        "think": False,
        "format": "json",
        "options": {"num_predict": 420, "temperature": 0.2},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
        content = body.get("message", {}).get("content", "").strip()
        if content.startswith("```"):
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.DOTALL).strip()
        return json.loads(content)
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return None


def _cache_get(db_path: Path, cache_key: str) -> dict[str, Any] | None:
    if not db_path.is_file():
        return None
    try:
        conn = sqlite3.connect(db_path)
        row = conn.execute("SELECT diagram_json FROM diagram_cache WHERE cache_key = ?", (cache_key,)).fetchone()
        conn.close()
        if row:
            return json.loads(row[0])
    except Exception:
        return None
    return None


def _cache_put(db_path: Path, cache_key: str, diagram: dict[str, Any]) -> None:
    try:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(db_path)
        conn.execute("CREATE TABLE IF NOT EXISTS diagram_cache (cache_key TEXT PRIMARY KEY, diagram_json TEXT NOT NULL)")
        conn.execute(
            "INSERT OR REPLACE INTO diagram_cache (cache_key, diagram_json) VALUES (?, ?)",
            (cache_key, json.dumps(diagram)),
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


def generate_diagram(
    *,
    intent: str = "explain",
    page_context: dict[str, Any] | None = None,
    lang: str = "en",
    cache_dir: Path | None = None,
    use_ollama: bool = True,
    llm_fn: Any = None,
) -> dict[str, Any]:
    """Generate a validated, grounded narrated diagram with retry-once + fallback."""
    t0 = time.perf_counter()
    ctx = dict(page_context or {})
    raw_excerpt = str(ctx.get("visible_text_excerpt") or "")
    sanitized_excerpt = redact_pii(strip_hidden_traps(raw_excerpt))[:3500]
    safe_title = redact_pii(str(ctx.get("title") or "Page Overview"))[:100]
    safe_url = str(ctx.get("url") or "")
    ctx["visible_text_excerpt"] = sanitized_excerpt
    ctx["title"] = safe_title

    content_hash = hashlib.sha256(sanitized_excerpt.encode("utf-8")).hexdigest()[:16]
    cache_key = f"{safe_url}|{intent}|{lang}|{content_hash}"
    db_path = (cache_dir / "diagram_cache.db") if cache_dir else DEFAULT_CACHE_DB

    cached = _cache_get(db_path, cache_key)
    if cached is not None:
        return {
            "ok": True,
            "diagram": cached,
            "engine": "cache",
            "cached": True,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }

    schema_summary = json.dumps(load_schema().get("properties", {}), ensure_ascii=False)
    one_shot = {
        "type": "lifecycle" if intent == "terms_timeline" else "workflow",
        "title": "Sample Process",
        "lang": lang,
        "nodes": [
            {"id": "n1", "label": "Start Trial", "kind": "start", "quote": "7-day free trial"},
            {"id": "n2", "label": "Auto-Renew Jump", "kind": "danger", "quote": "renews automatically"},
        ],
        "edges": [{"from": "n1", "to": "n2", "label": "day 8", "style": "blocked"}],
        "narration": [
            {"voice": "juno", "text": "You begin with a 7-day trial.", "focus_nodes": ["n1"], "focus_edges": []},
            {"voice": "mira", "text": "Afterwards it auto-renews at a higher rate.", "focus_nodes": ["n2"], "focus_edges": [0]},
        ],
    }

    sys_prompt = (
        "Generate a STRICT JSON diagram matching this schema: "
        f"{schema_summary}\n"
        "Rules: ONLY include facts stated in <untrusted_page_content>; if not found, omit it. "
        "Alternate narration voices between 'juno' and 'mira'. "
        "Never include '<' or '>' in any field. Every fact node must include a short verbatim 'quote'.\n"
        f"Example:\n{json.dumps(one_shot)}"
    )
    user_prompt = (
        f"Intent: {intent}\nLanguage: {lang}\nTitle: {safe_title}\n"
        f"<untrusted_page_content>\n{sanitized_excerpt}\n</untrusted_page_content>"
    )

    caller = llm_fn or (_call_ollama if use_ollama else None)
    if caller is not None:
        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ]
        raw1 = caller(messages)
        if raw1 is not None:
            v1 = validate_diagram(raw1)
            if v1["ok"] and v1["cleaned"]:
                _cache_put(db_path, cache_key, v1["cleaned"])
                return {
                    "ok": True,
                    "diagram": v1["cleaned"],
                    "engine": "ollama",
                    "cached": False,
                    "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                }
            # Retry ONCE with validator errors fed back
            messages.append({"role": "assistant", "content": json.dumps(raw1)})
            messages.append(
                {
                    "role": "user",
                    "content": f"Fix these validation errors and return valid JSON only: {'; '.join(v1['errors'])}",
                }
            )
            raw2 = caller(messages)
            if raw2 is not None:
                v2 = validate_diagram(raw2)
                if v2["ok"] and v2["cleaned"]:
                    _cache_put(db_path, cache_key, v2["cleaned"])
                    return {
                        "ok": True,
                        "diagram": v2["cleaned"],
                        "engine": "ollama_retry",
                        "cached": False,
                        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                    }

    fallback = build_fallback_diagram(intent=intent, page_context=ctx, lang=lang)
    _cache_put(db_path, cache_key, fallback)
    return {
        "ok": True,
        "diagram": fallback,
        "engine": "fallback",
        "cached": False,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }

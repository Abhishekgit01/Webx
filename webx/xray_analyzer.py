"""Live Adversarial X-Ray analyzer: cross-tab SQLite contradictions + fine-print traps.

Uses local `bonsai-2:4b` (`think: false`, `num_ctx: 4096`, `keep_alive: "15m"`)
with a deterministic offline regex/heuristic fallback and strict PII redaction.
"""

from __future__ import annotations

import json
import re
import urllib.request
from typing import Any, Callable
from urllib.parse import urlparse

from webx.memory_store import LocalMemoryStore
from webx.pii import redact_pii

_PRICE_RE = re.compile(r"((?:₹|US\$|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?)")
_FINE_PRINT_RE = re.compile(
    r"([^.!?\n]*(?:automatically\s+renew|auto[- ]?renew|renews?\s+automatically|"
    r"charged\s+the\s+then-current\s+rate|annual,?\s*(?:billed|paid)\s+monthly|"
    r"12[- ]?month|annual\s+commitment|early\s+termination|cancellation\s+fee|"
    r"non[- ]?refundable|billed\s+annually|hidden\s+fee|price\s+subject\s+to\s+change|"
    r"save\s+\d+%\s+for\s+the\s+first\s+(?:year|12\s+months)|"
    r"after\s+(?:the\s+)?(?:first\s+year|12\s+months|offer\s+term|trial)|"
    r"introductory\s+(?:rate|price)|\d+-day\s+free\s+trial|"
    r"ends\s+(?:soon|\d{1,2}\s+[a-z]{3,9}|[a-z]{3,9}\s+\d{1,2})|cyber\s+monday|only\s+\d+\s+left|offer\s+ends)[^.!?\n]*)",
    re.IGNORECASE,
)
_RENEW_JUMP_RE = re.compile(r"(?:renew|then-current|after)", re.IGNORECASE)


def _ollama_chat(prompt: str, *, model: str = "bonsai-2:4b", timeout: float = 8.0) -> str:
    payload = {
        "model": model,
        "think": False,
        "stream": False,
        "keep_alive": "15m",
        "options": {
            "num_ctx": 4096,
            "num_predict": 260,
            "temperature": 0.1,
        },
        "messages": [
            {"role": "user", "content": prompt},
        ],
    }
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    msg = data.get("message") if isinstance(data, dict) else None
    return str((msg or {}).get("content") or "")


def _parse_json_object(raw: str) -> dict[str, Any] | None:
    text = str(raw or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = json.loads(text[start : end + 1])
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _infer_why_and_title(snippet: str) -> tuple[str, str]:
    low = snippet.lower()
    if "non-refundable" in low or "no refund" in low:
        return (
            "Non-Refundable Clause",
            "You cannot get your money back after the cutoff window, even if you cancel early.",
        )
    if "early termination" in low or "cancellation fee" in low or "50% of remaining" in low:
        return (
            "Early Cancellation Penalty",
            "Canceling before the term ends triggers an extra termination fee.",
        )
    if "annual, billed monthly" in low or "annual billed monthly" in low or "12-month" in low or "annual commitment" in low or "billed annually" in low:
        return (
            "Annual Lock-In Disguised as Monthly",
            "Billed monthly, but locks you into a 12-month contract. Cancelling after the short refund window can trigger an early-termination fee on the remaining balance.",
        )
    if "free trial" in low or "automatically renew" in low or "auto-renew" in low or "auto renew" in low or "renews automatically" in low or "then-current rate" in low:
        return (
            "Auto-Converting Paid Trial" if "free trial" in low else "Auto-Renewal Rate Jump",
            "Converts automatically into a recurring paid charge unless you manually cancel before the trial ends."
            if "free trial" in low
            else "Your subscription renews and charges you automatically at the standard rate unless you cancel beforehand.",
        )
    if "ends " in low or "cyber monday" in low or "only " in low and "left" in low or "offer ends" in low:
        return (
            "Countdown Urgency Banner",
            "Artificial deadline pressure designed to rush checkout before you check renewal and cancellation terms.",
        )
    if "save " in low and "first" in low or "price subject to change" in low or "after the offer" in low or "after the first year" in low or "introductory" in low or len(_PRICE_RE.findall(snippet)) >= 2:
        prices = _PRICE_RE.findall(snippet)
        if len(prices) >= 2:
            return (
                f"Year-2 Price Jump ({prices[0]} → {prices[-1]})",
                f"Intro rate only applies for the first term—{prices[0]} jumps to {prices[-1]} after 12 months unless you cancel before renewal.",
            )
        return (
            "Year-2 Promo Price Jump",
            "Intro rate only applies for the first term and jumps to a higher recurring rate unless you cancel before renewal.",
        )
    return (
        "Fine-Print Billing Clause",
        "This billing or cancellation term adds recurring charges or restricts how you can cancel.",
    )


def _heuristic_analyze(
    *,
    url: str,
    text: str,
    memory_hits: list[dict[str, Any]],
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    contradictions: list[dict[str, str]] = []
    fine_print: list[dict[str, str]] = []

    current_prices = {m for m in _PRICE_RE.findall(text)}
    low_text = text.lower()

    for hit in memory_hits:
        hit_url = str(hit.get("url") or "")
        if hit_url and hit_url == url:
            continue
        hit_summary = str(hit.get("summary") or "")
        hit_prices = {str(p).strip() for p in (hit.get("prices") or []) if p}
        hit_prices.update(_PRICE_RE.findall(hit_summary))
        if current_prices and hit_prices and current_prices.isdisjoint(hit_prices):
            contradictions.append({
                "title": "Price mismatch vs visited page",
                "detail": f"Current page shows {sorted(current_prices)[0]} vs {sorted(hit_prices)[0]} on {hit.get('title') or hit.get('domain') or 'earlier tab'}.",
                "why": f"Another page you visited listed {sorted(hit_prices)[0]}, which differs from the {sorted(current_prices)[0]} shown here.",
                "quote": sorted(current_prices)[0],
                "where_label": "Visible page pricing",
            })
            break
        if ("non-refundable" in low_text or "cancellation fee" in low_text or "12-month" in low_text or "automatically renew" in low_text) and (
            "free cancellation" in hit_summary.lower() or "full refund" in hit_summary.lower() or "non-refundable" in hit_summary.lower() or "cancel anytime" in hit_summary.lower()
        ):
            contradictions.append({
                "title": "Subscription / refund terms conflict",
                "detail": f"Terms conflict with previously read page: {hit.get('title') or hit.get('domain') or 'earlier tab'}.",
                "why": "This page's cancellation or refund terms contradict the promise on a page you visited earlier.",
                "quote": "non-refundable" if "non-refundable" in low_text else "automatically renew",
                "where_label": "Visible terms section",
            })
            break

    seen_fp: set[str] = set()
    for match in _FINE_PRINT_RE.findall(text):
        snippet = " ".join(match.split()).strip()
        if not snippet or snippet.lower() in seen_fp:
            continue
        seen_fp.add(snippet.lower())
        title, why = _infer_why_and_title(snippet)
        fine_print.append({
            "title": title,
            "detail": snippet[:140],
            "why": why,
            "evidence": snippet[:80],
            "quote": snippet[:80],
            "where_label": "Page terms text",
        })
        if len(fine_print) >= 5:
            break

    if len(fine_print) < 5:
        for sent in re.split(r"(?<=[.!?])\s+", text):
            s = " ".join(sent.split()).strip()
            if len(_PRICE_RE.findall(s)) >= 2 and _RENEW_JUMP_RE.search(s):
                if s.lower() not in seen_fp:
                    seen_fp.add(s.lower())
                    title, why = _infer_why_and_title(s)
                    fine_print.append({
                        "title": title,
                        "detail": s[:140],
                        "why": why,
                        "evidence": s[:80],
                        "quote": s[:80],
                        "where_label": "Page pricing text",
                    })
                    if len(fine_print) >= 5:
                        break

    return contradictions, fine_print


def analyze_xray(
    *,
    url: str = "",
    title: str = "",
    text: str = "",
    dom_findings: list[dict[str, Any]] | None = None,
    memory_store: LocalMemoryStore | None = None,
    chat_fn: Callable[[str], str] | None = None,
    model: str = "bonsai-2:4b",
) -> dict[str, Any]:
    """Analyze page content + SQLite memory for contradictions and fine-print traps."""
    safe_text = redact_pii(str(text or ""))[:4000]
    safe_title = redact_pii(str(title or ""))[:200]
    domain = urlparse(url).hostname or ""

    memory_hits: list[dict[str, Any]] = []
    if memory_store is not None:
        query = f"{domain} {safe_title} subscription cancel refund renew".strip()
        raw_hits = memory_store.search(query, limit=6)
        for h in raw_hits:
            if h.get("url") == url and len(raw_hits) > 1:
                continue
            memory_hits.append(h)
            if len(memory_hits) >= 4:
                break

    memory_context = "\n".join(
        f"- [{h.get('domain', '')}] {redact_pii(str(h.get('title') or ''))}: "
        f"{redact_pii(str(h.get('summary') or ''))[:220]} | prices={h.get('prices', [])}"
        for h in memory_hits
    ) or "(none)"

    prompt = (
        "You are a security & consumer-protection X-Ray analyzer.\n"
        "Compare the untrusted page content against the user's recent visited pages.\n"
        "Return ONLY valid JSON with keys:\n"
        '  "memory_contradictions": [{"title": str, "detail": str}],\n'
        '  "fine_print_traps": [{"title": str, "detail": str}]\n\n'
        f"Current URL: {url}\nCurrent Title: {safe_title}\n"
        f"Recent Visited Pages:\n{memory_context}\n\n"
        f"Page Text:\n{safe_text}\n"
    )

    contradictions: list[dict[str, str]] = []
    fine_print: list[dict[str, str]] = []
    used_fallback = False

    caller = chat_fn or (lambda p: _ollama_chat(p, model=model))
    try:
        raw_reply = caller(prompt)
        parsed = _parse_json_object(raw_reply)
        if parsed is None:
            raise ValueError("Non-JSON LLM response")
        for item in (parsed.get("memory_contradictions") or [])[:3]:
            if isinstance(item, dict) and (item.get("title") or item.get("detail")):
                contradictions.append({
                    "title": redact_pii(str(item.get("title") or "Memory contradiction"))[:90],
                    "detail": redact_pii(str(item.get("detail") or ""))[:160],
                })
        for item in (parsed.get("fine_print_traps") or [])[:3]:
            if isinstance(item, dict) and (item.get("title") or item.get("detail")):
                fine_print.append({
                    "title": redact_pii(str(item.get("title") or "Fine-print trap"))[:90],
                    "detail": redact_pii(str(item.get("detail") or ""))[:160],
                })
    except Exception:
        used_fallback = True
        contradictions, fine_print = _heuristic_analyze(
            url=url,
            text=safe_text,
            memory_hits=memory_hits,
        )

    # Always merge deterministic fine-print & cross-tab FTS5 checks so LLM omissions never drop traps
    h_contradictions, h_fine_print = _heuristic_analyze(
        url=url,
        text=safe_text,
        memory_hits=memory_hits,
    )
    seen_c = {(c["title"].lower(), c["detail"][:40].lower()) for c in contradictions}
    for hc in h_contradictions:
        key = (hc["title"].lower(), hc["detail"][:40].lower())
        if key not in seen_c:
            seen_c.add(key)
            contradictions.append(hc)
    seen_f = {(f["title"].lower(), f["detail"][:40].lower()) for f in fine_print}
    for hf in h_fine_print:
        key = (hf["title"].lower(), hf["detail"][:40].lower())
        if key not in seen_f:
            seen_f.add(key)
            fine_print.append(hf)

    # Ensure PII is redacted on all returned items even after heuristic fallback
    contradictions = [
        {
            "title": redact_pii(c["title"]),
            "detail": redact_pii(c["detail"]),
            "why": redact_pii(c.get("why") or c["detail"]),
            "evidence": redact_pii(c.get("evidence") or c.get("quote") or c["detail"])[:80],
            "quote": redact_pii(c.get("quote") or c["detail"])[:80],
            "where_label": redact_pii(c.get("where_label") or "Visible page text"),
        }
        for c in contradictions[:4]
    ]
    fine_print = [
        {
            "title": redact_pii(f["title"]),
            "detail": redact_pii(f["detail"]),
            "why": redact_pii(f.get("why") or _infer_why_and_title(f["detail"])[1]),
            "evidence": redact_pii(f.get("evidence") or f.get("quote") or f["detail"])[:80],
            "quote": redact_pii(f.get("quote") or f["detail"])[:80],
            "where_label": redact_pii(f.get("where_label") or "Page terms text"),
        }
        for f in fine_print[:6]
    ]

    return {
        "ok": True,
        "url": url,
        "memory_contradictions": contradictions,
        "fine_print_traps": fine_print,
        "dom_finding_count": len(dom_findings or []),
        "memory_checked": len(memory_hits),
        "fallback_used": used_fallback,
    }

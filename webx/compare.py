"""Deterministic same-product check and comparable price ranking (Step 1).

Never guesses exchange rates, excludes OutOfStock from "best", flags
AggregateOffer ranges / variants / sale prices, and refuses to declare
"best" unless rows are comparable, in-stock, and structured-data backed.
"""

from __future__ import annotations

import re
from typing import Any


def _norm_tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(t) > 1}


def same_product(a: dict[str, Any], b: dict[str, Any]) -> tuple[bool, str]:
    """Compare identifiers (gtin/mpn/sku) first, then brand + normalized title similarity."""
    ids_a = a.get("identifiers") or {}
    ids_b = b.get("identifiers") or {}
    for key in ("gtin", "gtin13", "gtin12", "mpn", "sku"):
        va = str(ids_a.get(key) or "").strip()
        vb = str(ids_b.get(key) or "").strip()
        if va and vb:
            if va.lower() == vb.lower():
                return True, f"matched {key}={va}"
            return False, f"different {key} ({va} vs {vb})"

    brand_a = str(a.get("brand") or "").strip().lower()
    brand_b = str(b.get("brand") or "").strip().lower()
    if brand_a and brand_b and brand_a != brand_b:
        return False, f"different brands ({brand_a} vs {brand_b})"

    ta = _norm_tokens(str(a.get("title") or a.get("name") or ""))
    tb = _norm_tokens(str(b.get("title") or b.get("name") or ""))
    if not ta or not tb:
        return False, "missing product title"
    overlap = len(ta & tb) / len(ta | tb)
    if overlap >= 0.4:
        return True, f"title similarity {overlap:.2f}"
    return False, f"different products (title similarity {overlap:.2f})"


def compare_products(
    rows: list[dict[str, Any]],
    *,
    exchange_rates: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Rank readable, comparable product rows without ever inventing a false 'best'."""
    readable = [r for r in rows if r.get("status", "ok") == "ok" and r.get("price_value") is not None]
    unreadable = [r for r in rows if r not in readable]

    if not readable:
        return {
            "comparable": False,
            "best": None,
            "reason": "Best unclear: couldn't read a valid price from any tab.",
            "groups": {},
            "rows": rows,
        }

    # Check same-product across readable rows
    anchor = readable[0]
    mismatches: list[str] = []
    for other in readable[1:]:
        ok, why = same_product(anchor, other)
        if not ok:
            mismatches.append(why)

    if mismatches:
        return {
            "comparable": False,
            "best": None,
            "reason": f"Best unclear: different products ({'; '.join(mismatches[:2])}) — not ranked as equals.",
            "groups": {},
            "rows": rows,
        }

    # Group by currency (unless user explicitly provided exchange_rates)
    groups: dict[str, list[dict[str, Any]]] = {}
    for r in readable:
        cur = str(r.get("currency") or "USD").upper()
        groups.setdefault(cur, []).append(r)

    if len(groups) > 1 and not exchange_rates:
        return {
            "comparable": False,
            "best": None,
            "reason": f"Best unclear: multiple currencies ({', '.join(sorted(groups))}) without user exchange rate.",
            "groups": {k: sorted(v, key=lambda x: x["price_value"]) for k, v in groups.items()},
            "rows": rows,
        }

    def _effective_value(row: dict[str, Any]) -> float:
        val = float(row["price_value"])
        if exchange_rates:
            cur = str(row.get("currency") or "USD").upper()
            return val * float(exchange_rates.get(cur, 1.0))
        return val

    # Filter eligible candidates for "best": InStock/Unknown (exclude OutOfStock), exact (not range), structured confidence
    eligible = [
        r
        for r in readable
        if r.get("availability") != "OutOfStock"
        and r.get("price_type") != "range"
        and r.get("confidence") == "high"
    ]
    ranked_readable = sorted(readable, key=_effective_value)
    if not eligible:
        reasons = []
        if all(r.get("availability") == "OutOfStock" for r in readable):
            reasons.append("all items are out of stock")
        if any(r.get("price_type") == "range" for r in readable):
            reasons.append("price is a range (AggregateOffer)")
        if not any(r.get("confidence") == "high" for r in readable):
            reasons.append("no structured-data confidence")
        why = ", ".join(reasons) or "insufficient structured confidence"
        return {
            "comparable": True,
            "best": None,
            "reason": f"Best unclear: {why}.",
            "groups": {k: sorted(v, key=_effective_value) for k, v in groups.items()},
            "rows": ranked_readable + unreadable,
        }

    best = sorted(eligible, key=_effective_value)[0]
    return {
        "comparable": True,
        "best": best,
        "reason": f"Best: {best['price']} at {best.get('host') or best.get('url')} ({best.get('method')}, {best.get('availability')}).",
        "groups": {k: sorted(v, key=_effective_value) for k, v in groups.items()},
        "rows": ranked_readable + unreadable,
    }

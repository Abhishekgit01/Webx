"""Deterministic Bayesian rating & value scoring for Step 1B.

No model is used in scoring. User priorities are optionally parsed once into
a schema that must be confirmed (`confirmed: True`) before acting as filters/weights.
"""

from __future__ import annotations

import re
import statistics
from typing import Any


def parse_priorities(text: str, router=None) -> dict[str, Any]:
    """Parse user priorities into an unconfirmed schema (user must confirm before applying)."""
    raw = (text or "").strip()
    schema = {
        "type": "object",
        "properties": {
            "max_price": {"type": ["number", "null"]},
            "min_rating": {"type": ["number", "null"]},
            "in_stock_only": {"type": "boolean"},
            "price_weight": {"type": "number"},
            "rating_weight": {"type": "number"},
        },
        "required": ["in_stock_only", "price_weight", "rating_weight"],
        "additionalProperties": False,
    }
    if router is not None and raw:
        out = router.generate_structured(
            [{"role": "user", "content": f"Parse shopping priorities into JSON: {raw}"}],
            schema,
            max_tokens=120,
            timeout=10.0,
        )
        if out:
            return {**out, "confirmed": False, "raw": raw}

    # Deterministic fallback parser
    max_price = None
    m_price = re.search(r"(?:under|below|max(?:imum)?)\s*[$£€₹]?\s*(\d+(?:\.\d{1,2})?)", raw, re.I)
    if m_price:
        max_price = float(m_price.group(1))
    min_rating = None
    m_rate = re.search(r"(?:at least|min(?:imum)?|>=?)\s*(\d(?:\.\d)?)\s*(?:stars?|rating)?", raw, re.I)
    if m_rate:
        min_rating = float(m_rate.group(1))
    return {
        "max_price": max_price,
        "min_rating": min_rating,
        "in_stock_only": bool(re.search(r"\bin[\s-]?stock\b", raw, re.I)),
        "price_weight": 1.0,
        "rating_weight": 1.0,
        "confirmed": False,
        "raw": raw,
    }


def apply_priorities(options: list[dict[str, Any]], priorities: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Apply confirmed user priorities as hard filters."""
    if not priorities or not priorities.get("confirmed"):
        return options
    filtered = []
    for opt in options:
        if priorities.get("in_stock_only") and opt.get("availability") == "OutOfStock":
            continue
        max_p = priorities.get("max_price")
        if max_p is not None and opt.get("price_value") is not None and float(opt["price_value"]) > float(max_p):
            continue
        min_r = priorities.get("min_rating")
        if min_r is not None and (opt.get("rating") is None or float(opt["rating"]) < float(min_r)):
            continue
        filtered.append(opt)
    return filtered


def score_options(
    options: list[dict[str, Any]],
    *,
    prior_m: float = 25.0,
    priorities: dict[str, Any] | None = None,
    exchange_rates: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Compute Bayesian-adjusted rating, value index, and three badges deterministically."""
    candidates = apply_priorities(options, priorities)
    comparable = [
        o
        for o in candidates
        if o.get("price_value") is not None
        and o.get("availability") != "OutOfStock"
        and o.get("tier") in {"structured", "listing"}
        and o.get("confidence") in {"high", "medium"}
    ]
    estimated = [o for o in candidates if str(o.get("tier") or "").startswith("estimated") or o.get("confidence") == "low"]

    if not comparable:
        return {
            "comparable_count": 0,
            "estimated_excluded": len(estimated),
            "cross_retailer_warning": False,
            "badges": {
                "lowest_price": None,
                "best_rated_adjusted": None,
                "best_value": None,
            },
            "why": {
                "lowest_price": "not enough data",
                "best_rated_adjusted": "not enough data",
                "best_value": "not enough data",
            },
            "scored": [],
        }

    currencies = {str(o.get("currency") or "USD").upper() for o in comparable}
    if len(currencies) > 1 and not exchange_rates:
        return {
            "comparable_count": len(comparable),
            "estimated_excluded": len(estimated),
            "cross_retailer_warning": False,
            "badges": {"lowest_price": None, "best_rated_adjusted": None, "best_value": None},
            "why": {
                "lowest_price": f"currencies never mixed ({', '.join(sorted(currencies))})",
                "best_rated_adjusted": "currencies never mixed",
                "best_value": "currencies never mixed",
            },
            "scored": comparable,
        }

    def _eff_price(o: dict[str, Any]) -> float:
        p = float(o["price_value"])
        if exchange_rates:
            return p * float(exchange_rates.get(str(o.get("currency") or "USD").upper(), 1.0))
        return p

    rated = [o for o in comparable if o.get("rating") is not None and o.get("review_count") is not None]
    prior_c = statistics.mean(float(o["rating"]) for o in rated) if rated else 0.0

    pw = float((priorities or {}).get("price_weight", 1.0)) if (priorities or {}).get("confirmed") else 1.0
    rw = float((priorities or {}).get("rating_weight", 1.0)) if (priorities or {}).get("confirmed") else 1.0

    for o in comparable:
        if o.get("rating") is not None and o.get("review_count") is not None:
            r = float(o["rating"])
            v = max(0.0, float(o["review_count"]))
            r_adj = (v / (v + prior_m)) * r + (prior_m / (v + prior_m)) * prior_c
            o["adjusted_rating"] = round(r_adj, 4)
        else:
            o["adjusted_rating"] = None

    median_price = statistics.median(_eff_price(o) for o in comparable)
    adj_values = [o["adjusted_rating"] for o in comparable if o["adjusted_rating"] is not None]
    median_adj = statistics.median(adj_values) if adj_values else None

    for o in comparable:
        if o["adjusted_rating"] is not None and median_adj and median_price:
            rel_quality = (o["adjusted_rating"] / median_adj) ** rw
            rel_price = (_eff_price(o) / median_price) ** pw
            o["value_index"] = round(rel_quality / rel_price, 4)
        else:
            o["value_index"] = None

    lowest_price = min(comparable, key=_eff_price)
    hosts = {
        str((o.get("source_evidence") or {}).get("url") or "").split("/")[2]
        for o in comparable
        if len(str((o.get("source_evidence") or {}).get("url") or "").split("/")) > 2
    }
    cross_retailer = len({h for h in hosts if h}) > 1

    best_rated = max(rated, key=lambda o: o["adjusted_rating"]) if rated else None
    if len(rated) >= 2:
        best_value = max(rated, key=lambda o: o["value_index"] or 0.0)
        best_value_why = (
            f"{best_value['title']} ({best_value['price']}, adj rating {best_value['adjusted_rating']:.2f} from {best_value['review_count']} reviews) "
            f"gives the highest value index ({best_value['value_index']:.2f})."
            + (" Cross-retailer ratings have lower confidence." if cross_retailer else "")
        )
    else:
        best_value = None
        best_value_why = "not enough data: need at least 2 comparable rated items."

    return {
        "comparable_count": len(comparable),
        "estimated_excluded": len(estimated),
        "cross_retailer_warning": cross_retailer,
        "prior_mean": round(prior_c, 4) if rated else None,
        "prior_m": prior_m,
        "badges": {
            "lowest_price": lowest_price,
            "best_rated_adjusted": best_rated,
            "best_value": best_value,
        },
        "why": {
            "lowest_price": f"{lowest_price['title']} is lowest at {lowest_price['price']}.",
            "best_rated_adjusted": (
                f"{best_rated['title']} leads with Bayesian-adjusted rating {best_rated['adjusted_rating']:.2f} ({best_rated['review_count']} reviews)."
                if best_rated
                else "not enough data"
            ),
            "best_value": best_value_why,
        },
        "scored": comparable,
    }

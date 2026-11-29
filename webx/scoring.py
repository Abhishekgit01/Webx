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


ACCESSORY_KEYWORDS = (
    "cover",
    "stand",
    "trolley",
    "hose",
    "pipe",
    "inlet",
    "cleaner",
    "powder",
    "descaler",
    "bag",
    "mat",
    "knob",
    "hinge",
    "spare",
    "replacement",
    "mount",
    "cable",
    "case",
    "protector",
)

_SPEC_UNIT_RE = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(kg|g|l|ltr|ml|gb|tb|mb|inch|in|cm|mm|w|watt|watts|hz|rpm)\b|(\d+(?:\.\d+)?)\s*\"",
    re.I,
)
_MODIFIER_TOKENS = ("front load", "top load", "semi automatic", "fully automatic", "inverter", "4k", "oled", "ips")


def extract_query_specs(query: str) -> dict[str, Any]:
    """Extract numeric+unit tokens and key modifiers from a search query."""
    q = (query or "").strip().lower()
    units: list[tuple[float, str]] = []
    for m in _SPEC_UNIT_RE.finditer(q):
        if m.group(1) and m.group(2):
            unit = m.group(2).lower()
            if unit in ("in",):
                unit = "inch"
            elif unit in ("watts",):
                unit = "w"
            elif unit in ("ltr",):
                unit = "l"
            units.append((float(m.group(1)), unit))
        elif m.group(3):
            units.append((float(m.group(3)), "inch"))
    modifiers = [mod for mod in _MODIFIER_TOKENS if mod in q]
    stop = {"the", "for", "and", "with", "under", "below", "best", "buy", "online"}
    head_nouns = [
        w
        for w in re.findall(r"[a-z]{3,}", q)
        if w not in stop and not any(w == u for _, u in units)
    ]
    return {"units": units, "modifiers": modifiers, "head_nouns": head_nouns}


def filter_search_cards(cards: list[dict[str, Any]], query: str = "") -> dict[str, Any]:
    """Apply accessory, low-price outlier, and spec-mismatch guards to listing cards."""
    q_low = (query or "").strip().lower()
    specs = extract_query_specs(q_low)
    priced_vals = [float(c["price_value"]) for c in cards if c.get("price_value") is not None and float(c["price_value"]) > 0]
    median_price = statistics.median(priced_vals) if len(priced_vals) >= 5 else None

    qualifying: list[dict[str, Any]] = []
    filtered_out: list[dict[str, Any]] = []

    for raw in cards:
        card = dict(raw)
        title = str(card.get("title") or card.get("name") or "")
        t_low = title.lower()

        # (a) Accessory / Spare-Part Guard
        acc_hit = next(
            (kw for kw in ACCESSORY_KEYWORDS if re.search(rf"\b{re.escape(kw)}s?\b", t_low) and not re.search(rf"\b{re.escape(kw)}s?\b", q_low)),
            None,
        )
        if acc_hit:
            card["filtered_out"] = "accessory"
            card["filter_reason"] = f"accessory keyword '{acc_hit}'"
            filtered_out.append(card)
            continue

        # (b) Implausible Low-Price Outlier Guard (>= 5 priced items, < 25% of median)
        pv = card.get("price_value")
        if median_price and pv is not None and float(pv) < 0.25 * median_price:
            matches_all_nouns = bool(specs["head_nouns"]) and all(n in t_low for n in specs["head_nouns"])
            if not matches_all_nouns:
                card["filtered_out"] = "price_outlier (<25% median)"
                card["filter_reason"] = f"price {pv} < 25% of median {median_price:.2f}"
                filtered_out.append(card)
                continue

        # (c) Query Spec Matcher
        card_specs = extract_query_specs(t_low)
        matched_specs: list[str] = []
        spec_mismatch = False
        for q_num, q_unit in specs["units"]:
            same_unit = [c_num for c_num, c_unit in card_specs["units"] if c_unit == q_unit]
            if same_unit:
                if any(abs(c_num - q_num) < 1e-6 for c_num in same_unit):
                    label = f"{int(q_num) if q_num.is_integer() else q_num}{q_unit}"
                    matched_specs.append(f"{label} ✓")
                else:
                    spec_mismatch = True
                    bad = same_unit[0]
                    bad_lbl = f"{int(bad) if bad.is_integer() else bad}{q_unit}"
                    matched_specs.append(f"{bad_lbl} ✗")
        for mod in specs["modifiers"]:
            if mod in t_low:
                matched_specs.append(f"{mod} ✓")

        card["spec_mismatch"] = spec_mismatch
        card["matched_specs"] = matched_specs
        qualifying.append(card)

    exact_matches = [c for c in qualifying if not c.get("spec_mismatch")]
    return {
        "qualifying": qualifying,
        "exact_matches": exact_matches,
        "filtered_out": filtered_out,
        "median_price": round(median_price, 2) if median_price is not None else None,
        "specs": specs,
    }

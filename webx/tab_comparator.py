"""Smart Cross-Website Tab Comparator & Multi-Factor Reasoning Engine.

Computes a transparent 100-point weighted score per tab/product (Value-for-Specs,
Trust & Reviews weighted by log10(review_count), Dynamic Category Priorities, and
Red Flags / Hidden Costs), then optionally enriches human-like reasoning via
local `bonsai-2:4b` (`think: false`, `num_ctx: 4096`, `keep_alive: "15m"`).
"""

from __future__ import annotations

import json
import math
import re
import urllib.request
from typing import Any, Callable

from webx.pii import redact_pii

_NUM_RE = re.compile(r"[\d,]+(?:\.\d+)?")
_STAR_RE = re.compile(r"(\d(?:\.\d)?)\s*(?:star|\u2605)", re.IGNORECASE)
_CAP_L_RE = re.compile(r"(\d{2,4})\s*(?:l|litre|liter)s?\b", re.IGNORECASE)
_CAP_KG_RE = re.compile(r"(\d+(?:\.\d+)?)\s*kg\b", re.IGNORECASE)
_WARRANTY_RE = re.compile(r"(\d+)\s*(?:yr|year)s?", re.IGNORECASE)


def _parse_num(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    m = _NUM_RE.search(str(val or ""))
    if not m:
        return 0.0
    try:
        return float(m.group(0).replace(",", ""))
    except Exception:
        return 0.0


def _detect_category(items: list[dict[str, Any]]) -> str:
    blob = " ".join(
        f"{it.get('category', '')} {it.get('title', '')} {json.dumps(it.get('key_specs', {}))}"
        for it in items
    ).lower()
    if any(k in blob for k in ("refrigerator", "fridge", "frost free", "single door", "double door")):
        return "Refrigerators"
    if any(k in blob for k in ("washing machine", "washer", "front load", "top load", "spin speed")):
        return "Washing Machines"
    if any(k in blob for k in ("laptop", "macbook", "thinkpad", "ryzen", "intel core", "ssd")):
        return "Laptops"
    if any(k in blob for k in ("smartphone", "iphone", "galaxy", "5g", "snapdragon", "amoled")):
        return "Smartphones"
    if any(k in blob for k in ("headphone", "earbud", "anc", "airpods", "wh-1000")):
        return "Headphones"
    if any(k in blob for k in ("article", "guide", "docs", "wikipedia")):
        return "Articles / Guides"
    return "Products"


def _category_chips(category: str) -> tuple[str, list[dict[str, str]]]:
    if category in ("Refrigerators", "Washing Machines"):
        return (
            "Want me to prioritize 5-star electricity savings, larger family capacity, or lowest total cost?",
            [
                {"id": "best_overall", "label": "Best Overall"},
                {"id": "energy_efficiency", "label": "5-Star Energy"},
                {"id": "capacity_performance", "label": "Max Capacity"},
                {"id": "best_value", "label": "Best Value"},
                {"id": "lowest_cost", "label": "Lowest Cost"},
            ],
        )
    if category in ("Laptops", "Smartphones", "Headphones"):
        return (
            "Should I prioritize raw performance, battery & value, or highest verified rating?",
            [
                {"id": "best_overall", "label": "Best Overall"},
                {"id": "best_value", "label": "Best Value"},
                {"id": "capacity_performance", "label": "Max Performance"},
                {"id": "top_rated", "label": "Top Rated"},
                {"id": "lowest_cost", "label": "Lowest Cost"},
            ],
        )
    return (
        "What matters most for this decision?",
        [
            {"id": "best_overall", "label": "Best Overall"},
            {"id": "best_value", "label": "Best Value"},
            {"id": "top_rated", "label": "Top Rated"},
            {"id": "lowest_cost", "label": "Lowest Cost"},
        ],
    )


def _parse_bought(val: Any) -> int:
    if isinstance(val, (int, float)):
        return max(0, int(val))
    s = str(val or "").strip().lower()
    if not s:
        return 0
    m = re.search(r"(\d+(?:\.\d+)?)\s*([km])?", s)
    if not m:
        return 0
    num = float(m.group(1))
    if m.group(2) == "k":
        num *= 1000.0
    elif m.group(2) == "m":
        num *= 1_000_000.0
    return int(round(num))


def _filter_candidates(
    items: list[dict[str, Any]],
    query: str = "",
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Separate qualifying items from excluded items, recording explicit reasons."""
    q_low = str(query or "").lower()
    q_cap_m = _CAP_KG_RE.search(q_low)
    q_cap_kg = float(q_cap_m.group(1)) if q_cap_m else None

    is_appliance_query = any(k in q_low for k in ("washing machine", "washer", "fridge", "refrigerator", "laptop", "tv"))
    accessory_re = re.compile(r"\b(cover|stand|trolley|inlet\s*pipe|drain\s*pipe|hose|descaler|detergent|filter|cleaner|bracket)\b", re.I)
    mini_washer_re = re.compile(r"\b(mini|portable|folding|foldable|usb\s*power|travel|bucket)\b", re.I)

    prices = sorted(_parse_num(it.get("price_num") or it.get("priceValue") or it.get("price")) for it in items)
    valid_prices = [p for p in prices if p > 0]
    median_p = valid_prices[len(valid_prices) // 2] if valid_prices else 0.0

    qualifying: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, float]] = set()

    for it in items:
        title = str(it.get("title") or "")
        site_low = str(it.get("site") or "").lower()
        price_val = _parse_num(it.get("price_num") or it.get("priceValue") or it.get("price"))
        dedup_key = (site_low, title[:45].lower(), price_val)
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)

        reason = None
        code = None

        is_main_appliance = any(
            k in title.lower()
            for k in ("washing machine", "washer", "top load", "front load", "semi automatic", "semi-automatic", "fully automatic", "refrigerator", "laptop")
        )
        if is_appliance_query and accessory_re.search(title) and not is_main_appliance and (price_val <= 0 or median_p <= 0 or price_val < 0.35 * median_p):
            code = "accessory"
            reason = "Accessory / spare part rather than main product"
        elif q_cap_kg is not None:
            t_cap_m = _CAP_KG_RE.search(title)
            if t_cap_m:
                t_cap = float(t_cap_m.group(1))
                if abs(t_cap - q_cap_kg) > 1.5:
                    code = "wrong_capacity"
                    reason = f"Capacity mismatch (query ~{q_cap_kg:g} kg, item {t_cap:g} kg)"
            elif q_cap_kg >= 4.0 and mini_washer_re.search(title):
                code = "mini_washer"
                reason = f"Mini / portable washer (does not match {q_cap_kg:g} kg query)"

        if reason is None and len(valid_prices) >= 4 and median_p > 0 and price_val > 0:
            if price_val < 0.22 * median_p or price_val > 3.5 * median_p:
                code = "price_outlier"
                reason = f"Price outlier vs median ({it.get('price') or price_val} vs median {int(median_p)})"

        if reason:
            excluded.append({
                "title": redact_pii(title)[:120],
                "price": str(it.get("price") or "—"),
                "site": str(it.get("site") or "Web"),
                "url": str(it.get("url") or ""),
                "code": code,
                "reason": reason,
            })
        else:
            qualifying.append(it)

    if not qualifying and excluded:
        return items, []
    return qualifying, excluded


def _extract_spec_signals(item: dict[str, Any], query_cap_kg: float | None = None) -> dict[str, Any]:
    specs = item.get("key_specs") if isinstance(item.get("key_specs"), dict) else {}
    spec_tokens = item.get("specTokens") if isinstance(item.get("specTokens"), dict) else {}
    specs_text = " ".join(f"{k} {v}" for k, v in specs.items()) + " " + str(item.get("title") or "")
    star_m = _STAR_RE.search(specs_text)
    cap_l_m = _CAP_L_RE.search(specs_text)
    cap_kg_m = _CAP_KG_RE.search(specs_text)
    war_m = _WARRANTY_RE.search(str(specs.get("Warranty") or specs.get("Motor Warranty") or specs_text))

    price_num = _parse_num(item.get("price_num") or item.get("priceValue") or item.get("price"))
    fee_num = _parse_num(item.get("extra_fees"))
    true_price = price_num + fee_num if price_num > 0 else 0.0

    raw_rating = item.get("rating")
    rating = min(5.0, max(0.0, float(raw_rating))) if isinstance(raw_rating, (int, float)) and raw_rating > 0 else (
        min(5.0, max(0.0, _parse_num(raw_rating))) if raw_rating not in (None, "", 0, "0") else None
    )
    raw_reviews = item.get("review_count") if item.get("review_count") is not None else item.get("reviewCount")
    reviews = max(0, int(_parse_num(raw_reviews))) if raw_reviews not in (None, "") else 0
    bought_last_month = _parse_bought(item.get("bought_last_month") or item.get("boughtLastMonth") or item.get("boughtText"))
    discount_pct = min(90.0, max(0.0, _parse_num(item.get("discount_pct"))))
    sponsored = bool(item.get("sponsored", False))
    delivery_text = str(item.get("delivery_text") or item.get("deliveryText") or "").strip()

    cap_kg = spec_tokens.get("capacity_kg") or (float(cap_kg_m.group(1)) if cap_kg_m else None)
    energy_stars = float(spec_tokens.get("star_rating") or (star_m.group(1) if star_m else 0.0))
    load_type = str(spec_tokens.get("load_type") or "").lower()
    if not load_type:
        if "front load" in specs_text.lower():
            load_type = "front load"
        elif "top load" in specs_text.lower():
            load_type = "top load"
        elif "semi" in specs_text.lower():
            load_type = "semi-automatic"
    inverter = bool(spec_tokens.get("inverter")) or bool(re.search(r"\b(inverter|ai\s*ecobubble|direct\s*drive)\b", specs_text, re.I))
    cap_match = bool(query_cap_kg and cap_kg and abs(float(cap_kg) - query_cap_kg) <= 0.5)

    return {
        "price_num": price_num,
        "fee_num": fee_num,
        "true_price": true_price,
        "rating": rating,
        "reviews": reviews,
        "bought_last_month": bought_last_month,
        "discount_pct": discount_pct,
        "sponsored": sponsored,
        "delivery_text": delivery_text,
        "energy_stars": energy_stars,
        "capacity_kg": cap_kg,
        "cap_match": cap_match,
        "load_type": load_type,
        "inverter": inverter,
        "capacity_val": float(cap_l_m.group(1)) if cap_l_m else (float(cap_kg) * 30.0 if cap_kg else 0.0),
        "warranty_years": float(war_m.group(1)) if war_m else 0.0,
        "spec_count": len(specs) + (1 if energy_stars else 0) + (1 if cap_kg else 0) + (1 if load_type else 0) + (1 if inverter else 0),
        "specs": specs,
    }


def _score_items(
    items: list[dict[str, Any]],
    *,
    priority: str,
    custom_preference: str,
    query: str = "",
    price_weight: float | None = None,
) -> list[dict[str, Any]]:
    q_cap_m = _CAP_KG_RE.search(str(query or "").lower())
    query_cap_kg = float(q_cap_m.group(1)) if q_cap_m else None

    signals = [_extract_spec_signals(it, query_cap_kg=query_cap_kg) for it in items]
    valid_prices = [s["true_price"] for s in signals if s["true_price"] > 0]
    min_p = min(valid_prices) if valid_prices else 1.0
    max_p = max(valid_prices) if valid_prices else 1.0
    price_span = max(1.0, max_p - min_p)

    # Bayesian prior C = mean rating of rated candidates (fallback 3.8)
    rated_vals = [s["rating"] for s in signals if s["rating"] is not None and s["rating"] > 0]
    prior_c = (sum(rated_vals) / len(rated_vals)) if rated_vals else 3.8
    m_prior = 50.0

    pref_low = custom_preference.lower()
    budget_m = re.search(r"(?:under|below|max|<=?)\s*(?:rs\.?|inr|₹|\$)?\s*(\d[\d,]*k?)", pref_low)
    budget_cap = 0.0
    if budget_m:
        raw_b = budget_m.group(1).replace(",", "")
        budget_cap = float(raw_b[:-1]) * 1000.0 if raw_b.endswith("k") else float(raw_b)

    scored: list[dict[str, Any]] = []
    for idx, (item, sig) in enumerate(zip(items, signals)):
        # 1. Bayesian Trust (0..38) + bought_last_month volume signal (0..8)
        r_val = sig["rating"]
        v_cnt = sig["reviews"]
        if r_val is not None and r_val > 0:
            bayesian_r = ((v_cnt / (v_cnt + m_prior)) * r_val) + ((m_prior / (v_cnt + m_prior)) * prior_c)
        else:
            bayesian_r = prior_c  # Missing rating gets the prior, not zero and not a boost
        vol_bonus = min(8.0, math.log10(1.0 + sig["bought_last_month"]) * 2.2) if sig["bought_last_month"] > 0 else 0.0
        trust_component = min(100.0, max(0.0, (bayesian_r - 2.5) / 2.5) * 78.0 + min(22.0, vol_bonus * 2.75))

        # 2. Spec Quality & Value per Rupee (0..36)
        star_q = min(1.0, sig["energy_stars"] / 5.0) if sig["energy_stars"] > 0 else 0.4
        cap_q = 1.0 if sig["cap_match"] else (0.75 if sig["capacity_val"] > 0 else 0.45)
        load_q = 0.95 if sig["load_type"] == "front load" else (0.75 if sig["load_type"] == "top load" else 0.55)
        inv_q = 0.15 if sig["inverter"] else 0.0
        war_q = min(1.0, sig["warranty_years"] / 10.0) if sig["warranty_years"] > 0 else 0.3
        spec_quality = min(1.0, 0.30 * star_q + 0.25 * cap_q + 0.20 * load_q + 0.15 * war_q + inv_q)

        price_ratio = (min_p / sig["true_price"]) if (sig["true_price"] > 0 and min_p > 0) else 0.6
        min_max_price = (1.0 - ((sig["true_price"] - min_p) / price_span)) if (sig["true_price"] > 0 and max_p > min_p) else 0.6

        # Priority weights
        w_price, w_trust, w_spec = 0.14, 0.50, 0.36
        if priority == "lowest_cost":
            w_price, w_trust, w_spec = 0.72, 0.16, 0.12
        elif priority == "best_value":
            w_price, w_trust, w_spec = 0.38, 0.30, 0.32
        elif priority == "top_rated":
            w_price, w_trust, w_spec = 0.10, 0.68, 0.22
        elif priority == "energy_efficiency":
            w_price, w_trust, w_spec = 0.15, 0.30, 0.55
            spec_quality = star_q * 0.75 + war_q * 0.25
        elif priority == "capacity_performance":
            w_price, w_trust, w_spec = 0.15, 0.30, 0.55
            spec_quality = min(1.0, (sig["capacity_val"] / 300.0) * 0.7 + load_q * 0.3)

        if price_weight is not None:
            pw = max(0.0, min(1.0, float(price_weight)))
            rem = max(0.05, 1.0 - pw)
            t_ratio = w_trust / max(0.01, w_trust + w_spec)
            w_price = pw
            w_trust = rem * t_ratio
            w_spec = rem * (1.0 - t_ratio)

        price_component = (min_max_price if priority == "lowest_cost" else price_ratio) * 100.0
        spec_component = spec_quality * 100.0

        # Custom preference adjustments
        pref_bonus = 0.0
        if budget_cap > 0 and sig["true_price"] > 0:
            pref_bonus += 10.0 if sig["true_price"] <= budget_cap else -14.0
        if ("5 star" in pref_low or "5-star" in pref_low or "energy" in pref_low) and sig["energy_stars"] >= 5:
            pref_bonus += 10.0
        if "front load" in pref_low or "inverter" in pref_low or "frost free" in pref_low:
            blob = f"{item.get('title', '')} {json.dumps(sig['specs'])}".lower()
            for kw in ("front load", "inverter", "frost free"):
                if kw in pref_low and kw in blob:
                    pref_bonus += 8.0
        if "warranty" in pref_low and sig["warranty_years"] >= 5:
            pref_bonus += 7.0

        # Penalties
        red_flags: list[str] = []
        penalty = 0.0
        if sig["sponsored"]:
            penalty += 6.0
            red_flags.append("Sponsored listing")
        if r_val is None or r_val <= 0:
            penalty += 8.0
            red_flags.append("No rating on card")
        elif 0 < v_cnt < 15:
            penalty += 7.0
            red_flags.append(f"Low sample size ({v_cnt} reviews)")
        if sig["delivery_text"] and re.search(r"unavailable|out of stock|7-10\s*days|2\s*weeks", sig["delivery_text"], re.I):
            penalty += 5.0
            red_flags.append(f"Slow/uncertain delivery ({sig['delivery_text']})")
        if sig["fee_num"] > 0:
            penalty += min(6.0, sig["fee_num"] / 250.0)
            red_flags.append(f"Extra fee ({item.get('extra_fees')})")
        ret_policy = str(sig["specs"].get("Return Policy") or "").lower()
        if "non-returnable" in ret_policy or "no return" in ret_policy:
            penalty += 4.0
            red_flags.append("Strict / non-returnable policy")

        raw_total = (
            w_price * price_component
            + w_trust * trust_component
            + w_spec * spec_component
            + pref_bonus
            - penalty
        )
        final_score = max(5, min(99, int(round(raw_total))))

        why_bullets: list[str] = []
        if r_val is not None and r_val > 0:
            why_bullets.append(
                f"Rated {r_val:.1f}/5 across {v_cnt:,} reviews (Bayesian {bayesian_r:.2f})"
                if v_cnt > 0
                else f"Rated {r_val:.1f}/5"
            )
        if sig["bought_last_month"] > 0:
            why_bullets.append(f"{sig['bought_last_month']:,}+ bought last month")
        if sig["energy_stars"] > 0:
            why_bullets.append(f"{int(sig['energy_stars'])}-Star energy rating")
        if sig["load_type"]:
            why_bullets.append(f"{sig['load_type'].title()}{' · Inverter' if sig['inverter'] else ''}")
        if sig["warranty_years"] > 0 and len(why_bullets) < 3:
            why_bullets.append(f"{int(sig['warranty_years'])}-year warranty")
        if not why_bullets:
            why_bullets.append(f"Listed at {item.get('price') or 'N/A'} on {item.get('site') or 'tab'}")

        tradeoff = red_flags[0] if red_flags else (
            "Slightly higher upfront price for extra specs"
            if sig["true_price"] >= max_p and max_p > min_p
            else "Check seller return window before checkout"
        )

        scored.append({
            "orig_index": idx,
            "item": item,
            "sig": sig,
            "bayesian_rating": round(bayesian_r, 2),
            "score": final_score,
            "why_it_wins": why_bullets[:3],
            "tradeoffs": tradeoff,
        })

    scored.sort(key=lambda s: (-s["score"], s["sig"]["true_price"] or 1e12, s["orig_index"]))
    return scored


def _build_spec_matrix(ranked_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    tab_ids = [r["tabId"] for r in ranked_items]

    # Price row (lowest > 0 wins)
    price_vals = [(r["tabId"], _parse_num(r.get("price_num") or r.get("price")), r.get("price") or "—") for r in ranked_items]
    pos_prices = [p for p in price_vals if p[1] > 0]
    win_price_id = min(pos_prices, key=lambda x: x[1])[0] if pos_prices else None
    rows.append({
        "label": "Price",
        "winner_tab_id": win_price_id,
        "values": [{"tabId": tid, "value": disp, "is_winner": tid == win_price_id} for tid, _, disp in price_vals],
    })

    # Rating row (highest weighted wins)
    rat_vals = [
        (
            r["tabId"],
            _parse_num(r.get("rating")) * math.log10(_parse_num(r.get("review_count")) + 10),
            f"{r.get('rating')}/5 ({r.get('review_count') or 0})" if r.get("rating") else "—",
        )
        for r in ranked_items
    ]
    pos_rats = [rv for rv in rat_vals if rv[1] > 0]
    win_rat_id = max(pos_rats, key=lambda x: x[1])[0] if pos_rats else None
    rows.append({
        "label": "Rating",
        "winner_tab_id": win_rat_id,
        "values": [{"tabId": tid, "value": disp, "is_winner": tid == win_rat_id} for tid, _, disp in rat_vals],
    })

    # Dynamic key_specs union (up to 5 top spec keys)
    spec_keys: list[str] = []
    for r in ranked_items:
        ks = r.get("key_specs") if isinstance(r.get("key_specs"), dict) else {}
        for k in ks.keys():
            if k not in spec_keys:
                spec_keys.append(k)
            if len(spec_keys) >= 5:
                break
        if len(spec_keys) >= 5:
            break

    for k in spec_keys:
        vals = []
        numeric_candidates = []
        for r in ranked_items:
            ks = r.get("key_specs") if isinstance(r.get("key_specs"), dict) else {}
            v = str(ks.get(k) or "—")
            vals.append({"tabId": r["tabId"], "value": v, "is_winner": False})
            n = _parse_num(v)
            if n > 0:
                numeric_candidates.append((r["tabId"], n))
        win_id = max(numeric_candidates, key=lambda x: x[1])[0] if len(numeric_candidates) >= 2 else None
        for v in vals:
            v["is_winner"] = (v["tabId"] == win_id)
        rows.append({"label": k, "winner_tab_id": win_id, "values": vals})

    return rows


def _ollama_chat(prompt: str, *, model: str = "bonsai-2:4b", timeout: float = 4.5) -> str:
    payload = {
        "model": model,
        "think": False,
        "stream": False,
        "keep_alive": "15m",
        "options": {"num_ctx": 4096, "num_predict": 420, "temperature": 0.2},
        "messages": [{"role": "user", "content": prompt}],
    }
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return str(((data.get("message") or {}) if isinstance(data, dict) else {}).get("content") or "")


def _parse_json_obj(raw: str) -> dict[str, Any] | None:
    text = str(raw or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    s, e = text.find("{"), text.rfind("}")
    if s < 0 or e <= s:
        return None
    try:
        obj = json.loads(text[s : e + 1])
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def compare_tabs_with_reasoning(
    *,
    items: list[dict[str, Any]],
    priority: str = "best_overall",
    custom_preference: str = "",
    chat_fn: Callable[[str], str] | None = None,
    model: str = "bonsai-2:4b",
    query: str = "",
    price_weight: float | None = None,
) -> dict[str, Any]:
    """Score, rank, and generate reasoning + spec matrix across selected open tabs."""
    clean_items = [it for it in (items or []) if isinstance(it, dict)]
    if not clean_items:
        return {
            "ok": False,
            "error": "No comparable tabs selected.",
            "detected_category": "Products",
            "rankings": [],
            "excluded": [],
            "spec_matrix": [],
        }

    qualifying_items, excluded_items = _filter_candidates(clean_items, query=query)
    category = _detect_category(qualifying_items)
    default_q, chips = _category_chips(category)
    scored = _score_items(
        qualifying_items,
        priority=priority,
        custom_preference=custom_preference,
        query=query,
        price_weight=price_weight,
    )

    badges_by_rank = {
        1: "🏆 Best Overall",
        2: "🥈 Best Runner-Up",
        3: "🥉 Solid Contender",
    }
    if priority == "energy_efficiency":
        badges_by_rank[1] = "⚡ Best Energy Saver"
    elif priority == "lowest_cost":
        badges_by_rank[1] = "💰 Best Budget Pick"
    elif priority == "best_value":
        badges_by_rank[1] = "✨ Best Value"

    rankings: list[dict[str, Any]] = []
    raw_for_matrix: list[dict[str, Any]] = []
    for idx, entry in enumerate(scored, start=1):
        it = entry["item"]
        tab_id = it.get("tabId")
        site = redact_pii(str(it.get("site") or "Web"))[:32]
        title = redact_pii(str(it.get("title") or "Untitled"))[:120]
        price_str = str(it.get("price") or "—")
        best_for = (
            "Best overall balance of specs, trust, and price"
            if idx == 1
            else ("Strong alternative if #1 is out of stock or over budget" if idx == 2 else "Viable backup option")
        )
        rankings.append({
            "rank": idx,
            "tabId": tab_id,
            "site": site,
            "title": title,
            "url": str(it.get("url") or ""),
            "image_url": str(it.get("image_url") or ""),
            "price": price_str,
            "price_num": entry["sig"]["price_num"],
            "rating": entry["sig"]["rating"],
            "bayesian_rating": entry["bayesian_rating"],
            "review_count": entry["sig"]["reviews"],
            "bought_last_month": entry["sig"]["bought_last_month"],
            "delivery_text": entry["sig"]["delivery_text"],
            "sponsored": entry["sig"]["sponsored"],
            "score": entry["score"],
            "badge": badges_by_rank.get(idx, f"#{idx} Option"),
            "why_it_wins": entry["why_it_wins"],
            "tradeoffs": entry["tradeoffs"],
            "best_for": best_for,
            "key_specs": entry["sig"]["specs"],
        })
        raw_for_matrix.append({**it, "tabId": tab_id, "price_num": entry["sig"]["price_num"]})

    # Optional LLM reasoning refinement via bonsai-2:4b
    used_fallback = False
    follow_up_q = default_q
    caller = chat_fn or (lambda p: _ollama_chat(p, model=model))
    try:
        compact = [
            {
                "rank": r["rank"],
                "tabId": r["tabId"],
                "site": r["site"],
                "title": r["title"],
                "price": r["price"],
                "rating": r["rating"],
                "reviews": r["review_count"],
                "score": r["score"],
                "specs": r["key_specs"],
            }
            for r in rankings[:5]
        ]
        prompt = (
            f"You are comparing {len(compact)} {category}. User priority: {priority}. "
            f"Custom preference: {custom_preference or 'none'}.\n"
            "Return ONLY valid JSON:\n"
            '{"follow_up_question": str, "items": [{"tabId": any, "why_it_wins": [str, str], "tradeoffs": str, "best_for": str}]}\n'
            f"Items:\n{json.dumps(compact)}\n"
        )
        llm_obj = _parse_json_obj(caller(prompt))
        if not llm_obj:
            raise ValueError("Invalid JSON")
        if llm_obj.get("follow_up_question"):
            follow_up_q = redact_pii(str(llm_obj["follow_up_question"]))[:160]
        by_tid = {str(x.get("tabId")): x for x in (llm_obj.get("items") or []) if isinstance(x, dict)}
        for r in rankings:
            hit = by_tid.get(str(r["tabId"]))
            if not hit:
                continue
            if isinstance(hit.get("why_it_wins"), list) and hit["why_it_wins"]:
                r["why_it_wins"] = [redact_pii(str(b))[:120] for b in hit["why_it_wins"][:3]]
            if hit.get("tradeoffs"):
                r["tradeoffs"] = redact_pii(str(hit["tradeoffs"]))[:120]
            if hit.get("best_for"):
                r["best_for"] = redact_pii(str(hit["best_for"]))[:90]
    except Exception:
        used_fallback = True

    spec_matrix = _build_spec_matrix(raw_for_matrix[:5])
    top = rankings[0]

    # Column winners for UI table highlighting
    priced_rows = [r for r in rankings if r["price_num"] > 0]
    best_price_row = min(priced_rows, key=lambda r: r["price_num"]) if priced_rows else None
    rated_rows = [r for r in rankings if r["rating"] is not None and r["rating"] > 0]
    best_rating_row = max(rated_rows, key=lambda r: (r["bayesian_rating"], r["review_count"])) if rated_rows else None
    column_winners = {
        "price": best_price_row["tabId"] if best_price_row else None,
        "rating": best_rating_row["tabId"] if best_rating_row else None,
        "score": top["tabId"],
    }

    n_total = max(1, len(qualifying_items))
    null_rates = {
        "rating": round(sum(1 for e in scored if e["sig"]["rating"] is None) / n_total, 2),
        "review_count": round(sum(1 for e in scored if e["sig"]["reviews"] == 0) / n_total, 2),
        "bought_last_month": round(sum(1 for e in scored if e["sig"]["bought_last_month"] == 0) / n_total, 2),
        "delivery_text": round(sum(1 for e in scored if not e["sig"]["delivery_text"]) / n_total, 2),
    }

    verdict_spoken = (
        f"Out of {len(rankings)} {category.lower()}, {top['site']} wins at {top['score']} out of 100 "
        f"for {top['price']}. {top['why_it_wins'][0] if top['why_it_wins'] else ''}"
    ).strip()

    return {
        "ok": True,
        "detected_category": category,
        "priority": priority,
        "custom_preference": custom_preference,
        "follow_up_question": follow_up_q,
        "suggested_chips": chips,
        "rankings": rankings,
        "excluded": excluded_items,
        "column_winners": column_winners,
        "null_rates": null_rates,
        "spec_matrix": spec_matrix,
        "verdict_spoken": verdict_spoken,
        "fallback_used": used_fallback,
    }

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


def _extract_spec_signals(item: dict[str, Any]) -> dict[str, Any]:
    specs = item.get("key_specs") if isinstance(item.get("key_specs"), dict) else {}
    specs_text = " ".join(f"{k} {v}" for k, v in specs.items()) + " " + str(item.get("title") or "")
    star_m = _STAR_RE.search(specs_text)
    cap_l_m = _CAP_L_RE.search(specs_text)
    cap_kg_m = _CAP_KG_RE.search(specs_text)
    war_m = _WARRANTY_RE.search(str(specs.get("Warranty") or specs.get("Motor Warranty") or specs_text))

    price_num = _parse_num(item.get("price_num") or item.get("price"))
    fee_num = _parse_num(item.get("extra_fees"))
    true_price = price_num + fee_num if price_num > 0 else 0.0
    rating = min(5.0, max(0.0, _parse_num(item.get("rating"))))
    reviews = max(0, int(_parse_num(item.get("review_count"))))
    discount_pct = min(90.0, max(0.0, _parse_num(item.get("discount_pct"))))

    return {
        "price_num": price_num,
        "fee_num": fee_num,
        "true_price": true_price,
        "rating": rating,
        "reviews": reviews,
        "discount_pct": discount_pct,
        "energy_stars": float(star_m.group(1)) if star_m else 0.0,
        "capacity_val": float(cap_l_m.group(1)) if cap_l_m else (float(cap_kg_m.group(1)) * 30.0 if cap_kg_m else 0.0),
        "warranty_years": float(war_m.group(1)) if war_m else 0.0,
        "spec_count": len(specs),
        "specs": specs,
    }


def _score_items(
    items: list[dict[str, Any]],
    *,
    priority: str,
    custom_preference: str,
) -> list[dict[str, Any]]:
    signals = [_extract_spec_signals(it) for it in items]
    valid_prices = [s["true_price"] for s in signals if s["true_price"] > 0]
    min_p = min(valid_prices) if valid_prices else 1.0
    max_p = max(valid_prices) if valid_prices else 1.0
    price_span = max(1.0, max_p - min_p)

    pref_low = custom_preference.lower()
    budget_m = re.search(r"(?:under|below|max|<=?)\s*(?:rs\.?|inr|₹|\$)?\s*(\d[\d,]*k?)", pref_low)
    budget_cap = 0.0
    if budget_m:
        raw_b = budget_m.group(1).replace(",", "")
        budget_cap = float(raw_b[:-1]) * 1000.0 if raw_b.endswith("k") else float(raw_b)

    scored: list[dict[str, Any]] = []
    for idx, (item, sig) in enumerate(zip(items, signals)):
        # 1. Price / Value component (0..30) using relative price ratio (not harsh 0..1 min-max)
        if sig["true_price"] > 0 and min_p > 0:
            price_norm = min(1.0, min_p / sig["true_price"])
        else:
            price_norm = 0.6
        spec_richness = min(1.0, sig["spec_count"] / 6.0)
        value_score = (price_norm * 14.0) + (spec_richness * 14.0) + (sig["discount_pct"] * 0.08)

        # 2. Trust & Reviews (0..32) weighted by log10(review_count + 1)
        # A 5.0 with 2 reviews gets log10(3)=0.48 -> ~12/32, whereas 4.4 with 4000 reviews gets log10(4001)=3.6 -> ~30/32.
        review_weight = min(1.0, math.log10(sig["reviews"] + 1) / 3.5) if sig["reviews"] > 0 else 0.15
        rating_norm = sig["rating"] / 5.0 if sig["rating"] > 0 else 0.55
        trust_score = 32.0 * (0.30 * rating_norm + 0.70 * rating_norm * review_weight)

        # 3. Category Priorities (0..34)
        energy_norm = min(1.0, sig["energy_stars"] / 5.0) if sig["energy_stars"] > 0 else 0.35
        cap_norm = min(1.0, sig["capacity_val"] / 300.0) if sig["capacity_val"] > 0 else 0.4
        war_norm = min(1.0, sig["warranty_years"] / 10.0) if sig["warranty_years"] > 0 else 0.3
        cat_score = 12.0 * energy_norm + 12.0 * cap_norm + 10.0 * war_norm

        # Dynamic priority adjustments
        if priority == "lowest_cost":
            min_max_norm = (1.0 - ((sig["true_price"] - min_p) / price_span)) if (sig["true_price"] > 0 and max_p > min_p) else 0.6
            value_score = min_max_norm * 44.0 + spec_richness * 5.0
            cat_score *= 0.55
        elif priority == "best_value":
            value_score = price_norm * 22.0 + spec_richness * 18.0
        elif priority == "energy_efficiency":
            value_score = price_norm * 8.0 + spec_richness * 10.0
            cat_score = 30.0 * energy_norm + 8.0 * war_norm + 4.0 * cap_norm
        elif priority == "capacity_performance":
            value_score = price_norm * 8.0 + spec_richness * 10.0
            cat_score = 26.0 * cap_norm + 8.0 * war_norm + 4.0 * energy_norm
        elif priority == "top_rated":
            trust_score *= 1.35

        # Custom preference adjustments
        pref_bonus = 0.0
        if budget_cap > 0 and sig["true_price"] > 0:
            pref_bonus += 10.0 if sig["true_price"] <= budget_cap else -14.0
        if ("5 star" in pref_low or "5-star" in pref_low or "energy" in pref_low) and sig["energy_stars"] >= 5:
            pref_bonus += 10.0
        if ("front load" in pref_low or "inverter" in pref_low or "frost free" in pref_low):
            blob = f"{item.get('title', '')} {json.dumps(sig['specs'])}".lower()
            for kw in ("front load", "inverter", "frost free"):
                if kw in pref_low and kw in blob:
                    pref_bonus += 8.0
        if ("warranty" in pref_low) and sig["warranty_years"] >= 5:
            pref_bonus += 7.0

        # 4. Red Flags / Hidden Costs penalty (0..-16)
        red_flags: list[str] = []
        penalty = 0.0
        if 0 < sig["reviews"] < 15:
            penalty += 5.0
            red_flags.append(f"Low sample size ({sig['reviews']} reviews)")
        elif sig["reviews"] == 0 and sig["rating"] == 0:
            penalty += 4.0
            red_flags.append("No verified ratings found")
        if sig["fee_num"] > 0:
            penalty += min(6.0, sig["fee_num"] / 250.0)
            red_flags.append(f"Extra fee ({item.get('extra_fees')})")
        if sig["warranty_years"] == 0 and sig["spec_count"] > 0:
            penalty += 2.0
            red_flags.append("Warranty duration not stated")
        ret_policy = str(sig["specs"].get("Return Policy") or "").lower()
        if "non-returnable" in ret_policy or "no return" in ret_policy:
            penalty += 4.0
            red_flags.append("Strict / non-returnable policy")

        raw_total = value_score + trust_score + cat_score + pref_bonus - penalty + 10.0
        final_score = max(18, min(98, int(round(raw_total))))

        # Build concrete bullets from extracted data
        why_bullets: list[str] = []
        if sig["rating"] > 0:
            why_bullets.append(
                f"Rated {sig['rating']:.1f}/5 across {sig['reviews']:,} reviews"
                if sig["reviews"] > 0
                else f"Rated {sig['rating']:.1f}/5"
            )
        if sig["energy_stars"] > 0:
            why_bullets.append(f"{int(sig['energy_stars'])}-Star energy rating")
        if sig["warranty_years"] > 0:
            why_bullets.append(f"{int(sig['warranty_years'])}-year motor/compressor warranty")
        for k, v in list(sig["specs"].items())[:3]:
            if len(why_bullets) >= 3:
                break
            entry = f"{k}: {v}"
            if entry not in why_bullets:
                why_bullets.append(entry)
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
) -> dict[str, Any]:
    """Score, rank, and generate reasoning + spec matrix across selected open tabs."""
    clean_items = [it for it in (items or []) if isinstance(it, dict)]
    if not clean_items:
        return {
            "ok": False,
            "error": "No comparable tabs selected.",
            "detected_category": "Products",
            "rankings": [],
            "spec_matrix": [],
        }

    category = _detect_category(clean_items)
    default_q, chips = _category_chips(category)
    scored = _score_items(clean_items, priority=priority, custom_preference=custom_preference)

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
            "review_count": entry["sig"]["reviews"],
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
        "spec_matrix": spec_matrix,
        "verdict_spoken": verdict_spoken,
        "fallback_used": used_fallback,
    }

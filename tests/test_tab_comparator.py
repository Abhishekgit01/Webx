"""Unit tests for Smart Cross-Website Tab Comparator (`webx/tab_comparator.py`)."""

from __future__ import annotations

import json
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.tab_comparator import compare_tabs_with_reasoning
from webx.voice_router import route_voice_utterance


def test_comparator_trust_weighting_and_priority_shift():
    items = [
        {
            "tabId": 101,
            "site": "Amazon.in",
            "title": "Cheap Washer 6kg 3 Star",
            "price": "₹16,990",
            "price_num": 16990,
            "rating": 5.0,
            "review_count": 2,
            "category": "Washing Machine",
            "key_specs": {"Capacity": "6 kg", "Energy Rating": "3 Star", "Warranty": "2 Years"},
        },
        {
            "tabId": 102,
            "site": "Flipkart",
            "title": "LG 7 kg 5 Star Inverter Front Load Washing Machine",
            "price": "₹24,990",
            "price_num": 24990,
            "rating": 4.4,
            "review_count": 4200,
            "category": "Washing Machine",
            "key_specs": {"Capacity": "7 kg", "Energy Rating": "5 Star", "Type": "Front Load", "Warranty": "10 Years"},
        },
    ]

    # Default best_overall: 4.4 with 4,200 reviews + 5 Star + 10yr warranty beats 5.0 with 2 reviews!
    res = compare_tabs_with_reasoning(
        items=items,
        priority="best_overall",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert res["ok"] is True
    assert res["detected_category"] == "Washing Machines"
    assert res["rankings"][0]["tabId"] == 102
    assert res["rankings"][0]["rank"] == 1
    assert res["rankings"][0]["score"] > res["rankings"][1]["score"]
    assert len(res["spec_matrix"]) >= 3

    # Priority shift to lowest_cost flips winner to #101
    res_budget = compare_tabs_with_reasoning(
        items=items,
        priority="lowest_cost",
        custom_preference="under 20000",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert res_budget["rankings"][0]["tabId"] == 101


def test_comparator_llm_enrichment_and_voice_route():
    items = [
        {"tabId": 1, "site": "Croma", "title": "Samsung 253L 3 Star Fridge", "price": "₹24,490", "price_num": 24490, "rating": 4.3, "review_count": 500, "key_specs": {"Capacity": "253L", "Energy Rating": "3 Star"}},
        {"tabId": 2, "site": "Amazon.in", "title": "Whirlpool 265L 5 Star Fridge", "price": "₹26,990", "price_num": 26990, "rating": 4.5, "review_count": 1200, "key_specs": {"Capacity": "265L", "Energy Rating": "5 Star"}},
    ]
    res = compare_tabs_with_reasoning(
        items=items,
        priority="energy_efficiency",
        chat_fn=lambda _p: json.dumps({
            "follow_up_question": "Prefer 5-star savings or lowest upfront price?",
            "items": [
                {"tabId": 2, "why_it_wins": ["5-Star efficiency", "Larger 265L capacity"], "tradeoffs": "Costs ₹2,500 more", "best_for": "Families wanting low electricity bills"},
            ],
        }),
    )
    assert res["ok"] is True
    assert res["fallback_used"] is False
    assert res["rankings"][0]["tabId"] == 2
    assert "5-Star efficiency" in res["rankings"][0]["why_it_wins"]

    r1 = route_voice_utterance("compare my tabs")
    assert r1["ok"] is True and r1["params"]["command"] == "compare_tabs"
    r2 = route_voice_utterance("which one is best")
    assert r2["ok"] is True and r2["params"]["command"] == "compare_tabs"


def test_bridge_tabs_compare_endpoint(tmp_path):
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/tabs/compare",
            data=json.dumps({
                "priority": "best_overall",
                "items": [
                    {"tabId": 11, "site": "Amazon.in", "title": "Bosch 7 kg Front Load", "price": "₹29,990", "price_num": 29990, "rating": 4.5, "review_count": 2100, "key_specs": {"Capacity": "7 kg", "Energy Rating": "5 Star"}},
                    {"tabId": 12, "site": "Flipkart", "title": "IFB 6 kg Top Load", "price": "₹18,490", "price_num": 18490, "rating": 4.1, "review_count": 120, "key_specs": {"Capacity": "6 kg", "Energy Rating": "3 Star"}},
                ],
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        assert body["ok"] is True
        assert len(body["rankings"]) == 2
        assert body["rankings"][0]["tabId"] == 11
    finally:
        server.shutdown()
        server.server_close()


def test_amazon_cards_bayesian_quality_exclusions_and_prior():
    items = [
        {
            "tabId": 1,
            "site": "amazon.in",
            "title": "BudgetWash 7 kg 3 Star Semi-Automatic Washing Machine",
            "price": "₹12,990",
            "price_num": 12990,
            "rating": 3.4,
            "review_count": 40,
            "bought_last_month": 100,
        },
        {
            "tabId": 2,
            "site": "amazon.in",
            "title": "LG 7 kg 5 Star Inverter Direct Drive Front Load Washing Machine",
            "price": "₹26,990",
            "price_num": 26990,
            "rating": 4.3,
            "review_count": 3000,
            "bought_last_month": 1000,
        },
        {
            "tabId": 3,
            "site": "amazon.in",
            "title": "NewBrand 7 kg 4 Star Top Load Washing Machine",
            "price": "₹19,990",
            "price_num": 19990,
            "rating": 5.0,
            "review_count": 2,
        },
        {
            "tabId": 4,
            "site": "amazon.in",
            "title": "Unrated 7 kg 4 Star Top Load Washing Machine",
            "price": "₹18,990",
            "price_num": 18990,
            "rating": None,
            "review_count": 0,
        },
        {
            "tabId": 5,
            "site": "amazon.in",
            "title": "Waterproof Washing Machine Cover for 7 kg",
            "price": "₹499",
            "price_num": 499,
            "rating": 4.5,
            "review_count": 500,
        },
        {
            "tabId": 6,
            "site": "amazon.in",
            "title": "Samsung 10 kg 5 Star Front Load Washing Machine",
            "price": "₹39,990",
            "price_num": 39990,
            "rating": 4.4,
            "review_count": 800,
        },
    ]

    res = compare_tabs_with_reasoning(
        items=items,
        priority="best_overall",
        query="7kg washing machine",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert res["ok"] is True
    assert res["fallback_used"] is True
    # #1 must be the 4.3★/3,000-review LG, NOT the cheaper 3.4★/40-review or 5.0★/2-review item
    assert res["rankings"][0]["tabId"] == 2
    assert res["rankings"][1]["tabId"] != 3  # 5.0★/2-review does not beat established items or gets penalized
    assert res["rankings"][0]["tabId"] != 1
    assert all(r["tabId"] != 3 for r in res["rankings"][:1])

    # Missing-rating item gets the prior (not 0 and not > max rated)
    unrated = next(r for r in res["rankings"] if r["tabId"] == 4)
    assert 3.0 <= unrated["bayesian_rating"] <= 4.6

    # Exclusions carry explicit reasons
    assert len(res["excluded"]) == 2
    assert all(ex.get("reason") for ex in res["excluded"])

    # lowest_cost puts the cheap one (#1) first
    res_low = compare_tabs_with_reasoning(
        items=items,
        priority="lowest_cost",
        query="7kg washing machine",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert res_low["rankings"][0]["tabId"] == 1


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

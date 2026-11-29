"""Unit tests for Step 1D: search query extraction, accessory/outlier/spec filters, and cross-tab ranking."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from webx.loop import plan_goal
from webx.search_flow import compare_search_tabs, extract_search_query, rank_search_results


def test_extract_search_query_from_urls_and_dom():
    assert extract_search_query("https://www.amazon.in/s?k=washing+machine+7kg&ref=nb_sb_noss") == "washing machine 7kg"
    assert extract_search_query("https://www.ebay.com/sch/i.html?_nkw=washing+machine+7kg") == "washing machine 7kg"
    assert extract_search_query("https://www.flipkart.com/search?q=washing+machine+7kg") == "washing machine 7kg"
    dom_html = '<html><body><input role="searchbox" value="washing machine 7kg" /></body></html>'
    assert extract_search_query("https://shop.example/search", dom_html) == "washing machine 7kg"
    heading_html = "<html><body><h1>Showing results for \"washing machine 7kg\"</h1></body></html>"
    assert extract_search_query("https://shop.example/results", heading_html) == "washing machine 7kg"


def _card(title: str, price_val: float, rating: float, reviews: int, currency: str = "INR"):
    return {
        "title": title,
        "price": f"₹{price_val:,.0f}",
        "price_value": price_val,
        "currency": currency,
        "availability": "InStock",
        "rating": rating,
        "review_count": reviews,
        "tier": "listing",
        "confidence": "medium",
        "source_evidence": {"url": "https://shopa.example/s"},
    }


def test_accessory_outlier_and_spec_mismatch_filters():
    cards = [
        _card("Washing Machine Cover 7kg Waterproof", 249, 4.7, 900),
        _card("Washing Machine Stand Heavy Duty", 499, 4.6, 500),
        _card("BrandX 6kg Washing Machine Semi Automatic", 11990, 4.2, 210),
        _card("LG 7kg Front Load Washing Machine", 24500, 4.6, 1200),
        _card("Samsung 7kg EcoBubble Washing Machine", 22990, 4.5, 850),
        _card("Whirlpool 7kg Top Load Washing Machine", 16490, 4.3, 420),
        _card("IFB 7kg Front Load Washing Machine", 23990, 4.4, 310),
        _card("Bosch 8kg Front Load Washing Machine", 31990, 4.7, 600),
    ]
    res = rank_search_results(cards, query="washing machine 7kg")

    filtered_titles = {c["title"]: c["filtered_out"] for c in res["filtered_out"]}
    assert filtered_titles["Washing Machine Cover 7kg Waterproof"] == "accessory"
    assert filtered_titles["Washing Machine Stand Heavy Duty"] == "accessory"

    mismatch_titles = {c["title"] for c in res["spec_mismatches"]}
    assert "BrandX 6kg Washing Machine Semi Automatic" in mismatch_titles
    assert "Bosch 8kg Front Load Washing Machine" in mismatch_titles

    badges = res["badges"]
    assert "7kg" in badges["lowest_price"]["title"].lower()
    assert badges["lowest_price"]["price_value"] == 16490
    assert "7kg" in badges["best_rated_adjusted"]["title"].lower()
    assert "7kg" in badges["best_value"]["title"].lower()


def test_price_outlier_guard_below_25_percent_median():
    cards = [
        _card("Mystery Drum Cleaner Gadget", 199, 4.9, 50),  # accessory + outlier
        _card("Tiny Plastic Toy Washer", 399, 4.8, 100),  # <25% median (~22k) and missing head nouns
        _card("Model A 7kg Washing Machine", 20000, 4.3, 200),
        _card("Model B 7kg Washing Machine", 22000, 4.5, 400),
        _card("Model C 7kg Washing Machine", 23000, 4.4, 300),
        _card("Model D 7kg Washing Machine", 24000, 4.2, 150),
    ]
    res = rank_search_results(cards, query="washing machine 7kg")
    filtered = {c["title"]: c["filtered_out"] for c in res["filtered_out"]}
    assert filtered["Mystery Drum Cleaner Gadget"] == "accessory"
    assert filtered["Tiny Plastic Toy Washer"] == "price_outlier (<25% median)"


def test_cross_tab_search_comparison_flags_cross_retailer():
    tab1 = {
        "tab_id": 1,
        "site": "shopa.example",
        "cards": [
            _card("LG 7kg Washing Machine", 24500, 4.6, 1200),
            _card("Whirlpool 7kg Washing Machine", 16490, 4.3, 420),
        ],
    }
    tab2_cards = [
        {**_card("Samsung 7kg Washing Machine", 15490, 4.7, 950), "source_evidence": {"url": "https://shopb.example/s"}},
    ]
    out = compare_search_tabs([tab1, {"tab_id": 2, "site": "shopb.example", "cards": tab2_cards}], query="washing machine 7kg")
    assert len(out["per_tab_winners"]) == 2
    assert out["unified"]["cross_retailer_warning"] is True
    assert out["unified"]["badges"]["best_value"]["site"] == "shopb.example"


def test_loop_planner_includes_compare_search_template():
    plan = plan_goal(
        "Compare this search across open tabs",
        [],
        current_url="https://www.amazon.in/s?k=washing+machine+7kg",
    )
    assert plan.planner_source == "template:compare_search"
    assert plan.steps[0].action == "search_compare"
    assert plan.steps[0].value == "washing machine 7kg"

"""Unit tests for 1-Click Smart Tab Organizer: categorization, singletons, and duplicates."""

from __future__ import annotations

from webx.tab_organizer import (
    GROUP_COLORS,
    classify_tab,
    is_organizable_tab,
    normalize_tab_url,
    plan_tab_organization,
)


def test_classify_tab_categories():
    assert classify_tab("https://www.amazon.in/dp/B08L5VJYV7", "Sony Headphones") == "Shopping"
    assert classify_tab("https://shop.example/search?k=laptop", "Laptops") == "Shopping"
    assert classify_tab("https://docs.google.com/forms/d/e/1FAIpQL/viewform", "Job Application") == "Forms & Portals"
    assert classify_tab("https://example.com/checkout", "Checkout") == "Forms & Portals"
    assert classify_tab("https://en.wikipedia.org/wiki/Binary_tree", "Binary tree") == "Study & Docs"
    assert classify_tab("https://github.com/python/cpython", "cpython") == "Study & Docs"
    assert classify_tab("https://example.com/privacy-policy", "Privacy Policy") == "Study & Docs"
    assert classify_tab("https://www.youtube.com/watch?v=abc", "Lecture") == "Media"
    assert classify_tab("https://open.spotify.com/track/123", "Focus Mix") == "Media"
    assert classify_tab("https://news.ycombinator.com/", "Hacker News") == "Other"


def test_normalize_tab_url_and_eligibility():
    assert normalize_tab_url("https://example.com/page/#section") == "https://example.com/page"
    assert normalize_tab_url("https://example.com/page/") == "https://example.com/page"
    assert is_organizable_tab({"id": 1, "url": "https://example.com", "pinned": False}) is True
    assert is_organizable_tab({"id": 2, "url": "https://example.com", "pinned": True}) is False
    assert is_organizable_tab({"id": 3, "url": "chrome://extensions", "pinned": False}) is False


def test_plan_tab_organization_groups_singletons_and_duplicates():
    tabs = [
        {"id": 1, "url": "https://www.amazon.in/dp/B08L5VJYV7", "title": "Amazon Headphones", "pinned": False},
        {"id": 2, "url": "https://www.flipkart.com/search?k=headphones", "title": "Flipkart Search", "pinned": False},
        {"id": 3, "url": "https://en.wikipedia.org/wiki/Tree", "title": "Tree - Wikipedia", "pinned": False},
        {"id": 4, "url": "https://github.com/org/repo", "title": "GitHub Repo", "pinned": False},
        # Duplicate of tab 3 (trailing slash + #hash)
        {"id": 5, "url": "https://en.wikipedia.org/wiki/Tree/#History", "title": "Tree - Wikipedia", "pinned": False},
        # Singleton form (only 1 tab -> should NOT create a group)
        {"id": 6, "url": "https://docs.google.com/forms/d/e/abc/viewform", "title": "Application Form", "pinned": False},
        # Pinned tab (ignored)
        {"id": 7, "url": "https://www.youtube.com/watch?v=1", "title": "Music", "pinned": True},
    ]

    plan = plan_tab_organization(tabs)
    assert plan["total_scanned"] == 6
    assert plan["tabs_grouped"] == 4
    assert len(plan["duplicates"]) == 1
    assert plan["duplicates"][0]["tabId"] == 5

    by_title = {g["title"]: g for g in plan["groups"]}
    assert set(by_title.keys()) == {"Shopping", "Study & Docs"}
    assert by_title["Shopping"]["color"] == GROUP_COLORS["Shopping"] == "green"
    assert by_title["Shopping"]["tabIds"] == [1, 2]
    assert by_title["Study & Docs"]["color"] == GROUP_COLORS["Study & Docs"] == "blue"
    assert by_title["Study & Docs"]["tabIds"] == [3, 4]

    # Singleton form stays ungrouped
    assert len(plan["singletons"]) == 1
    assert plan["singletons"][0]["tabId"] == 6

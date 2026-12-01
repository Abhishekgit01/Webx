"""Unit tests for 0-based target index & stable label/nearbyText resolution."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RESOLVER_JS = ROOT / "webx-extension" / "target_resolver.js"


def _run_resolver(map_entries: list[dict], query: dict, url: str = "https://www.saucedemo.com/inventory.html") -> dict:
    script = (
        f"const {{ resolveElementFromMap }} = require({json.dumps(str(RESOLVER_JS))});\n"
        f"const entries = {json.dumps(map_entries)};\n"
        f"const query = {json.dumps(query)};\n"
        f"const res = resolveElementFromMap(entries, query, {json.dumps(url)});\n"
        "console.log(JSON.stringify(res));\n"
    )
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(proc.stdout.strip().splitlines()[-1])


def _saucedemo_inventory_fixture() -> list[dict]:
    items = [
        ("Sauce Labs Backpack", "$29.99"),
        ("Sauce Labs Bike Light", "$9.99"),
        ("Sauce Labs Bolt T-Shirt", "$15.99"),
        ("Sauce Labs Fleece Jacket", "$49.99"),
        ("Sauce Labs Onesie", "$7.99"),
        ("Test.allTheThings() T-Shirt (Red)", "$15.99"),
    ]
    entries = [
        {"index": 0, "ref": "e1", "role": "button", "name": "Open Menu", "nearbyText": "Swag Labs", "el": {"id": "menu"}},
        {"index": 1, "ref": "e2", "role": "link", "name": "1", "nearbyText": "shopping_cart_link", "el": {"id": "cart"}},
    ]
    for idx, (title, price) in enumerate(items):
        entries.append({
            "index": len(entries),
            "ref": f"e{len(entries) + 1}",
            "role": "button",
            "name": "Add to cart",
            "nearbyText": f"{title} {price} Add to cart",
            "el": {"id": f"add-{idx}", "product": title},
        })
    return entries


def test_index_zero_resolves_without_falsy_bug():
    entries = _saucedemo_inventory_fixture()
    res = _run_resolver(entries, {"index": 0})
    assert res["ok"] is True
    assert res["entry"]["index"] == 0
    assert res["el"]["id"] == "menu"


def test_out_of_range_index_returns_rich_error():
    entries = _saucedemo_inventory_fixture()
    res = _run_resolver(entries, {"index": 99})
    assert res["ok"] is False
    assert res["index"] == 99
    assert res["snapshot_size"] == len(entries)
    assert res["url"] == "https://www.saucedemo.com/inventory.html"
    assert len(res["first_5_labels"]) == 5
    assert "snapshot_size=" in res["error"]


def test_stale_map_after_rerender_reresolves_by_stable_key_and_nearby_text():
    entries = _saucedemo_inventory_fixture()
    # Suppose index 5 now points to Fleece Jacket, but we wanted Sauce Labs Backpack's Add to cart
    res = _run_resolver(
        entries,
        {"index": 5, "targetRole": "button", "targetName": "Add to cart", "nearbyText": "Sauce Labs Backpack"},
    )
    assert res["ok"] is True
    assert res["healed"] is True
    assert res["el"]["product"] == "Sauce Labs Backpack"

    # Out-of-range index with label falls back to closest label match
    res2 = _run_resolver(
        entries,
        {"index": 42, "targetRole": "button", "targetName": "Add to cart", "nearbyText": "Sauce Labs Backpack"},
    )
    assert res2["ok"] is True
    assert res2["healed"] is True
    assert res2["el"]["product"] == "Sauce Labs Backpack"

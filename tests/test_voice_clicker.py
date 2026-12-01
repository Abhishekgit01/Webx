"""Unit tests for universal hands-free voice clicking, routing, /voice/resolve-target, and PolicyGate."""

from __future__ import annotations

import json
import threading
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

from webx.bridge_server import create_bridge_server
from webx.browser import find_browser
from webx.config import load_settings
from webx.voice_router import act_on_screen, resolve_voice_target, route_voice_utterance

ROOT = Path(__file__).resolve().parent.parent


def test_voice_router_deterministic_hands_free_commands():
    cases = [
        ("click Sign in", "voice_click"),
        ("click number 4", "click_number"),
        ("show numbers", "show_numbers"),
        ("type wireless mouse in search", "voice_type"),
        ("search mechanical keyboard", "voice_type"),
        ("scroll down", "scroll_down"),
        ("go back", "go_back"),
        ("next tab", "next_tab"),
        ("switch to YouTube", "switch_tab"),
        ("ನಂಬರ್ ತೋರಿಸು", "show_numbers"),
    ]
    for utterance, expected_cmd in cases:
        res = route_voice_utterance(utterance)
        assert res["ok"] is True, f"Failed for {utterance}: {res}"
        assert res["action"] == "page_action"
        assert res["params"]["command"] == expected_cmd, f"{utterance} -> {res}"


def test_bridge_voice_resolve_target_endpoint(tmp_path: Path):
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/voice/resolve-target",
            data=json.dumps({
                "command": "click the search bar",
                "elements": [
                    {"id": 1, "role": "link", "label": "Home"},
                    {"id": 2, "role": "textbox", "label": "Search products"},
                    {"id": 3, "role": "button", "label": "Profile"},
                ],
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        assert body["ok"] is True
        assert body["id"] == 2
    finally:
        server.shutdown()
        server.server_close()


def test_voice_clicker_policy_gate_blocks_high_risk_clicks():
    policy_js = (ROOT / "webx-extension" / "policy.js").read_text(encoding="utf-8")
    lens_js = (ROOT / "webx-extension" / "lens_canvas.js").read_text(encoding="utf-8")
    vc_js = (ROOT / "webx-extension" / "voice_clicker.js").read_text(encoding="utf-8")

    html = """<!doctype html><html><body>
      <button id="place-order" onclick="window.__ordered = true">Place Order</button>
      <button id="pay-now" onclick="window.__paid = true">Pay Now</button>
    </body></html>"""

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=find_browser(load_settings()), headless=True)
        try:
            pg = b.new_page()
            pg.set_content(html)
            pg.add_script_tag(content=policy_js)
            pg.add_script_tag(content=lens_js)
            pg.add_script_tag(content=vc_js)
            res = pg.evaluate("""async () => {
              const vc = window.__webxVoiceClicker;
              const r1 = await vc.resolveAndClick("click Place Order");
              const r2 = await vc.resolveAndClick("click Pay Now");
              return { r1, r2, ordered: Boolean(window.__ordered), paid: Boolean(window.__paid) };
            }""")
            assert res["r1"]["ok"] is False and res["r1"]["blockedByPolicy"] is True
            assert res["r2"]["ok"] is False and res["r2"]["blockedByPolicy"] is True
            assert res["ordered"] is False and res["paid"] is False
        finally:
            b.close()


def test_act_on_screen_clarify_cases_and_non_ui_none():
    elements = [
        {"id": 1, "role": "link", "label": "Home"},
        {"id": 2, "role": "button", "label": "Add to Cart"},
        {"id": 3, "role": "textbox", "label": "Promo Code", "editable": True},
        {"id": 4, "role": "textbox", "label": "Delivery Notes", "editable": True},
        {"id": 5, "role": "button", "label": "Add to Cart"},
    ]

    # Case A: Multiple identical "Add to Cart" buttons -> clarify with candidate_ids [2, 5]
    c1 = act_on_screen("click Add to Cart", elements)
    assert c1["action"] == "clarify"
    assert c1["pending_mode"] == "click"
    assert c1["candidate_ids"] == [2, 5]

    # Case B: Unknown click target -> clarify with empty candidate_ids (all targets)
    c2 = act_on_screen("click the weird purple thing", elements)
    assert c2["action"] == "clarify"
    assert c2["pending_mode"] == "click"
    assert c2["candidate_ids"] == []

    # Case C: Unknown type target -> preserves pending_mode="type" and text="hello"
    c3 = act_on_screen("type hello in the secret box", elements)
    assert c3["action"] == "clarify"
    assert c3["pending_mode"] == "type"
    assert c3["text"] == "hello"

    # Non-UI question -> action="none" (never pops up numbers)
    c4 = act_on_screen("explain photosynthesis", elements)
    assert c4["action"] == "none"


def test_zero_number_screen_aware_planner_google_homepage(tmp_path: Path):
    from webx.voice_router import act_on_screen

    google_elements = [
        {"id": 1, "tag": "a", "role": "link", "editable": False, "label": "Gmail", "zone": "top-right"},
        {"id": 2, "tag": "a", "role": "link", "editable": False, "label": "Images", "zone": "top-right"},
        {"id": 3, "tag": "textarea", "role": "textbox", "editable": True, "label": "Search", "zone": "center"},
        {"id": 4, "tag": "button", "role": "button", "editable": False, "label": "Search by image", "zone": "center"},
        {"id": 5, "tag": "button", "role": "button", "editable": False, "label": "AI Mode", "zone": "center"},
        {"id": 6, "tag": "input", "role": "button", "editable": False, "label": "Google Search", "zone": "center"},
        {"id": 7, "tag": "a", "role": "link", "editable": False, "label": "हिन्दी", "zone": "bottom-center"},
    ]

    assert act_on_screen("open AI mode", google_elements)["id"] == 5
    assert act_on_screen("switch to Hindi", google_elements)["id"] == 7
    assert act_on_screen("click the camera icon", google_elements)["id"] == 4
    assert act_on_screen("go to images", google_elements)["id"] == 2

    search_res = act_on_screen("look up mechanical keyboards", google_elements)
    assert search_res["action"] == "type"
    assert search_res["id"] == 3
    assert search_res["text"] == "mechanical keyboards"
    assert search_res["submit"] is True

    # General question must return action="none" so chat/explain handles it
    q_res = act_on_screen("what is quantum entanglement", google_elements)
    assert q_res["action"] == "none"

    # Voice router must NOT swallow "switch to Hindi" into switch_tab or "open AI mode" into open_site
    r_hindi = route_voice_utterance("switch to Hindi")
    assert r_hindi["action"] == "page_action" and r_hindi["params"]["command"] == "screen_act"
    r_ai = route_voice_utterance("open AI mode")
    assert r_ai["action"] == "page_action" and r_ai["params"]["command"] == "screen_act"

    # Live bridge /voice/act-on-screen endpoint check
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/voice/act-on-screen",
            data=json.dumps({
                "utterance": "click the camera icon",
                "active_url": "https://www.google.com/",
                "active_title": "Google",
                "elements": google_elements,
                "lang": "en",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        assert body["ok"] is True
        assert body["action"] == "click"
        assert body["id"] == 4
    finally:
        server.shutdown()
        server.server_close()


def test_silent_screen_map_and_policy_gate_on_click_by_id():
    from webx.voice_router import act_on_screen

    policy_js = (ROOT / "webx-extension" / "policy.js").read_text(encoding="utf-8")
    lens_js = (ROOT / "webx-extension" / "lens_canvas.js").read_text(encoding="utf-8")
    vc_js = (ROOT / "webx-extension" / "voice_clicker.js").read_text(encoding="utf-8")

    html = """<!doctype html><html><body>
      <button id="cam" aria-label="Search by image"><svg width="20" height="20"></svg></button>
      <button id="order" onclick="window.__ordered = true">Place Order</button>
      <button id="pay" onclick="window.__paid = true">Pay ₹4,999</button>
    </body></html>"""

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=find_browser(load_settings()), headless=True)
        try:
            pg = b.new_page()
            pg.set_content(html)
            pg.add_script_tag(content=policy_js)
            pg.add_script_tag(content=lens_js)
            pg.add_script_tag(content=vc_js)

            screen_map = pg.evaluate("() => window.__webxVoiceClicker.getCompactScreenMap(50)")
            visible_nums = pg.evaluate("() => window.__webxVoiceClicker.isNumbersVisible()")
            assert visible_nums is False
            assert len(screen_map) == 3
            assert all({"id", "tag", "role", "editable", "label", "zone"}.issubset(e.keys()) for e in screen_map)

            plan_order = act_on_screen("click Place Order", screen_map)
            plan_pay = act_on_screen("pay ₹4,999", screen_map)
            assert plan_order["action"] == "click"
            assert plan_pay["action"] == "click"

            res = pg.evaluate(
                """([oid, pid]) => ({
                    r1: window.__webxVoiceClicker.clickById(oid),
                    r2: window.__webxVoiceClicker.clickById(pid),
                    ordered: Boolean(window.__ordered),
                    paid: Boolean(window.__paid),
                })""",
                [plan_order["id"], plan_pay["id"]],
            )
            assert res["r1"]["ok"] is False and res["r1"]["blockedByPolicy"] is True
            assert res["r2"]["ok"] is False and res["r2"]["blockedByPolicy"] is True
            assert res["ordered"] is False and res["paid"] is False
        finally:
            b.close()


def test_act_on_screen_clarify_cases_and_non_ui_none():
    elements = [
        {"id": 1, "role": "link", "label": "Home"},
        {"id": 2, "role": "button", "label": "Add to Cart"},
        {"id": 3, "role": "textbox", "label": "Promo Code", "editable": True},
        {"id": 4, "role": "textbox", "label": "Delivery Notes", "editable": True},
        {"id": 5, "role": "button", "label": "Add to Cart"},
    ]

    # Case A: Multiple identical "Add to Cart" buttons -> clarify with candidate_ids [2, 5]
    c1 = act_on_screen("click Add to Cart", elements)
    assert c1["action"] == "clarify"
    assert c1["pending_mode"] == "click"
    assert c1["candidate_ids"] == [2, 5]

    # Case B: Unknown click target -> clarify with empty candidate_ids (all targets)
    c2 = act_on_screen("click the weird purple thing", elements)
    assert c2["action"] == "clarify"
    assert c2["pending_mode"] == "click"
    assert c2["candidate_ids"] == []

    # Case C: Unknown type target -> preserves pending_mode="type" and text="hello"
    c3 = act_on_screen("type hello in the secret box", elements)
    assert c3["action"] == "clarify"
    assert c3["pending_mode"] == "type"
    assert c3["text"] == "hello"

    # Non-UI question -> action="none" (never pops up numbers)
    c4 = act_on_screen("explain photosynthesis", elements)
    assert c4["action"] == "none"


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
from webx.voice_router import resolve_voice_target, route_voice_utterance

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

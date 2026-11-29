"""Unit tests for Webx Canvas: Declarative UI schema validation, deterministic & Ollama composer, and receipt."""

from __future__ import annotations

import json
import threading

import httpx

from webx.bridge_server import create_bridge_server
from webx.canvas_gen import (
    SPEC_VERSION,
    CanvasComposer,
    build_deterministic_canvas,
    validate_canvas_spec,
)
from webx.receipt import ReceiptBuilder, verify_receipt


def test_validate_canvas_spec_strips_unknown_and_malicious_components():
    dirty = {
        "version": "hacked/0.1",
        "title": "Test App",
        "kind": "calculator",
        "components": [
            {"type": "<script>alert(1)</script>", "html": "<img src=x onerror=alert(1)>"},
            {"type": "html_raw", "body": "<script>steal()</script>"},
            {"type": "metric_strip", "items": [{"label": "Lowest", "value": "₹16,490", "tone": "ok"}]},
            {"type": "action_row", "actions": [{"label": "Evil", "intent": "eval_js"}, {"label": "Speak", "intent": "speak_summary"}]},
        ],
    }

    clean = validate_canvas_spec(dirty)
    assert clean["version"] == SPEC_VERSION
    assert len(clean["components"]) == 2
    types = [c["type"] for c in clean["components"]]
    assert types == ["metric_strip", "action_row"]
    assert len(clean["components"][1]["actions"]) == 1
    assert clean["components"][1]["actions"][0]["intent"] == "speak_summary"


def test_deterministic_builders_for_shopping_and_policy_tabs():
    shopping_tabs = [
        {"tabId": 1, "title": "Shop A", "url": "https://shopa.example/w", "text": "LG 7kg Washer ₹16,490 in stock"},
        {"tabId": 2, "title": "Shop B", "url": "https://shopb.example/w", "text": "LG 7kg Washer ₹17,200 with warranty"},
    ]
    calc_spec = build_deterministic_canvas("Build a budget calculator", shopping_tabs)
    assert calc_spec["version"] == SPEC_VERSION
    assert calc_spec["kind"] == "calculator"
    calc_types = [c["type"] for c in calc_spec["components"]]
    assert "metric_strip" in calc_types
    assert "slider_calculator" in calc_types

    policy_tabs = [
        {"tabId": 3, "title": "Return Policy", "url": "https://shopa.example/returns", "text": "Items must be returned within 7 days of delivery. Restocking fee applies after 14 days."},
    ]
    chk_spec = build_deterministic_canvas("Turn this into a checklist", policy_tabs)
    assert chk_spec["version"] == SPEC_VERSION
    assert chk_spec["kind"] == "checklist"
    chk_types = [c["type"] for c in chk_spec["components"]]
    assert "interactive_checklist" in chk_types
    assert "timeline" in chk_types


def test_canvas_composer_ollama_and_offline_fallback():
    def stub_chat(_req: dict) -> dict:
        return {
            "message": {
                "content": json.dumps({
                    "version": SPEC_VERSION,
                    "title": "Study Decision Board",
                    "subtitle": "Comparison of options",
                    "kind": "decision_board",
                    "components": [
                        {"type": "pros_cons", "subject": "Option A", "pros": ["Fast local inference"], "cons": ["Needs 4GB VRAM"], "verdict": "Great for laptops"},
                        {"type": "html_raw", "body": "<script>bad</script>"},
                    ],
                })
            }
        }

    composer = CanvasComposer(chat_fn=stub_chat)
    res = composer.compose(goal="Create a study decision board", tabs=[{"tabId": 1, "title": "Notes", "text": "Local LLM notes"}])
    assert res["ok"] is True
    assert res["source"] == "ollama"
    assert len(res["spec"]["components"]) == 1
    assert res["spec"]["components"][0]["type"] == "pros_cons"

    offline_composer = CanvasComposer(chat_fn=lambda _r: (_ for _ in ()).throw(RuntimeError("Ollama offline")))
    res_off = offline_composer.compose(goal="Create a study decision board", tabs=[{"tabId": 1, "title": "Notes", "text": "First study topic sentence."}])
    assert res_off["ok"] is True
    assert res_off["source"] == "deterministic_fallback"
    assert res_off["spec"]["version"] == SPEC_VERSION


def test_bridge_compose_canvas_http_and_receipt():
    composer = CanvasComposer(chat_fn=lambda _r: (_ for _ in ()).throw(RuntimeError("offline")))
    server = create_bridge_server(host="127.0.0.1", port=0, canvas_composer=composer)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        r = httpx.post(
            f"http://127.0.0.1:{port}/compose_canvas",
            json={
                "goal": "Build an EMI calculator",
                "tabs": [{"tabId": 1, "title": "Laptop", "url": "https://shop.example/l", "text": "Laptop ₹55,000"}],
            },
            timeout=5.0,
        )
        assert r.status_code == 200
        body = r.json()
        assert body["ok"] is True
        assert body["spec"]["version"] == SPEC_VERSION
        assert body["spec"]["kind"] == "calculator"
    finally:
        server.shutdown()
        server.server_close()

    rb = ReceiptBuilder("Webx Canvas Mini-App")
    rb.add_event(
        action="canvas_compose",
        target_role="application",
        target_name="Live EMI & Cost Calculator",
        verification="verified",
        policy_decision="allow",
        details={
            "spec_version": SPEC_VERSION,
            "components_rendered": 3,
            "zero_eval": True,
            "local": True,
        },
    )
    receipt = rb.finalize()
    assert verify_receipt(receipt).valid is True
    assert receipt["events"][0]["action"] == "canvas_compose"
    assert receipt["events"][0]["details"]["zero_eval"] is True

"""Unit tests for Two-Voice Local Tab Briefing (Juno + Mira, fallback, voice routing & receipt)."""

from __future__ import annotations

import base64
import json
import threading

import httpx

from webx.bridge_server import create_bridge_server
from webx.receipt import ReceiptBuilder, verify_receipt
from webx.tab_briefing import TabBriefingEngine, trim_tabs_for_briefing


class _StubTTS:
    def __init__(self, should_fail: bool = False):
        self.should_fail = should_fail
        self.calls: list[tuple[str, str]] = []

    def synthesize(self, text: str, voice: str = "Juno") -> bytes:
        self.calls.append((voice, text))
        if self.should_fail:
            raise RuntimeError("Woof offline")
        return f"RIFF-MOCK-{voice}".encode("utf-8")


def test_tab_briefing_schema_parsing_and_voice_routing():
    tts = _StubTTS()
    captured_reqs: list[dict] = []

    def stub_chat(req: dict) -> dict:
        captured_reqs.append(req)
        return {
            "message": {
                "content": "```json\n" + json.dumps({
                    "headline": "Washer & Warranty Briefing",
                    "turns": [
                        {
                            "speaker": "Juno",
                            "text": "First, Shop A lists the 7kg front load washer at 16,490 rupees with free delivery.",
                            "tabId": 101,
                            "tabLabel": "Shop A",
                        },
                        {
                            "speaker": "Mira",
                            "text": "Meanwhile, Shop B includes a two-year extended warranty for 17,200 rupees.",
                            "tabId": 102,
                            "tabLabel": "Shop B",
                        },
                        {
                            "speaker": "Juno",
                            "text": "Both tabs confirm a 7-day return window for unopened appliances.",
                            "tabId": 103,
                            "tabLabel": "Return Policy",
                        },
                        {
                            "speaker": "Mira",
                            "text": "Shop A saves 710 rupees upfront, while Shop B covers extra repairs.",
                            "tabId": 102,
                            "tabLabel": "Shop B",
                        },
                    ],
                }) + "\n```"
            }
        }

    tabs = [
        {"tabId": 101, "title": "Shop A", "url": "https://shopa.example/w", "text": "LG 7kg washer ₹16,490. " * 80},
        {"tabId": 102, "title": "Shop B", "url": "https://shopb.example/w", "text": "LG 7kg washer ₹17,200 with warranty."},
        {"tabId": 103, "title": "Return Policy", "url": "https://shopa.example/returns", "text": "7-day return window."},
        {"tabId": 104, "title": "Tab 4", "url": "https://example.com/4", "text": "Extra 4"},
        {"tabId": 105, "title": "Tab 5", "url": "https://example.com/5", "text": "Extra 5"},
        {"tabId": 106, "title": "Tab 6", "url": "https://example.com/6", "text": "Should be trimmed"},
    ]

    trimmed = trim_tabs_for_briefing(tabs)
    assert len(trimmed) == 5
    assert len(trimmed[0]["text"]) <= 1200

    engine = TabBriefingEngine(chat_fn=stub_chat, tts_provider=tts)
    res = engine.generate(tabs)
    assert res["ok"] is True
    assert res["source"] == "ollama"
    assert res["tabs_used"] == 5
    assert res["headline"] == "Washer & Warranty Briefing"
    assert len(res["turns"]) == 4

    # Verify Juno & Mira voice routing and <= 22 words per turn
    assert [v for v, _ in tts.calls] == ["Juno", "Mira", "Juno", "Mira"]
    for t in res["turns"]:
        assert len(t["text"].split()) <= 22
        assert base64.b64decode(t["audio_b64"]).startswith(b"RIFF-MOCK-")


def test_tab_briefing_deterministic_fallback_and_tts_fail_soft():
    def offline_chat(_req: dict) -> dict:
        raise RuntimeError("Ollama offline")

    tts_down = _StubTTS(should_fail=True)
    engine = TabBriefingEngine(chat_fn=offline_chat, tts_provider=tts_down)

    tabs = [
        {"tabId": 11, "title": "Specs Tab", "url": "https://example.com/specs", "text": "Battery lasts 30 hours with fast charging."},
        {"tabId": 12, "title": "Pricing Tab", "url": "https://example.com/price", "text": "Currently discounted to $199 for members."},
    ]
    res = engine.generate(tabs)
    assert res["ok"] is True
    assert res["source"] == "deterministic_fallback"
    assert res["tts_available"] is False
    assert len(res["turns"]) >= 4
    assert res["turns"][0]["speaker"] == "Juno"
    assert res["turns"][1]["speaker"] == "Mira"
    assert all(t["audio_b64"] is None for t in res["turns"])


def test_bridge_tab_briefing_http_and_receipt():
    tts = _StubTTS()
    engine = TabBriefingEngine(chat_fn=lambda _r: (_ for _ in ()).throw(RuntimeError("offline")), tts_provider=tts)
    server = create_bridge_server(host="127.0.0.1", port=0, briefing_engine=engine)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        r = httpx.post(
            f"http://127.0.0.1:{port}/tab_briefing",
            json={
                "tabs": [
                    {"tabId": 1, "title": "Doc A", "url": "https://example.com/a", "text": "First tab summary sentence."},
                    {"tabId": 2, "title": "Doc B", "url": "https://example.com/b", "text": "Second tab summary sentence."},
                ]
            },
            timeout=5.0,
        )
        assert r.status_code == 200
        body = r.json()
        assert body["ok"] is True
        assert len(body["turns"]) >= 4
    finally:
        server.shutdown()
        server.server_close()

    rb = ReceiptBuilder("Two-Voice Tab Briefing")
    rb.add_event(
        action="tab_briefing",
        target_role="window",
        target_name="2 tabs",
        verification="verified",
        policy_decision="allow",
        details={
            "tabs_used": 2,
            "turns": 4,
            "providers": ["ollama/gemma3:4b", "woof_local/Juno+Mira"],
            "local": True,
        },
    )
    receipt = rb.finalize()
    assert verify_receipt(receipt).valid is True
    assert receipt["events"][0]["action"] == "tab_briefing"

"""Unit tests for Freehand Circle-to-Search: VisionExplainEngine, /vision_explain, clamping, offline & receipt."""

from __future__ import annotations

import json
import threading
from pathlib import Path

import httpx

from webx.bridge_server import create_bridge_server
from webx.receipt import ReceiptBuilder, verify_receipt
from webx.vision_explain import OFFLINE_MESSAGE, VisionExplainEngine, clamp_crop_rect

ROOT = Path(__file__).resolve().parent.parent


def test_clamp_crop_rect_ignores_accidental_taps_and_clamps():
    # Accidental taps < 20x20 are ignored
    assert clamp_crop_rect({"x": 100, "y": 100, "width": 15, "height": 18}, 1280, 720) is None
    assert clamp_crop_rect({"x": 100, "y": 100, "width": 25, "height": 10}, 1280, 720) is None

    # Normal lasso gets +8px padding and clamps to viewport
    rect = clamp_crop_rect({"x": 3, "y": 4, "width": 200, "height": 120}, 1280, 720)
    assert rect == {"x": 0, "y": 0, "width": 211, "height": 132}

    # Right/bottom edge clamping (1150+125+8=1283 -> clamped to 1280)
    edge = clamp_crop_rect({"x": 1150, "y": 650, "width": 125, "height": 65}, 1280, 720)
    assert edge == {"x": 1142, "y": 642, "width": 138, "height": 78}


def test_vision_explain_initial_and_followup_payloads():
    captured_requests: list[dict] = []

    def stub_chat(req_payload: dict) -> dict:
        captured_requests.append(req_payload)
        content = req_payload["messages"][0]["content"]
        if "Solve this" in content:
            return {
                "message": {
                    "content": json.dumps({
                        "title": "Quadratic Solution",
                        "summary": "Factoring x^2 - 5x + 6 = 0 gives (x - 2)(x - 3) = 0, so x = 2 or x = 3.",
                        "extracted_text": "x^2 - 5x + 6 = 0",
                        "search_query": "",
                        "kind": "text",
                    })
                }
            }
        return {
            "message": {
                "content": "```json\n" + json.dumps({
                    "title": "Sony WH-1000XM5",
                    "summary": "Wireless noise-canceling headphones priced at ₹26,990 on this product card.",
                    "extracted_text": "Sony WH-1000XM5 ₹26,990",
                    "search_query": "Sony WH-1000XM5 price",
                    "kind": "product",
                }) + "\n```"
            }
        }

    engine = VisionExplainEngine(chat_fn=stub_chat)

    # Initial circle (empty prompt)
    res1 = engine.explain(
        image_base64="data:image/png;base64,iVBORw0KGgo=",
        prompt="",
        page_url="https://shop.example/p/1",
    )
    assert res1["ok"] is True
    assert res1["kind"] == "product"
    assert res1["title"] == "Sony WH-1000XM5"
    assert "₹26,990" in res1["summary"]
    assert res1["search_query"] == "Sony WH-1000XM5 price"
    assert captured_requests[0]["model"] == "gemma3:4b"
    assert captured_requests[0]["keep_alive"] == "5m"
    assert captured_requests[0]["options"]["num_predict"] == 160
    assert captured_requests[0]["messages"][0]["images"] == ["iVBORw0KGgo="]

    # Follow-up prompt
    res2 = engine.explain(
        image_base64="iVBORw0KGgo=",
        prompt="Solve this",
        page_url="https://math.example/q1",
    )
    assert res2["ok"] is True
    assert res2["kind"] == "text"
    assert "x = 2 or x = 3" in res2["summary"]


def test_vision_explain_fail_soft_when_offline():
    def failing_chat(_req: dict) -> dict:
        raise RuntimeError("Connection refused to 127.0.0.1:11434")

    engine = VisionExplainEngine(chat_fn=failing_chat)
    res = engine.explain(image_base64="iVBORw0KGgo=", prompt="")
    assert res["ok"] is False
    assert res["offline"] is True
    assert res["summary"] == OFFLINE_MESSAGE


def test_bridge_vision_explain_http_and_receipt_logging():
    class _StubVision:
        def explain(self, *, image_base64: str, prompt: str = "", selected_text: str = "", surrounding_context: str = "", page_url: str = ""):
            if prompt == "offline":
                return {"ok": False, "offline": True, "title": "Local Vision Offline", "summary": OFFLINE_MESSAGE}
            return {
                "ok": True,
                "offline": False,
                "provider": "ollama",
                "model": "gemma3:4b",
                "local": True,
                "title": "Bar Chart",
                "summary": f"Follow-up: {prompt}" if prompt else "Monthly revenue chart showing steady growth.",
                "extracted_text": "Q1: 120, Q2: 180",
                "search_query": "",
                "kind": "chart",
            }

    server = create_bridge_server(host="127.0.0.1", port=0, vision_engine=_StubVision())
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        r = httpx.post(
            f"http://127.0.0.1:{port}/vision_explain",
            json={"image_base64": "iVBORw0KGgo=", "prompt": "Explain the y-axis", "page_url": "https://example.com"},
            timeout=5.0,
        )
        assert r.status_code == 200
        body = r.json()
        assert body["ok"] is True
        assert body["kind"] == "chart"
        assert "Explain the y-axis" in body["summary"]

        r_off = httpx.post(
            f"http://127.0.0.1:{port}/vision_explain",
            json={"image_base64": "iVBORw0KGgo=", "prompt": "offline"},
            timeout=5.0,
        )
        assert r_off.status_code == 502
        assert r_off.json()["summary"] == OFFLINE_MESSAGE
    finally:
        server.shutdown()
        server.server_close()

    # Receipt logging verification
    rb = ReceiptBuilder("Circle to Search")
    rb.add_event(
        action="circle_to_search",
        target_role="region",
        target_name="Bar Chart",
        verification="verified",
        policy_decision="allow",
        provider_calls=[{"provider": "ollama", "model": "gemma3:4b", "local": True}],
    )
    receipt = rb.finalize()
    assert verify_receipt(receipt).valid is True
    assert receipt["events"][0]["action"] == "circle_to_search"
    assert receipt["events"][0]["provider_calls"][0]["model"] == "gemma3:4b"


def test_vision_explain_plain_text_and_fenced_json_never_empty_summary():
    def plain_text_chat(_req: dict) -> dict:
        return {
            "message": {
                "content": "This is a sleek pair of wireless headphones priced at ₹26,990. Active noise cancellation is highlighted. Battery life lasts 30 hours. Extra fourth sentence should be trimmed."
            }
        }

    engine_plain = VisionExplainEngine(chat_fn=plain_text_chat)
    res_plain = engine_plain.explain(image_base64="iVBORw0KGgo=", prompt="")
    assert res_plain["ok"] is True
    assert len(res_plain["summary"]) > 10
    assert "₹26,990" in res_plain["summary"]
    assert "Extra fourth sentence" not in res_plain["summary"]

    def empty_summary_fenced_chat(_req: dict) -> dict:
        return {
            "message": {
                "content": '```json\n{"title": "Chart", "summary": "", "kind": "chart"}\n```'
            }
        }

    engine_fenced = VisionExplainEngine(chat_fn=empty_summary_fenced_chat)
    res_fenced = engine_fenced.explain(image_base64="iVBORw0KGgo=", prompt="")
    assert res_fenced["ok"] is True
    assert len(res_fenced["summary"]) > 0


def test_vision_explain_selection_context_and_no_page_url_leak():
    seen_prompts: list[str] = []

    def capture_chat(req_payload: dict) -> dict:
        seen_prompts.append(req_payload["messages"][0]["content"])
        return {
            "message": {
                "content": json.dumps({
                    "title": "Leaf (Tree Data Structure)",
                    "summary": "A leaf node is a terminal node in a tree that has no children.",
                    "extracted_text": "Leaf",
                    "search_query": "tree data structure leaf node",
                    "kind": "text",
                })
            }
        }

    engine = VisionExplainEngine(chat_fn=capture_chat)
    res = engine.explain(
        image_base64="iVBORw0KGgo=",
        prompt="",
        selected_text="Leaf",
        surrounding_context="Page: Data Structures | Heading: Binary Trees | Context: Root, Internal Node, and Leaf.",
        page_url="https://claude.ai/chat/secret-session-id",
    )
    assert res["ok"] is True
    assert res["title"] == "Leaf (Tree Data Structure)"
    prompt_sent = seen_prompts[0]
    assert "Selected text" in prompt_sent and "Leaf" in prompt_sent
    assert "Binary Trees" in prompt_sent
    assert "claude.ai" not in prompt_sent
    assert "secret-session-id" not in prompt_sent
    assert "NEVER describe the browser, chat interface, website name" in prompt_sent

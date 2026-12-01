"""Tests for Circle-to-Search crop math, vision routing, base64 stripping, downscaling, and follow-up."""

from __future__ import annotations

import base64
import io
import json

from webx.vision_explain import (
    NO_VISION_MODEL_MESSAGE,
    VisionExplainEngine,
    compute_crop_box,
    downscale_base64_image,
    strip_base64_prefix,
)


def test_crop_math_dpr_1_2_3_with_scroll():
    rect = {"x": 100, "y": 50, "width": 200, "height": 120, "scrollX": 30, "scrollY": 420}
    c1 = compute_crop_box(rect, 1280, 800, dpr=1)
    assert c1 == {"sx": 100, "sy": 50, "sw": 200, "sh": 120}

    c2 = compute_crop_box(rect, 2560, 1600, dpr=2)
    assert c2 == {"sx": 200, "sy": 100, "sw": 400, "sh": 240}

    c3 = compute_crop_box(rect, 3840, 2400, dpr=3)
    assert c3 == {"sx": 300, "sy": 150, "sw": 600, "sh": 360}

    # With explicit viewportWidth/viewportHeight (zoomed/scaled)
    rect_vp = {"x": 100, "y": 50, "width": 200, "height": 120, "viewportWidth": 1000, "viewportHeight": 500}
    c_vp = compute_crop_box(rect_vp, 2000, 1000, dpr=1)
    assert c_vp == {"sx": 200, "sy": 100, "sw": 400, "sh": 240}


def test_empty_vision_response_never_returns_placeholder():
    tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    eng = VisionExplainEngine(chat_fn=lambda _payload: {"message": {"content": "{}"}})
    res = eng.explain(
        image_base64=tiny_png_b64,
        selected_text="Apple Watch",
        surrounding_context="Page: Apple Watch - Wikipedia | Heading: Apple Watch",
    )
    assert res["ok"] is False
    assert "Analyzed the selected region." not in res["summary"]
    assert "Couldn't read this region" in res["summary"]
    assert "Apple Watch" in res["summary"]
    assert res["search_query"] == "Apple Watch"


def test_vision_request_sets_think_false():
    eng = VisionExplainEngine()
    req = eng._build_ollama_request(
        image_base64="AAAA",
        selected_text="Apple Watch",
        surrounding_context="Page: Apple Watch - Wikipedia",
        lang="kn",
    )
    assert req["think"] is False
    assert req["stream"] is False
    assert req["keep_alive"] == "5m"
    assert req["model"] == "gemma3:4b"
    assert req["messages"][0]["images"] == ["AAAA"]
    assert "Kannada" in req["messages"][0]["content"]


def test_strip_base64_prefix_and_whitespace():
    raw = "  data:image/jpeg;base64,/9j/4AAQ\nSkZJRg== \r\n "
    assert strip_base64_prefix(raw) == "/9j/4AAQSkZJRg=="
    raw_png = "data:image/png;base64, iVBOR w0KG \n go= "
    assert strip_base64_prefix(raw_png) == "iVBORw0KGgo="


def test_vision_routing_never_uses_bonsai_and_respects_priority():
    seen_models: list[str] = []

    def fake_chat(payload: dict) -> dict:
        seen_models.append(payload["model"])
        return {
            "message": {
                "content": json.dumps({
                    "title": "Mechanical Keyboard",
                    "summary": "A compact 75% mechanical keyboard with tactile switches.",
                    "extracted_text": "Keychron K2",
                    "search_query": "Keychron K2 75% mechanical keyboard",
                    "kind": "product",
                })
            }
        }

    # Even if someone passes bonsai-2:4b, VisionExplainEngine must reject it and pick gemma3:4b from tags
    eng = VisionExplainEngine(
        model="bonsai-2:4b",
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "llava:latest", "gemma3:4b"],
    )
    res = eng.explain(image_base64="data:image/png;base64,iVBORw0KGgo=")
    assert res["ok"] is True
    assert seen_models == ["gemma3:4b"]
    assert res["model"] == "gemma3:4b"

    # Priority fallback when gemma3:4b is absent
    seen_models.clear()
    eng2 = VisionExplainEngine(
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "moondream:latest", "qwen2.5vl:3b"],
    )
    res2 = eng2.explain(image_base64="iVBORw0KGgo=")
    assert res2["ok"] is True
    assert seen_models == ["qwen2.5vl:3b"]


def test_no_vision_model_installed_returns_clear_pull_message():
    called = False

    def fake_chat(_payload: dict) -> dict:
        nonlocal called
        called = True
        return {}

    eng = VisionExplainEngine(
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "qwen2.5:1.5b"],
    )
    res = eng.explain(image_base64="AAAA")
    assert called is False
    assert res["ok"] is False
    assert NO_VISION_MODEL_MESSAGE in res["summary"]


def test_downscale_oversized_image():
    from PIL import Image

    img = Image.new("RGB", (2048, 1024), color=(12, 148, 98))
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    orig_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    scaled_b64 = downscale_base64_image(orig_b64, max_width=1024)
    scaled_img = Image.open(io.BytesIO(base64.b64decode(scaled_b64)))
    assert scaled_img.width <= 1024
    assert scaled_img.height <= 1024


def test_followup_question_passes_image_and_filters_generic_pin():
    captured: list[dict] = []

    def fake_chat(payload: dict) -> dict:
        captured.append(payload)
        return {
            "message": {
                "content": json.dumps({
                    "title": "Dosa Batter Fermentation",
                    "summary": "Ferment the batter for 8 hours in a warm place until airy.",
                    "extracted_text": "8 hrs warm",
                    "search_query": "crispy masala dosa batter recipe",
                    "kind": "text",
                })
            }
        }

    eng = VisionExplainEngine(
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "gemma3:4b"],
    )
    res = eng.explain(
        image_base64="data:image/jpeg;base64,/9j/4AAQ\nSkZJRg==",
        prompt="How long should I ferment this?",
        selected_text="Pin",
    )
    assert res["ok"] is True
    assert captured[0]["messages"][0]["images"] == ["/9j/4AAQSkZJRg=="]
    assert "How long should I ferment this?" in captured[0]["messages"][0]["content"]
    assert res["search_query"] == "crispy masala dosa batter recipe"
    assert res["search_query"].lower() != "pin"

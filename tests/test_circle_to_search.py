"""Tests for Circle-to-Search crop math, honest empty-result fallback, and live vision/OCR."""

from __future__ import annotations

import base64
import json

from webx.vision_explain import VisionExplainEngine, compute_crop_box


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
    assert req["model"] == "gemma3:4b"
    assert req["messages"][0]["images"] == ["AAAA"]
    assert "Kannada" in req["messages"][0]["content"]

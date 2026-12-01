"""Tests for narrated diagram generation, retry/fallback, grounding, and bridge route."""

from __future__ import annotations

import json
import threading
import urllib.request
from pathlib import Path

from webx.bridge_server import create_bridge_server
from webx.narrated_diagram import generate_diagram

ADOBE_TEXT = (
    "Start with a 7-day free trial. Introductory price is ₹398.99/mo for the first year. "
    "After the offer term, your subscription will automatically renew at ₹699.01/mo. "
    "This is a 12-month commitment; early cancellation fee applies if cancelled after 14 days. "
    "Full refund within 14 days of initial purchase."
)


def test_terms_timeline_fallback_adobe_style(tmp_path: Path):
    res = generate_diagram(
        intent="terms_timeline",
        page_context={"title": "Creative Cloud", "url": "https://adobe.example/plans", "visible_text_excerpt": ADOBE_TEXT},
        lang="en",
        cache_dir=tmp_path,
        use_ollama=False,
    )
    assert res["ok"] is True
    assert res["engine"] == "fallback"
    d = res["diagram"]
    assert d["type"] == "lifecycle"
    labels = [n["label"] for n in d["nodes"]]
    assert any("₹398.99" in lbl for lbl in labels)
    assert any("₹699.01" in lbl or "Jump" in lbl for lbl in labels)
    assert any(n["kind"] == "danger" for n in d["nodes"])
    for n in d["nodes"]:
        assert n.get("quote"), f"Node missing grounded quote: {n}"
    voices = [line["voice"] for line in d["narration"]]
    assert "juno" in voices and "mira" in voices


def test_malformed_llm_triggers_retry_once_then_fallback(tmp_path: Path):
    calls = []

    def bad_llm(messages):
        calls.append(len(messages))
        return {
            "type": "workflow",
            "title": "Bad",
            "lang": "en",
            "nodes": [{"id": "n1", "label": "<script>alert(1)</script>", "kind": "start"}],
            "edges": [],
            "narration": [{"voice": "juno", "text": "Hi", "focus_nodes": ["n1"], "focus_edges": []}],
        }

    res = generate_diagram(
        intent="explain",
        page_context={"title": "Test", "url": "https://example.com/p", "visible_text_excerpt": "Step one is login.\nStep two is verify."},
        lang="en",
        cache_dir=tmp_path,
        llm_fn=bad_llm,
    )
    assert len(calls) == 2  # initial + 1 retry, never a 3rd
    assert res["engine"] == "fallback"
    serialized = json.dumps(res["diagram"])
    assert "<script>" not in serialized


def test_bridge_diagram_generate_and_cache(tmp_path: Path):
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        payload = {
            "intent": "terms_timeline",
            "page_context": {"title": "Adobe Plan", "url": "https://adobe.example/terms", "visible_text_excerpt": ADOBE_TEXT},
            "lang": "en",
            "use_ollama": False,
        }
        req1 = urllib.request.Request(
            f"http://127.0.0.1:{port}/diagram/generate",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req1, timeout=5) as resp1:
            b1 = json.loads(resp1.read().decode("utf-8"))
        assert b1["ok"] is True
        assert b1["cached"] is False

        req2 = urllib.request.Request(
            f"http://127.0.0.1:{port}/diagram/generate",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=5) as resp2:
            b2 = json.loads(resp2.read().decode("utf-8"))
        assert b2["ok"] is True
        assert b2["cached"] is True
    finally:
        server.shutdown()
        server.server_close()

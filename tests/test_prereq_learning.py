"""Unit and HTTP bridge tests for Recursive Prerequisite Learning (/prereq/extract, /prereq/explain)."""

from __future__ import annotations

import json
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.prereq_learning import (
    clear_prereq_cache,
    explain_prerequisite,
    extract_prerequisites,
)


def test_extract_prerequisites_ollama_and_filtering():
    captured = []
    article_text = (
        "Transformer models rely on Self-Attention and Positional Encoding to process sequences in parallel. "
        "Before computing attention weights, input tokens are mapped into dense Vector Embeddings and projected into "
        "Query, Key, and Value matrices. Softmax normalization turns dot products into probability distributions."
    )

    def fake_gen(payload):
        captured.append(payload)
        return {
            "response": "<think>internal thoughts</think>" + json.dumps({
                "concepts": [
                    {"term": "Vector Embeddings", "level": 1, "one_liner": "Dense numeric representations of tokens."},
                    {"term": "Softmax", "level": 1, "one_liner": "Normalizes scores into probabilities."},
                    {"term": "Self-Attention", "level": 2, "one_liner": "Weighs relationships between all tokens."},
                    {"term": "Positional Encoding", "level": 2, "one_liner": "Injects token order information."},
                    {"term": "Nonexistent Term", "level": 1, "one_liner": "Should be filtered out."},
                    {"term": "matrices", "level": 1, "one_liner": "2D arrays used in linear projections."},
                ]
            })
        }

    res = extract_prerequisites(title="Transformers", text=article_text, generate_fn=fake_gen)
    assert res["ok"] is True
    assert len(captured) == 1
    assert captured[0]["think"] is False
    assert "think" not in captured[0]["options"]
    assert captured[0]["options"]["num_ctx"] == 4096
    assert captured[0]["options"]["num_predict"] == 260
    assert captured[0]["options"]["temperature"] == 0.2

    terms = [c["term"] for c in res["concepts"]]
    assert "Nonexistent Term" not in terms
    assert "Vector Embeddings" in terms
    assert "Self-Attention" in terms
    assert 5 <= len(terms) <= 7


def test_extract_prerequisites_deterministic_fallback():
    def failing_gen(_payload):
        raise RuntimeError("Ollama offline")

    text = (
        "Quantum Entanglement occurs when two Quantum States become correlated across space. "
        "Measurement of one Wavefunction instantaneously determines the Spin State of its partner, "
        "violating Bell Inequality predictions from Classical Mechanics."
    )
    res = extract_prerequisites(title="Quantum Entanglement", text=text, generate_fn=failing_gen)
    assert res["ok"] is True
    assert res["model"] == "deterministic"
    assert len(res["concepts"]) >= 5
    for c in res["concepts"]:
        assert c["term"].lower() in text.lower()
        assert c["one_liner"]


def test_explain_prerequisite_and_caching():
    clear_prereq_cache()
    calls = []

    def fake_gen(payload):
        calls.append(payload)
        return {
            "response": "<think>reasoning</think>" + json.dumps({
                "term": "Softmax",
                "explanation": "Softmax converts raw scores into probabilities that sum to 1. Larger scores get exponentially higher probability.",
                "analogy": "Like turning race times into percentage odds of winning.",
                "deeper_prereqs": ["Exponential Function", "Probability Distribution", "Dot Product"],
            })
        }

    r1 = explain_prerequisite(
        term="Softmax",
        parent_topic="Transformers",
        context_snippet="Softmax normalization turns dot products into probabilities.",
        generate_fn=fake_gen,
    )
    assert r1["ok"] is True
    assert r1["cached"] is False
    assert "<think>" not in r1["explanation"]
    assert len(r1["deeper_prereqs"]) == 3
    assert calls[0]["think"] is False
    assert calls[0]["options"]["num_predict"] == 180

    # Second call with different case -> instant cache hit, no extra Ollama call
    r2 = explain_prerequisite(
        term="softmax",
        parent_topic="transformers",
        context_snippet="different snippet",
        generate_fn=fake_gen,
    )
    assert r2["ok"] is True
    assert r2["cached"] is True
    assert r2["explanation"] == r1["explanation"]
    assert len(calls) == 1


def test_explain_prerequisite_fallback_on_invalid_json():
    clear_prereq_cache()

    def bad_gen(_payload):
        return {"response": "not valid json {{{"}

    res = explain_prerequisite(
        term="Eigenvalue",
        parent_topic="Linear Algebra",
        context_snippet="An eigenvalue scales an eigenvector under a linear transformation.",
        generate_fn=bad_gen,
    )
    assert res["ok"] is True
    assert res["model"] == "deterministic"
    assert "Eigenvalue" in res["explanation"]
    assert res["analogy"]
    assert len(res["deeper_prereqs"]) >= 1


def test_bridge_prereq_http_endpoints(monkeypatch):
    clear_prereq_cache()
    from webx import prereq_learning

    class _FakeResp:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "response": json.dumps({
                    "concepts": [
                        {"term": "Gradient Descent", "level": 1, "one_liner": "Optimizes weights iteratively."},
                    ],
                    "term": "Gradient Descent",
                    "explanation": "Gradient Descent steps downhill on a loss surface to minimize error.",
                    "analogy": "Walking down a foggy hill by feeling the slope under your feet.",
                    "deeper_prereqs": ["Derivative", "Loss Function"],
                })
            }

    monkeypatch.setattr(prereq_learning.httpx, "post", lambda *a, **kw: _FakeResp())

    server = create_bridge_server(host="127.0.0.1", port=0)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        req1 = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/extract",
            data=json.dumps({
                "title": "Neural Nets",
                "text": "Neural networks train using Gradient Descent, Backpropagation, Activation Functions, and Loss Functions across multiple hidden layers.",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req1, timeout=5) as resp:
            d1 = json.loads(resp.read().decode("utf-8"))
        assert d1["ok"] is True
        assert any(c["term"] == "Gradient Descent" for c in d1["concepts"])

        req2 = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/explain",
            data=json.dumps({"term": "Gradient Descent", "parent_topic": "Neural Nets"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=5) as resp:
            d2 = json.loads(resp.read().decode("utf-8"))
        assert d2["ok"] is True
        assert "downhill" in d2["explanation"]
        assert d2["deeper_prereqs"] == ["Derivative", "Loss Function"]
    finally:
        server.shutdown()
        server.server_close()

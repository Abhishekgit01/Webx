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


def test_prereq_graph_fts5_recall_and_mark_known(tmp_path):
    from webx.memory_store import LocalMemoryStore
    from webx.prereq_learning import extract_prereq_graph

    store = LocalMemoryStore(db_path=tmp_path / "mem.db")
    store.record(
        title="Intro to General Relativity",
        url="https://en.wikipedia.org/wiki/General_relativity",
        domain="en.wikipedia.org",
        kind="page_brief",
        summary="General relativity describes gravity as curvature of spacetime caused by mass and energy.",
    )

    def fake_gen(payload):
        assert payload["think"] is False
        assert payload["options"]["num_ctx"] == 4096
        assert payload["options"]["num_predict"] == 340
        return {
            "response": json.dumps({
                "root": "Black hole",
                "nodes": [
                    {"id": "n0", "term": "General relativity", "level": 0, "one_liner": "Gravity as spacetime curvature."},
                    {"id": "n1", "term": "Escape velocity", "level": 0, "one_liner": "Speed needed to break free."},
                    {"id": "n2", "term": "Event horizon", "level": 1, "one_liner": "Boundary of no return."},
                    {"id": "n3", "term": "Schwarzschild radius", "level": 1, "one_liner": "Critical radius for collapse."},
                    {"id": "n4", "term": "Hawking radiation", "level": 1, "one_liner": "Quantum emission near horizon."},
                    {"id": "n5", "term": "Black hole", "level": 2, "one_liner": "Region where nothing escapes."},
                ],
                "edges": [
                    {"from": "n0", "to": "n2"},
                    {"from": "n1", "to": "n2"},
                    {"from": "n2", "to": "n5"},
                    {"from": "n3", "to": "n5"},
                    {"from": "n4", "to": "n5"},
                ],
            })
        }

    g1 = extract_prereq_graph(
        title="Black hole",
        url="https://en.wikipedia.org/wiki/Black_hole",
        text="A black hole is predicted by general relativity and has an event horizon where escape velocity exceeds light speed.",
        memory_store=store,
        generate_fn=fake_gen,
    )
    assert g1["ok"] is True
    assert g1["total_count"] == 6
    by_term = {n["term"]: n for n in g1["nodes"]}
    assert by_term["General relativity"]["status"] == "known"
    assert "Intro to General Relativity" in by_term["General relativity"]["seen_in"]
    assert by_term["Escape velocity"]["status"] == "learn_first"

    # Mark Escape velocity known and verify persistence
    mk = store.mark_concept_known("Escape velocity", source_url="https://en.wikipedia.org/wiki/Black_hole")
    assert mk["ok"] is True
    g2 = extract_prereq_graph(
        title="Black hole",
        url="https://en.wikipedia.org/wiki/Black_hole",
        text="A black hole is predicted by general relativity and has an event horizon.",
        memory_store=store,
        generate_fn=fake_gen,
    )
    by_term2 = {n["term"]: n for n in g2["nodes"]}
    assert by_term2["Escape velocity"]["status"] == "known"


def test_prereq_graph_offline_fallback_and_http_routes(tmp_path, monkeypatch):
    from webx import prereq_learning
    from webx.memory_store import LocalMemoryStore

    def fail_post(*_a, **_kw):
        raise RuntimeError("Ollama offline")

    monkeypatch.setattr(prereq_learning.httpx, "post", fail_post)
    g_off = prereq_learning.extract_prereq_graph(
        title="Quantum Computing",
        text="Quantum Computing uses Qubits, Superposition, Quantum Entanglement, Quantum Gates, and Decoherence.",
        memory_store=LocalMemoryStore(db_path=tmp_path / "offline.db"),
    )
    assert g_off["ok"] is True
    assert g_off["model"] == "deterministic"
    assert len(g_off["nodes"]) >= 5
    assert len(g_off["edges"]) >= 3

    # HTTP /prereq/graph and /prereq/mark_known
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        req_mk = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/mark_known",
            data=json.dumps({"term": "Superposition", "url": "https://example.com/qc"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_mk, timeout=5) as r_mk:
            d_mk = json.loads(r_mk.read().decode("utf-8"))
        assert d_mk["ok"] is True

        req_g = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/graph",
            data=json.dumps({
                "title": "Quantum Computing",
                "url": "https://example.com/qc",
                "text": "Quantum Computing uses Superposition, Entanglement, and Quantum Gates.",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_g, timeout=5) as r_g:
            d_g = json.loads(r_g.read().decode("utf-8"))
        assert d_g["ok"] is True
        assert any(n["term"].lower() == "superposition" and n["status"] == "known" for n in d_g["nodes"])
    finally:
        server.shutdown()
        server.server_close()


def test_extract_prereq_graph_fts5_and_mark_known(tmp_path):
    from webx.memory_store import LocalMemoryStore
    from webx.prereq_learning import extract_prereq_graph

    store = LocalMemoryStore(db_path=tmp_path / "mem.db")
    store.record(
        title="Special Relativity Intro",
        url="https://example.org/relativity",
        domain="example.org",
        summary="Spacetime combines three spatial dimensions with time into a four-dimensional manifold.",
    )

    def fake_gen(payload):
        assert payload["think"] is False
        assert payload["options"]["num_ctx"] == 4096
        assert payload["options"]["num_predict"] == 340
        return {
            "response": json.dumps({
                "root": "Black Hole",
                "nodes": [
                    {"id": "n0", "term": "Spacetime", "level": 0, "one_liner": "4D fabric of space and time."},
                    {"id": "n1", "term": "Gravity", "level": 0, "one_liner": "Curvature of spacetime caused by mass."},
                    {"id": "n2", "term": "Escape Velocity", "level": 1, "one_liner": "Speed needed to break free of gravity."},
                    {"id": "n3", "term": "Event Horizon", "level": 1, "one_liner": "Boundary of no return."},
                    {"id": "n4", "term": "Black Hole", "level": 2, "one_liner": "Region where nothing escapes."},
                ],
                "edges": [
                    {"from": "n0", "to": "n3"},
                    {"from": "n1", "to": "n2"},
                    {"from": "n2", "to": "n3"},
                    {"from": "n3", "to": "n4"},
                ],
            })
        }

    g1 = extract_prereq_graph(
        title="Black Hole",
        url="https://example.org/black-hole",
        text="A black hole has an event horizon where escape velocity exceeds light speed in curved spacetime.",
        memory_store=store,
        generate_fn=fake_gen,
    )
    assert g1["ok"] is True
    assert len(g1["nodes"]) == 5
    by_term = {n["term"]: n for n in g1["nodes"]}
    assert by_term["Spacetime"]["status"] == "known"
    assert "Special Relativity" in by_term["Spacetime"]["seen_in"]
    assert by_term["Event Horizon"]["status"] == "learn_first"

    # Mark Event Horizon known and re-run graph
    mk = store.mark_concept_known("Event Horizon", "https://example.org/black-hole")
    assert mk["ok"] is True

    g2 = extract_prereq_graph(
        title="Black Hole",
        url="https://example.org/black-hole",
        text="A black hole has an event horizon.",
        memory_store=store,
        generate_fn=fake_gen,
    )
    by_term2 = {n["term"]: n for n in g2["nodes"]}
    assert by_term2["Event Horizon"]["status"] == "known"
    assert by_term2["Event Horizon"]["seen_in"] == "Marked known"


def test_extract_prereq_graph_offline_fallback(tmp_path):
    from webx.memory_store import LocalMemoryStore
    from webx.prereq_learning import extract_prereq_graph

    store = LocalMemoryStore(db_path=tmp_path / "mem_off.db")

    def fail_gen(_payload):
        raise RuntimeError("Ollama offline")

    g = extract_prereq_graph(
        title="Quantum Computing",
        url="https://example.org/qc",
        text="Quantum Computing uses Qubits, Superposition, Quantum Entanglement, and Quantum Gates to perform interference algorithms.",
        memory_store=store,
        generate_fn=fail_gen,
    )
    assert g["ok"] is True
    assert g["model"] == "deterministic"
    assert 6 <= len(g["nodes"]) <= 9
    assert len(g["edges"]) >= 4
    assert any(n["level"] == 2 for n in g["nodes"])


def test_bridge_prereq_graph_and_mark_known_http(tmp_path, monkeypatch):
    from webx import prereq_learning
    from webx.memory_store import LocalMemoryStore

    monkeypatch.setattr(prereq_learning, "httpx", type("_H", (), {
        "post": staticmethod(lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("offline")))
    })())

    cache_dir = tmp_path / "cache"
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=cache_dir)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        req_mk = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/mark_known",
            data=json.dumps({"term": "Superposition", "url": "https://example.org/qc"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_mk, timeout=5) as resp:
            mk_data = json.loads(resp.read().decode("utf-8"))
        assert mk_data["ok"] is True

        req_g = urllib.request.Request(
            f"http://127.0.0.1:{port}/prereq/graph",
            data=json.dumps({
                "title": "Quantum Computing",
                "url": "https://example.org/qc",
                "text": "Quantum Computing uses Superposition, Qubits, Quantum Entanglement, and Quantum Gates.",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_g, timeout=5) as resp:
            g_data = json.loads(resp.read().decode("utf-8"))
        assert g_data["ok"] is True
        assert any(n["term"].lower() == "superposition" and n["status"] == "known" for n in g_data["nodes"])
    finally:
        server.shutdown()
        server.server_close()

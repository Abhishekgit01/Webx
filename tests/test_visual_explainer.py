"""Unit tests for Webx Live Visual Explainer (storyboard, image fetchers, TTS routing, bridge)."""

from __future__ import annotations

import json
import threading
import urllib.request
from types import SimpleNamespace

from webx.bridge_server import create_bridge_server
from webx.visual_explainer import (
    VisualExplainerEngine,
    build_deterministic_storyboard,
    clean_topic_query,
    fetch_topic_image,
    parse_nasa_search,
    parse_wikipedia_summary,
    validate_explainer_storyboard,
)


def test_clean_topic_query_and_deterministic_black_hole():
    assert clean_topic_query("What is a black hole?") == "black hole"
    sb = build_deterministic_storyboard("What is a black hole?")
    assert sb["diagram_preset"] == "black_hole"
    assert sb["slider"] is not None
    assert sb["slider"]["effect"] == "radius"
    assert len(sb["hotspots"]) == 3
    assert len(sb["turns"]) >= 4
    speakers = {t["speaker"] for t in sb["turns"]}
    assert speakers == {"Juno", "Mira"}


def test_validate_explainer_storyboard_clamps_and_normalizes():
    raw = {
        "title": "Binary Tree",
        "subtitle": "Hierarchical structure",
        "diagram_preset": "tree_graph",
        "slider": {"label": "Depth", "min": 2, "max": 4, "value": 99, "unit": "lvls", "effect": "depth"},
        "hotspots": [
            {"id": 1, "label": "Root", "x": 150, "y": -10, "fact": "Top node"},
            {"id": 2, "label": "Leaf", "x": 50, "y": 80, "fact": "Bottom node"},
        ],
        "turns": [
            {"speaker": "Juno", "text": "Start at the root.", "hotspot_id": 1},
            {"speaker": "Unknown", "text": "End at the leaf.", "hotspot_id": 999},
        ],
    }
    sb = validate_explainer_storyboard(raw)
    assert sb is not None
    assert sb["slider"]["value"] == 4
    assert sb["hotspots"][0]["x"] == 92.0
    assert sb["hotspots"][0]["y"] == 10.0
    assert sb["turns"][1]["speaker"] == "Mira"
    assert sb["turns"][1]["hotspot_id"] == 1


def test_wikipedia_and_nasa_parsers_and_fetch_fail_soft():
    wiki = parse_wikipedia_summary({
        "title": "Black hole",
        "extract": "A black hole is a region of spacetime.",
        "thumbnail": {"source": "https://upload.wikimedia.org/bh.jpg"},
        "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Black_hole"}},
    })
    assert wiki["image_url"] == "https://upload.wikimedia.org/bh.jpg"
    assert "Black_hole" in wiki["attribution_url"]

    nasa = parse_nasa_search({
        "collection": {
            "items": [{
                "data": [{"nasa_id": "PIA123", "title": "M87*", "description": "Event Horizon Telescope"}],
                "links": [{"href": "https://images-assets.nasa.gov/m87.jpg", "render": "image"}],
            }]
        }
    })
    assert nasa["image_url"] == "https://images-assets.nasa.gov/m87.jpg"
    assert nasa["attribution_url"] == "https://images.nasa.gov/details/PIA123"

    def _mock_get(url: str, _hdrs: dict[str, str], _timeout: float):
        if "wikipedia.org" in url:
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "title": "Black hole",
                    "extract": "Spacetime region.",
                    "thumbnail": {"source": "https://example.com/bh.png"},
                    "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Black_hole"}},
                },
            )
        return SimpleNamespace(
            status_code=200,
            headers={"content-type": "image/png"},
            content=b"\x89PNG\r\n\x1a\nfake",
        )

    fetched = fetch_topic_image("What is a black hole?", http_get=_mock_get)
    assert fetched["image_data_url"].startswith("data:image/png;base64,")

    def _offline_get(_url: str, _hdrs: dict[str, str], _timeout: float):
        raise RuntimeError("offline")

    offline = fetch_topic_image("black hole", http_get=_offline_get)
    assert offline["image_data_url"] is None


def test_engine_routes_juno_and_mira_and_bridge_endpoint(tmp_path):
    calls: list[tuple[str, str]] = []

    class _FakeTTS:
        def health(self):
            return {"ok": True}

        def synthesize(self, text: str, voice: str = "Juno") -> bytes:
            calls.append((voice, text))
            return b"RIFFfakewav"

    engine = VisualExplainerEngine(
        tts_provider=_FakeTTS(),
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
        http_get=lambda *_a: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    server = create_bridge_server(host="127.0.0.1", port=0, tts_provider=_FakeTTS(), visual_explainer=engine, cache_dir=tmp_path)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/visual_explain",
            data=json.dumps({"topic": "What is a black hole?", "eager_tts": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["diagram_preset"] == "black_hole"
        assert data["tts_available"] is True
        assert all(t["audio_b64"] for t in data["turns"])
        assert any(v == "Juno" for v, _ in calls)
        assert any(v == "Mira" for v, _ in calls)
    finally:
        server.shutdown()
        server.server_close()

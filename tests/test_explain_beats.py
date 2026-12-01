"""Unit tests for Cinema Spotlight beats (`webx/explain_beats.py` & `/explain`)."""

from __future__ import annotations

import json
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.explain_beats import generate_explain_beats


def test_explain_beats_en_and_kn_fallback():
    sample = (
        "Black holes are regions of spacetime where gravity is so strong that nothing can escape. "
        "The event horizon marks the boundary of no return around the singularity. "
        "Hawking radiation predicts that black holes slowly lose mass over cosmic timescales."
    )
    en_res = generate_explain_beats(
        text=sample,
        title="Black hole",
        lang="en",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert en_res["ok"] is True
    assert en_res["lang"] == "en"
    assert en_res["fallback_used"] is True
    assert 1 <= len(en_res["beats"]) <= 4
    b0 = en_res["beats"][0]
    assert b0["spoken"] and b0["anchor_quote"]
    assert b0["anchor_quote"].lower() in sample.lower()

    kn_res = generate_explain_beats(
        text=sample,
        title="Black hole",
        lang="kn",
        chat_fn=lambda _p: json.dumps({
            "beats": [
                {
                    "step": 1,
                    "label": "ಪರಿಚಯ",
                    "spoken": "ಕಪ್ಪು ಕುಳಿಗಳು ಗುರುತ್ವಾಕರ್ಷಣೆ ಅತ್ಯಂತ ಬಲವಾಗಿರುವ ಬಾಹ್ಯಾಕಾಶ ಪ್ರದೇಶಗಳಾಗಿವೆ.",
                    "anchor_quote": "Black holes are regions of",
                    "highlights": ["Spacetime", "Gravity"],
                },
                {
                    "step": 2,
                    "label": "ಮುಖ್ಯ ಅಂಶ",
                    "spoken": "ಈವೆಂಟ್ ಹರೈಸನ್ ಎಂಬುದು ಯಾವುದೂ ತಪ್ಪಿಸಿಕೊಳ್ಳಲಾಗದ ಗಡಿಯಾಗಿದೆ.",
                    "anchor_quote": "event horizon marks the boundary",
                    "highlights": ["Event Horizon"],
                },
            ]
        }),
    )
    assert kn_res["ok"] is True
    assert kn_res["lang"] == "kn"
    assert kn_res["fallback_used"] is False
    assert len(kn_res["beats"]) == 2
    assert kn_res["beats"][0]["anchor_quote"].lower() in sample.lower()
    assert "ಕಪ್ಪು" in kn_res["beats"][0]["spoken"]


def test_bridge_explain_returns_beats_and_preserves_explanation(tmp_path):
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/explain",
            data=json.dumps({
                "tag": "p",
                "text": "Subscription auto-renews at ₹699/mo unless cancelled 24 hours before renewal. Standard shipping is free above ₹999.",
                "hostname": "shop.example.com",
                "lang": "en",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            assert resp.status == 200
            body = json.loads(resp.read().decode("utf-8"))
        assert body["ok"] is True
        assert "explanation" in body
        assert "beats" in body and len(body["beats"]) >= 1
        assert body["beats"][0]["spoken"]
        assert body["beats"][0]["anchor_quote"]
    finally:
        server.shutdown()
        server.server_close()

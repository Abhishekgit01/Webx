"""Tests for Single-Voice Audio Arbiter + Kannada (kn) TTS, STT, and Explain Mode."""

from __future__ import annotations

import json
from pathlib import Path
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.providers.elevenlabs_tts import (
    ElevenLabsTTSProvider,
    HybridTTSProvider,
    contains_kannada,
    resolve_tts_lang,
)
from webx.voice_router import generate_spoken_page_brief


def test_kannada_unicode_and_v4_turbo_voice_settings():
    kn_text = "ಕಪ್ಪು ಕುಳಿ ಎಂದರೆ ಬಾಹ್ಯಾಕಾಶದಲ್ಲಿ ಅತಿ ಹೆಚ್ಚು ಗುರುತ್ವಾಕರ್ಷಣೆ ಇರುವ ಪ್ರದೇಶ."
    assert contains_kannada(kn_text) is True
    assert resolve_tts_lang(kn_text, "en") == "kn"
    assert resolve_tts_lang("Hello world", "kn") == "kn"
    assert resolve_tts_lang("Hello world", "en") == "en"

    captured_stream = []

    def fake_stream(url, payload, headers, timeout):
        captured_stream.append((url, payload, headers, timeout))
        yield b"ID3-fake-mp3-chunk"

    prov = ElevenLabsTTSProvider(api_key="test-key", stream_fn=fake_stream)
    chunks = list(prov.stream_synthesize(kn_text, voice="Juno", language="en", speed=1.15))
    assert chunks == [b"ID3-fake-mp3-chunk"]
    assert len(captured_stream) == 1
    _url, payload, _headers, _timeout = captured_stream[0]
    assert payload["model_id"] == "eleven_v4_turbo"
    assert payload["language_code"] == "kn"
    assert payload["voice_settings"] == {"stability": 0.5, "similarity_boost": 0.75}
    assert "speed" not in payload["voice_settings"]
    assert "style" not in payload["voice_settings"]


def test_explain_page_kannada_instruction_and_bridge_http(monkeypatch, tmp_path):
    from webx import voice_router

    captured_prompts = []

    class _FakeResp:
        status_code = 200

        def json(self):
            return {
                "response": json.dumps({
                    "summary": "ಕಪ್ಪು ಕುಳಿ ಎಂಬುದು ಬೆಳಕು ಕೂಡ ತಪ್ಪಿಸಿಕೊಳ್ಳಲಾಗದ ಬಾಹ್ಯಾಕಾಶ ಪ್ರದೇಶವಾಗಿದೆ."
                })
            }

    def fake_post(url, json=None, timeout=12.0):
        captured_prompts.append(json)
        return _FakeResp()

    monkeypatch.setattr(voice_router.httpx, "post", fake_post)

    res = generate_spoken_page_brief(
        page_text="A black hole is a region of spacetime where gravity is so strong that nothing can escape.",
        title="Black hole",
        lang="kn",
    )
    assert res["ok"] is True
    assert res["lang"] == "kn"
    assert contains_kannada(res["spoken_text"])
    assert "Kannada" in captured_prompts[0]["prompt"]
    assert captured_prompts[0]["think"] is False

    # HTTP /voice_explain_page with lang="kn"
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/voice_explain_page",
            data=json.dumps({
                "page_text": "A black hole is a region of spacetime where gravity is so strong that nothing can escape.",
                "title": "Black hole",
                "lang": "kn",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["lang"] == "kn"
        assert contains_kannada(data["spoken_text"])
    finally:
        server.shutdown()
        server.server_close()


def test_single_voice_arbiter_guards_in_extension_js():
    root = Path(__file__).resolve().parent.parent / "webx-extension"
    bg = (root / "background.js").read_text(encoding="utf-8")
    ov = (root / "overlay.js").read_text(encoding="utf-8")
    sp = (root / "sidepanel" / "sidepanel.js").read_text(encoding="utf-8")

    assert "let speechGenerationId = 0;" in bg
    assert "broadcastTtsStopAll" in bg
    assert "webx:tts_stop_all" in bg
    assert "window.__webxOverlayBound" in ov
    assert "webx:tts_stop_all" in ov
    assert "stopAllOverlayAudio" in ov
    assert "webx:tts_stop_all" in sp
    assert "removeAttribute(\"src\")" in sp

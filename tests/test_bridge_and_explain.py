"""Unit tests for Unified Local Bridge Server, HN Link X-Ray, and placeholder removal."""

from __future__ import annotations

import io
import json
import threading
import urllib.request
import wave
from pathlib import Path

from webx.bridge_server import create_bridge_server


ROOT = Path(__file__).resolve().parent.parent


class _StubLLM:
    def health(self):
        return {"ok": True, "provider": "ollama_v1", "model": "gemma3:4b", "detail": "ready"}

    def generate_structured(self, messages, json_schema, max_tokens=80, timeout=4.0):
        return {
            "line1": "You agree to monthly auto-renewal unless canceled.",
            "line2": "Disputes go to private arbitration instead of court.",
            "risk": "caution",
        }


class _StubTTS:
    def health(self):
        return {"ok": True, "provider": "woof_local", "detail": "Juno ready"}

    def synthesize(self, text: str, voice: str = "Juno") -> bytes:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(b"\x00\x00" * 240)
        return buf.getvalue()


class _StubSTT:
    def health(self):
        return {"ok": True, "provider": "whisper_local", "detail": "faster-whisper ready"}

    def transcribe(self, audio_path: str) -> str:
        return "compare washing machines under 30000"


def test_bridge_server_health_explain_tts_stt():
    server = create_bridge_server(
        host="127.0.0.1",
        port=0,
        llm_provider=_StubLLM(),
        tts_provider=_StubTTS(),
        stt_provider=_StubSTT(),
    )
    port = server.server_address[1]
    base = f"http://127.0.0.1:{port}"
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        # 1. GET /health
        with urllib.request.urlopen(f"{base}/health", timeout=5) as resp:
            assert resp.status == 200
            assert resp.headers.get("Access-Control-Allow-Origin") == "*"
            assert resp.headers.get("Access-Control-Allow-Private-Network") == "true"
            health = json.loads(resp.read().decode("utf-8"))
        assert health["ok"] is True
        assert health["tts"] == "woof_local"
        assert health["tts_ok"] is True

        # 2. POST /explain (Tier 2)
        req_ex = urllib.request.Request(
            f"{base}/explain",
            data=json.dumps(
                {
                    "tag": "p",
                    "text": "By continuing you accept recurring charges and private dispute settlement.",
                    "hostname": "example.com",
                }
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_ex, timeout=5) as resp:
            ex = json.loads(resp.read().decode("utf-8"))
        assert ex["ok"] is True
        assert ex["explanation"]["tier"] == 2
        assert ex["explanation"]["risk"] == "caution"
        assert "Plain-language summary." not in ex["explanation"]["line2"]

        # 3. POST /tts -> valid RIFF/WAVE header
        req_tts = urllib.request.Request(
            f"{base}/tts",
            data=json.dumps({"text": "Total is ₹16,490", "voice": "Juno"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_tts, timeout=5) as resp:
            assert resp.headers.get("Content-Type") == "audio/wav"
            wav_bytes = resp.read()
        assert wav_bytes[:4] == b"RIFF"
        assert wav_bytes[8:12] == b"WAVE"

        # 4. POST /stt
        req_stt = urllib.request.Request(
            f"{base}/stt",
            data=b"RIFF\x00\x00\x00\x00WAVEfmt ",
            headers={"Content-Type": "audio/wav"},
            method="POST",
        )
        with urllib.request.urlopen(req_stt, timeout=5) as resp:
            stt = json.loads(resp.read().decode("utf-8"))
        assert stt["ok"] is True
        assert stt["text"] == "compare washing machines under 30000"
    finally:
        server.shutdown()
        server.server_close()


def test_hn_titleline_link_resolution_and_no_placeholder_summary():
    content_js = (ROOT / "webx-extension" / "content.js").read_text(encoding="utf-8")
    background_js = (ROOT / "webx-extension" / "background.js").read_text(encoding="utf-8")
    cursor_py = (ROOT / "webx" / "cursor_explain.py").read_text(encoding="utf-8")

    assert "span.titleline" in content_js
    assert "Plain-language summary." not in background_js
    assert "Plain-language summary." not in cursor_py
    assert "Plain-language summary." not in content_js
    assert (ROOT / "webx-extension" / "mic_permission.html").exists()
    assert (ROOT / "webx-extension" / "mic_permission.js").exists()

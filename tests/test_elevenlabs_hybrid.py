"""Unit tests for Hybrid ElevenLabs TTS Provider with automatic local Underdog Woof failover."""

from __future__ import annotations

import json
import threading
import urllib.request

import pytest

from webx.bridge_server import create_bridge_server
from webx.providers.base import ProviderError
from webx.providers.elevenlabs_tts import (
    DEFAULT_JUNO_VOICE,
    DEFAULT_MIRA_VOICE,
    ElevenLabsTTSProvider,
    HybridTTSProvider,
)


class _StubWoof:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.voice = "Juno"
        self.name = "woof_local"

    def health(self):
        return {"ok": True, "provider": "woof_local", "detail": "stub woof ready"}

    def synthesize(self, text: str, voice: str = "Juno") -> bytes:
        self.calls.append((voice, text))
        return b"RIFFwoofwav"


def test_elevenlabs_request_format_and_voice_mapping(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")
    captured: list[tuple[str, dict, dict]] = []

    def _mock_req(req: urllib.request.Request, _timeout: float) -> bytes:
        captured.append((
            req.full_url,
            {k.lower(): v for k, v in req.header_items()},
            json.loads(req.data.decode("utf-8")),
        ))
        return b"ID3mp3bytes"

    el = ElevenLabsTTSProvider(request_fn=_mock_req)
    woof = _StubWoof()
    hyb = HybridTTSProvider(elevenlabs=el, local_woof=woof, tts_mode="auto")

    r_juno = hyb.synthesize_with_meta("Hello from Juno.", voice="Juno")
    r_mira = hyb.synthesize_with_meta("Hello from Mira.", voice="Mira")

    assert r_juno["provider"] == "elevenlabs"
    assert r_juno["mime_type"] == "audio/mpeg"
    assert r_juno["fallback_used"] is False
    assert r_juno["audio_bytes"] == b"ID3mp3bytes"
    assert len(woof.calls) == 0

    assert DEFAULT_JUNO_VOICE in captured[0][0]
    assert DEFAULT_MIRA_VOICE in captured[1][0]
    assert captured[0][1]["xi-api-key"] == "xi-test-key-123"
    assert captured[0][2]["model_id"] == "eleven_flash_v2_5"
    assert captured[0][2]["output_format"] == "mp3_44100_128"

    # Non-Flash language (Kannada 'kn') automatically routes to eleven_v4_turbo
    r_kn = hyb.synthesize_with_meta("Namaskara.", voice="Juno", language="kn")
    assert r_kn["model"] == "elevenlabs/eleven_v4_turbo"
    assert captured[2][2]["model_id"] == "eleven_v4_turbo"
    assert captured[2][2]["language_code"] == "kn"


def test_automatic_failover_on_http_error_timeout_and_missing_key(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")

    def _failing_req(_req: urllib.request.Request, _timeout: float) -> bytes:
        raise ProviderError("HTTP 500 / timeout")

    el = ElevenLabsTTSProvider(request_fn=_failing_req)
    woof = _StubWoof()
    hyb = HybridTTSProvider(elevenlabs=el, local_woof=woof, tts_mode="auto")

    r1 = hyb.synthesize_with_meta("Testing failover.", voice="Mira")
    assert r1["provider"] == "woof_local"
    assert r1["mime_type"] == "audio/wav"
    assert r1["fallback_used"] is True
    assert r1["audio_bytes"] == b"RIFFwoofwav"
    assert len(woof.calls) == 1

    # Missing API key also falls back cleanly
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    el_nokey = ElevenLabsTTSProvider(request_fn=_failing_req)
    hyb_nokey = HybridTTSProvider(elevenlabs=el_nokey, local_woof=woof, tts_mode="auto")
    r2 = hyb_nokey.synthesize_with_meta("No key fallback.", voice="Juno")
    assert r2["provider"] == "woof_local"
    assert r2["mime_type"] == "audio/wav"


def test_local_only_and_pii_guard_make_zero_network_calls(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")
    net_calls = 0

    def _should_not_run(_req: urllib.request.Request, _timeout: float) -> bytes:
        nonlocal net_calls
        net_calls += 1
        return b"ID3mp3bytes"

    el = ElevenLabsTTSProvider(request_fn=_should_not_run)
    woof = _StubWoof()
    hyb = HybridTTSProvider(elevenlabs=el, local_woof=woof, tts_mode="local_only")

    r1 = hyb.synthesize_with_meta("Local only mode.", voice="Juno")
    assert r1["provider"] == "woof_local"
    assert r1["mime_type"] == "audio/wav"
    assert net_calls == 0

    # PII guard blocks sending email/phone to cloud even in auto mode
    r2 = hyb.synthesize_with_meta("Email aarav@example.com about order.", voice="Juno", tts_mode="auto")
    assert r2["provider"] == "woof_local"
    assert net_calls == 0


def test_direct_provider_refuses_pii_without_any_network_call(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")
    calls = 0

    def _should_not_run(_req: urllib.request.Request, _timeout: float) -> bytes:
        nonlocal calls
        calls += 1
        return b"ID3mp3bytes"

    el = ElevenLabsTTSProvider(request_fn=_should_not_run)
    for text in (
        "Email aarav@example.com about the order.",
        "Call +91 98765 43210.",
        "password=supersecret123",
    ):
        with pytest.raises(ProviderError):
            el.synthesize(text)
    assert calls == 0

    assert el.synthesize("Safe studio voice.") == b"ID3mp3bytes"
    assert calls == 1


def test_bridge_health_and_tts_mime_routing(tmp_path, monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")
    el = ElevenLabsTTSProvider(request_fn=lambda _r, _t: b"ID3mp3stream")
    woof = _StubWoof()
    hyb = HybridTTSProvider(elevenlabs=el, local_woof=woof, tts_mode="auto")

    bridge = create_bridge_server(host="127.0.0.1", port=0, tts_provider=hyb, cache_dir=tmp_path)
    port = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as resp:
            h = json.loads(resp.read().decode("utf-8"))
        assert h["tts_provider"] == "hybrid"
        assert h["elevenlabs_configured"] is True

        req_mp3 = urllib.request.Request(
            f"http://127.0.0.1:{port}/tts",
            data=json.dumps({"text": "Studio voice", "voice": "Juno", "tts_mode": "auto"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_mp3, timeout=5) as r1:
            assert r1.headers.get("Content-Type") == "audio/mpeg"
            assert r1.headers.get("X-Webx-TTS-Provider") == "elevenlabs"
            assert r1.read() == b"ID3mp3stream"

        req_wav = urllib.request.Request(
            f"http://127.0.0.1:{port}/tts",
            data=json.dumps({"text": "Local voice", "voice": "Juno", "tts_mode": "local_only"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_wav, timeout=5) as r2:
            assert r2.headers.get("Content-Type") == "audio/wav"
            assert r2.headers.get("X-Webx-TTS-Provider") == "woof_local"
            assert r2.read() == b"RIFFwoofwav"
    finally:
        bridge.shutdown()
        bridge.server_close()


def test_stream_synthesize_endpoint_speed_clamp_and_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "xi-test-key-123")
    captured: list[tuple[str, dict]] = []

    def _mock_stream(url: str, payload: dict, _headers: dict, _timeout: float):
        captured.append((url, payload))
        yield b"ID3chunk1"
        yield b"ID3chunk2"

    el = ElevenLabsTTSProvider(stream_fn=_mock_stream)
    woof = _StubWoof()
    hyb = HybridTTSProvider(elevenlabs=el, local_woof=woof, tts_mode="auto")

    # Speed clamped to [0.7, 1.2]
    chunks_hi = list(el.stream_synthesize("Fast reply.", voice="Juno", speed=2.5))
    assert b"".join(chunks_hi) == b"ID3chunk1ID3chunk2"
    assert f"/v1/text-to-speech/{DEFAULT_JUNO_VOICE}/stream?output_format=mp3_22050_32" in captured[0][0]
    assert captured[0][1]["model_id"] == "eleven_flash_v2_5"
    assert captured[0][1]["voice_settings"]["speed"] == 1.2

    chunks_lo = list(el.stream_synthesize("Slow reply.", voice="Juno", speed=0.2))
    assert captured[1][1]["voice_settings"]["speed"] == 0.7

    # Bridge GET /tts/stream streams MP3 and falls back to Woof on PII
    bridge = create_bridge_server(host="127.0.0.1", port=0, tts_provider=hyb, cache_dir=tmp_path)
    port = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/tts/stream?text=Hello+world&voice=Juno&speed=1.08",
            timeout=5,
        ) as rs:
            assert rs.headers.get("Content-Type") == "audio/mpeg"
            assert rs.read() == b"ID3chunk1ID3chunk2"

        # PII triggers local Woof fallback
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/tts/stream?text=Email+test%40example.com&voice=Juno",
            timeout=5,
        ) as rs_pii:
            assert rs_pii.headers.get("Content-Type") == "audio/wav"
            assert rs_pii.read() == b"RIFFwoofwav"
    finally:
        bridge.shutdown()
        bridge.server_close()


def test_voice_router_spoken_sentences_and_latency():
    import time
    from webx.voice_router import route_voice_utterance, split_spoken_sentences

    assert split_spoken_sentences("First sentence. Second one! Third?") == [
        "First sentence.",
        "Second one!",
        "Third?",
    ]
    t0 = time.perf_counter()
    res = route_voice_utterance("organize my tabs", open_tab_count=7)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert elapsed_ms < 50.0
    assert res["action"] == "organize_tabs"
    assert isinstance(res["spoken_sentences"], list)
    assert len(res["spoken_sentences"]) >= 1

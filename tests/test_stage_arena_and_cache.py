"""Unit tests for Stage Arena (gauntlet.html) and bridge TTS/visual_explain caches."""

from __future__ import annotations

import json
from pathlib import Path
import re
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.visual_explainer import VisualExplainerEngine

ROOT = Path(__file__).resolve().parent.parent


def test_tts_and_visual_explain_caches_and_nocache():
    tts_calls: list[tuple[str, str]] = []
    explain_calls: list[str] = []

    class _CountingTTS:
        def health(self):
            return {"ok": True}

        def synthesize(self, text: str, voice: str = "Juno") -> bytes:
            tts_calls.append((voice, text))
            return f"RIFF-{voice}-{len(tts_calls)}".encode("utf-8")

    class _CountingVisual:
        def __init__(self, tts_proxy):
            self.inner = VisualExplainerEngine(
                tts_provider=tts_proxy,
                chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
                http_get=lambda *_a: (_ for _ in ()).throw(RuntimeError("offline")),
            )

        def explain(self, *, topic: str, context: str = "", follow_up: str = ""):
            explain_calls.append(topic)
            return self.inner.explain(topic=topic, context=context, follow_up=follow_up)

    tts_raw = _CountingTTS()
    server = create_bridge_server(host="127.0.0.1", port=0, tts_provider=tts_raw)
    # Replace visual engine with counting wrapper sharing the cached tts proxy
    # Test /tts cache directly via HTTP
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        for _ in range(2):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/tts",
                data=json.dumps({"text": "Cache test line", "voice": "Juno"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                assert resp.status == 200
                _ = resp.read()
        assert len(tts_calls) == 1, f"Expected 1 TTS synthesis call (2nd cached), got {tts_calls}"
    finally:
        server.shutdown()
        server.server_close()

    # Now test /visual_explain cache + nocache: true
    tts_calls.clear()
    server2 = create_bridge_server(
        host="127.0.0.1",
        port=0,
        tts_provider=tts_raw,
        visual_explainer=_CountingVisual(tts_raw),
    )
    port2 = server2.server_address[1]
    t2 = threading.Thread(target=server2.serve_forever, daemon=True)
    t2.start()
    try:
        def _post_ve(payload: dict) -> dict:
            req = urllib.request.Request(
                f"http://127.0.0.1:{port2}/visual_explain",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                return json.loads(resp.read().decode("utf-8"))

        r1 = _post_ve({"topic": "What is a black hole?"})
        r2 = _post_ve({"topic": "black hole"})
        assert r1["ok"] is True and r2["ok"] is True
        assert r2.get("cached") is True
        assert len(explain_calls) == 1

        r3 = _post_ve({"topic": "black hole", "nocache": True})
        assert r3.get("cached") is not True
        assert len(explain_calls) == 2
    finally:
        server2.shutdown()
        server2.server_close()


def test_gauntlet_html_zero_external_assets():
    html = (ROOT / "demo" / "gauntlet.html").read_text(encoding="utf-8")
    assert not re.search(r"""(?:src|href)\s*=\s*["']https?://""", html, re.I), (
        "demo/gauntlet.html must contain zero external http(s) asset links"
    )

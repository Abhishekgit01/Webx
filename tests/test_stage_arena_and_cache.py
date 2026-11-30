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


def test_tts_and_visual_explain_caches_and_nocache(tmp_path):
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

        def explain(self, *, topic: str, context: str = "", follow_up: str = "", eager_tts: bool = False):
            explain_calls.append(topic)
            return self.inner.explain(topic=topic, context=context, follow_up=follow_up, eager_tts=eager_tts)

    tts_raw = _CountingTTS()
    server = create_bridge_server(host="127.0.0.1", port=0, tts_provider=tts_raw, cache_dir=tmp_path / "c1")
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
        cache_dir=tmp_path / "c2",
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


def test_non_blocking_eager_tts_false_vs_warmed_cache(tmp_path):
    from webx.tab_briefing import TabBriefingEngine

    tts_calls: list[str] = []

    class _SlowTTS:
        def health(self):
            return {"ok": True}

        def synthesize(self, text: str, voice: str = "Juno") -> bytes:
            tts_calls.append(f"{voice}:{text}")
            return b"RIFFwarm"

    raw_tts = _SlowTTS()
    from webx.bridge_server import _CachedTTSProxy

    proxy = _CachedTTSProxy(raw_tts, max_entries=64, cache_dir=tmp_path)
    ve = VisualExplainerEngine(
        tts_provider=proxy,
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
        http_get=lambda *_a: (_ for _a in ()).throw(RuntimeError("offline")),
    )
    tb = TabBriefingEngine(
        tts_provider=proxy,
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )

    # 1. eager_tts=False returns immediately with 0 synthesize() calls and audio_b64=None
    res_ve_fast = ve.explain(topic="What is a black hole?", eager_tts=False)
    res_tb_fast = tb.generate(
        [{"tabId": 1, "title": "Deal A", "text": "Price Rs 18,990."}],
        eager_tts=False,
    )
    assert res_ve_fast["ok"] is True
    assert res_tb_fast["ok"] is True
    assert len(tts_calls) == 0, f"Expected 0 blocking TTS calls when eager_tts=False, got {tts_calls}"
    assert all(t["audio_b64"] is None for t in res_ve_fast["turns"])
    assert all(t["audio_b64"] is None for t in res_tb_fast["turns"])

    # 2. Warm with eager_tts=True -> populates proxy cache -> subsequent eager_tts=False gets cached audio_b64!
    res_ve_warm = ve.explain(topic="What is a black hole?", eager_tts=True)
    res_tb_warm = tb.generate(
        [{"tabId": 1, "title": "Deal A", "text": "Price Rs 18,990."}],
        eager_tts=True,
    )
    assert res_ve_warm["tts_available"] is True
    assert res_tb_warm["tts_available"] is True
    count_after_warm = len(tts_calls)
    assert count_after_warm > 0

    res_ve_cached = ve.explain(topic="What is a black hole?", eager_tts=False)
    res_tb_cached = tb.generate(
        [{"tabId": 1, "title": "Deal A", "text": "Price Rs 18,990."}],
        eager_tts=False,
    )
    assert len(tts_calls) == count_after_warm, "Expected 0 new synthesize calls on warmed cache"
    assert all(t["audio_b64"] is not None for t in res_ve_cached["turns"])
    assert all(t["audio_b64"] is not None for t in res_tb_cached["turns"])


def test_disk_cache_persistence_and_cache_before_network(tmp_path):
    """Disk cache must survive a bridge restart and return before calling visual.explain."""
    calls: list[str] = []

    class _FakeTTS:
        def health(self):
            return {"ok": True}

        def synthesize(self, text: str, voice: str = "Juno") -> bytes:
            return f"RIFF-{voice}-{len(text)}".encode("utf-8")

    class _Explainer:
        def __init__(self, should_fail: bool = False):
            self.should_fail = should_fail
            self.inner = VisualExplainerEngine(
                tts_provider=_FakeTTS(),
                chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
                http_get=lambda *_a: (_ for _ in ()).throw(RuntimeError("offline")),
            )

        def explain(self, *, topic: str, context: str = "", follow_up: str = "", eager_tts: bool = False):
            calls.append(topic)
            if self.should_fail:
                raise AssertionError("visual.explain should NOT be called on disk cache hit!")
            return self.inner.explain(topic=topic, context=context, follow_up=follow_up, eager_tts=eager_tts)

    # Boot 1: populate disk cache with eager_tts=True
    s1 = create_bridge_server(
        host="127.0.0.1",
        port=0,
        tts_provider=_FakeTTS(),
        visual_explainer=_Explainer(should_fail=False),
        cache_dir=tmp_path,
    )
    p1 = s1.server_address[1]
    threading.Thread(target=s1.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{p1}/visual_explain",
            data=json.dumps({"topic": "What is a black hole?", "eager_tts": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            d1 = json.loads(resp.read().decode("utf-8"))
        assert d1["ok"] is True
        assert all(t["audio_b64"] for t in d1["turns"])
        assert len(calls) == 1
    finally:
        s1.shutdown()
        s1.server_close()

    # Boot 2 (fresh server, empty memory cache): must hit disk BEFORE calling visual.explain
    s2 = create_bridge_server(
        host="127.0.0.1",
        port=0,
        tts_provider=_FakeTTS(),
        visual_explainer=_Explainer(should_fail=True),
        cache_dir=tmp_path,
    )
    p2 = s2.server_address[1]
    threading.Thread(target=s2.serve_forever, daemon=True).start()
    try:
        for eager_flag in (False, True):
            req = urllib.request.Request(
                f"http://127.0.0.1:{p2}/visual_explain",
                data=json.dumps({"topic": "black hole", "eager_tts": eager_flag}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                d2 = json.loads(resp.read().decode("utf-8"))
            assert d2["ok"] is True
            assert d2.get("cached") is True
            assert all(t["audio_b64"] for t in d2["turns"])
        assert len(calls) == 1
    finally:
        s2.shutdown()
        s2.server_close()

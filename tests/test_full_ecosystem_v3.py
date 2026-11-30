"""Unit tests for Mega-Pack 3: WebMCP, SQLite FTS5 Memory, Pocket WAV, and Community Trap Lists."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
import threading
import urllib.request
import wave

import pytest

from webx.bridge_server import create_bridge_server
from webx.community_lists import validate_community_trap_list
from webx.memory_store import LocalMemoryStore
from webx.pocket_export import PocketBundleStore, stitch_wav_turns
from webx.webmcp_bridge import score_site_readiness, synthesize_webmcp_tools

ROOT = Path(__file__).resolve().parent.parent


def _make_wav_b64(duration_ms: int = 80) -> str:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(24000)
        wf.writeframes(b"\x00\x00" * int(24000 * duration_ms / 1000))
    return base64.b64encode(buf.getvalue()).decode("ascii")


def test_webmcp_polyfill_and_native():
    poly = synthesize_webmcp_tools({
        "title": "Store",
        "forms": [{"name": "search", "is_search": True, "fields": [{"name": "q", "type": "search", "required": True}, {"name": "password", "type": "password"}]}],
        "buttons": [{"label": "Checkout"}],
    })
    assert poly["mode"] == "polyfilled"
    names = {t["name"] for t in poly["tools"]}
    assert "search_catalog" in names and "click_checkout" in names
    assert "password" not in poly["tools"][0]["inputSchema"]["properties"]

    readiness = score_site_readiness({"title": "Store", "unlabeled_controls": 1, "trap_count": 1, "forms": [], "buttons": []})
    assert 0 < readiness["overall"] <= 100

    native = synthesize_webmcp_tools({"has_model_context": True, "native_tools": [{"name": "native_buy", "inputSchema": {}}]})
    assert native["mode"] == "native" and native["tools"][0]["name"] == "native_buy"


def test_sqlite_fts5_memory_search_and_wipe(tmp_path):
    store = LocalMemoryStore(db_path=tmp_path / "mem.db")
    store.record(
        title="Sony WH-1000XM5",
        url="https://shop.example/xm5",
        domain="shop.example",
        kind="compare",
        summary="Compared headphones password=supersecret123",
        prices=["₹26,990"],
        shared_fields=["phone", "password", "email"],
    )
    hits = store.search("headphones")
    assert len(hits) == 1
    assert "supersecret123" not in hits[0]["summary"]
    assert "password" not in hits[0]["shared_fields"]
    assert "phone" in hits[0]["shared_fields"]

    store.clear()
    assert store.search("headphones") == []


def test_pocket_wav_stitching_and_http_download(tmp_path):
    b64 = _make_wav_b64()
    stitched = stitch_wav_turns([{"speaker": "Juno", "audio_b64": b64}, {"speaker": "Mira", "audio_b64": b64}])
    assert stitched[:4] == b"RIFF"

    bridge = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path)
    port = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/pocket/bundle",
            data=json.dumps({"topic": "Black Hole", "turns": [{"audio_b64": b64}, {"audio_b64": b64}]}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["filename"] == "webx_briefing_black_hole.wav"
        assert len(data["qr_matrix"]) == 21
        with urllib.request.urlopen(data["download_url"], timeout=5) as dl:
            assert dl.status == 200 and dl.read()[:4] == b"RIFF"
    finally:
        bridge.shutdown()
        bridge.server_close()


def test_community_trap_list_validation():
    raw = json.loads((ROOT / "demo" / "community_traps_india.json").read_text(encoding="utf-8"))
    res = validate_community_trap_list(raw)
    assert res["ok"] is True and res["count"] == 4

    with pytest.raises(ValueError):
        validate_community_trap_list({"name": "Bad", "rules": [{"id": "x", "onclick": "alert(1)"}]})

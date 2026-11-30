"""Unit tests for Video Lecture Time-Machine (BM25 matching, v1.2.x YouTube transcripts, cache, /video_chapters)."""

from __future__ import annotations

import json
import sys
import threading
import types
import urllib.request
from pathlib import Path

from webx.bridge_server import create_bridge_server
from webx.video_timemachine import (
    VideoTimeMachineEngine,
    extract_youtube_id,
    fetch_youtube_captions,
    format_timestamp,
    score_captions,
)


def test_extract_youtube_id_and_format_timestamp():
    assert extract_youtube_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert extract_youtube_id("https://youtu.be/dQw4w9WgXcQ?t=12") == "dQw4w9WgXcQ"
    assert extract_youtube_id("https://www.youtube.com/shorts/abcDEF12345") == "abcDEF12345"
    assert extract_youtube_id("https://www.youtube.com/embed/xyz98765432?autoplay=1") == "xyz98765432"
    assert extract_youtube_id("https://example.com/lecture.html") is None
    assert format_timestamp(18) == "00:18"
    assert format_timestamp(3665) == "01:01:05"
    assert fetch_youtube_captions("https://example.com/lecture.html") == []


def test_v12x_youtube_transcript_fetch_and_disk_cache(tmp_path: Path, monkeypatch):
    calls = {"fetch": 0}

    class FakeFetched:
        def __init__(self, rows):
            self._rows = rows

        def to_raw_data(self):
            return self._rows

    class FakeApi:
        def fetch(self, video_id, languages=("en",)):
            calls["fetch"] += 1
            assert video_id == "dQw4w9WgXcQ"
            return FakeFetched([
                {"start": 4.0, "text": "Intro to Binary Trees"},
                {"start": 18.0, "text": "Time Complexity O(log n)"},
            ])

    fake_mod = types.ModuleType("youtube_transcript_api")
    fake_mod.YouTubeTranscriptApi = FakeApi
    monkeypatch.setitem(sys.modules, "youtube_transcript_api", fake_mod)

    caps1, src1 = fetch_youtube_captions(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        cache_dir=tmp_path,
        return_source=True,
    )
    assert src1 == "youtube_api"
    assert len(caps1) == 2
    assert calls["fetch"] == 1
    assert (tmp_path / "dQw4w9WgXcQ.json").exists()

    # Second call hits disk cache even if API fails (offline/Airplane Mode)
    class OfflineApi:
        def fetch(self, *_a, **_kw):
            raise RuntimeError("offline")

    fake_mod.YouTubeTranscriptApi = OfflineApi
    caps2, src2 = fetch_youtube_captions(
        "https://youtu.be/dQw4w9WgXcQ",
        cache_dir=tmp_path,
        return_source=True,
    )
    assert src2 == "cache"
    assert caps2 == caps1

    # Uncached offline video fails soft to []
    caps3, src3 = fetch_youtube_captions(
        "https://www.youtube.com/shorts/zzzz1111222",
        cache_dir=tmp_path,
        return_source=True,
    )
    assert caps3 == []
    assert src3 == "none"


def test_score_captions_and_bridge_video_jump_and_chapters():
    captions = [
        {"start": 5, "text": "Binary Trees and Leaves allow fast hierarchical search."},
        {"start": 18, "text": "Time Complexity O(log n) halves the remaining search space at every step."},
        {"start": 32, "text": "Black Hole Event Horizon is the boundary beyond which not even light escapes."},
    ]
    best = score_captions("Jump to where they explain time complexity", captions)
    assert best is not None
    assert best["start"] == 18.0
    assert "Time Complexity" in best["text"]

    tm = VideoTimeMachineEngine(chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")))
    server = create_bridge_server(host="127.0.0.1", port=0, video_timemachine=tm)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/video_jump",
            data=json.dumps({
                "query": "where do they explain black hole event horizon",
                "video_url": "http://127.0.0.1:8767/lecture_fixture.html",
                "captions": captions,
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["timestamp_sec"] == 32.0
        assert data["formatted_time"] == "00:32"
        assert data["local"] is True

        ch_req = urllib.request.Request(
            f"http://127.0.0.1:{port}/video_chapters",
            data=json.dumps({
                "video_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "captions": captions,
                "title": "CS201 Lecture",
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(ch_req, timeout=5) as resp:
            ch_data = json.loads(resp.read().decode("utf-8"))
        assert ch_data["ok"] is True
        assert ch_data["video_id"] == "dQw4w9WgXcQ"
        assert len(ch_data["chapters"]) == 3
        assert ch_data["chapters"][1]["formatted_time"] == "00:18"
        assert ch_data["chapters"][1]["start"] == 18.0
    finally:
        server.shutdown()
        server.server_close()

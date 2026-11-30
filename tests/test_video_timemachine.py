"""Unit tests for Video Lecture Time-Machine (BM25 matching, YouTube ID, /video_jump endpoint)."""

from __future__ import annotations

import json
import threading
import urllib.request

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
    assert extract_youtube_id("https://example.com/lecture.html") is None
    assert format_timestamp(18) == "00:18"
    assert format_timestamp(3665) == "01:01:05"
    # Missing youtube_transcript_api or offline fails soft to []
    assert fetch_youtube_captions("https://example.com/lecture.html") == []


def test_score_captions_and_bridge_video_jump():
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
    finally:
        server.shutdown()
        server.server_close()

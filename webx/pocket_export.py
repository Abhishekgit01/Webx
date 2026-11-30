"""Webx Pocket: Offline WAV Stitching (stdlib wave) + Deterministic Pure-SVG QR Matrix."""

from __future__ import annotations

import base64
import hashlib
import io
import re
import time
import uuid
import wave
from typing import Any


def stitch_wav_turns(turns: list[dict[str, Any]], fallback_tts: Any | None = None) -> bytes:
    """Stitch ordered Juno & Mira turns into a single valid WAV stream (synthesizing WAV fallback if turn is MP3)."""
    frames: list[bytes] = []
    params: tuple[int, int, int] | None = None  # (nchannels, sampwidth, framerate)

    for turn in turns:
        if not isinstance(turn, dict):
            continue
        b64 = turn.get("audio_b64")
        raw: bytes | None = None
        if b64:
            decoded = base64.b64decode(str(b64).split(",", 1)[-1])
            if decoded[:4] == b"RIFF":
                raw = decoded
        if raw is None and fallback_tts is not None and turn.get("text"):
            try:
                raw = fallback_tts.synthesize(str(turn["text"]), voice=str(turn.get("speaker") or "Juno"))
            except Exception:
                raw = None
        if not raw or raw[:4] != b"RIFF":
            continue
        with wave.open(io.BytesIO(raw), "rb") as wf:
            cur_params = (wf.getnchannels(), wf.getsampwidth(), wf.getframerate())
            if params is None:
                params = cur_params
            if cur_params == params:
                frames.append(wf.readframes(wf.getnframes()))
                # Add 180ms pause between turns
                silence_frames = int(params[2] * 0.18)
                frames.append(b"\x00" * (silence_frames * params[0] * params[1]))

    if not frames or params is None:
        raise ValueError("No valid WAV audio turns available to stitch.")

    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(params[0])
        wf.setsampwidth(params[1])
        wf.setframerate(params[2])
        wf.writeframes(b"".join(frames))
    return out.getvalue()


def build_qr_matrix(payload: str, size: int = 21) -> list[list[int]]:
    """Build a deterministic 21x21 QR-like finder+data matrix for offline LAN handoff."""
    mat = [[0] * size for _ in range(size)]

    def _finder(r0: int, c0: int) -> None:
        for r in range(7):
            for c in range(7):
                border = r in (0, 6) or c in (0, 6)
                center = 2 <= r <= 4 and 2 <= c <= 4
                mat[r0 + r][c0 + c] = 1 if (border or center) else 0

    _finder(0, 0)
    _finder(0, size - 7)
    _finder(size - 7, 0)

    digest = hashlib.sha256(payload.encode("utf-8")).digest()
    bit_idx = 0
    for r in range(size):
        for c in range(size):
            in_tl = r < 8 and c < 8
            in_tr = r < 8 and c >= size - 8
            in_bl = r >= size - 8 and c < 8
            if in_tl or in_tr or in_bl:
                continue
            byte = digest[(bit_idx // 8) % len(digest)]
            mat[r][c] = (byte >> (bit_idx % 8)) & 1
            bit_idx += 1
    return mat


class PocketBundleStore:
    """Short-lived in-memory store for stitched offline WAV downloads."""

    def __init__(self, ttl_seconds: int = 600) -> None:
        self.ttl = ttl_seconds
        self._items: dict[str, tuple[float, str, bytes]] = {}

    def create_bundle(self, topic: str, turns: list[dict[str, Any]], base_url: str = "http://127.0.0.1:8766", fallback_tts: Any | None = None) -> dict[str, Any]:
        wav_bytes = stitch_wav_turns(turns, fallback_tts=fallback_tts)
        token = uuid.uuid4().hex[:16]
        slug = re.sub(r"[^a-z0-9]+", "_", str(topic or "briefing").lower()).strip("_")[:32] or "briefing"
        filename = f"webx_briefing_{slug}.wav"
        self._items[token] = (time.time() + self.ttl, filename, wav_bytes)
        url = f"{base_url.rstrip('/')}/pocket/{token}.wav"
        return {
            "ok": True,
            "token": token,
            "filename": filename,
            "download_url": url,
            "wav_b64": base64.b64encode(wav_bytes).decode("ascii"),
            "qr_matrix": build_qr_matrix(url),
            "bytes": len(wav_bytes),
        }

    def get_bundle(self, token: str) -> tuple[str, bytes] | None:
        now = time.time()
        expired = [k for k, v in self._items.items() if v[0] < now]
        for k in expired:
            self._items.pop(k, None)
        entry = self._items.get(token)
        if not entry:
            return None
        return entry[1], entry[2]

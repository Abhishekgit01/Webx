"""Underdog Woof local CPU TTS adapter (40.6 MB pure-NumPy, default voice Juno)."""

from __future__ import annotations

import io
import os
import re
import sys
import threading
import wave
from pathlib import Path
from typing import Any

from .base import ProviderError, TTSProvider

ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_WOOF_DIR = ROOT / "models" / "underdog-woof"

_HEX_HASH_RE = re.compile(r"\b(?:sha256:)?[0-9a-f]{24,}\b", re.I)
_URL_RE = re.compile(r"https?://\S+", re.I)
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.I)
_UNCLOSED_THINK_RE = re.compile(r"<think>.*$", re.DOTALL | re.I)


def strip_think_blocks(text: str) -> str:
    """Defensively strip any <think>...</think> reasoning blocks before TTS or speech output."""
    s = _THINK_BLOCK_RE.sub("", str(text or ""))
    s = _UNCLOSED_THINK_RE.sub("", s)
    return re.sub(r"\s+", " ", s).strip()


def format_for_speech(text: str) -> str:
    """Normalize prices, units, URLs, and hex hashes into clean spoken English for Underdog Woof."""
    s = strip_think_blocks(text)
    if not s:
        return ""

    # Replace long hex hashes / sha256 digests
    s = _HEX_HASH_RE.sub("signed receipt verified", s)
    # Strip raw URLs
    s = _URL_RE.sub("", s)

    # INR: ₹16,490 or ₹16,490.50 or Rs. 16,490 or INR 16,490
    def _inr_sub(m: re.Match[str]) -> str:
        whole = m.group(1)
        frac = m.group(2)
        if frac and int(frac) > 0:
            return f"{whole} rupees and {int(frac)} paise"
        return f"{whole} rupees"

    s = re.sub(r"(?:₹|Rs\.?\s*|INR\s*)(\d[\d,]*)(?:\.(\d{1,2}))?", _inr_sub, s, flags=re.I)

    # USD: $19.99 or $29
    def _usd_sub(m: re.Match[str]) -> str:
        whole = m.group(1)
        frac = m.group(2)
        unit = "dollar" if whole == "1" else "dollars"
        if frac and int(frac) > 0:
            c_unit = "cent" if int(frac) == 1 else "cents"
            return f"{whole} {unit} and {int(frac)} {c_unit}"
        return f"{whole} {unit}"

    s = re.sub(r"(?:US\$|\$)(\d[\d,]*)(?:\.(\d{1,2}))?", _usd_sub, s)

    # GBP: £51.77
    def _gbp_sub(m: re.Match[str]) -> str:
        whole = m.group(1)
        frac = m.group(2)
        unit = "pound" if whole == "1" else "pounds"
        if frac and int(frac) > 0:
            return f"{whole} {unit} and {int(frac)} pence"
        return f"{whole} {unit}"

    s = re.sub(r"£(\d[\d,]*)(?:\.(\d{1,2}))?", _gbp_sub, s)

    # EUR: €20.50
    def _eur_sub(m: re.Match[str]) -> str:
        whole = m.group(1)
        frac = m.group(2)
        unit = "euro" if whole == "1" else "euros"
        if frac and int(frac) > 0:
            return f"{whole} {unit} and {int(frac)} cents"
        return f"{whole} {unit}"

    s = re.sub(r"€(\d[\d,]*)(?:\.(\d{1,2}))?", _eur_sub, s)

    # Units: 7kg -> 7 kilograms, 500g -> 500 grams, 16gb -> 16 gigabytes, 27" / 27 inch -> 27 inches
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*kg\b", lambda m: f"{m.group(1)} {'kilogram' if m.group(1) == '1' else 'kilograms'}", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*g\b", lambda m: f"{m.group(1)} {'gram' if m.group(1) == '1' else 'grams'}", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*gb\b", lambda m: f"{m.group(1)} gigabytes", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*tb\b", lambda m: f"{m.group(1)} terabytes", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*(?:inch|inches|\")\b", lambda m: f"{m.group(1)} inches", s, flags=re.I)
    s = re.sub(r"\s+", " ", s).strip()
    return s


class WoofLocalTTSProvider(TTSProvider):
    """Local CPU TTS using ConwayResearch/Underdog-Woof (40.6 MB pure-NumPy, Juno/Mira)."""

    def __init__(self, *, woof_dir: str | Path | None = None, voice: str = "Juno") -> None:
        self.woof_dir = Path(woof_dir or os.getenv("WEBX_WOOF_DIR") or DEFAULT_WOOF_DIR)
        v_clean = (voice or "Juno").strip().capitalize()
        if v_clean not in ("Juno", "Mira"):
            v_clean = "Juno"
        self.voice = v_clean
        self.name = "woof_local"
        self.scope = "local"
        self.model = f"Underdog-Woof-{self.voice}"
        self._instances: dict[str, Any] = {}
        self._lock = threading.Lock()

    def _weights_path(self) -> Path:
        return self.woof_dir / "woof_int8.npz"

    def health(self) -> dict[str, Any]:
        try:
            import numpy  # noqa: F401
        except ImportError:
            return {"ok": False, "provider": self.name, "detail": "numpy not installed"}
        if not self._weights_path().exists() or not (self.woof_dir / "underdog_woof").exists():
            return {"ok": False, "provider": self.name, "detail": f"Underdog-Woof weights not found at {self.woof_dir}"}
        return {"ok": True, "provider": self.name, "detail": f"Underdog-Woof ({self.voice}) CPU NumPy ready"}

    def _get_engine(self, voice: str):
        v_key = (voice or self.voice).strip().lower()
        if v_key not in ("juno", "mira"):
            v_key = "juno"
        with self._lock:
            if v_key not in self._instances:
                if str(self.woof_dir) not in sys.path:
                    sys.path.insert(0, str(self.woof_dir))
                from underdog_woof import Woof

                self._instances[v_key] = Woof(weights=str(self._weights_path()), voice=v_key)
            return self._instances[v_key]

    def warmup(self, voice: str = "") -> bool:
        """Pre-load weights and run a short warmup pass so first live TTS is fast."""
        h = self.health()
        if not h.get("ok"):
            return False
        try:
            engine = self._get_engine(voice or self.voice)
            with self._lock:
                engine("Ready.")
            return True
        except Exception:
            return False

    def synthesize(self, text: str, voice: str = "") -> bytes:
        h = self.health()
        if not h.get("ok"):
            raise ProviderError(str(h.get("detail") or "Underdog-Woof unavailable"))
        import numpy as np

        engine = self._get_engine(voice or self.voice)
        spoken = format_for_speech(text)
        if not spoken:
            spoken = "Done."
        with self._lock:
            samples = engine(spoken)
        pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(int(getattr(engine, "sr", 24000)))
            wf.writeframes(pcm.tobytes())
        return buf.getvalue()

"""Unit tests for Step 3: Underdog Woof TTS, speech normalizer, and zero-slop accessible UI."""

from __future__ import annotations

import io
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from webx.providers.router import ProviderRouter
from webx.providers.tts_woof import WoofLocalTTSProvider, format_for_speech
from webx.receipt import ReceiptBuilder, verify_receipt

ROOT = Path(__file__).resolve().parent.parent


def test_format_for_speech_normalizes_prices_units_urls_and_hashes():
    assert format_for_speech("Best price is ₹16,490") == "Best price is 16,490 rupees"
    assert format_for_speech("Costs $19.99 today") == "Costs 19 dollars and 99 cents today"
    assert format_for_speech("LG 7kg Front Load") == "LG 7 kilograms Front Load"
    out = format_for_speech("Visit https://shop.example/p/123 hash sha256:abcdef0123456789abcdef0123456789")
    assert "https://" not in out
    assert "abcdef0123456789" not in out
    assert "signed receipt verified" in out


def test_woof_local_tts_provider_and_receipt_logging():
    provider = WoofLocalTTSProvider(voice="Juno")
    assert provider.name == "woof_local"
    assert provider.scope == "local"
    assert provider.model == "Underdog-Woof-Juno"

    health = provider.health()
    if health.get("ok"):
        wav_bytes = provider.synthesize("Best value is 7kg at ₹16,490.")
        assert wav_bytes[:4] == b"RIFF"
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getframerate() == 24000
            assert wf.getnframes() > 1000

    router = ProviderRouter()
    audio = router.synthesize("Best value is 7kg at $19.99.")
    if health.get("ok"):
        assert audio is not None
        used = router.receipts[-1]["provider"] if router.receipts else None
        assert used == "woof_local"
        assert audio[:4] == b"RIFF"
        assert router.receipts[-1]["scope"] == "local"

        rb = ReceiptBuilder("Voice narration test")
        rb.add_event(
            action="tts_speak",
            target_role="audio",
            target_name=provider.model,
            verification="verified",
            policy_decision="allow",
            provider_calls=[{**router.receipts[-1], "local": True}],
        )
        receipt = rb.finalize()
        assert verify_receipt(receipt).valid is True


def test_sidepanel_ui_zero_slop_and_accessibility_tokens():
    html = (ROOT / "webx-extension" / "sidepanel" / "sidepanel.html").read_text(encoding="utf-8")
    css = (ROOT / "webx-extension" / "sidepanel" / "sidepanel.css").read_text(encoding="utf-8")
    tokens = (ROOT / "webx-extension" / "tokens.css").read_text(encoding="utf-8")

    for forbidden in ("MISSION CONTROL", "Point. Speak. Done.", "STANDBY", "HEADLESS"):
        assert forbidden not in html
        assert forbidden not in css

    assert "Voice by Underdog Woof" in html
    assert "aria-live" in html
    assert "aria-pressed" in html
    assert ":focus-visible" in css
    assert "prefers-reduced-motion" in css
    assert "forced-colors" in tokens
    assert "--r-pill: 999px" in tokens

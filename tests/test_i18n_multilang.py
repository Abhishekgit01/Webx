"""Tests for 8-language Indian Voice Pack + Extension i18n dictionary."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess

from webx.providers.elevenlabs_tts import ElevenLabsTTSProvider, resolve_tts_lang
from webx.voice_router import LANGUAGE_NAMES, generate_spoken_page_brief

INDIC_SAMPLES = {
    "kn": "ನಮಸ್ಕಾರ, ಇದು ಪರೀಕ್ಷೆ.",
    "hi": "नमस्ते, यह एक परीक्षण है।",
    "ta": "வணக்கம், இது ஒரு சோதனை.",
    "te": "నమస్కారం, ఇది ఒక పరీక్ష.",
    "ml": "നമസ്കാരം, ഇതൊരു പരീക്ഷണമാണ്.",
    "mr": "नमस्कार, ही एक चाचणी आहे.",
    "bn": "নমস্কার, এটি একটি পরীক্ষা।",
}


def test_i18n_js_has_all_8_languages_and_core_keys():
    i18n_path = Path(__file__).resolve().parent.parent / "webx-extension" / "i18n.js"
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const ctx = {{ window: {{}}, self: undefined }};
    ctx.self = ctx;
    vm.runInNewContext(fs.readFileSync({json.dumps(str(i18n_path))}, 'utf8'), ctx);
    console.log(JSON.stringify({{
      langs: ctx.window.__webxI18n.LANGUAGES.map(l => l.code),
      dict: ctx.window.__webxI18n.DICT,
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    data = json.loads(proc.stdout)
    expected_codes = ["en", "kn", "hi", "ta", "te", "ml", "mr", "bn"]
    assert data["langs"] == expected_codes
    required_keys = [
        "explain", "comfort_lens", "xray", "compare_tabs", "learn_first",
        "xray_clear", "speak_summary", "dismiss_esc",
        "stop_esc", "best_overall", "re_rank", "jump_to_tab", "speak_verdict",
        "got_it", "listen", "tab_live", "tab_vault", "tab_skills",
    ]
    for code in expected_codes:
        assert code in data["dict"]
        for k in required_keys:
            assert str(data["dict"][code].get(k) or "").strip(), f"Missing {code}.{k}"


def test_elevenlabs_v4_turbo_all_7_indian_languages_no_speed_or_style():
    for code, sample in INDIC_SAMPLES.items():
        # Explicit lang
        assert resolve_tts_lang("Hello", code) == code
        # Unicode auto-detect (Devanagari defaults to hi unless mr is explicit)
        expected_auto = "hi" if code == "mr" else code
        assert resolve_tts_lang(sample, "en") == expected_auto

        captured = []

        def fake_stream(url, payload, headers, timeout):
            captured.append(payload)
            yield b"ID3-chunk"

        prov = ElevenLabsTTSProvider(api_key="test-key", stream_fn=fake_stream)
        chunks = list(prov.stream_synthesize(sample, voice="Juno", language=code, speed=1.15))
        assert chunks == [b"ID3-chunk"]
        payload = captured[0]
        assert payload["model_id"] == "eleven_v4_turbo"
        assert payload["language_code"] == code
        assert payload["voice_settings"] == {"stability": 0.5, "similarity_boost": 0.75}
        assert "speed" not in payload["voice_settings"]
        assert "style" not in payload["voice_settings"]


def test_explain_accepts_all_8_lang_codes(monkeypatch):
    from webx import voice_router

    seen_prompts = []

    class _FakeResp:
        status_code = 200

        def json(self):
            return {"response": json.dumps({"summary": "Clean localized summary."})}

    def fake_post(url, json=None, timeout=12.0):
        seen_prompts.append(json["prompt"])
        return _FakeResp()

    monkeypatch.setattr(voice_router.httpx, "post", fake_post)

    for code in ("en", "kn", "hi", "ta", "te", "ml", "mr", "bn"):
        res = generate_spoken_page_brief(
            page_text="A black hole is a region of spacetime where gravity is so strong that nothing can escape.",
            title="Black hole",
            lang=code,
        )
        assert res["ok"] is True
        assert res["lang"] == code
        if code != "en":
            assert LANGUAGE_NAMES[code].split(" ")[0] in seen_prompts[-1]

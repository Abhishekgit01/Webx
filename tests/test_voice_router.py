"""Unit tests for the Jarvis Natural-Language Voice Action Router."""

from webx.memory_store import LocalMemoryStore
from webx.voice_router import generate_jarvis_briefing, generate_spoken_page_brief, route_voice_utterance


def test_youtube_play_latest():
    res = route_voice_utterance("open youtube play pewdiepie latest video")
    assert res["ok"] is True
    assert res["action"] == "youtube_play"
    assert res["params"]["latest"] is True
    assert "pewdiepie" in res["params"]["query"].lower()
    assert res["spoken_reply"]


def test_explain_page_with_duration():
    res = route_voice_utterance("explain this in 3 mins", active_url="https://example.com/article")
    assert res["ok"] is True
    assert res["action"] == "explain_page"
    assert res["params"]["duration_mins"] == 3


def test_organize_tabs():
    res = route_voice_utterance("organize my tabs", open_tab_count=9)
    assert res["ok"] is True
    assert res["action"] == "organize_tabs"
    assert "9" in res["spoken_reply"]


def test_disarm_traps():
    res = route_voice_utterance("disarm traps")
    assert res["ok"] is True
    assert res["action"] == "page_action"
    assert res["params"]["command"] == "disarm_traps"


def test_video_jump_semantic():
    res = route_voice_utterance("jump to where they explain time complexity")
    assert res["ok"] is True
    assert res["action"] == "video_control"
    assert res["params"]["command"] == "jump"
    assert "time complexity" in res["params"]["query"].lower()


def test_open_site_and_google():
    gh = route_voice_utterance("open github")
    assert gh["action"] == "open_site"
    assert gh["params"]["url"] == "https://github.com"

    gg = route_voice_utterance("google best laptops under 60k")
    assert gg["action"] == "open_site"
    assert "google.com/search" in gg["params"]["url"]
    assert "best laptops under 60k" in gg["params"]["search_query"].lower()


def test_visual_explain_topic():
    res = route_voice_utterance("explain black holes visually")
    assert res["ok"] is True
    assert res["action"] == "visual_explain"
    assert "black holes" in res["params"]["topic"].lower()


def test_generate_spoken_page_brief_fallback():
    res = generate_spoken_page_brief(
        page_text="Neural networks learn representations through gradient descent. "
        "Backpropagation computes gradients layer by layer efficiently. "
        "Activation functions introduce non-linearity.",
        title="Neural Networks Intro",
        duration_mins=3,
    )
    assert res["ok"] is True
    assert res["spoken_text"]
    assert len(res["turns"]) >= 2


def test_wake_phrases_route_to_jarvis_briefing():
    for phrase in ("hey jarvis", "what did i miss", "hey webx", "status report"):
        res = route_voice_utterance(phrase)
        assert res["ok"] is True
        assert res["action"] == "jarvis_briefing"


def test_jarvis_briefing_grounded_and_redacts_pii(tmp_path):
    store = LocalMemoryStore(db_path=tmp_path / "mem.db")
    store.record(
        title="Sony WH-1000XM5 Comparison",
        url="https://example.com/sony",
        domain="example.com",
        kind="shopping",
        summary="Compared headphones; password: supersecret123",
        shared_fields=["email", "password", "cvv"],
    )
    res = generate_jarvis_briefing(
        {
            "active_title": "Black hole - Wikipedia",
            "active_url": "https://en.wikipedia.org/wiki/Black_hole",
            "open_tab_count": 9,
            "duplicate_tab_count": 2,
            "recent_traps_blocked": 3,
        },
        memory_store=store,
    )
    assert res["ok"] is True
    assert res["spoken_reply"].startswith(("Welcome back, sir.", "Hey sir"))
    assert "supersecret123" not in res["spoken_reply"]
    assert res["suggested_action"] == "organize_tabs"
    assert len(res["highlights"]) == 1
    assert "supersecret123" not in res["highlights"][0]["summary"]


def test_followup_yes_resolves_with_history():
    history = [
        {"role": "user", "text": "what did i miss"},
        {
            "role": "assistant",
            "text": "Welcome back, sir. You have 9 tabs open. Want me to organize your tabs?",
            "action": "jarvis_briefing",
            "suggested_action": "organize_tabs",
        },
    ]
    res = route_voice_utterance("yes do that", open_tab_count=9, history=history)
    assert res["ok"] is True
    assert res["action"] == "organize_tabs"


def test_spoken_brief_strips_wikipedia_chrome_and_ends_cleanly():
    dirty_wiki = (
        "Jump to content\nMain menu\nSearch\nDonate\nCreate account\nLog in\nContents hide\n"
        "From Wikipedia, the free encyclopedia\n"
        "A black hole is a region of spacetime where gravity is so strong that nothing can escape from it. "
        "The theory of general relativity predicts that a sufficiently compact mass can deform spacetime to form a black hole. "
        "The boundary of no escape is called the event horizon. "
        "In many ways, a black hole acts like an ideal black body, as it reflects no light."
    )
    res = generate_spoken_page_brief(
        page_text=dirty_wiki,
        title="Black hole - Wikipedia",
        url="https://en.wikipedia.org/wiki/Black_hole",
        duration_mins=3,
    )
    assert res["ok"] is True
    spoken = res["spoken_text"]
    assert "Jump to content" not in spoken
    assert "Main menu" not in spoken
    assert "Create account" not in spoken
    assert spoken.endswith((".", "!", "?"))
    assert "black hole" in spoken.lower()


def test_resolve_default_ollama_model_tags_and_env_override(monkeypatch):
    from webx import voice_router
    from webx.providers.tts_woof import format_for_speech, strip_think_blocks

    voice_router._detect_installed_ollama_model.cache_clear()
    monkeypatch.delenv("WEBX_OLLAMA_MODEL", raising=False)
    monkeypatch.delenv("WEBX_EXPLAIN_MODEL", raising=False)

    class _Resp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    monkeypatch.setattr(
        voice_router.httpx,
        "get",
        lambda url, timeout=1.5: _Resp(200, {"models": [{"name": "bonsai-2:4b"}, {"name": "gemma3:4b"}]}),
    )
    assert voice_router.resolve_default_ollama_model("http://127.0.0.1:11434") == "bonsai-2:4b"

    voice_router._detect_installed_ollama_model.cache_clear()
    monkeypatch.setattr(
        voice_router.httpx,
        "get",
        lambda url, timeout=1.5: _Resp(200, {"models": [{"name": "gemma3:4b"}]}),
    )
    assert voice_router.resolve_default_ollama_model("http://127.0.0.1:11434") == "gemma3:4b"

    monkeypatch.setenv("WEBX_OLLAMA_MODEL", "custom-model:latest")
    assert voice_router.resolve_default_ollama_model("http://127.0.0.1:11434") == "custom-model:latest"

    assert strip_think_blocks("<think>internal</think> Hello world") == "Hello world"
    assert format_for_speech("<think>secret</think> Pay $10") == "Pay 10 dollars"


def test_ollama_payloads_have_think_false_num_ctx_and_strip_think(monkeypatch):
    from webx import voice_router

    captured = []

    class _PostResp:
        status_code = 200

        def __init__(self, txt):
            self._txt = txt

        def json(self):
            return {"response": self._txt}

    def fake_post(url, json=None, timeout=5.0):
        captured.append((url, json))
        if "Rewrite this" in (json or {}).get("prompt", ""):
            return _PostResp("<think>reasoning</think> Welcome back, sir. Tabs are ready.")
        if "Summarize this article" in (json or {}).get("prompt", ""):
            return _PostResp('<think>reasoning</think>{"summary": "<think>x</think> Clean brief."}')
        return _PostResp('<think>reasoning</think>{"action": "chat_reply", "params": {}, "spoken_reply": "<think>hmm</think> Ready to help."}')

    monkeypatch.setenv("WEBX_OLLAMA_MODEL", "bonsai-2:4b")
    monkeypatch.setattr(voice_router.httpx, "post", fake_post)

    r1 = route_voice_utterance("can you tell me a quick joke?")
    assert r1["spoken_reply"] == "Ready to help."
    r2 = generate_spoken_page_brief("A black hole is a region of spacetime where gravity is very strong and nothing escapes.", title="Black hole")
    assert r2["spoken_text"] == "Clean brief."
    r3 = generate_jarvis_briefing({"open_tab_count": 3, "active_title": "Docs"})
    assert r3["spoken_reply"].startswith("Welcome back, sir.")
    assert "<think>" not in r3["spoken_reply"]

    assert len(captured) == 3
    for _url, payload in captured:
        assert payload["model"] == "bonsai-2:4b"
        assert payload["think"] is False
        assert "think" not in payload["options"]
        assert payload["options"]["num_ctx"] == 4096
        assert payload["keep_alive"] == "15m"


def test_unload_other_ollama_models(monkeypatch):
    from webx import voice_router

    posts = []

    class _PsResp:
        status_code = 200

        def json(self):
            return {"models": [{"name": "bonsai-2:4b"}, {"name": "gemma3:4b"}]}

    monkeypatch.setattr(voice_router.httpx, "get", lambda url, timeout=3.0: _PsResp())
    monkeypatch.setattr(voice_router.httpx, "post", lambda url, json=None, timeout=5.0: posts.append((url, json)))

    unloaded = voice_router.unload_other_ollama_models("bonsai-2:4b", "http://127.0.0.1:11434")
    assert unloaded == ["gemma3:4b"]
    assert posts == [("http://127.0.0.1:11434/api/generate", {"model": "gemma3:4b", "keep_alive": 0})]


def test_youtube_subscribe_and_like_deterministic_routing():
    r1 = route_voice_utterance("subscribe to this channel", active_url="https://www.youtube.com/watch?v=abc")
    assert r1["ok"] is True
    assert r1["action"] == "yt_action"
    assert r1["params"]["command"] == "subscribe"
    assert r1["route_source"] == "deterministic"

    r2 = route_voice_utterance("like this video", active_url="https://m.youtube.com/watch?v=abc")
    assert r2["ok"] is True
    assert r2["action"] == "yt_action"
    assert r2["params"]["command"] == "like"
    assert r2["route_source"] == "deterministic"

    # Must NOT route to yt_action on non-YouTube origins
    from webx.voice_router import route_deterministic
    assert route_deterministic("subscribe to this channel", active_url="https://example.com/pricing") is None


def test_policy_gate_js_youtube_subscribe_vs_paid():
    import json
    import subprocess
    from pathlib import Path

    policy_js = Path(__file__).resolve().parent.parent / "webx-extension" / "policy.js"
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const ctx = {{ window: {{}}, self: undefined, URL }};
    ctx.self = ctx;
    vm.runInNewContext(fs.readFileSync({json.dumps(str(policy_js))}, 'utf8'), ctx);
    const gate = new ctx.WebxPolicy.PolicyGate();
    const out = {{
      yt_sub: gate.evaluate({{ action: 'click', targetOrigin: 'https://www.youtube.com/watch?v=1', targetRole: 'button', targetName: 'Subscribe' }}),
      yt_like: gate.evaluate({{ action: 'click', targetOrigin: 'https://m.youtube.com/watch?v=1', targetRole: 'button', targetName: 'Like' }}),
      yt_join: gate.evaluate({{ action: 'click', targetOrigin: 'https://www.youtube.com/watch?v=1', targetRole: 'button', targetName: 'Join' }}),
      yt_thanks: gate.evaluate({{ action: 'click', targetOrigin: 'https://www.youtube.com/watch?v=1', targetRole: 'button', targetName: 'Super Thanks' }}),
      other_sub: gate.evaluate({{ action: 'click', targetOrigin: 'https://saas.example.com/pricing', targetRole: 'button', targetName: 'Subscribe ($19/mo)' }}),
    }};
    console.log(JSON.stringify(out));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    res = json.loads(proc.stdout)
    assert res["yt_sub"]["decision"] == "allow"
    assert res["yt_sub"]["matched_rule"] == "youtube_free_engagement"
    assert res["yt_like"]["decision"] == "allow"
    assert res["yt_join"]["decision"] == "needs_approval"
    assert res["yt_thanks"]["decision"] == "needs_approval"
    assert res["other_sub"]["decision"] == "needs_approval"


def test_type_and_google_search_not_hijacked_by_vault():
    # 1. Site-targeted type -> Google search when not on Google
    r1 = route_voice_utterance("type mechanical keyboard in google", active_url="https://example.com")
    assert r1["action"] == "open_site"
    assert "google.com/search" in r1["params"]["url"]
    assert r1["params"]["search_query"] == "mechanical keyboard"
    assert r1["params"].get("command") != "fill_form"

    # 1b. Site-targeted type -> direct page_action on google.com when already on Google
    r1b = route_voice_utterance("type mechanical keyboard in google", active_url="https://www.google.com/")
    assert r1b["action"] == "page_action"
    assert r1b["params"]["command"] == "voice_type"
    assert r1b["params"]["text"] == "mechanical keyboard"
    assert r1b["params"]["submit"] is True

    # 2. Generic current-page type -> page_action (type), NOT Vault
    r2 = route_voice_utterance("type hello world")
    assert r2["action"] == "page_action"
    assert r2["params"]["command"] == "voice_type"
    assert r2["params"]["text"] == "hello world"

    # 3. Field-targeted type -> page_action (type, field="search"), NOT Vault
    r3 = route_voice_utterance("type wireless mouse in search")
    assert r3["action"] == "page_action"
    assert r3["params"]["command"] == "voice_type"
    assert r3["params"]["text"] == "wireless mouse"
    assert r3["params"]["field"] == "search"

    # 4. Explicit vault autofill -> STILL routes to Vault fill_form
    r4 = route_voice_utterance("fill this form with my vault")
    assert r4["action"] == "page_action"
    assert r4["params"]["command"] == "fill_form"

    # 5. Direct site open -> STILL routes to open_site
    r5 = route_voice_utterance("open google.com")
    assert r5["action"] == "open_site"
    assert r5["params"]["url"] == "https://google.com"


def test_stt_punctuated_google_and_site_search_phrasings():
    for phrase in (
        "Search Spider-Man on Google.",
        "Can you search for Spider-Man on Google?",
        "Google Spider-Man.",
        "Open Google and search Spider-Man.",
        "Please type Spider-Man in Google.",
    ):
        res = route_voice_utterance(phrase, active_url="https://www.flipkart.com/search?q=laptop")
        assert res["action"] == "open_site", f"{phrase} -> {res}"
        assert "google.com/search?q=Spider-Man" in res["params"]["url"], f"{phrase} -> {res}"
        assert res["params"]["search_query"] == "Spider-Man"

    amz = route_voice_utterance("Find 7kg washing machine on Amazon.", active_url="https://www.flipkart.com")
    assert amz["action"] == "open_site"
    assert "amazon.in/s?k=" in amz["params"]["url"]
    assert amz["params"]["search_query"] == "7kg washing machine"

    yt = route_voice_utterance("Look up Python tutorial on YouTube!", active_url="https://www.flipkart.com")
    assert yt["action"] == "open_site"
    assert "youtube.com/results?search_query=" in yt["params"]["url"]
    assert yt["params"]["search_query"] == "Python tutorial"

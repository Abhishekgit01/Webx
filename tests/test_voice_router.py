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

"""Unit tests for the Jarvis Natural-Language Voice Action Router."""

from webx.voice_router import generate_spoken_page_brief, route_voice_utterance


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

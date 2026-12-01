"""Tests for grounded Circle-to-Search: VRAM swap, native /api/chat, Wikipedia/DDG grounding, and PII gating."""

from __future__ import annotations

import json

from webx.circle_grounding import ground_entity
from webx.vision_explain import VisionExplainEngine


def test_vram_swap_unloads_bonsai_and_calls_native_gemma3_chat():
    events: list[tuple[str, object]] = []

    def fake_unload(model_name: str) -> None:
        events.append(("unload", model_name))

    def fake_chat(payload: dict) -> dict:
        events.append(("chat", payload))
        return {
            "message": {
                "content": json.dumps({
                    "title": "Oscilloscope Waveform",
                    "visible_text": "1.2 kHz",
                    "visual_description": "A green sine wave displayed on a digital oscilloscope grid.",
                    "search_query": "digital oscilloscope sine wave 1.2 kHz",
                    "summary": "A green sine wave on a digital oscilloscope grid reading 1.2 kHz.",
                    "kind": "chart",
                })
            }
        }

    eng = VisionExplainEngine(
        model="bonsai-2:4b",
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "gemma3:4b"],
        unload_fn=fake_unload,
    )
    res = eng.explain(image_base64="data:image/jpeg;base64,/9j/4AAQ\nSkZJRg==")
    assert res["ok"] is True
    assert events[0] == ("unload", "bonsai-2:4b")
    assert events[1][0] == "chat"
    chat_payload = events[1][1]
    assert chat_payload["model"] == "gemma3:4b"
    assert chat_payload["stream"] is False
    assert chat_payload["keep_alive"] == "2m"
    assert chat_payload["options"]["num_ctx"] == 2048
    assert chat_payload["messages"][0]["images"] == ["/9j/4AAQSkZJRg=="]


def test_grounding_fetches_wiki_and_ddg_and_feeds_synthesis_prompt():
    requested_urls: list[str] = []
    chat_calls: list[dict] = []

    def fake_http_get(url: str, _headers: dict, _timeout: float) -> dict | None:
        requested_urls.append(url)
        if "en.wikipedia.org/w/api.php" in url:
            return {
                "query": {
                    "search": [
                        {
                            "title": "I'm Something of a Scientist Myself",
                            "snippet": "<span class=\"searchmatch\">Norman Osborn</span> (Willem Dafoe) says the line in Spider-Man (2002).",
                        }
                    ]
                }
            }
        if "en.wikipedia.org/api/rest_v1/page/summary/" in url:
            return {
                "extract": "\"I'm something of a scientist myself\" is an internet meme from the 2002 film Spider-Man, spoken by Willem Dafoe as Norman Osborn.",
                "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Spider-Man_(2002_film)"}},
            }
        if "api.duckduckgo.com" in url:
            return {
                "Heading": "Spider-Man (2002 film)",
                "AbstractText": "Norman Osborn tells Peter Parker he is something of a scientist himself.",
                "AbstractURL": "https://duckduckgo.com/Spider-Man",
                "RelatedTopics": [],
            }
        return None

    def fake_chat(payload: dict) -> dict:
        chat_calls.append(payload)
        if len(chat_calls) == 1:
            return {
                "message": {
                    "content": json.dumps({
                        "title": "Meme Scene",
                        "visible_text": "You Know Im Something Of A Scientist Myself",
                        "visual_description": "A smiling man in a suit shaking hands with a young man.",
                        "search_query": "You Know Im Something Of A Scientist Myself Meme Template - Brave Search",
                        "summary": "A smiling man in a suit shaking hands.",
                        "kind": "image",
                    })
                }
            }
        return {
            "message": {
                "content": json.dumps({
                    "title": "Norman Osborn (Spider-Man, 2002)",
                    "summary": "This meme features Willem Dafoe as Norman Osborn in the 2002 film Spider-Man saying 'I'm something of a scientist myself'.",
                })
            }
        }

    eng = VisionExplainEngine(
        chat_fn=fake_chat,
        tags_fn=lambda: ["bonsai-2:4b", "gemma3:4b"],
        unload_fn=lambda _m: None,
        ground_fn=lambda q, offline_only=False: ground_entity(q, offline_only=offline_only, http_get=fake_http_get),
    )
    res = eng.explain(image_base64="data:image/png;base64,iVBORw0KGgo=")
    assert res["ok"] is True
    assert len(requested_urls) >= 2
    assert len(chat_calls) == 2
    synth_user = chat_calls[1]["messages"][1]["content"]
    assert "Willem Dafoe" in synth_user
    assert "Norman Osborn" in synth_user
    assert "Willem Dafoe" in res["summary"]
    assert res["engine"] == "gemma3:4b + grounded"
    assert res["sources"] and res["sources"][0]["name"] == "Wikipedia"


def test_grounding_strictly_blocked_on_pii_zero_egress():
    outbound_calls: list[str] = []

    def fail_if_called(url: str, _headers: dict, _timeout: float) -> dict | None:
        outbound_calls.append(url)
        return None

    res_email = ground_entity("invoice for alice.smith@example.com", http_get=fail_if_called)
    assert res_email["grounded"] is False
    assert res_email["grounding_skipped_reason"] == "pii_detected"
    assert outbound_calls == []

    res_phone = ground_entity("call +91 98765 43210 urgent", http_get=fail_if_called)
    assert res_phone["grounded"] is False
    assert res_phone["grounding_skipped_reason"] == "pii_detected"
    assert outbound_calls == []


def test_clean_search_query_preserves_meaningful_words_and_strips_boilerplate():
    from webx.circle_grounding import clean_search_query

    raw = "You Know I'm Something Of A _ Myself Meme Template - Brave Search"
    cleaned = clean_search_query(raw)
    assert cleaned == "You Know I'm Something Of A Myself"
    assert not cleaned.lower().startswith("meme ")


def test_relevance_gate_rejects_doge_mismatch_and_accepts_spiderman():
    from webx.circle_grounding import ground_entity

    def fake_http_get(url, _headers=None, _timeout=4.0):
        if "wikipedia.org/w/api.php" in url:
            return {
                "query": {
                    "search": [
                        {"title": "Doge (meme)", "snippet": "Doge is an Internet meme starring a Shiba Inu dog."},
                        {"title": "You Know, I'm Something of a Scientist Myself", "snippet": "Spoken by Willem Dafoe as Norman Osborn in Spider-Man."},
                    ]
                }
            }
        if "wikipedia.org/api/rest_v1/page/summary/You_Know" in url:
            return {
                "title": "You Know, I'm Something of a Scientist Myself",
                "description": "Catchphrase spoken by Norman Osborn",
                "extract": "Spoken by Willem Dafoe as Norman Osborn in the 2002 film Spider-Man.",
                "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Norman_Osborn"}},
            }
        return {}

    def fake_http_get_text(url, _headers=None, _timeout=4.0):
        return ""

    res = ground_entity(
        "You Know I'm Something Of A Myself",
        http_get=fake_http_get,
        http_get_text=fake_http_get_text,
    )
    assert res["grounded"] is True
    assert all("Doge" not in s.get("title", "") for s in res["sources"])
    assert any("Willem Dafoe" in snip or "Norman Osborn" in snip for snip in res["snippets"])


def test_ddg_html_parser_extracts_clean_results_and_blocks_pii():
    from webx.circle_grounding import ground_entity, parse_ddg_html_results

    sample_html = """
    <html><body>
      <div class="result results_links">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fknowyourmeme.com%2Fmemes%2Fyou-know-im-something-of-a-scientist-myself">You Know, I'm Something of a Scientist Myself | Know Your Meme</a>
        <a class="result__snippet">Line spoken by Willem Dafoe as Norman Osborn in Spider-Man (2002).</a>
      </div>
    </body></html>
    """
    parsed = parse_ddg_html_results(sample_html, limit=3)
    assert len(parsed) == 1
    assert parsed[0]["title"] == "You Know, I'm Something of a Scientist Myself | Know Your Meme"
    assert "Willem Dafoe" in parsed[0]["snippet"]
    assert parsed[0]["url"] == "https://knowyourmeme.com/memes/you-know-im-something-of-a-scientist-myself"

    text_calls = []

    def fail_text(url, _headers=None, _timeout=4.0):
        text_calls.append(url)
        return sample_html

    pii_res = ground_entity("email bob@example.com about this", http_get_text=fail_text)
    assert pii_res["grounded"] is False
    assert pii_res["grounding_skipped_reason"] == "pii_detected"
    assert text_calls == []


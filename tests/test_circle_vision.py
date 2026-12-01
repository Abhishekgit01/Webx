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

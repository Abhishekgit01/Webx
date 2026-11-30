"""Natural-Language Voice Action Router for Webx Jarvis Live Co-Pilot.

Fast deterministic matcher (< 5 ms) for high-confidence browser intents,
with warm local Ollama (gemma3:4b) JSON router (< 600 ms) fallback for
freeform phrasing and conversational replies.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx

OLLAMA_URL = os.getenv("WEBX_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
DEFAULT_MODEL = os.getenv("WEBX_EXPLAIN_MODEL", "gemma3:4b")

KNOWN_SITES = {
    "youtube": "https://www.youtube.com",
    "github": "https://github.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "reddit": "https://www.reddit.com",
    "wikipedia": "https://en.wikipedia.org",
    "twitter": "https://x.com",
    "x": "https://x.com",
    "amazon": "https://www.amazon.in",
    "flipkart": "https://www.flipkart.com",
    "linkedin": "https://www.linkedin.com",
    "netflix": "https://www.netflix.com",
    "chatgpt": "https://chatgpt.com",
    "claude": "https://claude.ai",
    "stackoverflow": "https://stackoverflow.com",
    "stack overflow": "https://stackoverflow.com",
    "hacker news": "https://news.ycombinator.com",
    "hn": "https://news.ycombinator.com",
    "docs": "https://docs.google.com",
    "drive": "https://drive.google.com",
    "calendar": "https://calendar.google.com",
    "maps": "https://maps.google.com",
}

ALLOWED_ACTIONS = {
    "youtube_play",
    "open_site",
    "explain_page",
    "video_control",
    "organize_tabs",
    "visual_explain",
    "page_action",
    "chat_reply",
}


def _clean_yt_query(raw: str) -> tuple[str, bool]:
    """Extract clean YouTube search query and whether 'latest' was requested."""
    latest = bool(re.search(r"\b(latest|newest|recent|new)\b", raw, re.I))
    q = raw.strip()
    # Strip conversational filler
    q = re.sub(
        r"^(?:please\s+|can you\s+|hey webx\s+|webx\s+|jarvis\s+)*"
        r"(?:open\s+youtube\s+(?:and\s+)?|on\s+youtube\s+|in\s+youtube\s+)?"
        r"(?:search\s+(?:for\s+)?|play\s+|watch\s+|find\s+|put\s+on\s+)?",
        "",
        q,
        flags=re.I,
    )
    q = re.sub(r"\b(?:on|in)\s+youtube\b", "", q, flags=re.I)
    q = re.sub(r"\b(?:latest|newest|most recent|new)\s+(?:video|upload|episode|clip|stream)s?\b", "", q, flags=re.I)
    q = re.sub(r"\b(?:video|videos)\b", "", q, flags=re.I)
    q = re.sub(r"['’]s\s*$", "", q)
    q = re.sub(r"\s+", " ", q).strip(" .?!,-'\"")
    return (q or raw.strip()), latest


def route_deterministic(
    utterance: str,
    active_url: str = "",
    active_title: str = "",
    open_tab_count: int = 1,
) -> dict[str, Any] | None:
    """Fast (< 5 ms) deterministic intent matcher. Returns None if ambiguous."""
    text = re.sub(r"\s+", " ", (utterance or "").strip())
    if not text:
        return {"ok": True, "action": "chat_reply", "params": {}, "spoken_reply": "I'm listening. What would you like to do?"}

    low = text.lower().strip(" .?!,")

    # 1. YouTube play: "open youtube and play pewdiepie's latest video", "play lofi beats on youtube"
    if (
        ("youtube" in low and re.search(r"\b(play|watch|search|find|latest|newest|video|put on)\b", low))
        or re.match(r"^(?:play|watch)\s+.+\b(?:latest|video|on youtube|youtube)\b", low)
        or re.match(r"^(?:open\s+youtube\s+(?:and\s+)?play)\b", low)
    ):
        query, latest = _clean_yt_query(text)
        if query:
            label = f"{query}'s latest video" if latest else query
            return {
                "ok": True,
                "action": "youtube_play",
                "params": {"query": query, "latest": latest},
                "spoken_reply": f"Opening YouTube and playing {label}.",
            }

    # 2. Video controls (play / pause / jump / chapters)
    if re.match(r"^(?:pause|stop)(?:\s+(?:the\s+)?video)?$", low):
        return {
            "ok": True,
            "action": "video_control",
            "params": {"command": "pause"},
            "spoken_reply": "Pausing the video.",
        }
    if re.match(r"^(?:play|resume|unpause)(?:\s+(?:the\s+)?video)?$", low):
        return {
            "ok": True,
            "action": "video_control",
            "params": {"command": "play"},
            "spoken_reply": "Resuming playback.",
        }
    if re.search(r"\b(?:show|extract|get|open)?\s*(?:video\s+)?chapters\b", low):
        return {
            "ok": True,
            "action": "video_control",
            "params": {"command": "chapters"},
            "spoken_reply": "Extracting video chapters now.",
        }
    jump_m = re.search(
        r"\b(?:jump|skip|seek|go)\s+(?:to\s+)?(?:where\s+(?:they|he|she|it)\s+(?:explain|talk about|discuss|mention|show|play)s?\s+)?(.+)$",
        low,
    )
    if jump_m and re.search(r"\b(?:jump|skip|seek)\b", low):
        q = jump_m.group(1).strip(" .?!\"'")
        return {
            "ok": True,
            "action": "video_control",
            "params": {"command": "jump", "query": q or "key concept"},
            "spoken_reply": f"Jumping to {q or 'that moment'}.",
        }

    # 3. Organize / clean up tabs
    if re.search(r"\b(?:organize|group|clean\s*up|sort|tidy|hibernate)\b.*\btabs?\b|\b(?:too many tabs)\b", low):
        hibernate = "hibernate" in low or "sleep" in low
        reply = (
            f"Organizing and hibernating idle tabs across your {open_tab_count} open tabs."
            if hibernate
            else f"Organizing your {open_tab_count} open tabs into clean groups."
        )
        return {
            "ok": True,
            "action": "organize_tabs",
            "params": {"hibernate": hibernate},
            "spoken_reply": reply,
        }

    # 4. Page actions (disarm traps, fill form, comfort lens, unit price, circle search, scroll, back, numbers)
    if re.search(r"\b(?:disarm|remove|block|clean|scan)\b.*\b(?:traps?|dark patterns?|scam|popups?)\b", low) or low in {"disarm", "disarm traps"}:
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "disarm_traps"},
            "spoken_reply": "Scanning and disarming dark-pattern traps on this page.",
        }
    if re.search(r"\b(?:fill|autofill|auto-fill|complete)\b.*\b(?:form|fields?|application)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "fill_form"},
            "spoken_reply": "Safely filling the form from your local vault.",
        }
    if re.search(r"\b(?:comfort\s*lens|clean\s*(?:the\s*)?page|reader\s*mode|focus\s*mode|declutter)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "comfort_lens"},
            "spoken_reply": "Toggling Comfort Lens on this page.",
        }
    if re.search(r"\b(?:unit\s*price|true\s*cost|x-?ray|compare\s*prices?)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "unit_price"},
            "spoken_reply": "Running True-Cost unit price X-Ray.",
        }
    if re.search(r"\b(?:circle\s*(?:to\s*)?search|circle\s*this|draw\s*a?\s*circle)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "circle_search"},
            "spoken_reply": "Circle anything on screen to search or explain it.",
        }
    if re.match(r"^(?:scroll\s+down|page\s+down)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_down"}, "spoken_reply": "Scrolling down."}
    if re.match(r"^(?:scroll\s+up|page\s+up)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_up"}, "spoken_reply": "Scrolling up."}
    if re.match(r"^(?:go\s+back|back)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "go_back"}, "spoken_reply": "Going back."}
    if re.search(r"\b(?:show\s*numbers|click\s*numbers|number\s*labels?)\b", low):
        return {"ok": True, "action": "page_action", "params": {"command": "show_numbers"}, "spoken_reply": "Showing clickable numbers."}
    click_num_m = re.match(r"^(?:click|tap|press|select)\s+(?:number\s+)?(\d+)$", low)
    if click_num_m:
        num = int(click_num_m.group(1))
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "click_number", "number": num},
            "spoken_reply": f"Clicking number {num}.",
        }

    # 5. Explain current page / video (with optional duration_mins)
    dur_m = re.search(r"\b(?:in|for)\s+(\d+)\s*(?:min|mins|minute|minutes)\b", low)
    duration_mins = int(dur_m.group(1)) if dur_m else None
    if re.search(r"\b(?:explain|summarize|summary|tldr|tl;dr|brief\s+me\s+on)\s+(?:this|the\s+)?(?:page|article|video|tab|site|screen)\b", low) or (
        re.match(r"^(?:explain|summarize)\s+this\b", low)
    ):
        mins_note = f" in about {duration_mins} minutes" if duration_mins else ""
        return {
            "ok": True,
            "action": "explain_page",
            "params": {"duration_mins": duration_mins, "focus": text},
            "spoken_reply": f"Got it — explaining this page{mins_note}.",
        }

    # 6. Visual explain of a topic: "explain black holes visually", "what is a black hole"
    vis_m = re.match(r"^(?:explain|teach\s+me(?:\s+about)?|show\s+me)\s+(.+?)(?:\s+visually|\s+with\s+juno.*)?$", low)
    if vis_m and "this" not in vis_m.group(1).split()[:2]:
        topic = vis_m.group(1).strip(" .?!\"'")
        if topic and len(topic) > 2:
            return {
                "ok": True,
                "action": "visual_explain",
                "params": {"topic": topic},
                "spoken_reply": f"Opening a visual explanation of {topic}.",
            }

    # 7. Open site or Google search
    google_m = re.match(r"^(?:google|search(?:\s+google)?(?:\s+for)?)\s+(.+)$", low)
    if google_m:
        q = google_m.group(1).strip(" .?!\"'")
        return {
            "ok": True,
            "action": "open_site",
            "params": {"url": f"https://www.google.com/search?q={q.replace(' ', '+')}", "search_query": q},
            "spoken_reply": f"Searching Google for {q}.",
        }

    open_m = re.match(r"^(?:open|go\s+to|visit|navigate\s+to)\s+(.+)$", low)
    if open_m:
        target = open_m.group(1).strip(" .?!\"'")
        if target in KNOWN_SITES:
            return {
                "ok": True,
                "action": "open_site",
                "params": {"url": KNOWN_SITES[target]},
                "spoken_reply": f"Opening {target}.",
            }
        domain_m = re.match(r"^([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:/\S*)?)$", target)
        if domain_m:
            url = f"https://{domain_m.group(1)}"
            return {
                "ok": True,
                "action": "open_site",
                "params": {"url": url},
                "spoken_reply": f"Opening {domain_m.group(1)}.",
            }
        return {
            "ok": True,
            "action": "open_site",
            "params": {"url": f"https://www.google.com/search?q={target.replace(' ', '+')}", "search_query": target},
            "spoken_reply": f"Looking up {target}.",
        }

    return None


def route_voice_utterance(
    utterance: str,
    active_url: str = "",
    active_title: str = "",
    open_tab_count: int = 1,
) -> dict[str, Any]:
    """Route natural-language voice command via fast deterministic matcher + gemma3:4b fallback."""
    fast = route_deterministic(utterance, active_url, active_title, open_tab_count)
    if fast is not None:
        fast["route_source"] = "deterministic"
        return fast

    prompt = (
        "You are Webx Jarvis, a concise browser co-pilot voice router. "
        "Return ONLY valid JSON with keys: action, params, spoken_reply.\n"
        f"Context: url={active_url!r}, title={active_title!r}, open_tabs={open_tab_count}.\n"
        "Allowed actions:\n"
        '- "youtube_play": {"query": str, "latest": bool}\n'
        '- "open_site": {"url": str, "search_query": str}\n'
        '- "explain_page": {"duration_mins": int|null, "focus": str}\n'
        '- "video_control": {"command": "play"|"pause"|"jump"|"chapters", "query": str}\n'
        '- "organize_tabs": {"hibernate": bool}\n'
        '- "visual_explain": {"topic": str}\n'
        '- "page_action": {"command": "disarm_traps"|"fill_form"|"comfort_lens"|"unit_price"|"circle_search"|"scroll_down"|"scroll_up"|"go_back"|"show_numbers"|"click_number", "number": int|null}\n'
        '- "chat_reply": {} (answer user question concisely in spoken_reply, max 2 sentences)\n'
        f"User said: {utterance!r}"
    )

    try:
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": DEFAULT_MODEL,
                "prompt": prompt,
                "format": "json",
                "stream": False,
                "options": {"temperature": 0.1, "num_predict": 180},
            },
            timeout=5.0,
        )
        if resp.status_code == 200:
            raw_txt = (resp.json().get("response") or "").strip()
            parsed = json.loads(raw_txt)
            action = str(parsed.get("action") or "chat_reply")
            if action not in ALLOWED_ACTIONS:
                action = "chat_reply"
            params = parsed.get("params") if isinstance(parsed.get("params"), dict) else {}
            spoken = str(parsed.get("spoken_reply") or "On it.").strip()
            return {
                "ok": True,
                "action": action,
                "params": params,
                "spoken_reply": spoken,
                "route_source": DEFAULT_MODEL,
            }
    except Exception:
        pass

    # Offline / fallback: if question-like, use visual_explain or chat_reply
    cleaned = utterance.strip()
    if re.match(r"^(?:what|how|why|who|when|where)\b", cleaned, re.I):
        return {
            "ok": True,
            "action": "visual_explain",
            "params": {"topic": cleaned},
            "spoken_reply": f"Let me explain {cleaned}.",
            "route_source": "fallback",
        }
    return {
        "ok": True,
        "action": "chat_reply",
        "params": {},
        "spoken_reply": f"I heard: {cleaned}. Try saying 'explain this', 'organize my tabs', or 'open YouTube'.",
        "route_source": "fallback",
    }


def generate_spoken_page_brief(
    page_text: str,
    title: str = "",
    url: str = "",
    duration_mins: int | None = None,
) -> dict[str, Any]:
    """Generate a tailored spoken briefing for explain_page (30s default or multi-turn Juno & Mira)."""
    snippet = re.sub(r"\s+", " ", (page_text or "").strip())[:6000]
    if not snippet:
        return {
            "ok": True,
            "spoken_text": f"This page is {title or url or 'loaded'}, but I could not extract readable body text.",
            "turns": [],
            "local": True,
        }

    is_deep = bool(duration_mins and int(duration_mins) >= 2)
    word_budget = min(450, max(90, int(duration_mins) * 130)) if is_deep else 75

    if is_deep:
        prompt = (
            f"Create a structured {duration_mins}-minute spoken briefing (around {word_budget} words, 4 to 6 dialogue turns) "
            "between Juno (clear host) and Mira (curious analyst) explaining this page.\n"
            f"Title: {title}\nContent: {snippet}\n"
            'Return ONLY JSON: {"turns": [{"speaker": "Juno"|"Mira", "line": "..."}], "summary": "..."}'
        )
    else:
        prompt = (
            "Summarize this webpage in a crisp 20 to 30 second spoken briefing (max 3 short sentences, natural voice, no markdown).\n"
            f"Title: {title}\nContent: {snippet}\n"
            'Return ONLY JSON: {"summary": "..."}'
        )

    try:
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": DEFAULT_MODEL,
                "prompt": prompt,
                "format": "json",
                "stream": False,
                "options": {"temperature": 0.2, "num_predict": 420 if is_deep else 160},
            },
            timeout=10.0,
        )
        if resp.status_code == 200:
            parsed = json.loads((resp.json().get("response") or "").strip())
            turns = parsed.get("turns") if isinstance(parsed.get("turns"), list) else []
            summary = str(parsed.get("summary") or "").strip()
            if turns and not summary:
                summary = " ".join(str(t.get("line") or "") for t in turns if isinstance(t, dict)).strip()
            if summary:
                return {
                    "ok": True,
                    "spoken_text": summary,
                    "turns": turns,
                    "model": DEFAULT_MODEL,
                    "local": True,
                }
    except Exception:
        pass

    # Deterministic extractive fallback
    sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", snippet) if len(s.strip()) > 25]
    picked = sents[: (5 if is_deep else 2)] or [snippet[:220]]
    spoken = f"{title}. " + " ".join(picked) if title else " ".join(picked)
    turns = [{"speaker": "Juno" if i % 2 == 0 else "Mira", "line": s} for i, s in enumerate(picked)] if is_deep else []
    return {
        "ok": True,
        "spoken_text": spoken[:1200],
        "turns": turns,
        "model": "extractive",
        "local": True,
    }

"""Natural-Language Voice Action Router for Webx Jarvis Live Co-Pilot.

Fast deterministic matcher (< 5 ms) for high-confidence browser intents,
with warm local Ollama (gemma3:4b) JSON router (< 600 ms) fallback for
freeform phrasing and conversational replies.
"""

from __future__ import annotations

from functools import lru_cache
import functools
import json
import os
import re
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx

from webx.memory_store import LocalMemoryStore
from webx.providers.tts_woof import strip_think_blocks

OLLAMA_URL = os.getenv("WEBX_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
PREFERRED_OLLAMA_MODEL = "bonsai-2:4b"
FALLBACK_OLLAMA_MODEL = "gemma3:4b"


@functools.lru_cache(maxsize=4)
def _detect_installed_ollama_model(base_url: str) -> str:
    """Startup check (cached) against /api/tags: prefer bonsai-2:4b if installed, else gemma3:4b."""
    try:
        r = httpx.get(f"{base_url.rstrip('/')}/api/tags", timeout=1.5)
        if r.status_code == 200:
            models = r.json().get("models") or []
            names = {
                str(m.get("name") or m.get("model") or "").strip()
                for m in models
                if isinstance(m, dict)
            }
            if PREFERRED_OLLAMA_MODEL in names:
                return PREFERRED_OLLAMA_MODEL
    except Exception:
        pass
    return FALLBACK_OLLAMA_MODEL


def resolve_default_ollama_model(ollama_url: str | None = None) -> str:
    """Return WEBX_OLLAMA_MODEL override if set, else cached /api/tags check (bonsai-2:4b -> gemma3:4b)."""
    override = (os.getenv("WEBX_OLLAMA_MODEL") or os.getenv("WEBX_EXPLAIN_MODEL") or "").strip()
    if override:
        return override
    return _detect_installed_ollama_model((ollama_url or OLLAMA_URL).rstrip("/"))


def unload_other_ollama_models(active_model: str, ollama_url: str | None = None) -> list[str]:
    """Query GET /api/ps and unload any non-active Ollama model (keep_alive: 0) from VRAM."""
    base = (ollama_url or OLLAMA_URL).rstrip("/")
    unloaded: list[str] = []
    try:
        r = httpx.get(f"{base}/api/ps", timeout=3.0)
        if r.status_code != 200:
            return unloaded
        for m in r.json().get("models") or []:
            if not isinstance(m, dict):
                continue
            name = str(m.get("name") or m.get("model") or "").strip()
            if name and name != active_model:
                try:
                    httpx.post(
                        f"{base}/api/generate",
                        json={"model": name, "keep_alive": 0},
                        timeout=5.0,
                    )
                    unloaded.append(name)
                except Exception:
                    pass
    except Exception:
        pass
    return unloaded


DEFAULT_MODEL = resolve_default_ollama_model(OLLAMA_URL)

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
    "prereq_graph",
    "yt_action",
    "jarvis_briefing",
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
    history: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Fast (< 5 ms) deterministic intent matcher. Returns None if ambiguous."""
    text = re.sub(r"\s+", " ", (utterance or "").strip())
    if not text:
        return {"ok": True, "action": "chat_reply", "params": {}, "spoken_reply": "I'm listening. What would you like to do?"}

    low = text.lower().strip(" .?!,")

    # 0a. Wake-up / catch-up briefing phrases
    if low in {
        "hey jarvis",
        "hey webx",
        "jarvis",
        "i'm back",
        "im back",
        "give me an update",
        "what did i miss",
        "status report",
        "briefing",
    } or re.match(r"^(?:hey\s+(?:jarvis|webx)|what\s+did\s+i\s+miss|give\s+me\s+(?:an?\s+)?(?:update|status\s+report))$", low):
        return {
            "ok": True,
            "action": "jarvis_briefing",
            "params": {},
            "spoken_reply": "Preparing your live briefing.",
        }

    # 0b. Multi-turn affirmative follow-ups ("yes do that", "sure", "go ahead")
    if history and re.match(r"^(?:yes(?:\s+(?:do\s+that|please|go\s+ahead))?|sure|do\s+that|do\s+it|go\s+ahead|okay(?:\s+do\s+that)?|yep)$", low):
        last_asst = next((t for t in reversed(history[-6:]) if isinstance(t, dict) and t.get("role") == "assistant"), None)
        if last_asst:
            asst_text = str(last_asst.get("text") or "").lower()
            suggested = str(last_asst.get("suggested_action") or last_asst.get("action") or "").lower()
            if suggested == "organize_tabs" or "organize" in asst_text or "tabs" in asst_text:
                return {
                    "ok": True,
                    "action": "organize_tabs",
                    "params": {"hibernate": False},
                    "spoken_reply": f"Organizing your {open_tab_count} open tabs now.",
                }
            if suggested == "disarm_traps" or "trap" in asst_text:
                return {
                    "ok": True,
                    "action": "page_action",
                    "params": {"command": "disarm_traps"},
                    "spoken_reply": "Scanning and disarming traps now.",
                }
            if suggested == "video_resume" or "pick up where you left off" in asst_text or "video" in asst_text:
                return {
                    "ok": True,
                    "action": "video_control",
                    "params": {"command": "play"},
                    "spoken_reply": "Resuming your video.",
                }
            if suggested == "explain_page" or "brief you" in asst_text or "explain" in asst_text:
                return {
                    "ok": True,
                    "action": "explain_page",
                    "params": {"duration_mins": None, "focus": asst_text},
                    "spoken_reply": "Explaining this page now.",
                }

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
    # 4. Page actions (xray, disarm traps, fill form, comfort lens, unit price, circle search, scroll, back, numbers)
    if re.search(r"\b(?:compare\s+(?:my\s+|open\s+)?tabs|which\s+(?:one|product|tab)\s+is\s+best)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "compare_tabs"},
            "spoken_reply": "Comparing your open tabs with multi-factor reasoning.",
        }
    if re.search(r"\b(?:compare\s+(?:my\s+|these\s+|open\s+)?tabs?|which\s+(?:one|tab|product)\s+is\s+best)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "compare_tabs"},
            "spoken_reply": "Comparing your open tabs with multi-factor reasoning.",
        }
    if re.search(r"\b(?:x-?ray\s+(?:this\s+)?(?:page|site|tab|screen)|scan\s+(?:this\s+page\s+)?for\s+traps?)\b", low) or low in {"x-ray", "xray"}:
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "xray_page"},
            "spoken_reply": "Running Live Adversarial X-Ray on this page.",
        }
    if re.search(r"\b(?:disarm|remove|block|clean|scan)\b.*\b(?:traps?|dark patterns?|scam|popups?)\b", low) or low in {"disarm", "disarm traps"}:
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "disarm_traps"},
            "spoken_reply": "Scanning and disarming dark-pattern traps on this page.",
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

    # 4a. Site-Targeted Type / Search ("type <query> in google", "search <query> on youtube", "google <query>")
    active_host = ""
    if active_url:
        try:
            active_host = (urlparse(active_url).hostname or "").lower()
        except Exception:
            active_host = ""

    site_targets = {
        "google": ({"google.com", "www.google.com"}, "https://www.google.com/search?q={q}"),
        "youtube": ({"youtube.com", "www.youtube.com", "m.youtube.com"}, "https://www.youtube.com/results?search_query={q}"),
        "amazon": ({"amazon.in", "www.amazon.in", "amazon.com", "www.amazon.com"}, "https://www.amazon.in/s?k={q}"),
        "flipkart": ({"flipkart.com", "www.flipkart.com"}, "https://www.flipkart.com/search?q={q}"),
        "wikipedia": ({"en.wikipedia.org", "wikipedia.org"}, "https://en.wikipedia.org/w/index.php?search={q}"),
    }
    site_type_m = re.match(
        r"^(?:type|enter|write|search(?:\s+for)?)\s+(.+?)\s+(?:in|on|into)\s+(google|youtube|amazon|flipkart|wikipedia)(?:\.(?:com|in|org))?$",
        text,
        re.I,
    )
    google_prefix_m = re.match(r"^google\s+(.+)$", text, re.I)
    if site_type_m or google_prefix_m:
        if site_type_m:
            q = site_type_m.group(1).strip(" .?!\"'")
            site = site_type_m.group(2).lower()
        else:
            q = google_prefix_m.group(1).strip(" .?!\"'")
            site = "google"
        if q:
            hosts, tmpl = site_targets[site]
            if active_host in hosts:
                return {
                    "ok": True,
                    "action": "page_action",
                    "params": {"command": "voice_type", "text": q, "field": "search", "submit": True},
                    "spoken_reply": f"Searching {site.title()} for {q}.",
                }
            return {
                "ok": True,
                "action": "open_site",
                "params": {"url": tmpl.format(q=quote_plus(q)), "search_query": q, "site": site},
                "spoken_reply": f"Searching {site.title()} for {q}.",
            }

    # 4b. Direct Site Open ("open google.com", "open github", "go to youtube")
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

    # 4c. Current-Page Hands-Free Type & Search
    type_in_m = re.match(r"^(?:type|enter|write)\s+(.+?)\s+(?:in|into)\s+(.+)$", text, re.I)
    if type_in_m:
        txt, fld = type_in_m.group(1).strip(), type_in_m.group(2).strip()
        return {"ok": True, "action": "page_action", "params": {"command": "voice_type", "text": txt, "field": fld, "submit": False}, "spoken_reply": f"Typed {txt}."}
    type_m = re.match(r"^(?:type|enter|write)\s+(.+)$", text, re.I)
    if type_m:
        txt = type_m.group(1).strip()
        return {"ok": True, "action": "page_action", "params": {"command": "voice_type", "text": txt, "field": "", "submit": False}, "spoken_reply": f"Typed {txt}."}
    search_m = re.match(r"^search\s+(?:for\s+)?(.+)$", text, re.I)
    if search_m and not re.search(r"\b(?:across|tabs|compare)\b", low):
        q = search_m.group(1).strip()
        return {"ok": True, "action": "page_action", "params": {"command": "voice_type", "text": q, "field": "search", "submit": True}, "spoken_reply": f"Searching for {q}."}

    # 4d. Hands-Free Click / Numbers / Scroll / Navigation
    if re.match(r"^(?:scroll\s+down|page\s+down)$", low) or "ಕೆಳಗೆ ಸ್ಕ್ರೋಲ್" in low:
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_down"}, "spoken_reply": "Scrolling down."}
    if re.match(r"^(?:scroll\s+up|page\s+up)$", low) or "ಮೇಲೆ ಸ್ಕ್ರೋಲ್" in low:
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_up"}, "spoken_reply": "Scrolling up."}
    if re.match(r"^(?:scroll\s+to\s+top|go\s+to\s+top|top\s+of\s+page)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_top"}, "spoken_reply": "Scrolling to the top."}
    if re.match(r"^(?:scroll\s+to\s+bottom|go\s+to\s+bottom|bottom\s+of\s+page)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "scroll_bottom"}, "spoken_reply": "Scrolling to the bottom."}
    if re.match(r"^(?:go\s+back|back)$", low) or "ಹಿಂದೆ ಹೋಗು" in low:
        return {"ok": True, "action": "page_action", "params": {"command": "go_back"}, "spoken_reply": "Going back."}
    if re.match(r"^(?:go\s+forward|forward)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "go_forward"}, "spoken_reply": "Going forward."}
    if re.match(r"^(?:refresh(?:\s+page)?|reload(?:\s+page)?)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "refresh_page"}, "spoken_reply": "Refreshing page."}
    if re.match(r"^(?:new\s+tab|open\s+new\s+tab)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "new_tab"}, "spoken_reply": "Opening a new tab."}
    if re.match(r"^(?:close\s+(?:this\s+)?tab)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "close_tab"}, "spoken_reply": "Closing this tab."}
    if re.match(r"^(?:next\s+tab)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "next_tab"}, "spoken_reply": "Switching to next tab."}
    if re.match(r"^(?:previous\s+tab|prev\s+tab)$", low):
        return {"ok": True, "action": "page_action", "params": {"command": "prev_tab"}, "spoken_reply": "Switching to previous tab."}
    switch_m = re.match(r"^(?:switch\s+to|go\s+to\s+tab)\s+(.+)$", low)
    if switch_m:
        target_tab = switch_m.group(1).strip()
        if not re.match(r"^(?:switch\s+to\s+tab|go\s+to\s+tab)\b", low) and target_tab in {
            "hindi", "english", "kannada", "tamil", "telugu", "marathi", "bengali",
            "gujarati", "punjabi", "malayalam", "spanish", "french", "german",
            "dark mode", "light mode",
        }:
            return {"ok": True, "action": "page_action", "params": {"command": "screen_act", "utterance": text}, "spoken_reply": ""}
        return {"ok": True, "action": "page_action", "params": {"command": "switch_tab", "query": target_tab}, "spoken_reply": f"Switching to {target_tab}."}
    if re.search(r"\b(?:show\s*numbers|click\s*numbers|click\s*mode|number\s*labels?)\b", low) or "ನಂಬರ್ ತೋರಿಸು" in low:
        return {"ok": True, "action": "page_action", "params": {"command": "show_numbers"}, "spoken_reply": "Showing clickable numbers."}
    if re.search(r"\b(?:hide\s*numbers|clear\s*numbers|close\s*numbers)\b", low) or "ನಂಬರ್ ಮರೆಮಾಡು" in low:
        return {"ok": True, "action": "page_action", "params": {"command": "hide_numbers"}, "spoken_reply": "Hiding clickable numbers."}
    click_num_m = re.match(r"^(?:click|tap|press|select)\s+(?:number\s+)?(\d+)$", low)
    if click_num_m:
        num = int(click_num_m.group(1))
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "click_number", "number": num},
            "spoken_reply": f"Clicking number {num}.",
        }
    kn_click_m = re.match(r"^(?:(.+?)\s*ಕ್ಲಿಕ್\s*ಮಾಡು|ಕ್ಲಿಕ್\s*ಮಾಡು\s*(.+))$", text)
    if kn_click_m:
        tgt = (kn_click_m.group(1) or kn_click_m.group(2) or "").strip()
        if tgt:
            return {"ok": True, "action": "page_action", "params": {"command": "voice_click", "target": tgt}, "spoken_reply": f"Clicking {tgt}."}
    click_any_m = re.match(r"^(?:click|tap|press|select)\s+(.+)$", text, re.I)
    if click_any_m:
        tgt = click_any_m.group(1).strip()
        if not re.match(r"^(?:youtube|tab|new\s+tab)\b", tgt.lower()):
            return {"ok": True, "action": "page_action", "params": {"command": "voice_click", "target": tgt}, "spoken_reply": f"Clicking {tgt}."}

    # 4b-bis. Natural Screen-Aware UI Phrases ("open AI mode", "go to images", "look up X", "play first video", "add to cart")
    if re.match(
        r"^(?:open|go\s+to|use|show|turn\s+on|switch\s+to|add\s+to|play|watch|look\s+up|find)\s+.+$",
        low,
    ) and not re.search(r"\b(?:explain|summarize|summary|x-?ray|comfort\s+lens|compare\s+tabs?|disarm)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "screen_act", "utterance": text},
            "spoken_reply": "",
        }

    # 4e. Vault Form Autofill (STRICTLY explicit personal-info / form-autofill phrases ONLY)
    if re.search(
        r"\b(?:autofill|auto[- ]?fill|fill\s+(?:out\s+)?(?:this\s+|the\s+)?(?:form|checkout|address|details|fields?)|use\s+(?:my\s+)?vault|fill\s+my\s+(?:name|email|phone|address|details))\b",
        low,
    ):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "fill_form"},
            "spoken_reply": "Safely filling the form from your local vault.",
        }

    # 4c. Living Prerequisite Graph ("concept graph", "what should i learn first", "prerequisite graph")
    if re.search(r"\b(?:concept\s+graph|prerequisite\s+graph|what\s+should\s+i\s+learn\s+first|learn\s+first\s+graph)\b", low):
        return {
            "ok": True,
            "action": "prereq_graph",
            "params": {},
            "spoken_reply": "Mapping your prerequisite concept graph for this page.",
        }

    if re.search(r"\b(?:dry[\s-]*run|preview\s+before\s+acting|simulate\s+actions?)\b", low):
        return {
            "ok": True,
            "action": "page_action",
            "params": {"command": "dry_run"},
            "spoken_reply": "Running a safe dry-run preview.",
        }

    # 4d. YouTube channel subscribe / video like (scoped to youtube.com hosts)
    yt_host = ""
    if active_url:
        try:
            yt_host = (urlparse(active_url).hostname or "").lower()
        except Exception:
            yt_host = ""
    if yt_host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
        if re.match(r"^(?:please\s+)?(?:hit\s+)?subscribe(?:\s+to\s+(?:this|the)\s+(?:channel|video))?$", low):
            return {
                "ok": True,
                "action": "yt_action",
                "params": {"command": "subscribe"},
                "spoken_reply": "Subscribing to this channel.",
            }
        if re.match(r"^(?:please\s+)?(?:hit\s+)?(?:like|thumbs\s+up)(?:\s+(?:this|the)\s+video)?$", low):
            return {
                "ok": True,
                "action": "yt_action",
                "params": {"command": "like"},
                "spoken_reply": "Liking this video.",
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


_KANNADA_DETECT_RE = re.compile(r"[\u0C80-\u0CFF]|\b(?:in\s+kannada|kannada\s+dalli|kannadadalli)\b", re.I)

LANGUAGE_NAMES: dict[str, str] = {
    "en": "English",
    "kn": "Kannada (ಕನ್ನಡ)",
    "hi": "Hindi (हिन्दी)",
    "ta": "Tamil (தமிழ்)",
    "te": "Telugu (తెలుగు)",
    "ml": "Malayalam (മലയാളം)",
    "mr": "Marathi (मराठी)",
    "bn": "Bengali (বাংলা)",
}


def resolve_lang_code(text: str = "", lang: str = "en") -> str:
    raw = str(lang or "en").strip().lower().split("-", 1)[0]
    if raw in LANGUAGE_NAMES and raw != "en":
        return raw
    s = str(text or "")
    if re.search(r"[\u0C80-\u0CFF]|\b(?:in\s+kannada|kannada\s+dalli)\b", s, re.I):
        return "kn"
    if re.search(r"[\u0B80-\u0BFF]|\bin\s+tamil\b", s, re.I):
        return "ta"
    if re.search(r"[\u0C00-\u0C7F]|\bin\s+telugu\b", s, re.I):
        return "te"
    if re.search(r"[\u0D00-\u0D7F]|\bin\s+malayalam\b", s, re.I):
        return "ml"
    if re.search(r"[\u0980-\u09FF]|\bin\s+bengali\b", s, re.I):
        return "bn"
    if re.search(r"\bin\s+marathi\b", s, re.I):
        return "mr"
    if re.search(r"[\u0900-\u097F]|\bin\s+hindi\b", s, re.I):
        return "hi"
    return "en"


def is_kannada_mode(text: str = "", lang: str = "en") -> bool:
    return resolve_lang_code(text, lang) == "kn"


def _clean_spoken_text(text: str) -> str:
    s = strip_think_blocks(text)
    s = re.sub(r"[*`#•]+", "", s)
    s = re.sub(r"^\s*[-–—]\s+", "", s, flags=re.M)
    return re.sub(r"\s+", " ", s).strip()


def split_spoken_sentences(text: str) -> list[str]:
    """Split a spoken reply cleanly on sentence boundaries for Sentence-1 streaming."""
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return []
    parts = [p.strip() for p in re.split(r"(?<=[.!?।])\s+", clean) if p.strip()]
    return parts or [clean]


def route_voice_utterance(
    utterance: str,
    active_url: str = "",
    active_title: str = "",
    open_tab_count: int = 1,
    history: list[dict[str, Any]] | None = None,
    lang: str = "en",
) -> dict[str, Any]:
    """Route natural-language voice command via fast deterministic matcher + local Ollama fallback."""
    recent_history = [h for h in (history or []) if isinstance(h, dict)][-6:]
    eff_lang = resolve_lang_code(utterance, lang)
    is_indic = eff_lang != "en"
    fast = route_deterministic(utterance, active_url, active_title, open_tab_count, history=recent_history)
    if fast is not None:
        fast["route_source"] = "deterministic"
        if is_indic:
            fast.setdefault("params", {})["lang"] = eff_lang
        fast["spoken_sentences"] = split_spoken_sentences(fast.get("spoken_reply", ""))
        return fast

    history_block = ""
    if recent_history:
        lines = [f"{h.get('role', 'user')}: {str(h.get('text', ''))[:160]}" for h in recent_history]
        history_block = "Recent conversation:\n" + "\n".join(lines) + "\n"

    lang_label = LANGUAGE_NAMES.get(eff_lang, "English")
    lang_instruction = (
        f"IMPORTANT: Write 'spoken_reply' in clear, natural everyday spoken {lang_label} in its native script in 2-3 short crisp sentences with NO markdown bullets or symbols.\n"
        if is_indic else ""
    )

    prompt = (
        "You are Webx, a concise browser co-pilot voice router. "
        "Return ONLY valid JSON with keys: action, params, spoken_reply.\n"
        f"{lang_instruction}"
        f"Context: url={active_url!r}, title={active_title!r}, open_tabs={open_tab_count}.\n"
        f"{history_block}"
        "Allowed actions:\n"
        '- "youtube_play": {"query": str, "latest": bool}\n'
        '- "open_site": {"url": str, "search_query": str}\n'
        '- "explain_page": {"duration_mins": int|null, "focus": str}\n'
        '- "video_control": {"command": "play"|"pause"|"jump"|"chapters", "query": str}\n'
        '- "organize_tabs": {"hibernate": bool}\n'
        '- "visual_explain": {"topic": str}\n'
        '- "page_action": {"command": "disarm_traps"|"fill_form"|"comfort_lens"|"unit_price"|"circle_search"|"scroll_down"|"scroll_up"|"go_back"|"show_numbers"|"click_number", "number": int|null}\n'
        '- "jarvis_briefing": {} (when user greets or asks for a status/catch-up briefing)\n'
        '- "chat_reply": {} (answer user question concisely in spoken_reply, max 2-3 sentences)\n'
        f"User said: {utterance!r}"
    )

    model_name = resolve_default_ollama_model(OLLAMA_URL)
    try:
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": model_name,
                "prompt": prompt,
                "format": "json",
                "stream": False,
                "think": False,
                "keep_alive": "15m",
                "options": {"num_ctx": 4096, "temperature": 0.3, "num_predict": 140 if is_indic else 90},
            },
            timeout=6.0 if is_indic else 5.0,
        )
        if resp.status_code == 200:
            raw_txt = strip_think_blocks(resp.json().get("response") or "")
            parsed = json.loads(raw_txt)
            action = str(parsed.get("action") or "chat_reply")
            if action not in ALLOWED_ACTIONS:
                action = "chat_reply"
            params = parsed.get("params") if isinstance(parsed.get("params"), dict) else {}
            if is_indic:
                params["lang"] = eff_lang
            spoken = _clean_spoken_text(str(parsed.get("spoken_reply") or "On it.")) or "On it."
            return {
                "ok": True,
                "action": action,
                "params": params,
                "spoken_reply": spoken,
                "spoken_sentences": split_spoken_sentences(spoken),
                "lang": eff_lang,
                "route_source": model_name,
            }
    except Exception:
        pass

    # Offline / fallback: if question-like, use visual_explain or chat_reply
    cleaned = utterance.strip()
    if re.match(r"^(?:what|how|why|who|when|where)\b", cleaned, re.I):
        spoken_q = f"Let me explain {cleaned}."
        return {
            "ok": True,
            "action": "visual_explain",
            "params": {"topic": cleaned},
            "spoken_reply": spoken_q,
            "spoken_sentences": split_spoken_sentences(spoken_q),
            "route_source": "fallback",
        }
    fallback_msg = f"I heard: {cleaned}. Try saying 'explain this', 'organize my tabs', or 'open YouTube'."
    return {
        "ok": True,
        "action": "chat_reply",
        "params": {},
        "spoken_reply": fallback_msg,
        "spoken_sentences": split_spoken_sentences(fallback_msg),
        "route_source": "fallback",
    }


def _clean_article_text(raw_text: str, max_chars: int = 4500) -> str:
    """Strip common Wikipedia/web navigation chrome and keep readable prose."""
    raw = str(raw_text or "")
    # Remove bracketed citation markers like [1], [edit]
    raw = re.sub(r"\[\d+\]|\[edit\]", "", raw)
    chrome_phrases = (
        "Jump to content",
        "Main menu",
        "move to sidebar",
        "hide",
        "Navigation",
        "Search",
        "Donate",
        "Create account",
        "Log in",
        "Personal tools",
        "Contents",
        "Toggle the table of contents",
        "From Wikipedia, the free encyclopedia",
    )
    cleaned_lines: list[str] = []
    for line in re.split(r"[\r\n]+", raw):
        s = re.sub(r"\s+", " ", line).strip()
        if not s:
            continue
        # Strip leading nav chrome cluster if concatenated on one line
        for phrase in chrome_phrases:
            if s.lower().startswith(phrase.lower()):
                s = re.sub(r"^(?:" + "|".join(re.escape(p) for p in chrome_phrases) + r"|[\s·|/•-])+", "", s, flags=re.I).strip()
        if len(s) < 35 and not re.search(r"[.!?]$", s):
            continue
        if re.match(r"^(?:jump to|main menu|donate|create account|log in|contents|appearance|tools)\b", s, re.I) and "." not in s:
            continue
        cleaned_lines.append(s)
    joined = re.sub(r"\s+", " ", " ".join(cleaned_lines)).strip()
    return joined[:max_chars]


def generate_spoken_page_brief(
    page_text: str,
    title: str = "",
    url: str = "",
    duration_mins: int | None = None,
    lang: str = "en",
) -> dict[str, Any]:
    """Generate a tailored spoken briefing for explain_page (30s default or multi-turn Juno & Mira)."""
    snippet = _clean_article_text(page_text, max_chars=4500)
    eff_lang = resolve_lang_code(title, lang)
    is_indic = eff_lang != "en"
    if not snippet:
        msg = (
            f"ಈ ಪುಟ ({title or url or 'ಲೋಡ್ ಆಗಿದೆ'}) ತೆರೆದಿದೆ, ಆದರೆ ಓದಬಹುದಾದ ಪಠ್ಯ ಸಿಗಲಿಲ್ಲ."
            if eff_lang == "kn"
            else f"This page is {title or url or 'loaded'}, but I could not extract readable body text."
        )
        return {
            "ok": True,
            "spoken_text": msg,
            "turns": [],
            "lang": eff_lang,
            "local": True,
        }

    is_deep = bool(duration_mins and int(duration_mins) >= 2)
    word_budget = min(450, max(180, int(duration_mins) * 130)) if is_deep else 75

    if is_indic:
        lang_label = LANGUAGE_NAMES.get(eff_lang, eff_lang)
        prompt = (
            f"Summarize this article in clear, natural everyday spoken {lang_label} in its native script in 3 to 4 short crisp sentences. "
            "Do NOT use markdown bullets, asterisks, or symbols so text-to-speech reads smoothly. Do NOT include menu chrome.\n"
            f"Title: {title}\nArticle:\n{snippet}\n"
            'Return ONLY JSON: {"summary": "..."}'
        )
    elif is_deep:
        prompt = (
            f"Create a clear, natural, conversational {duration_mins}-minute spoken briefing (around {word_budget} words, 4 to 6 structured Juno & Mira dialogue turns) "
            "covering: (1) what it is, (2) how it works or forms, (3) key properties, and (4) why it matters.\n"
            "Do NOT include navigation menus, citations, or raw page chrome.\n"
            f"Title: {title}\nArticle:\n{snippet}\n"
            'Return ONLY JSON: {"turns": [{"speaker": "Juno"|"Mira", "line": "..."}], "summary": "..."}'
        )
    else:
        prompt = (
            "Summarize this article in a crisp 20 to 30 second spoken briefing (2 to 3 complete sentences, natural voice, no markdown, no menu chrome).\n"
            f"Title: {title}\nArticle:\n{snippet}\n"
            'Return ONLY JSON: {"summary": "..."}'
        )

    model_name = resolve_default_ollama_model(OLLAMA_URL)
    try:
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": model_name,
                "prompt": prompt,
                "format": "json",
                "stream": False,
                "think": False,
                "keep_alive": "15m",
                "options": {"num_ctx": 4096, "temperature": 0.2, "num_predict": 520 if is_deep else 220},
            },
            timeout=25.0 if is_deep else 12.0,
        )
        if resp.status_code == 200:
            raw_resp = strip_think_blocks(resp.json().get("response") or "")
            parsed = json.loads(raw_resp)
            raw_turns = parsed.get("turns") if isinstance(parsed.get("turns"), list) else []
            turns = [
                {**t, "line": _clean_spoken_text(str(t.get("line") or ""))}
                for t in raw_turns
                if isinstance(t, dict)
            ]
            summary = _clean_spoken_text(str(parsed.get("summary") or ""))
            if turns and not summary:
                summary = " ".join(str(t.get("line") or "") for t in turns).strip()
            if summary:
                return {
                    "ok": True,
                    "spoken_text": summary,
                    "turns": turns,
                    "model": model_name,
                    "lang": eff_lang,
                    "local": True,
                }
    except Exception:
        pass

    # Deterministic complete-sentence fallback (never truncates mid-word)
    raw_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", snippet) if len(s.strip()) > 30]
    complete_sents = [s for s in raw_sents if re.search(r"[.!?]$", s)]
    picked = (complete_sents or raw_sents)[: (6 if is_deep else 3)]
    if not picked:
        # Cut cleanly at last word boundary and end with a period
        trimmed = snippet[:240].rsplit(" ", 1)[0].rstrip(" ,;:-")
        picked = [f"{trimmed}." if trimmed else "Summary unavailable."]
    spoken = " ".join(picked)
    turns = [{"speaker": "Juno" if i % 2 == 0 else "Mira", "line": s} for i, s in enumerate(picked)] if is_deep else []
    return {
        "ok": True,
        "spoken_text": spoken,
        "turns": turns,
        "model": "extractive",
        "local": True,
    }


def resolve_voice_target(
    command: str,
    elements: list[dict[str, Any]],
    *,
    model: str | None = None,
    chat_fn: Any = None,
) -> dict[str, Any]:
    """Tier-3 LLM disambiguation for /voice/resolve-target with deterministic offline fallback."""
    cmd = str(command or "").strip()
    items = [e for e in (elements or []) if isinstance(e, dict) and e.get("id") is not None][:40]
    if not cmd or not items:
        return {"ok": False, "id": None, "reason": "No command or elements provided."}

    compact = [
        {"id": int(e["id"]), "role": str(e.get("role") or ""), "label": str(e.get("label") or "")[:70]}
        for e in items
    ]
    prompt = (
        f'User voice command: "{cmd}"\n'
        f"Interactive elements on screen: {json.dumps(compact, ensure_ascii=False)}\n"
        'Pick the single best matching element id, or null if none match.\n'
        'Return ONLY JSON: {"id": <int|null>, "reason": "<short reason>"}'
    )
    eff_model = model or resolve_default_ollama_model()
    try:
        if chat_fn is not None:
            raw = str(chat_fn(prompt))
        else:
            r = httpx.post(
                f"{OLLAMA_URL}/api/chat",
                json={
                    "model": eff_model,
                    "think": False,
                    "stream": False,
                    "keep_alive": "15m",
                    "options": {"num_ctx": 4096, "num_predict": 80, "temperature": 0.0},
                    "messages": [{"role": "user", "content": prompt}],
                },
                timeout=4.0,
            )
            r.raise_for_status()
            raw = str(((r.json().get("message") or {}) if isinstance(r.json(), dict) else {}).get("content") or "")
        s, e = raw.find("{"), raw.rfind("}")
        if s >= 0 and e > s:
            parsed = json.loads(raw[s : e + 1])
            picked_id = parsed.get("id")
            if isinstance(picked_id, int) and any(c["id"] == picked_id for c in compact):
                return {"ok": True, "id": picked_id, "reason": str(parsed.get("reason") or "LLM matched"), "provider": "ollama"}
    except Exception:
        pass

    # Deterministic keyword fallback
    q_words = [w for w in re.split(r"\W+", cmd.lower()) if len(w) >= 2 and w not in {"click", "press", "tap", "open", "the", "a", "an", "on"}]
    best_id = None
    best_hits = 0
    for c in compact:
        hay = f"{c['role']} {c['label']}".lower()
        hits = sum(1 for w in q_words if w in hay)
        if hits > best_hits:
            best_hits = hits
            best_id = c["id"]
    if best_id is not None and best_hits > 0:
        return {"ok": True, "id": best_id, "reason": "Keyword fallback match", "provider": "fallback"}
    return {"ok": False, "id": None, "reason": "No matching element found."}


_EDITABLE_ROLES = frozenset({"textbox", "searchbox", "textarea", "combobox"})
_EDITABLE_TAGS = frozenset({"input", "textarea"})
_CLICK_INTENT_RE = re.compile(r"^(?:click|tap|press|select|hit|open)\s+(?:on\s+|the\s+)?(.+)$", re.I)
_TYPE_IN_INTENT_RE = re.compile(r"^(?:type|enter|write)\s+(.+?)\s+(?:in|into|on)\s+(?:the\s+)?(.+)$", re.I)
_TYPE_INTENT_RE = re.compile(r"^(?:type|enter|write)\s+(.+)$", re.I)
_SEARCH_INTENT_RE = re.compile(r"^search\s+(?:for\s+)?(.+)$", re.I)
_SCROLL_INTENT_RE = re.compile(r"^(?:scroll|page)\s+(up|down|top|bottom)$", re.I)


def _score_screen_element(elem: dict[str, Any], query: str) -> float:
    q = re.sub(r"\s+", " ", str(query or "")).strip().lower()
    if not q:
        return 0.0
    candidates = [
        str(elem.get("label") or ""),
        str(elem.get("aria") or ""),
        str(elem.get("placeholder") or ""),
        str(elem.get("name") or ""),
    ]
    best = 0.0
    for raw_c in candidates:
        c = re.sub(r"\s+", " ", raw_c).strip().lower()
        if not c:
            continue
        if c == q:
            best = max(best, 1.0)
        elif c.startswith(q):
            best = max(best, 0.85)
        elif q in c:
            best = max(best, 0.72)
        else:
            q_words = [w for w in re.split(r"\W+", q) if len(w) >= 2]
            c_words = set(w for w in re.split(r"\W+", c) if w)
            if q_words:
                hits = sum(1 for w in q_words if w in c_words or w in c)
                best = max(best, 0.68 * (hits / len(q_words)))
    return best


def _is_editable_element(elem: dict[str, Any]) -> bool:
    if elem.get("editable") is True:
        return True
    role = str(elem.get("role") or "").strip().lower()
    tag = str(elem.get("tag") or "").strip().lower()
    return role in _EDITABLE_ROLES or tag in _EDITABLE_TAGS


def act_on_screen(
    command: str = "",
    elements: list[dict[str, Any]] | None = None,
    *,
    utterance: str = "",
    active_url: str = "",
    active_title: str = "",
    lang: str = "en",
    model: str | None = None,
    chat_fn: Any = None,
) -> dict[str, Any]:
    """Screen-aware voice planner returning click | type | scroll | clarify | none."""
    _ = (active_url, active_title, lang)
    cmd = re.sub(r"\s+", " ", str(command or utterance or "")).strip()
    if not cmd:
        return {"ok": True, "action": "none", "spoken": ""}

    scroll_m = _SCROLL_INTENT_RE.match(cmd)
    if scroll_m:
        direction = scroll_m.group(1).lower()
        return {"ok": True, "action": "scroll", "direction": direction, "spoken": f"Scrolling {direction}."}

    items = [e for e in (elements or []) if isinstance(e, dict) and e.get("id") is not None][:60]

    # Check TYPE / SEARCH intent
    type_in_m = _TYPE_IN_INTENT_RE.match(cmd)
    type_m = _TYPE_INTENT_RE.match(cmd) if not type_in_m else None
    search_m = _SEARCH_INTENT_RE.match(cmd) if not (type_in_m or type_m) else None

    if type_in_m or type_m or search_m:
        if type_in_m:
            txt = type_in_m.group(1).strip()
            field = type_in_m.group(2).strip()
            submit = False
        elif type_m:
            txt = type_m.group(1).strip()
            field = ""
            submit = False
        else:
            txt = search_m.group(1).strip()
            field = "search"
            submit = True

        editable = [e for e in items if _is_editable_element(e)]
        if field:
            scored = sorted(
                ((e, _score_screen_element(e, field)) for e in editable),
                key=lambda pair: pair[1],
                reverse=True,
            )
            positive = [(e, s) for e, s in scored if s > 0.3]
            if len(positive) == 1 and positive[0][1] >= 0.65:
                return {"ok": True, "action": "type", "id": int(positive[0][0]["id"]), "text": txt, "submit": submit, "spoken": f"Typed {txt}."}
            if len(positive) >= 2 and positive[0][1] >= 0.65 and (positive[0][1] - positive[1][1]) >= 0.15:
                return {"ok": True, "action": "type", "id": int(positive[0][0]["id"]), "text": txt, "submit": submit, "spoken": f"Typed {txt}."}
            tied = [e for e, s in positive if s >= 0.55 and (positive[0][1] - s) < 0.15][:6]
            if len(tied) >= 2:
                return {
                    "ok": True,
                    "action": "clarify",
                    "pending_mode": "type",
                    "text": txt,
                    "submit": submit,
                    "candidate_ids": [int(e["id"]) for e in tied],
                    "spoken": f"I see {len(tied)} matches. Say a number, or say cancel.",
                }
            # Try LLM disambiguation only when chat_fn is provided or clear candidate exists
            if chat_fn is not None and editable:
                llm_res = resolve_voice_target(cmd, editable, model=model, chat_fn=chat_fn)
                if llm_res.get("ok") and isinstance(llm_res.get("id"), int):
                    return {"ok": True, "action": "type", "id": llm_res["id"], "text": txt, "submit": submit, "spoken": f"Typed {txt}."}
            return {
                "ok": True,
                "action": "clarify",
                "pending_mode": "type",
                "text": txt,
                "submit": submit,
                "candidate_ids": [],
                "spoken": "Not sure which one you meant. Say a number, or say cancel.",
            }
        # No field specified: pick single editable or search box, else clarify
        if len(editable) == 1:
            return {"ok": True, "action": "type", "id": int(editable[0]["id"]), "text": txt, "submit": submit, "spoken": f"Typed {txt}."}
        if len(editable) > 1:
            return {
                "ok": True,
                "action": "clarify",
                "pending_mode": "type",
                "text": txt,
                "submit": submit,
                "candidate_ids": [],
                "spoken": "Not sure which one you meant. Say a number, or say cancel.",
            }
        return {"ok": True, "action": "clarify", "pending_mode": "type", "text": txt, "submit": submit, "candidate_ids": [], "spoken": "Not sure which one you meant. Say a number, or say cancel."}

    # Check CLICK intent
    click_m = _CLICK_INTENT_RE.match(cmd)
    if click_m:
        target = click_m.group(1).strip()
        scored = sorted(
            ((e, _score_screen_element(e, target)) for e in items),
            key=lambda pair: pair[1],
            reverse=True,
        )
        positive = [(e, s) for e, s in scored if s > 0.3]
        if len(positive) == 1 and positive[0][1] >= 0.65:
            lbl = str(positive[0][0].get("label") or "element")
            return {"ok": True, "action": "click", "id": int(positive[0][0]["id"]), "spoken": f"Clicked {lbl}."}
        if len(positive) >= 2 and positive[0][1] >= 0.65 and (positive[0][1] - positive[1][1]) >= 0.15:
            lbl = str(positive[0][0].get("label") or "element")
            return {"ok": True, "action": "click", "id": int(positive[0][0]["id"]), "spoken": f"Clicked {lbl}."}
        tied = [e for e, s in positive if s >= 0.55 and (positive[0][1] - s) < 0.15][:6]
        if len(tied) >= 2:
            return {
                "ok": True,
                "action": "clarify",
                "pending_mode": "click",
                "text": "",
                "submit": False,
                "candidate_ids": [int(e["id"]) for e in tied],
                "spoken": f"I see {len(tied)} matches. Say a number, or say cancel.",
            }
        if chat_fn is not None and items:
            llm_res = resolve_voice_target(cmd, items, model=model, chat_fn=chat_fn)
            if llm_res.get("ok") and isinstance(llm_res.get("id"), int):
                return {"ok": True, "action": "click", "id": llm_res["id"], "spoken": "Clicked element."}
        return {
            "ok": True,
            "action": "clarify",
            "pending_mode": "click",
            "text": "",
            "submit": False,
            "candidate_ids": [],
            "spoken": "Not sure which one you meant. Say a number, or say cancel.",
        }

    # Non-UI question/chat -> never pop up click numbers
    return {"ok": True, "action": "none", "spoken": ""}


def generate_jarvis_briefing(
    payload: dict[str, Any] | None = None,
    memory_store: LocalMemoryStore | None = None,
) -> dict[str, Any]:
    """Synthesize a crisp 2-3 sentence 'Welcome back, sir.' briefing from live stats + LocalMemoryStore."""
    data = payload if isinstance(payload, dict) else {}
    active_title = str(data.get("active_title") or "").strip()[:100]
    active_url = str(data.get("active_url") or "").strip()[:200]
    open_tabs = int(data.get("open_tab_count") or 1)
    dup_tabs = int(data.get("duplicate_tab_count") or 0)
    traps_blocked = int(data.get("recent_traps_blocked") or 0)
    paused_video = data.get("paused_video") if isinstance(data.get("paused_video"), dict) else None

    # Query SQLite FTS5 LocalMemoryStore for 3 most recent snapshots (zero passwords/PII)
    highlights: list[dict[str, Any]] = []
    try:
        store = memory_store or LocalMemoryStore()
        rows = store.search("", limit=3)
        for row in rows[:3]:
            highlights.append({
                "title": str(row.get("title") or "")[:90],
                "domain": str(row.get("domain") or "")[:60],
                "kind": str(row.get("kind") or "page_brief")[:30],
                "summary": str(row.get("summary") or "")[:140],
            })
    except Exception:
        pass

    # Choose proactive offer
    if dup_tabs >= 2 or open_tabs >= 6:
        suggested_action = "organize_tabs"
        offer = "Want me to organize your tabs?"
    elif paused_video and paused_video.get("title"):
        suggested_action = "video_resume"
        offer = f"Want me to pick up {str(paused_video.get('title'))[:40]} where you left off?"
    elif traps_blocked > 0:
        suggested_action = "disarm_traps"
        offer = "Want me to scan this page for traps?"
    else:
        suggested_action = "explain_page"
        offer = "Want me to organize your tabs or brief you on this page?"

    # Fast deterministic briefing (< 5ms) + optional 1.2s gemma3:4b polish
    parts = ["Welcome back, sir."]
    stat_bits: list[str] = []
    if open_tabs > 1:
        tab_note = f"You have {open_tabs} tabs open"
        if dup_tabs > 0:
            tab_note += f" ({dup_tabs} duplicates)"
        stat_bits.append(tab_note)
    if traps_blocked > 0:
        stat_bits.append(f"{traps_blocked} dark-pattern trap{'s' if traps_blocked != 1 else ''} blocked")
    if paused_video and paused_video.get("title"):
        v_time = str(paused_video.get("time") or "").strip()
        v_str = f"paused video '{str(paused_video.get('title'))[:45]}'" + (f" at {v_time}" if v_time else "")
        stat_bits.append(v_str)
    elif active_title:
        clean_title = active_title[:56].rsplit(" ", 1)[0].rstrip(" ,;:-") if len(active_title) > 56 else active_title
        stat_bits.append(f"currently viewing {clean_title or active_title[:40]}")

    if stat_bits:
        parts.append(", ".join(stat_bits) + ".")
    if highlights:
        top = highlights[0]
        parts.append(f"Your last saved memory was {top['title'] or top['domain']}.")
    parts.append(offer)
    fallback_reply = " ".join(parts)

    # Try warm local Ollama polish with strict 1.2s timeout so it NEVER stalls > 1.5s
    model_name = resolve_default_ollama_model(OLLAMA_URL)
    try:
        mem_note = highlights[0]["title"] if highlights else "none"
        prompt = (
            "Rewrite this into a crisp 2-3 sentence spoken briefing starting with 'Welcome back, sir.' "
            f"(no markdown, no PII):\nDraft: {fallback_reply}\nLast memory: {mem_note}\nActive URL: {active_url}"
        )
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": model_name,
                "prompt": prompt,
                "stream": False,
                "think": False,
                "keep_alive": "15m",
                "options": {"num_ctx": 4096, "temperature": 0.2, "num_predict": 110},
            },
            timeout=1.2,
        )
        if resp.status_code == 200:
            txt = strip_think_blocks(resp.json().get("response") or "")
            if txt and txt.lower().startswith(("welcome back, sir", "hey sir")):
                reply_txt = txt[:380]
                return {
                    "ok": True,
                    "spoken_reply": reply_txt,
                    "spoken_sentences": split_spoken_sentences(reply_txt),
                    "highlights": highlights,
                    "suggested_action": suggested_action,
                    "model": model_name,
                }
    except Exception:
        pass

    return {
        "ok": True,
        "spoken_reply": fallback_reply,
        "spoken_sentences": split_spoken_sentences(fallback_reply),
        "highlights": highlights,
        "suggested_action": suggested_action,
        "model": "deterministic",
    }


_UI_SYNONYM_GROUPS: list[tuple[tuple[str, ...], tuple[str, ...]]] = [
    (("camera", "camera icon", "lens", "visual search"), ("search by image", "google lens", "camera", "lens", "image search")),
    (("mic", "microphone", "voice search"), ("search by voice", "voice search", "microphone", "mic")),
    (("hindi",), ("हिन्दी", "hindi")),
    (("kannada",), ("ಕನ್ನಡ", "kannada")),
    (("tamil",), ("தமிழ்", "tamil")),
    (("telugu",), ("తెలుగు", "telugu")),
    (("marathi",), ("मराठी", "marathi")),
    (("bengali",), ("বাংলা", "bengali")),
    (("profile", "my profile", "my account", "account"), ("google account", "profile", "account", "avatar")),
    (("settings", "gear", "settings icon"), ("settings", "preferences", "quick settings")),
]

_ORDINAL_WORDS = {
    "first": 0, "1st": 0, "one": 0,
    "second": 1, "2nd": 1, "two": 1,
    "third": 2, "3rd": 2, "three": 2,
    "fourth": 3, "4th": 3, "four": 3,
    "fifth": 4, "5th": 4, "five": 4,
    "sixth": 5, "6th": 5, "six": 5,
    "last": -1,
}


def _find_primary_editable(elements: list[dict[str, Any]]) -> dict[str, Any] | None:
    editables = [
        el for el in elements
        if isinstance(el, dict) and (
            el.get("editable") is True
            or str(el.get("role") or "").lower() in {"textbox", "searchbox", "combobox"}
            or str(el.get("tag") or "").lower() in {"input", "textarea"}
        )
    ]
    if not editables:
        return None
    for el in editables:
        lbl = str(el.get("label") or "").lower()
        if any(k in lbl for k in ("search", "query", "find", "ask")):
            return el
    return editables[0]


def _score_screen_element(el: dict[str, Any], cleaned_query: str) -> float:
    lbl = re.sub(r"\s+", " ", str(el.get("label") or "")).strip().lower()
    if not lbl or not cleaned_query:
        return 0.0
    queries = [cleaned_query]
    for triggers, expansions in _UI_SYNONYM_GROUPS:
        if any(t == cleaned_query or t in cleaned_query for t in triggers):
            queries.extend(expansions)

    best = 0.0
    for q in queries:
        if lbl == q:
            best = max(best, 1.0)
        elif lbl.startswith(q) or q.startswith(lbl):
            best = max(best, 0.90)
        elif q in lbl:
            best = max(best, 0.82)
        else:
            q_words = [w for w in re.split(r"[^a-z0-9\u0900-\u0dff]+", q) if len(w) >= 2]
            l_words = set(w for w in re.split(r"[^a-z0-9\u0900-\u0dff]+", lbl) if w)
            if q_words and l_words:
                hits = sum(1 for w in q_words if w in l_words or w in lbl)
                ratio = hits / len(q_words)
                if ratio > 0:
                    best = max(best, 0.78 * ratio)
    return best


def act_on_screen(
    utterance: str,
    elements: list[dict[str, Any]] | None = None,
    *,
    active_url: str = "",
    active_title: str = "",
    lang: str = "en",
) -> dict[str, Any]:
    """Screen-aware zero-number voice action planner (fast deterministic path + bonsai-2:4b fallback)."""
    raw = re.sub(r"\s+", " ", str(utterance or "")).strip()
    low = raw.lower()
    elems = [el for el in (elements or []) if isinstance(el, dict) and el.get("id") is not None][:50]

    if not raw:
        return {"ok": True, "action": "none", "source": "empty"}

    # Guard: general knowledge questions or explicit meta-commands should not hijack screen clicking
    if re.match(r"^(?:what|why|who|when|where|how)\s+(?:is|are|was|were|did|does|do|can|could)\b", low):
        return {"ok": True, "action": "none", "source": "question_guard"}
    if re.search(r"\b(?:explain\s+this|summarize\s+this|x-?ray|comfort\s+lens|compare\s+tabs?)\b", low):
        return {"ok": True, "action": "none", "source": "meta_command_guard"}

    # Fast Path 1: Scroll commands
    if re.match(r"^(?:scroll\s+down|page\s+down)$", low):
        return {"ok": True, "action": "scroll", "direction": "down", "spoken": "Scrolling down.", "source": "fast_path"}
    if re.match(r"^(?:scroll\s+up|page\s+up)$", low):
        return {"ok": True, "action": "scroll", "direction": "up", "spoken": "Scrolling up.", "source": "fast_path"}
    if re.match(r"^(?:scroll\s+to\s+top|go\s+to\s+top|top\s+of\s+page)$", low):
        return {"ok": True, "action": "scroll", "direction": "top", "spoken": "Scrolling to top.", "source": "fast_path"}
    if re.match(r"^(?:scroll\s+to\s+bottom|go\s+to\s+bottom|bottom\s+of\s+page)$", low):
        return {"ok": True, "action": "scroll", "direction": "bottom", "spoken": "Scrolling to bottom.", "source": "fast_path"}

    if not elems:
        return {"ok": True, "action": "none", "source": "no_elements"}

    # Fast Path 2: Search / Look up / Type into primary editable input
    search_m = re.match(
        r"^(?:search(?:\s+for)?|look\s+up|find)\s+(.+?)(?:\s+(?:here|on\s+this\s+page))?$",
        raw,
        re.I,
    )
    type_m = re.match(r"^(?:type|enter|write)\s+(.+?)(?:\s+(?:here|in\s+search|into\s+search))?$", raw, re.I)
    if search_m or type_m:
        txt = (search_m or type_m).group(1).strip(" .?!\"'")
        is_search = bool(search_m)
        target_input = _find_primary_editable(elems)
        if txt and target_input is not None:
            return {
                "ok": True,
                "action": "type",
                "id": int(target_input["id"]),
                "text": txt,
                "submit": is_search,
                "spoken": f"Searching for {txt}." if is_search else f"Typing {txt}.",
                "source": "fast_path",
            }

    cleaned = re.sub(
        r"^(?:click|tap|press|select|open|go\s+to|switch\s+to|use|show|turn\s+on|play|watch)\s+(?:on\s+)?(?:the\s+|a\s+|an\s+|my\s+)?",
        "",
        low,
    ).strip(" .?!\"'")

    # Fast Path 3: Ordinal ("play the second video", "click first link")
    ord_m = re.match(r"^(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|last)\s+(.+)$", cleaned)
    if ord_m:
        ord_idx = _ORDINAL_WORDS[ord_m.group(1)]
        noun = ord_m.group(2).strip().rstrip("s")
        pool = [
            el for el in elems
            if noun in {"item", "result", "element"}
            or noun in str(el.get("role") or "").lower()
            or str(el.get("tag") or "").lower() == noun
            or (noun == "video" and str(el.get("tag") or "").lower() in {"a", "ytd-video-renderer"} and len(str(el.get("label") or "")) >= 6)
        ]
        if pool:
            pick = pool[-1] if ord_idx == -1 else (pool[ord_idx] if ord_idx < len(pool) else None)
            if pick:
                lbl = str(pick.get("label") or pick.get("role") or "item")
                return {
                    "ok": True,
                    "action": "click",
                    "id": int(pick["id"]),
                    "spoken": f"Clicking {lbl}.",
                    "source": "fast_path",
                }

    # Fast Path 4: High-confidence label / synonym match
    scored = sorted(
        ((el, _score_screen_element(el, cleaned)) for el in elems),
        key=lambda x: x[1],
        reverse=True,
    )
    if scored and scored[0][1] >= 0.72:
        second = scored[1][1] if len(scored) > 1 else 0.0
        if second == 0.0 or (scored[0][1] - second) >= 0.12 or scored[0][1] >= 0.90:
            pick = scored[0][0]
            lbl = str(pick.get("label") or pick.get("role") or "element")
            return {
                "ok": True,
                "action": "click",
                "id": int(pick["id"]),
                "spoken": f"Clicking {lbl}.",
                "source": "fast_path",
            }

    # Smart Path: bonsai-2:4b with compact screen map
    valid_ids = {int(el["id"]): el for el in elems}
    lines = []
    for el in elems:
        el_type = "input" if el.get("editable") else str(el.get("role") or el.get("tag") or "button")
        zone = str(el.get("zone") or "center")
        lbl = str(el.get("label") or "").replace("\n", " ")[:60]
        lines.append(f"{el['id']} | {el_type} | {zone} | {lbl}")
    screen_map_txt = "\n".join(lines)

    prompt = (
        "You are a fast browser screen action planner. Given the user utterance and live visible UI elements "
        "(id | type | zone | label), output STRICT JSON only (no markdown, no explanation).\n"
        f"Page: {active_title} ({active_url})\n"
        f"Language: {lang}\n"
        f"Elements:\n{screen_map_txt}\n\n"
        f"User utterance: {raw}\n\n"
        "Respond with exactly ONE JSON object:\n"
        '1) {"action": "click", "id": <int>, "spoken": "Clicking <label>."}\n'
        '2) {"action": "type", "id": <int>, "text": "<exact text>", "submit": true|false, "spoken": "Typing <text>."}\n'
        '3) {"action": "scroll", "direction": "down"|"up"|"top"|"bottom", "spoken": "Scrolling <dir>."}\n'
        '4) {"action": "none"} (ONLY if the user is asking a general question or explain/x-ray/compare, NOT interacting with screen elements)'
    )
    model_name = resolve_default_ollama_model(OLLAMA_URL)
    try:
        resp = httpx.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": model_name,
                "prompt": prompt,
                "stream": False,
                "think": False,
                "keep_alive": "15m",
                "options": {"num_ctx": 4096, "temperature": 0.0, "num_predict": 90},
            },
            timeout=5.0,
        )
        if resp.status_code == 200:
            txt = strip_think_blocks(resp.json().get("response") or "")
            m = re.search(r"\{.*\}", txt, re.S)
            if m:
                parsed = json.loads(m.group(0))
                act = str(parsed.get("action") or "none").lower()
                if act == "none":
                    return {"ok": True, "action": "none", "source": model_name}
                if act == "scroll":
                    d = str(parsed.get("direction") or "down").lower()
                    if d not in {"down", "up", "top", "bottom"}:
                        d = "down"
                    return {
                        "ok": True,
                        "action": "scroll",
                        "direction": d,
                        "spoken": str(parsed.get("spoken") or f"Scrolling {d}."),
                        "source": model_name,
                    }
                if act in {"click", "type"}:
                    eid = parsed.get("id")
                    if isinstance(eid, int) and eid in valid_ids:
                        el = valid_ids[eid]
                        lbl = str(el.get("label") or el.get("role") or "element")
                        if act == "click":
                            return {
                                "ok": True,
                                "action": "click",
                                "id": eid,
                                "spoken": str(parsed.get("spoken") or f"Clicking {lbl}."),
                                "source": model_name,
                            }
                        txt_val = str(parsed.get("text") or "").strip()
                        if txt_val:
                            return {
                                "ok": True,
                                "action": "type",
                                "id": eid,
                                "text": txt_val,
                                "submit": bool(parsed.get("submit", False)),
                                "spoken": str(parsed.get("spoken") or f"Typing {txt_val}."),
                                "source": model_name,
                            }
    except Exception:
        pass

    # Deterministic keyword-overlap fallback if Ollama is unreachable or returned invalid id
    if scored and scored[0][1] >= 0.45:
        pick = scored[0][0]
        lbl = str(pick.get("label") or pick.get("role") or "element")
        return {
            "ok": True,
            "action": "click",
            "id": int(pick["id"]),
            "spoken": f"Clicking {lbl}.",
            "source": "keyword_fallback",
        }
    return {"ok": True, "action": "none", "source": "no_match"}

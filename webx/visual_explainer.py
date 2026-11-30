"""Webx Live Visual Explainer ("Show & Tell" with Juno & Mira).

Zero-key Wikipedia/NASA image fetcher, Ollama gemma3:4b storyboard generator
with rich offline deterministic presets, and two-voice Underdog Woof synthesis.
"""

from __future__ import annotations

import base64
import io
import json
import re
from typing import Any, Callable
from urllib.parse import quote

import httpx

from webx.providers.tts_woof import WoofLocalTTSProvider, format_for_speech

DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434"
DEFAULT_OLLAMA_MODEL = "gemma3:4b"
WIKI_USER_AGENT = "WebxVisualExplainer/1.0 (https://github.com/webx-local; local-first)"

VALID_PRESETS = (
    "black_hole", "tree_graph", "cycle_flow", "layers", "annotated_photo",
    "flowchart", "sequence", "timeline_gantt", "state_machine",
)
VALID_SLIDER_EFFECTS = ("radius", "depth", "speed", "scale")

_TOPIC_PREFIX_RE = re.compile(
    r"^(?:what\s+is\s+(?:a|an|the)?\s*|explain\s+(?:how\s+)?|show\s+me\s+(?:how\s+)?|"
    r"visualize\s+|visual\s+explain\s+|how\s+(?:does|do)\s+)",
    re.I,
)
_TOPIC_SUFFIX_RE = re.compile(r"(?:\s+work\??|\s+works\??|\?+)$", re.I)

_SPACE_KEYWORDS = (
    "black hole", "nebula", "galaxy", "supernova", "planet", "jupiter", "saturn",
    "mars", "moon", "sun", "star", "pulsar", "quasar", "cosmos", "space", "orbit",
    "comet", "asteroid", "exoplanet", "james webb", "hubble",
)


def clean_topic_query(raw_topic: str) -> str:
    """Normalize a conversational prompt like 'What is a black hole?' -> 'black hole'."""
    s = re.sub(r"\s+", " ", str(raw_topic or "")).strip()
    if not s:
        return "Concept"
    cleaned = _TOPIC_PREFIX_RE.sub("", s)
    cleaned = _TOPIC_SUFFIX_RE.sub("", cleaned).strip(" ?!.,;:")
    return cleaned or s


def _is_space_topic(topic: str) -> bool:
    low = topic.lower()
    return any(kw in low for kw in _SPACE_KEYWORDS)


def _encode_image_bytes(raw: bytes, content_type: str = "image/jpeg", max_edge: int = 800) -> str | None:
    """Encode image bytes as a safe data URL, resizing to <= max_edge if Pillow is installed."""
    if not raw or len(raw) > 4 * 1024 * 1024:
        return None
    ct = (content_type or "image/jpeg").split(";")[0].strip().lower()
    if ct not in ("image/jpeg", "image/jpg", "image/png", "image/webp"):
        ct = "image/jpeg"
    try:
        from PIL import Image  # type: ignore

        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            w, h = im.size
            if max(w, h) > max_edge and max(w, h) > 0:
                scale = max_edge / float(max(w, h))
                im = im.resize((max(1, int(w * scale)), max(1, int(h * scale))))
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=82)
            b64 = base64.b64encode(out.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{b64}"
    except Exception:
        b64 = base64.b64encode(raw).decode("ascii")
        return f"data:{ct};base64,{b64}"


def parse_wikipedia_summary(payload: dict[str, Any]) -> dict[str, Any]:
    """Extract image_url, extract, title, and attribution_url from Wikipedia REST summary JSON."""
    if not isinstance(payload, dict):
        return {}
    title = str(payload.get("title") or "").strip()
    extract = re.sub(r"\s+", " ", str(payload.get("extract") or "")).strip()
    thumb = payload.get("thumbnail") if isinstance(payload.get("thumbnail"), dict) else {}
    orig = payload.get("originalimage") if isinstance(payload.get("originalimage"), dict) else {}
    image_url = str(thumb.get("source") or orig.get("source") or "").strip()
    content_urls = payload.get("content_urls") if isinstance(payload.get("content_urls"), dict) else {}
    desktop = content_urls.get("desktop") if isinstance(content_urls.get("desktop"), dict) else {}
    attr_url = str(desktop.get("page") or "").strip()
    return {
        "title": title,
        "extract": extract[:600],
        "image_url": image_url,
        "attribution_url": attr_url,
    }


def parse_nasa_search(payload: dict[str, Any]) -> dict[str, Any]:
    """Extract image_url, extract, title, and attribution_url from NASA Image Library JSON."""
    if not isinstance(payload, dict):
        return {}
    collection = payload.get("collection") if isinstance(payload.get("collection"), dict) else {}
    items = collection.get("items") if isinstance(collection.get("items"), list) else []
    for item in items:
        if not isinstance(item, dict):
            continue
        links = item.get("links") if isinstance(item.get("links"), list) else []
        data_list = item.get("data") if isinstance(item.get("data"), list) else []
        meta = data_list[0] if data_list and isinstance(data_list[0], dict) else {}
        image_url = ""
        for lnk in links:
            if isinstance(lnk, dict) and lnk.get("href") and str(lnk.get("render") or "image") == "image":
                image_url = str(lnk["href"]).strip()
                break
        if not image_url:
            continue
        nasa_id = str(meta.get("nasa_id") or "").strip()
        title = str(meta.get("title") or "").strip()
        desc = re.sub(r"\s+", " ", str(meta.get("description") or "")).strip()
        attr_url = f"https://images.nasa.gov/details/{quote(nasa_id)}" if nasa_id else "https://images.nasa.gov/"
        return {
            "title": title,
            "extract": desc[:600],
            "image_url": image_url,
            "attribution_url": attr_url,
        }
    return {}


def fetch_topic_image(
    topic: str,
    *,
    http_get: Callable[[str, dict[str, str], float], Any] | None = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """Fetch a free zero-key image + extract from Wikipedia or NASA Image Library.

    Fails soft to image_data_url=None if offline or timed out.
    """
    clean = clean_topic_query(topic)
    headers = {"User-Agent": WIKI_USER_AGENT, "Accept": "application/json"}

    def _get(url: str, hdrs: dict[str, str]) -> Any:
        if http_get is not None:
            return http_get(url, hdrs, timeout)
        return httpx.get(url, headers=hdrs, timeout=timeout, follow_redirects=True)

    meta: dict[str, Any] = {}
    wiki_title = quote(clean.replace(" ", "_"), safe="_-()")
    wiki_url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{wiki_title}"
    try:
        res = _get(wiki_url, headers)
        if getattr(res, "status_code", 0) == 200:
            meta = parse_wikipedia_summary(res.json())
    except Exception:
        meta = {}

    if (not meta.get("image_url")) and (_is_space_topic(clean) or not meta.get("extract")):
        nasa_url = f"https://images-api.nasa.gov/search?q={quote(clean)}&media_type=image"
        try:
            res = _get(nasa_url, headers)
            if getattr(res, "status_code", 0) == 200:
                nasa_meta = parse_nasa_search(res.json())
                if nasa_meta.get("image_url"):
                    meta = {
                        "title": meta.get("title") or nasa_meta.get("title") or clean,
                        "extract": meta.get("extract") or nasa_meta.get("extract") or "",
                        "image_url": nasa_meta["image_url"],
                        "attribution_url": nasa_meta.get("attribution_url") or meta.get("attribution_url") or "",
                    }
        except Exception:
            pass

    image_data_url: str | None = None
    img_url = str(meta.get("image_url") or "").strip()
    if img_url.startswith(("http://", "https://")):
        try:
            img_res = _get(img_url, {"User-Agent": WIKI_USER_AGENT})
            if getattr(img_res, "status_code", 0) == 200:
                ct = ""
                if hasattr(img_res, "headers") and img_res.headers:
                    ct = str(img_res.headers.get("content-type") or "")
                image_data_url = _encode_image_bytes(getattr(img_res, "content", b""), ct)
        except Exception:
            image_data_url = None

    return {
        "title": str(meta.get("title") or clean.title()),
        "extract": str(meta.get("extract") or ""),
        "image_data_url": image_data_url,
        "image_attribution_url": str(meta.get("attribution_url") or ""),
    }


def _clamp_num(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        n = float(val)
    except Exception:
        return default
    return max(lo, min(hi, n))


def validate_explainer_storyboard(raw: Any, *, fallback_title: str = "Concept") -> dict[str, Any] | None:
    """Validate and normalize a storyboard spec; return None if unusable."""
    if not isinstance(raw, dict):
        return None

    title = str(raw.get("title") or fallback_title).strip()[:80]
    subtitle = str(raw.get("subtitle") or "Interactive visual walkthrough").strip()[:140]
    preset = str(raw.get("diagram_preset") or "layers").strip().lower()
    if preset not in VALID_PRESETS:
        preset = "layers"

    slider_raw = raw.get("slider")
    slider: dict[str, Any] | None = None
    if isinstance(slider_raw, dict) and slider_raw.get("label"):
        s_min = _clamp_num(slider_raw.get("min"), 0, 1000, 1)
        s_max = _clamp_num(slider_raw.get("max"), s_min + 1, 10000, max(s_min + 10, 50))
        s_val = _clamp_num(slider_raw.get("value"), s_min, s_max, (s_min + s_max) / 2)
        effect = str(slider_raw.get("effect") or "scale").strip().lower()
        if effect not in VALID_SLIDER_EFFECTS:
            effect = "scale"
        slider = {
            "label": str(slider_raw.get("label"))[:48],
            "min": s_min,
            "max": s_max,
            "value": s_val,
            "unit": str(slider_raw.get("unit") or "")[:12],
            "effect": effect,
        }

    hotspots_raw = raw.get("hotspots")
    hotspots: list[dict[str, Any]] = []
    if isinstance(hotspots_raw, list):
        for idx, h in enumerate(hotspots_raw[:5], start=1):
            if not isinstance(h, dict):
                continue
            label = str(h.get("label") or "").strip()[:48]
            fact = str(h.get("fact") or "").strip()[:180]
            if not label:
                continue
            try:
                hid = int(h.get("id") or idx)
            except Exception:
                hid = idx
            hotspots.append({
                "id": hid,
                "label": label,
                "x": round(_clamp_num(h.get("x"), 8, 92, 50), 1),
                "y": round(_clamp_num(h.get("y"), 10, 90, 50), 1),
                "fact": fact or label,
            })

    if not hotspots:
        return None

    valid_ids = {h["id"] for h in hotspots}
    turns_raw = raw.get("turns")
    turns: list[dict[str, Any]] = []
    if isinstance(turns_raw, list):
        for idx, t in enumerate(turns_raw[:6]):
            if not isinstance(t, dict):
                continue
            text = re.sub(r"\s+", " ", str(t.get("text") or "")).strip()
            if not text:
                continue
            speaker = str(t.get("speaker") or ("Juno" if idx % 2 == 0 else "Mira")).strip().capitalize()
            if speaker not in ("Juno", "Mira"):
                speaker = "Juno" if idx % 2 == 0 else "Mira"
            hid = t.get("hotspot_id")
            try:
                hid_int = int(hid) if hid is not None else hotspots[idx % len(hotspots)]["id"]
            except Exception:
                hid_int = hotspots[idx % len(hotspots)]["id"]
            if hid_int not in valid_ids:
                hid_int = hotspots[0]["id"]
            turns.append({
                "speaker": speaker,
                "text": text[:220],
                "hotspot_id": hid_int,
            })

    if not turns:
        return None

    return {
        "title": title,
        "subtitle": subtitle,
        "diagram_preset": preset,
        "slider": slider,
        "hotspots": hotspots,
        "turns": turns,
    }


def build_deterministic_storyboard(
    topic: str,
    extract: str = "",
    context: str = "",
    follow_up: str = "",
    *,
    has_image: bool = False,
) -> dict[str, Any]:
    """Build a rich offline-capable interactive storyboard for any topic."""
    clean = clean_topic_query(topic)
    low = clean.lower()

    if any(k in low for k in ("black hole", "event horizon", "singularity", "quasar")):
        hotspots = [
            {
                "id": 1,
                "label": "Accretion Disk",
                "x": 26,
                "y": 54,
                "fact": "Superheated gas spiraling inward at near light speed, glowing across X-rays.",
            },
            {
                "id": 2,
                "label": "Event Horizon",
                "x": 50,
                "y": 50,
                "fact": "The point of no return where escape velocity exceeds the speed of light.",
            },
            {
                "id": 3,
                "label": "Relativistic Jet",
                "x": 50,
                "y": 17,
                "fact": "Twin beams of magnetized plasma launched from the poles.",
            },
        ]
        if follow_up:
            turns = [
                {
                    "speaker": "Juno",
                    "text": f"Great question about {follow_up.strip('? ')}. As mass rises, the event horizon radius grows linearly.",
                    "hotspot_id": 2,
                },
                {
                    "speaker": "Mira",
                    "text": "Drag the mass slider above and watch the dark boundary expand while the accretion disk heats up.",
                    "hotspot_id": 1,
                },
            ]
        else:
            turns = [
                {
                    "speaker": "Juno",
                    "text": "See that glowing swirling ring? That's the accretion disk—gas heating up as it spirals inward.",
                    "hotspot_id": 1,
                },
                {
                    "speaker": "Mira",
                    "text": "And that dark sphere in the center is the event horizon. Cross it, and not even light returns.",
                    "hotspot_id": 2,
                },
                {
                    "speaker": "Juno",
                    "text": "Twisted magnetic fields also launch twin relativistic jets straight out of the poles.",
                    "hotspot_id": 3,
                },
                {
                    "speaker": "Mira",
                    "text": "Try dragging the solar mass slider—doubling the mass doubles the event horizon radius.",
                    "hotspot_id": 2,
                },
            ]
        return {
            "title": "Black Hole",
            "subtitle": "Where gravity bends spacetime past the point of no return",
            "diagram_preset": "black_hole",
            "slider": {
                "label": "Mass (Solar Masses)",
                "min": 1,
                "max": 50,
                "value": 10,
                "unit": "M☉",
                "effect": "radius",
            },
            "hotspots": hotspots,
            "turns": turns,
        }

    if any(k in low for k in ("binary tree", "tree", "bst", "heap", "trie", "graph")):
        hotspots = [
            {
                "id": 1,
                "label": "Root Node",
                "x": 50,
                "y": 20,
                "fact": "Topmost entry node where every search or traversal begins.",
            },
            {
                "id": 2,
                "label": "Internal Branch",
                "x": 30,
                "y": 50,
                "fact": "Parent node routing left or right based on key comparisons.",
            },
            {
                "id": 3,
                "label": "Leaf Nodes",
                "x": 72,
                "y": 80,
                "fact": "Terminal nodes with no children, holding the deepest values.",
            },
        ]
        turns = [
            {
                "speaker": "Juno",
                "text": "Every binary tree starts at the root node at the top, splitting into left and right subtrees.",
                "hotspot_id": 1,
            },
            {
                "speaker": "Mira",
                "text": "Each internal branch cuts the remaining search space roughly in half on every step.",
                "hotspot_id": 2,
            },
            {
                "speaker": "Juno",
                "text": "At the bottom sit the leaf nodes, which end the recursion with no further children.",
                "hotspot_id": 3,
            },
            {
                "speaker": "Mira",
                "text": "Use the depth slider to see how each added level doubles the maximum leaf capacity.",
                "hotspot_id": 3,
            },
        ]
        return {
            "title": clean.title(),
            "subtitle": "Hierarchical nodes branching into fast logarithmic lookups",
            "diagram_preset": "tree_graph",
            "slider": {
                "label": "Tree Depth",
                "min": 2,
                "max": 4,
                "value": 3,
                "unit": "levels",
                "effect": "depth",
            },
            "hotspots": hotspots,
            "turns": turns,
        }

    if any(k in low for k in ("photosynthesis", "cycle", "water cycle", "krebs", "workflow", "loop")):
        hotspots = [
            {
                "id": 1,
                "label": "Energy Input",
                "x": 50,
                "y": 18,
                "fact": "External energy drives the initial reaction or state transition.",
            },
            {
                "id": 2,
                "label": "Core Conversion",
                "x": 76,
                "y": 58,
                "fact": "Intermediate carriers transform raw inputs into usable output.",
            },
            {
                "id": 3,
                "label": "Output & Reset",
                "x": 24,
                "y": 58,
                "fact": "Products are released while base carriers recycle back to start.",
            },
        ]
        turns = [
            {
                "speaker": "Juno",
                "text": f"In {clean}, the process kicks off with an energy input at the top of the cycle.",
                "hotspot_id": 1,
            },
            {
                "speaker": "Mira",
                "text": "Next, core conversion transforms those inputs into stored chemical or system energy.",
                "hotspot_id": 2,
            },
            {
                "speaker": "Juno",
                "text": "Finally, outputs are released and carriers loop right back to begin again.",
                "hotspot_id": 3,
            },
            {
                "speaker": "Mira",
                "text": "Adjust the cycle speed slider to trace how each stage feeds the next.",
                "hotspot_id": 2,
            },
        ]
        return {
            "title": clean.title(),
            "subtitle": "Continuous closed-loop transformation across three key stages",
            "diagram_preset": "cycle_flow",
            "slider": {
                "label": "Cycle Speed",
                "min": 1,
                "max": 5,
                "value": 2,
                "unit": "x",
                "effect": "speed",
            },
            "hotspots": hotspots,
            "turns": turns,
        }

    lead_fact = extract[:140].strip() if extract else f"Core structure and key mechanism of {clean}."
    context_fact = context[:140].strip() if context else f"How {clean} behaves in practice and why it matters."
    hotspots = [
        {"id": 1, "label": "Core Concept", "x": 50, "y": 26, "fact": lead_fact},
        {"id": 2, "label": "Key Mechanism", "x": 30, "y": 56, "fact": context_fact},
        {"id": 3, "label": "Real-World Impact", "x": 70, "y": 72, "fact": f"Practical takeaway for {clean}."},
    ]
    if follow_up:
        turns = [
            {
                "speaker": "Juno",
                "text": f"Looking at {follow_up.strip('? ')}: {lead_fact[:110]}",
                "hotspot_id": 1,
            },
            {
                "speaker": "Mira",
                "text": f"In short, the key mechanism ties directly back to how {clean} operates in context.",
                "hotspot_id": 2,
            },
        ]
    else:
        turns = [
            {
                "speaker": "Juno",
                "text": f"Let's break down {clean}. Start at the core concept highlighted at the top.",
                "hotspot_id": 1,
            },
            {
                "speaker": "Mira",
                "text": f"From there, look at the main mechanism—{lead_fact[:90]}",
                "hotspot_id": 2,
            },
            {
                "speaker": "Juno",
                "text": "And at the bottom, you can see how all the pieces connect in practice.",
                "hotspot_id": 3,
            },
            {
                "speaker": "Mira",
                "text": "Click any numbered pin or ask a follow-up below if you want to zoom in.",
                "hotspot_id": 1,
            },
        ]
    return {
        "title": clean.title(),
        "subtitle": lead_fact[:110] if lead_fact else f"Interactive walkthrough of {clean}",
        "diagram_preset": "annotated_photo" if has_image else "layers",
        "slider": {
            "label": "Detail Zoom",
            "min": 1,
            "max": 3,
            "value": 2,
            "unit": "x",
            "effect": "scale",
        },
        "hotspots": hotspots,
        "turns": turns,
    }


def _extract_json_dict(text: str) -> dict[str, Any] | None:
    s = str(text or "").strip()
    if not s:
        return None
    s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.I)
    s = re.sub(r"\s*```$", "", s)
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else None
    except Exception:
        m = re.search(r"\{[\s\S]*\}", s)
        if m:
            try:
                obj = json.loads(m.group(0))
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None
    return None


def build_explainer_storyboard(
    topic: str,
    extract: str = "",
    context: str = "",
    follow_up: str = "",
    *,
    has_image: bool = False,
    chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    model: str = DEFAULT_OLLAMA_MODEL,
    base_url: str = DEFAULT_OLLAMA_BASE_URL,
    timeout: float = 20.0,
) -> tuple[dict[str, Any], str]:
    """Generate a validated storyboard via local Ollama gemma3:4b with deterministic fallback."""
    clean = clean_topic_query(topic)
    prompt = (
        f"Create an interactive visual explainer storyboard for topic: \"{clean}\".\n"
        f"Reference extract: \"{extract[:400]}\"\n"
        f"Page context: \"{context[:300]}\"\n"
        + (f"User follow-up question: \"{follow_up[:200]}\"\n" if follow_up else "")
        + "Return ONLY valid JSON with:\n"
        '{"title": string, "subtitle": string, '
        '"diagram_preset": "black_hole"|"tree_graph"|"cycle_flow"|"layers"|"annotated_photo", '
        '"slider": {"label": string, "min": number, "max": number, "value": number, "unit": string, "effect": "radius"|"depth"|"speed"|"scale"} | null, '
        '"hotspots": [{"id": 1, "label": string, "x": 15..85, "y": 15..85, "fact": string}] (3 items), '
        '"turns": [{"speaker": "Juno"|"Mira", "text": "<=24 words", "hotspot_id": 1..3}] (4 alternating turns)}.'
    )
    req_payload = {
        "model": model,
        "stream": False,
        "keep_alive": "10m",
        "format": "json",
        "messages": [{"role": "user", "content": prompt}],
        "options": {"num_predict": 420, "temperature": 0.2},
    }
    try:
        if chat_fn is not None:
            data = chat_fn(req_payload)
        else:
            r = httpx.post(f"{base_url.rstrip('/')}/api/chat", json=req_payload, timeout=timeout)
            r.raise_for_status()
            data = r.json()

        raw_content = ""
        if isinstance(data, dict):
            if isinstance(data.get("message"), dict):
                raw_content = str(data["message"].get("content") or "")
            elif "hotspots" in data and "turns" in data:
                validated = validate_explainer_storyboard(data, fallback_title=clean.title())
                if validated is not None:
                    return validated, "ollama"
        parsed = _extract_json_dict(raw_content)
        validated = validate_explainer_storyboard(parsed, fallback_title=clean.title())
        if validated is not None:
            return validated, "ollama"
    except Exception:
        pass

    return (
        build_deterministic_storyboard(
            clean,
            extract=extract,
            context=context,
            follow_up=follow_up,
            has_image=has_image,
        ),
        "deterministic_fallback",
    )


class VisualExplainerEngine:
    """Orchestrates image fetch, storyboard generation, and two-voice Underdog Woof TTS."""

    def __init__(
        self,
        *,
        model: str = DEFAULT_OLLAMA_MODEL,
        base_url: str = DEFAULT_OLLAMA_BASE_URL,
        tts_provider: Any | None = None,
        chat_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        http_get: Callable[[str, dict[str, str], float], Any] | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.tts = tts_provider if tts_provider is not None else WoofLocalTTSProvider(voice="Juno")
        self._chat_fn = chat_fn
        self._http_get = http_get

    def explain(
        self,
        *,
        topic: str,
        context: str = "",
        follow_up: str = "",
        synthesize_audio: bool = True,
        eager_tts: bool = False,
    ) -> dict[str, Any]:
        clean = clean_topic_query(topic)
        img_info = fetch_topic_image(clean, http_get=self._http_get)
        has_image = bool(img_info.get("image_data_url"))

        storyboard, source = build_explainer_storyboard(
            clean,
            extract=img_info.get("extract") or "",
            context=context,
            follow_up=follow_up,
            has_image=has_image,
            chat_fn=self._chat_fn,
            model=self.model,
            base_url=self.base_url,
        )

        turns_with_audio: list[dict[str, Any]] = []
        tts_available = False
        used_providers: set[str] = set()
        for turn in storyboard["turns"]:
            audio_b64: str | None = None
            mime_type = "audio/wav"
            if synthesize_audio and self.tts is not None:
                try:
                    spoken = format_for_speech(turn["text"]) or turn["text"]
                    if not eager_tts and hasattr(self.tts, "get_cached_meta"):
                        meta = self.tts.get_cached_meta(spoken, voice=turn["speaker"])
                        if meta:
                            audio_b64 = meta.get("audio_b64")
                            mime_type = meta.get("mime_type", "audio/wav")
                            used_providers.add(str(meta.get("model") or meta.get("provider") or "woof_local"))
                            tts_available = True
                    elif not eager_tts and hasattr(self.tts, "get_cached"):
                        wav_bytes = self.tts.get_cached(spoken, voice=turn["speaker"])
                        if wav_bytes:
                            audio_b64 = base64.b64encode(wav_bytes).decode("ascii")
                            used_providers.add("woof_local")
                            tts_available = True
                    elif hasattr(self.tts, "synthesize_with_meta"):
                        meta = self.tts.synthesize_with_meta(spoken, voice=turn["speaker"])
                        audio_b64 = meta.get("audio_b64")
                        mime_type = meta.get("mime_type", "audio/wav")
                        used_providers.add(str(meta.get("model") or meta.get("provider") or "woof_local"))
                        tts_available = bool(audio_b64)
                    else:
                        wav_bytes = self.tts.synthesize(spoken, voice=turn["speaker"])
                        if wav_bytes:
                            audio_b64 = base64.b64encode(wav_bytes).decode("ascii")
                            used_providers.add("woof_local")
                            tts_available = True
                except Exception:
                    audio_b64 = None
            turns_with_audio.append({**turn, "audio_b64": audio_b64, "mime_type": mime_type})

        tts_label = (
            "elevenlabs/eleven_flash_v2_5"
            if any("elevenlabs" in p for p in used_providers)
            else ("woof_local/Juno+Mira" if tts_available else "browser/SpeechSynthesis")
        )
        return {
            "ok": True,
            "topic": clean,
            "follow_up": follow_up,
            "title": storyboard["title"],
            "subtitle": storyboard["subtitle"],
            "diagram_preset": storyboard["diagram_preset"],
            "slider": storyboard["slider"],
            "hotspots": storyboard["hotspots"],
            "turns": turns_with_audio,
            "image_data_url": img_info.get("image_data_url"),
            "image_attribution_url": img_info.get("image_attribution_url") or "",
            "extract": img_info.get("extract") or "",
            "has_photo": has_image,
            "source": source,
            "tts_available": tts_available,
            "providers": [
                f"ollama/{self.model}" if source == "ollama" else "deterministic/local",
                tts_label,
            ],
            "local": not any("elevenlabs" in p for p in used_providers),
        }

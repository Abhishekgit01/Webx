"""Recursive Prerequisite Learning engine for Comfort Lens.

Provides:
- extract_prerequisites(title, text): 5-7 prerequisite concepts actually present in text
- explain_prerequisite(term, parent_topic, context_snippet): plain-English explanation,
  analogy, and deeper_prereqs with in-memory caching by (term.lower(), parent_topic.lower()).
"""

from __future__ import annotations

from collections import Counter
import json
import re
from typing import Any, Callable

import httpx

from webx.memory_store import LocalMemoryStore
from webx.providers.tts_woof import strip_think_blocks
from webx.voice_router import LANGUAGE_NAMES, OLLAMA_URL, resolve_default_ollama_model, resolve_lang_code

_STOPWORDS = frozenset({
    "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by",
    "from", "as", "is", "was", "are", "were", "be", "been", "being", "have", "has", "had",
    "do", "does", "did", "will", "would", "could", "should", "may", "might", "must", "can",
    "this", "that", "these", "those", "it", "its", "they", "them", "their", "we", "our",
    "you", "your", "he", "she", "his", "her", "which", "who", "whom", "what", "when", "where",
    "why", "how", "all", "each", "every", "both", "few", "more", "most", "other", "some",
    "such", "no", "nor", "not", "only", "own", "same", "so", "than", "too", "very", "just",
    "also", "about", "into", "over", "after", "before", "between", "through", "during", "under",
    "above", "below", "up", "down", "out", "off", "then", "once", "here", "there", "while",
    "because", "if", "unless", "until", "although", "though", "since", "however", "therefore",
    "article", "page", "section", "example", "examples", "using", "used", "use", "make",
    "makes", "made", "many", "much", "well", "even", "still", "way", "ways", "first", "new",
    "one", "two", "three", "four", "five", "often", "called", "known", "like", "including",
})

_EXPLAIN_CACHE: dict[tuple[str, str], dict[str, Any]] = {}


def clear_prereq_cache() -> None:
    _EXPLAIN_CACHE.clear()


def _extract_json_dict(raw: str) -> dict[str, Any]:
    cleaned = strip_think_blocks(raw)
    if not cleaned:
        return {}
    try:
        obj = json.loads(cleaned)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        pass
    m = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if m:
        try:
            obj = json.loads(m.group(0))
            return obj if isinstance(obj, dict) else {}
        except Exception:
            pass
    return {}


def _first_sentence_with(term: str, text: str) -> str:
    low_term = term.lower()
    for sent in re.split(r"(?<=[.!?])\s+", text):
        s = re.sub(r"\s+", " ", sent).strip()
        if len(s) >= 20 and low_term in s.lower():
            return s[:160]
    return f"Foundational concept '{term}' referenced in this article."


def _deterministic_extract_concepts(title: str, text: str, limit: int = 7) -> list[dict[str, Any]]:
    raw_text = str(text or "")
    if not raw_text.strip():
        return []

    candidates: list[str] = []
    # 1. Multi-word capitalized or hyphenated technical phrases
    for m in re.finditer(r"\b([A-Z][a-zA-Z0-9-]+(?:\s+[A-Z][a-zA-Z0-9-]+){1,2})\b", raw_text):
        phrase = m.group(1).strip()
        words = [w.lower() for w in phrase.split()]
        if not all(w in _STOPWORDS for w in words) and len(phrase) >= 5:
            candidates.append(phrase)

    # 2. Technical / domain single words (longer or frequent non-stopwords)
    word_counts: Counter[str] = Counter()
    original_case: dict[str, str] = {}
    for m in re.finditer(r"\b([A-Za-z][A-Za-z0-9-]{3,})\b", raw_text):
        w = m.group(1)
        lw = w.lower()
        if lw in _STOPWORDS or lw in {t.lower() for t in str(title or "").split()}:
            continue
        word_counts[lw] += 1
        original_case.setdefault(lw, w)

    ordered: list[str] = []
    seen_low: set[str] = set()

    # Prefer frequent multi-word phrases first, then frequent technical words
    phrase_counts = Counter(candidates)
    for phrase, _cnt in phrase_counts.most_common(limit * 2):
        lp = phrase.lower()
        if lp not in seen_low and lp in raw_text.lower():
            seen_low.add(lp)
            ordered.append(phrase)

    for lw, _cnt in word_counts.most_common(limit * 3):
        if len(ordered) >= limit:
            break
        if lw not in seen_low and not any(lw in existing for existing in seen_low):
            seen_low.add(lw)
            ordered.append(original_case[lw])

    concepts: list[dict[str, Any]] = []
    for idx, term in enumerate(ordered[:limit]):
        level = 1 if idx < 2 else (2 if idx < 5 else 3)
        concepts.append({
            "term": term,
            "level": level,
            "one_liner": _first_sentence_with(term, raw_text),
        })
    return concepts


def extract_prerequisites(
    title: str = "",
    text: str = "",
    *,
    generate_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Extract 5-7 prerequisite concepts present in the article, foundational -> advanced."""
    clean_title = str(title or "").strip()[:140]
    clean_text = re.sub(r"\s+", " ", str(text or "")).strip()[:4500]
    if not clean_text:
        return {"ok": True, "concepts": [], "model": "deterministic", "cached": False}

    model_name = resolve_default_ollama_model(OLLAMA_URL)
    prompt = (
        "Identify 5 to 7 prerequisite concepts that a reader should understand first to follow this article. "
        "Every 'term' MUST appear verbatim (case-insensitive) in the Article text below. "
        "Skip generic words. Order from foundational (level 1) to advanced (level 3).\n"
        f"Title: {clean_title}\nArticle: {clean_text[:3200]}\n"
        'Return ONLY valid JSON: {"concepts": [{"term": "...", "level": 1, "one_liner": "..."}]}'
    )
    req_payload = {
        "model": model_name,
        "prompt": prompt,
        "format": "json",
        "stream": False,
        "think": False,
        "keep_alive": "15m",
        "options": {"num_ctx": 4096, "num_predict": 260, "temperature": 0.2},
    }

    concepts: list[dict[str, Any]] = []
    used_model = "deterministic"
    low_text = clean_text.lower()

    try:
        if generate_fn is not None:
            data = generate_fn(req_payload)
        else:
            r = httpx.post(f"{OLLAMA_URL}/api/generate", json=req_payload, timeout=12.0)
            r.raise_for_status()
            data = r.json()
        parsed = _extract_json_dict(str((data or {}).get("response") or ""))
        raw_concepts = parsed.get("concepts") if isinstance(parsed.get("concepts"), list) else []
        seen: set[str] = set()
        for item in raw_concepts:
            if not isinstance(item, dict):
                continue
            term = strip_think_blocks(str(item.get("term") or "")).strip()
            if not term or len(term) < 2:
                continue
            lt = term.lower()
            if lt in _STOPWORDS or lt in seen or lt not in low_text:
                continue
            seen.add(lt)
            try:
                level = max(1, min(3, int(item.get("level") or 1)))
            except Exception:
                level = 1
            one_liner = strip_think_blocks(str(item.get("one_liner") or "")) or _first_sentence_with(term, clean_text)
            concepts.append({"term": term, "level": level, "one_liner": one_liner[:180]})
        if concepts:
            used_model = model_name
    except Exception:
        concepts = []

    if len(concepts) < 5:
        fallback = _deterministic_extract_concepts(clean_title, clean_text, limit=7)
        seen = {c["term"].lower() for c in concepts}
        for fc in fallback:
            if len(concepts) >= 7:
                break
            if fc["term"].lower() not in seen:
                seen.add(fc["term"].lower())
                concepts.append(fc)

    concepts.sort(key=lambda c: int(c.get("level") or 1))
    return {
        "ok": True,
        "concepts": concepts[:7],
        "model": used_model,
        "cached": False,
    }


def _deterministic_explain(term: str, parent_topic: str, context_snippet: str) -> dict[str, Any]:
    snippet = re.sub(r"\s+", " ", str(context_snippet or "")).strip()
    topic_note = f" in the context of {parent_topic}" if parent_topic else ""
    explanation = (
        f"{term} is a foundational building block{topic_note}. "
        + (f"In this passage, it relates directly to: {snippet[:140]}." if snippet else "Understanding it makes the surrounding technical ideas much easier to follow.")
    )
    analogy = f"Think of {term} like a named tool in a workshop that handles one specific job reliably."
    words = [
        w for w in re.findall(r"\b[A-Za-z][A-Za-z0-9-]{4,}\b", snippet)
        if w.lower() not in _STOPWORDS and w.lower() != term.lower()
    ]
    deeper = list(dict.fromkeys(words))[:3]
    if not deeper:
        deeper = ["Core Principle", "Mechanism", "Application"]
    return {
        "term": term,
        "explanation": explanation,
        "analogy": analogy,
        "deeper_prereqs": deeper,
    }


def explain_prerequisite(
    term: str,
    parent_topic: str = "",
    context_snippet: str = "",
    *,
    lang: str = "en",
    generate_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Explain a prerequisite term in plain English (or Kannada) with an analogy and deeper_prereqs (cached)."""
    clean_term = strip_think_blocks(str(term or "")).strip()[:100]
    clean_parent = strip_think_blocks(str(parent_topic or "")).strip()[:140]
    clean_snippet = re.sub(r"\s+", " ", str(context_snippet or "")).strip()[:600]
    eff_lang = resolve_lang_code("", lang)

    if not clean_term:
        return {"ok": False, "error": "Missing term."}

    cache_key = (clean_term.lower(), clean_parent.lower(), eff_lang)
    cached_entry = _EXPLAIN_CACHE.get(cache_key)
    if cached_entry is not None:
        return {**cached_entry, "cached": True}

    model_name = resolve_default_ollama_model(OLLAMA_URL)
    lang_label = LANGUAGE_NAMES.get(eff_lang, "English")
    lang_note = (
        f"Write 'explanation' and 'analogy' in clear, natural everyday spoken {lang_label} in its native script with NO markdown.\n"
        if eff_lang != "en" else ""
    )
    prompt = (
        f"Explain '{clean_term}' for someone reading about '{clean_parent or 'this topic'}'.\n"
        f"{lang_note}"
        f"Context: {clean_snippet}\n"
        "Return ONLY valid JSON with:\n"
        '- "term": string\n'
        '- "explanation": 2-3 crisp plain-English sentences\n'
        '- "analogy": 1 short everyday analogy\n'
        '- "deeper_prereqs": array of 2-3 shorter prerequisite term strings'
    )
    req_payload = {
        "model": model_name,
        "prompt": prompt,
        "format": "json",
        "stream": False,
        "think": False,
        "keep_alive": "15m",
        "options": {"num_ctx": 4096, "num_predict": 180, "temperature": 0.2},
    }

    result: dict[str, Any] | None = None
    used_model = "deterministic"

    try:
        if generate_fn is not None:
            data = generate_fn(req_payload)
        else:
            r = httpx.post(f"{OLLAMA_URL}/api/generate", json=req_payload, timeout=12.0)
            r.raise_for_status()
            data = r.json()
        parsed = _extract_json_dict(str((data or {}).get("response") or ""))
        explanation = strip_think_blocks(str(parsed.get("explanation") or ""))
        analogy = strip_think_blocks(str(parsed.get("analogy") or ""))
        raw_deeper = parsed.get("deeper_prereqs") if isinstance(parsed.get("deeper_prereqs"), list) else []
        deeper = [
            strip_think_blocks(str(d)).strip()
            for d in raw_deeper
            if strip_think_blocks(str(d)).strip()
        ][:3]
        if explanation:
            result = {
                "term": strip_think_blocks(str(parsed.get("term") or clean_term)) or clean_term,
                "explanation": explanation,
                "analogy": analogy or f"Think of {clean_term} as a foundational step before tackling {clean_parent or 'the main idea'}.",
                "deeper_prereqs": deeper,
            }
            used_model = model_name
    except Exception:
        result = None

    if result is None:
        result = _deterministic_explain(clean_term, clean_parent, clean_snippet)

    payload = {"ok": True, **result, "model": used_model, "cached": False}
    _EXPLAIN_CACHE[cache_key] = payload
    return payload


def _slug_id(term: str, idx: int) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", term.lower()).strip("_")[:24]
    return f"n_{idx}_{slug or 'concept'}"


def _deterministic_prereq_graph(title: str, text: str) -> tuple[str, list[dict[str, Any]], list[dict[str, str]]]:
    root_topic = strip_think_blocks(str(title or "")).strip()[:80] or "Target Topic"
    concepts = _deterministic_extract_concepts(root_topic, text, limit=6)
    if len(concepts) < 5:
        for extra in ("Foundations", "Core Mechanism", "Key Equation", "System Behavior", "Applications"):
            if len(concepts) >= 5:
                break
            if all(c["term"].lower() != extra.lower() for c in concepts):
                concepts.append({"term": extra, "level": 1, "one_liner": f"{extra} underlying {root_topic}."})

    nodes: list[dict[str, Any]] = []
    l0_ids: list[str] = []
    l1_ids: list[str] = []
    for idx, c in enumerate(concepts[:6]):
        lvl = 0 if idx < 3 else 1
        nid = _slug_id(c["term"], idx)
        nodes.append({
            "id": nid,
            "term": c["term"],
            "level": lvl,
            "one_liner": str(c.get("one_liner") or "")[:180],
        })
        if lvl == 0:
            l0_ids.append(nid)
        else:
            l1_ids.append(nid)

    root_id = _slug_id(root_topic, len(nodes))
    nodes.append({
        "id": root_id,
        "term": root_topic,
        "level": 2,
        "one_liner": _first_sentence_with(root_topic, text) if root_topic.lower() in text.lower() else f"Target topic: {root_topic}.",
    })

    edges: list[dict[str, str]] = []
    if l1_ids:
        for idx, fid in enumerate(l0_ids):
            edges.append({"from": fid, "to": l1_ids[idx % len(l1_ids)]})
        for tid in l1_ids:
            edges.append({"from": tid, "to": root_id})
    else:
        for fid in l0_ids:
            edges.append({"from": fid, "to": root_id})
    return root_topic, nodes, edges


def extract_prereq_graph(
    title: str = "",
    url: str = "",
    text: str = "",
    *,
    memory_store: LocalMemoryStore | None = None,
    generate_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build a 6-9 node layered prerequisite DAG (level 0 -> 1 -> 2) with SQLite FTS5 & known_concepts recall."""
    clean_title = strip_think_blocks(str(title or "")).strip()[:140] or "Topic"
    clean_text = re.sub(r"\s+", " ", str(text or "")).strip()[:4500]
    store = memory_store or LocalMemoryStore()

    model_name = resolve_default_ollama_model(OLLAMA_URL)
    prompt = (
        "Build a 6 to 9 node prerequisite dependency DAG for understanding this article.\n"
        "- level 0: foundational prerequisites (2-4 nodes)\n"
        "- level 1: intermediate concepts (2-4 nodes)\n"
        "- level 2: the target topic (1 node)\n"
        "Edges must only go from lower level to higher level.\n"
        f"Title: {clean_title}\nURL: {url}\nArticle: {clean_text[:3000]}\n"
        'Return ONLY valid JSON: {"root": "<topic>", '
        '"nodes": [{"id": "n1", "term": "...", "level": 0, "one_liner": "..."}], '
        '"edges": [{"from": "n1", "to": "n2"}]}'
    )
    req_payload = {
        "model": model_name,
        "prompt": prompt,
        "format": "json",
        "stream": False,
        "think": False,
        "keep_alive": "15m",
        "options": {"num_ctx": 4096, "num_predict": 340, "temperature": 0.2},
    }

    root_topic = clean_title
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, str]] = []
    used_model = "deterministic"

    if clean_text:
        try:
            if generate_fn is not None:
                data = generate_fn(req_payload)
            else:
                r = httpx.post(f"{OLLAMA_URL}/api/generate", json=req_payload, timeout=14.0)
                r.raise_for_status()
                data = r.json()
            parsed = _extract_json_dict(str((data or {}).get("response") or ""))
            raw_nodes = parsed.get("nodes") if isinstance(parsed.get("nodes"), list) else []
            raw_edges = parsed.get("edges") if isinstance(parsed.get("edges"), list) else []
            seen_ids: set[str] = set()
            seen_terms: set[str] = set()
            level_by_id: dict[str, int] = {}
            for idx, item in enumerate(raw_nodes):
                if not isinstance(item, dict) or len(nodes) >= 9:
                    continue
                term = strip_think_blocks(str(item.get("term") or "")).strip()[:80]
                if not term or term.lower() in seen_terms:
                    continue
                nid = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(item.get("id") or _slug_id(term, idx))).strip("_")
                if not nid or nid in seen_ids:
                    nid = _slug_id(term, idx)
                try:
                    lvl = max(0, min(2, int(item.get("level") if item.get("level") is not None else 1)))
                except Exception:
                    lvl = 1
                one_liner = strip_think_blocks(str(item.get("one_liner") or "")) or f"Concept: {term}"
                seen_ids.add(nid)
                seen_terms.add(term.lower())
                level_by_id[nid] = lvl
                nodes.append({"id": nid, "term": term, "level": lvl, "one_liner": one_liner[:180]})

            if len(nodes) >= 5:
                root_topic = strip_think_blocks(str(parsed.get("root") or clean_title))[:80] or clean_title
                for e in raw_edges:
                    if not isinstance(e, dict):
                        continue
                    f_id = str(e.get("from") or "").strip()
                    t_id = str(e.get("to") or "").strip()
                    if f_id in level_by_id and t_id in level_by_id and level_by_id[f_id] < level_by_id[t_id]:
                        edges.append({"from": f_id, "to": t_id})
                if not edges:
                    l0 = [n["id"] for n in nodes if n["level"] == 0]
                    l1 = [n["id"] for n in nodes if n["level"] == 1]
                    l2 = [n["id"] for n in nodes if n["level"] == 2]
                    target_id = (l2 or l1 or [nodes[-1]["id"]])[0]
                    for i, nid in enumerate(l0):
                        edges.append({"from": nid, "to": l1[i % len(l1)] if l1 else target_id})
                    for nid in l1:
                        if nid != target_id:
                            edges.append({"from": nid, "to": target_id})
                used_model = model_name
            else:
                nodes = []
        except Exception:
            nodes = []

    if not nodes:
        root_topic, nodes, edges = _deterministic_prereq_graph(clean_title, clean_text)

    # Cross-check every node against known_concepts + SQLite FTS5 history
    known_count = 0
    for node in nodes:
        mem = store.check_concept_status(node["term"])
        node["status"] = mem["status"]
        node["seen_in"] = mem["seen_in"]
        if node["status"] == "known":
            known_count += 1

    return {
        "ok": True,
        "root": root_topic,
        "nodes": nodes,
        "edges": edges,
        "known_count": known_count,
        "total_count": len(nodes),
        "model": used_model,
        "cached": False,
    }

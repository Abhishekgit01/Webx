"""Task Mode content block extraction, question signal scoring, and cross-tab citation ranking."""

from __future__ import annotations

import re
from typing import Any

from selectolax.lexbor import LexborHTMLParser
import trafilatura

NOISE_SELECTORS = (
    "nav",
    "footer",
    "header",
    "aside",
    "script",
    "style",
    "noscript",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']",
    "#cookie-banner",
    "#onetrust-banner-sdk",
    "#CybotCookiebotDialog",
    "[data-webx-consent]",
)

HEADING_TAGS = frozenset({"h1", "h2", "h3", "h4"})
CONTENT_BLOCK_TAGS = frozenset({"p", "li", "dd", "blockquote", "td"})
MAIN_CONTAINER_TAGS = frozenset({"main", "article"})

_STOPWORDS = frozenset(
    {
        "a",
        "about",
        "all",
        "am",
        "an",
        "and",
        "any",
        "are",
        "as",
        "at",
        "be",
        "been",
        "being",
        "but",
        "by",
        "can",
        "could",
        "did",
        "do",
        "does",
        "for",
        "from",
        "had",
        "has",
        "have",
        "here",
        "how",
        "i",
        "if",
        "in",
        "into",
        "is",
        "it",
        "its",
        "may",
        "me",
        "might",
        "my",
        "no",
        "not",
        "of",
        "on",
        "or",
        "our",
        "should",
        "some",
        "that",
        "the",
        "their",
        "there",
        "these",
        "they",
        "this",
        "those",
        "to",
        "us",
        "was",
        "we",
        "were",
        "what",
        "when",
        "where",
        "which",
        "who",
        "whom",
        "why",
        "will",
        "with",
        "would",
        "you",
        "your",
    }
)

_CURRENCY_OR_NUMBER_RE = re.compile(r"(?:\d|[$£€₹¥])")
_KEY_REQUIREMENT_WORD_RE = re.compile(
    r"\b(?:id|passport|receipt|proof|certificate|transcript|form|photo|visa|ticket|"
    r"license|licence|required|needed|must|free|waived|none|eligible|ineligible|"
    r"non[-\s]?refundable|refundable|allowed|prohibited|deadline|within|fee|cost|refund|cancel)\b",
    re.I,
)

# Question signal classification patterns
_SIGNAL_PATTERNS: dict[str, tuple[re.Pattern[str], ...]] = {
    "deadline": (
        re.compile(
            r"\b(?:when|deadlines?|within|how\s+long|dates?|before|by|days?|hours?|window)\b",
            re.I,
        ),
    ),
    "fee": (
        re.compile(
            r"\b(?:how\s+much|fees?|costs?|prices?|charges?|penalt(?:y|ies)|fines?|"
            r"refund\s+amount|cancellation\s+fee)\b|\$",
            re.I,
        ),
    ),
    "documents": (
        re.compile(
            r"\b(?:documents?|required|requirements?|bring|need(?:ed)?|checklist|id|proof)\b",
            re.I,
        ),
    ),
    "exception": (
        re.compile(
            r"\b(?:can\s+i|refund(?:s|ed|able)?|eligib(?:le|ility)|exceptions?|"
            r"allowed|cancel(?:lation|ed|led)?|waive[d]?|non[-\s]?refundable)\b",
            re.I,
        ),
    ),
}

# Block evidence patterns per question signal
_DEADLINE_BLOCK_RE = re.compile(
    r"\b\d+\s*(?:business\s+|calendar\s+|working\s+)?(?:days?|hours?|weeks?|months?)\b"
    r"|\bwithin\s+\d+\b"
    r"|\bdeadlines?\b"
    r"|\bbefore\s+"
    r"|\b\d{4}-\d{2}-\d{2}\b"
    r"|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b"
    r"|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    r"\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b",
    re.I,
)
_FEE_CURRENCY_OR_PCT_RE = re.compile(
    r"(?:US\$|\$|£|€|₹)\s*\d+(?:[.,]\d+)?|\d+(?:\.\d+)?%",
    re.I,
)
_FEE_WORD_RE = re.compile(r"\b(?:fees?|free|no\s+charge|penalt(?:y|ies)|charges?|waived)\b", re.I)
_DOC_WORD_RE = re.compile(
    r"\b(?:id|passport|receipt|proof|certificate|transcript|form|forms|photo|"
    r"identification|document|documents|visa|license|licence|confirmation|invoice)\b",
    re.I,
)
_ENUM_ITEM_RE = re.compile(r"(?:^|\s)(?:\d+[.)]|\([a-z0-9]\))\s+\w+", re.I)
_EXCEPTION_BLOCK_RE = re.compile(
    r"\b(?:unless|except|however|non[-\s]?refundable|full\s+refund|partial\s+refund|"
    r"eligible|ineligible|only\s+if)\b",
    re.I,
)

_BOILERPLATE_COPYRIGHT_RE = re.compile(r"©|\bcopyright\b|\ball\s+rights\s+reserved\b", re.I)
_BOILERPLATE_COOKIE_RE = re.compile(
    r"\bcookie\s+(?:policy|settings|preferences|notice|banner)\b|"
    r"\b(?:accept|reject|manage)\s+(?:all\s+)?cookies\b|"
    r"\bwe\s+use\s+cookies\b",
    re.I,
)
_BOILERPLATE_NAV_RE = re.compile(
    r"\b(?:skip\s+to\s+(?:main\s+)?content|back\s+to\s+top|sign\s+in|log\s+in|"
    r"subscribe\s+to\s+our\s+newsletter|follow\s+us\s+on|privacy\s+policy|"
    r"terms\s+of\s+(?:use|service)|sitemap)\b",
    re.I,
)

_CSS_ID_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*$")


def _clean_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _tokenize_content(text: str) -> set[str]:
    return {
        tok
        for tok in re.findall(r"[a-z0-9]+", (text or "").lower())
        if tok not in _STOPWORDS and (len(tok) >= 2 or tok.isdigit())
    }


def _tokens_stem_match(q_tok: str, b_tok: str) -> bool:
    if q_tok == b_tok:
        return True
    # Simple plural normalization
    q_base = q_tok[:-1] if len(q_tok) > 3 and q_tok.endswith("s") else q_tok
    b_base = b_tok[:-1] if len(b_tok) > 3 and b_tok.endswith("s") else b_tok
    if q_base == b_base:
        return True
    shorter, longer = (q_tok, b_tok) if len(q_tok) <= len(b_tok) else (b_tok, q_tok)
    if len(shorter) >= 4 and longer.startswith(shorter):
        return True
    if len(shorter) >= 5 and q_tok[:5] == b_tok[:5]:
        return True
    return False


def _token_overlap_counts(q_tokens: set[str], target_tokens: set[str]) -> tuple[int, int]:
    exact = 0
    stemmed = 0
    for qt in q_tokens:
        if qt in target_tokens:
            exact += 1
        elif any(_tokens_stem_match(qt, bt) for bt in target_tokens):
            stemmed += 1
    return exact, stemmed


def _is_content_block_node(node: Any) -> bool:
    tag = getattr(node, "tag", None)
    if tag in CONTENT_BLOCK_TAGS:
        return True
    if tag == "div":
        classes = (node.attributes.get("class") or "").split()
        return "policy-text" in classes
    return False


def _has_ancestor(node: Any, tags: frozenset[str], *, check_role_main: bool = False) -> bool:
    cur = node.parent
    while cur is not None:
        if cur.tag in tags:
            return True
        if check_role_main and (cur.attributes.get("role") or "").lower() == "main":
            return True
        cur = cur.parent
    return False


def _contains_content_block(node: Any) -> bool:
    child = node.child
    while child is not None:
        if child.is_element_node:
            if _is_content_block_node(child) or _contains_content_block(child):
                return True
        child = child.next
    return False


def _direct_text_excluding_nested_blocks(node: Any) -> str:
    parts: list[str] = []
    child = node.child
    while child is not None:
        if child.is_element_node:
            if not _is_content_block_node(child) and not _contains_content_block(child):
                txt = _clean_ws(child.text(separator=" ", strip=True))
                if txt:
                    parts.append(txt)
        elif child.is_text_node:
            txt = _clean_ws(child.text(strip=True))
            if txt:
                parts.append(txt)
        child = child.next
    return _clean_ws(" ".join(parts))


def _nth_of_type_index(node: Any) -> int:
    idx = 1
    prev = node.prev
    while prev is not None:
        if prev.is_element_node and prev.tag == node.tag:
            idx += 1
        prev = prev.prev
    return idx


def _build_selector(node: Any) -> str:
    node_id = (node.attributes.get("id") or "").strip()
    if node_id and _CSS_ID_RE.match(node_id):
        return f"#{node_id}"

    parts: list[str] = []
    cur = node
    while cur is not None and cur.tag not in ("html", "-document"):
        cur_id = (cur.attributes.get("id") or "").strip()
        if cur_id and _CSS_ID_RE.match(cur_id):
            parts.append(f"#{cur_id}")
            break
        if cur.tag == "body":
            parts.append("body")
            break
        idx = _nth_of_type_index(cur)
        tag_part = cur.tag
        if cur.tag == "div" and "policy-text" in (cur.attributes.get("class") or "").split():
            tag_part = "div.policy-text"
        parts.append(f"{tag_part}:nth-of-type({idx})")
        cur = cur.parent

    return " > ".join(reversed(parts)) if parts else (node.tag or "")


def _is_trafilatura_match(
    block_text: str,
    trafilatura_norm: str,
    trafilatura_tokens: set[str],
) -> bool:
    if not trafilatura_norm:
        return False
    norm_block = block_text.lower()
    if norm_block in trafilatura_norm:
        return True
    block_tokens = _tokenize_content(block_text)
    if not block_tokens or not trafilatura_tokens:
        return False
    overlap = len(block_tokens & trafilatura_tokens)
    return overlap >= 2 and (overlap / len(block_tokens)) >= 0.5


def extract_content_blocks(html: str, url: str = "") -> dict[str, Any]:
    """Parse HTML into cleaned, heading-annotated content blocks with trafilatura boost metadata."""
    if not html or not html.strip():
        return {"title": "", "url": url, "blocks": []}

    trafilatura_raw: str | None = None
    try:
        trafilatura_raw = trafilatura.extract(
            html,
            include_comments=False,
            include_tables=True,
        )
    except Exception:
        trafilatura_raw = None

    trafilatura_norm = _clean_ws(trafilatura_raw or "").lower()
    trafilatura_tokens = _tokenize_content(trafilatura_raw or "")

    tree = LexborHTMLParser(html)
    title_node = tree.css_first("title")
    title = _clean_ws(title_node.text(separator=" ", strip=True)) if title_node else ""

    for sel in NOISE_SELECTORS:
        for noise_node in tree.css(sel):
            noise_node.decompose()

    if not title:
        first_h1 = tree.css_first("h1")
        if first_h1:
            title = _clean_ws(first_h1.text(separator=" ", strip=True))

    root = tree.body or tree.root
    blocks: list[dict[str, Any]] = []
    current_heading = ""

    if root is not None:
        for node in root.traverse():
            if not node.is_element_node:
                continue
            tag = node.tag
            if tag in HEADING_TAGS:
                heading_text = _clean_ws(node.text(separator=" ", strip=True))
                if heading_text:
                    current_heading = heading_text
                continue

            if not _is_content_block_node(node):
                continue

            if _contains_content_block(node):
                text = _direct_text_excluding_nested_blocks(node)
            else:
                text = _clean_ws(node.text(separator=" ", strip=True))

            if not text:
                continue

            if len(text) < 18 and not (
                _CURRENCY_OR_NUMBER_RE.search(text) or _KEY_REQUIREMENT_WORD_RE.search(text)
            ):
                continue

            in_main = _has_ancestor(node, MAIN_CONTAINER_TAGS, check_role_main=True)
            in_list = tag == "li" or _has_ancestor(node, frozenset({"li"}))
            trafilatura_match = _is_trafilatura_match(text, trafilatura_norm, trafilatura_tokens)

            blocks.append(
                {
                    "text": text,
                    "heading": current_heading,
                    "tag": tag,
                    "selector": _build_selector(node),
                    "block_idx": len(blocks),
                    "in_main": in_main,
                    "in_list": in_list,
                    "trafilatura_match": trafilatura_match,
                }
            )

    return {"title": title, "url": url, "blocks": blocks}


def classify_question_signals(question: str) -> set[str]:
    """Detect task-mode question intent signals (deadline, fee, documents, exception)."""
    q = question or ""
    signals: set[str] = set()
    for name, patterns in _SIGNAL_PATTERNS.items():
        if any(p.search(q) for p in patterns):
            signals.add(name)
    return signals


def score_block(
    question: str,
    block: dict[str, Any],
    signals: set[str] | None = None,
) -> tuple[float, list[str], str]:
    """Score a content block deterministically against a question and detected signals."""
    if signals is None:
        signals = classify_question_signals(question)

    text = str(block.get("text") or "")
    heading = str(block.get("heading") or "")
    if not text.strip():
        return 0.0, [], "low"

    q_tokens = _tokenize_content(question)
    b_tokens = _tokenize_content(text)
    h_tokens = _tokenize_content(heading)

    score = 0.0
    if q_tokens:
        exact_hits, stem_hits = _token_overlap_counts(q_tokens, b_tokens)
        if exact_hits or stem_hits:
            coverage = (exact_hits + 0.7 * stem_hits) / len(q_tokens)
            score += min(6.0, exact_hits * 1.5 + stem_hits * 1.0) + coverage

        h_exact, h_stem = _token_overlap_counts(q_tokens, h_tokens)
        if h_exact or h_stem:
            score += min(2.0, h_exact * 1.2 + h_stem * 0.8)

    matched_signals: list[str] = []

    if "deadline" in signals and _DEADLINE_BLOCK_RE.search(text):
        matched_signals.append("deadline")
        score += 1.6

    if "fee" in signals:
        has_money = bool(_FEE_CURRENCY_OR_PCT_RE.search(text))
        has_fee_word = bool(_FEE_WORD_RE.search(text))
        if has_money or has_fee_word:
            matched_signals.append("fee")
            score += 1.7 if has_money else 1.3

    if "documents" in signals:
        has_doc_word = bool(_DOC_WORD_RE.search(text))
        is_list_or_enum = (
            block.get("tag") == "li"
            or bool(block.get("in_list"))
            or bool(_ENUM_ITEM_RE.search(text))
        )
        if has_doc_word or (is_list_or_enum and score > 0):
            matched_signals.append("documents")
            score += 1.5 + (0.6 if is_list_or_enum else 0.0)

    if "exception" in signals and _EXCEPTION_BLOCK_RE.search(text):
        matched_signals.append("exception")
        score += 1.6

    # Only apply structural/trafilatura boosts if block has some topical or signal relevance
    if score > 0:
        if block.get("in_main"):
            score += 0.7
        if block.get("trafilatura_match"):
            score += 0.6

    # Question-echo & interrogative penalty: blocks that merely repeat the question
    # or end in '?' without a concrete answer signal should not win over policy answers.
    q_norm = _clean_ws(question).lower().rstrip("?.! ")
    t_norm = _clean_ws(text).lower().rstrip("?.! ")
    has_concrete_answer = bool(
        _FEE_CURRENCY_OR_PCT_RE.search(text)
        or _DEADLINE_BLOCK_RE.search(text)
        or re.search(r"\b(?:incur|applies|non-refundable|full\s+refund|partial\s+refund|eligible|required)\b", text, re.I)
    )
    overlap_ratio = (len(q_tokens & b_tokens) / len(q_tokens)) if q_tokens else 0.0
    is_question_echo = bool(
        q_norm
        and (
            q_norm == t_norm
            or (len(q_norm) >= 14 and q_norm in t_norm and not has_concrete_answer)
            or (len(q_tokens) >= 3 and overlap_ratio >= 0.8 and ("?" in text or t_norm.startswith("open ")))
        )
    )
    if is_question_echo and not has_concrete_answer:
        score -= 7.0
    elif text.strip().endswith("?") and not has_concrete_answer:
        score -= 4.5
    elif ("fee" in signals or "deadline" in signals) and not has_concrete_answer:
        score -= 2.0

    # Noise penalty for footer/cookie/nav boilerplate
    if (
        _BOILERPLATE_COPYRIGHT_RE.search(text)
        or _BOILERPLATE_COOKIE_RE.search(text)
        or _BOILERPLATE_NAV_RE.search(text)
        or text.count("|") >= 3
    ):
        score -= 4.0

    score = max(0.0, score)
    if score >= 5.5:
        conf = "high"
    elif score >= 2.5:
        conf = "medium"
    else:
        conf = "low"

    return score, matched_signals, conf


def rank_answers_across_pages(
    question: str,
    pages: list[dict[str, Any]],
    top_k: int = 3,
) -> list[dict[str, Any]]:
    """Score blocks across multiple pages/tabs and return top_k ranked citations."""
    signals = classify_question_signals(question)
    candidates: list[tuple[float, int, int, dict[str, Any]]] = []

    for page_idx, page in enumerate(pages):
        url = str(page.get("url") or "")
        tab_id = page.get("tab_id")
        title = str(page.get("title") or "")

        if "blocks" in page and page["blocks"] is not None:
            blocks = list(page["blocks"])
        elif page.get("html"):
            extracted = extract_content_blocks(str(page["html"]), url=url)
            blocks = extracted["blocks"]
            if not title:
                title = str(extracted.get("title") or "")
        else:
            blocks = []

        for idx, block in enumerate(blocks):
            score, matched_signals, conf = score_block(question, block, signals=signals)
            if score <= 0:
                continue
            block_idx = block.get("block_idx", idx)
            citation = {
                "quote": str(block.get("text") or ""),
                "tab_title": title,
                "url": url,
                "tab_id": tab_id,
                "heading": str(block.get("heading") or ""),
                "selector": str(block.get("selector") or ""),
                "block_idx": block_idx,
                "score": round(score, 3),
                "confidence": conf,
                "matched_signals": matched_signals,
            }
            candidates.append((score, page_idx, block_idx, citation))

    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))
    limit = max(0, top_k)
    if limit == 0:
        return []

    distinct_tabs = {
        (item[3].get("tab_id") if item[3].get("tab_id") is not None else item[3].get("url") or item[1])
        for item in candidates
    }
    if len(distinct_tabs) < 2:
        return [item[3] for item in candidates[:limit]]

    max_per_tab = 2
    per_tab_counts: dict[Any, int] = {}
    selected: list[dict[str, Any]] = []
    overflow: list[dict[str, Any]] = []
    for item in candidates:
        cit = item[3]
        tab_key = cit.get("tab_id") if cit.get("tab_id") is not None else (cit.get("url") or item[1])
        cnt = per_tab_counts.get(tab_key, 0)
        if cnt < max_per_tab:
            per_tab_counts[tab_key] = cnt + 1
            selected.append(cit)
            if len(selected) >= limit:
                break
        else:
            overflow.append(cit)

    if len(selected) < limit:
        selected.extend(overflow[: limit - len(selected)])
    return selected[:limit]


def build_narration(question: str, citations: list[dict[str, Any]]) -> str:
    """Build a short speakable answer citing the top match and source page title."""
    _ = question
    if not citations:
        return "I couldn't find a clear answer to that in the open pages."

    top = citations[0]
    source = str(top.get("tab_title") or top.get("url") or "this page").strip()
    quote = _clean_ws(str(top.get("quote") or ""))
    if len(quote) > 220:
        quote = quote[:217].rsplit(" ", 1)[0].rstrip(".,;:") + "..."

    return f"According to {source}: {quote}"

"""Trap Shield: deterministic dark-pattern & cookie-banner scanner (selectolax Lexbor)."""

from __future__ import annotations

import re
from typing import Any

from selectolax.lexbor import LexborHTMLParser, LexborNode

_HIDDEN_TAGS = frozenset({"script", "style", "noscript", "template", "head"})
_HIDDEN_STYLE_RE = re.compile(r"(?:display\s*:\s*none|visibility\s*:\s*hidden)", re.I)

_AUTO_RENEWAL_RE = re.compile(
    r"(?:auto[-\s]?renew|automatically\s+billed|charged\s+after|recurring\s+charge|"
    r"subscription\s+renews|by\s+clicking\s+you\s+agree\s+to\s+recurring)",
    re.I,
)
_HIDDEN_FEE_RE = re.compile(
    r"(?:convenience\s+fee|processing\s+fee|service\s+fee|non-refundable|restocking\s+fee)",
    re.I,
)
_CONFIRMSHAMING_RE = re.compile(
    r"(?:no\s+thanks,?\s+i\s+hate|prefer\s+paying\s+full|don't\s+want\s+to\s+save|"
    r"i\s+don't\s+like\s+saving|no,\s+i'll\s+pay\s+full\s+price|no\s+thanks,?\s+i'll\s+risk)",
    re.I,
)
_REJECT_BUTTON_RE = re.compile(
    r"(?:no,?\s*thank\s*you|no,?\s*thanks|reject\s+all|reject\s+optional|decline\s+all|\bdecline\b|"
    r"only\s+necessary|essential\s+only|necessary\s+only|do\s+not\s+consent|\bdisagree\b|"
    r"continue\s+without\s+accepting|refuse\s+all|manage\s+preferences)",
    re.I,
)
_NO_THANKS_RE = re.compile(r"^\s*no,?\s*(?:thank\s*you|thanks)\s*[.!]?\s*$", re.I)
_CMP_TEXT_RE = re.compile(
    r"\b(?:cookie|cookies|consent|privacy|partners|personal\s+data|legitimate\s+interest)\b",
    re.I,
)

_RADIO_OPTOUT_RE = re.compile(
    r"\b(?:no\s+thanks|no\s*,|decline|opt[-\s]?out|don't\s+want|do\s+not\s+want|"
    r"do\s+not\s+add|without\b|no\s+(?:protection|warranty|insurance|coverage|add-?on)|"
    r"standard\s+(?:shipping|delivery)|free\s+(?:shipping|delivery)|none)\b",
    re.I,
)
_RADIO_OPTIN_RE = re.compile(
    r"\b(?:add[-\s]?on|opt[-\s]?in|yes\b|subscribe|newsletter|marketing|promotional|"
    r"offers?|updates?|protection|warranty|insurance|coverage|extended\s+care|care\s+plan|"
    r"priority|rush|expedited|express|vip|membership|auto[-\s]?renew|recurring|"
    r"tip|donate|donation|round\s+up|carbon\s+offset|gift\s+wrap|upgrade)\b|"
    r"\+\s*[$£€₹¥]\s*\d",
    re.I,
)
_RADIO_OPTIN_VALUES = frozenset({"yes", "true", "1", "optin", "opt-in", "opt_in", "addon", "add-on"})

_CLAUSE_TAGS = ("p", "span", "small", "div", "li", "label")
_CLAUSE_TAG_SET = frozenset(_CLAUSE_TAGS)
_CMP_CONTAINER_TAGS = frozenset(
    {"div", "section", "aside", "dialog", "form", "footer", "header", "nav", "article", "main"}
)
_CMP_ID_SELECTORS = (
    "#cookie-banner",
    "#onetrust-banner-sdk",
    "#CybotCookiebotDialog",
    "[id*='sp_message' i]",
    "[class*='sp_message' i]",
    ".qc-cmp2-container",
)
_CMP_GENERIC_SELECTORS = ("[class*='cookie']", "[class*='consent']", "[role='dialog']", "#notice")


def _node_id(node: LexborNode) -> int:
    return getattr(node, "mem_id", id(node))


def _normalize_text(text: str) -> str:
    cleaned = (text or "").replace("\u2019", "'").replace("\u2018", "'")
    return re.sub(r"\s+", " ", cleaned).strip()


def _node_text(node: LexborNode) -> str:
    tag = (node.tag or "").lower()
    if tag == "input":
        val = node.attributes.get("value") or ""
        if val:
            return _normalize_text(val)
    txt = _normalize_text(node.text(separator=" ", strip=True))
    if not txt:
        txt = _normalize_text(node.attributes.get("aria-label") or "")
    return txt


def _is_visible(node: LexborNode) -> bool:
    cur: LexborNode | None = node
    while cur is not None:
        tag = (cur.tag or "").lower()
        if tag == "-document":
            break
        if tag in _HIDDEN_TAGS:
            return False
        attrs = cur.attributes
        if "hidden" in attrs:
            return False
        if (attrs.get("aria-hidden") or "").strip().lower() == "true":
            return False
        if tag == "input" and (attrs.get("type") or "").strip().lower() == "hidden":
            return False
        style = attrs.get("style") or ""
        if style and _HIDDEN_STYLE_RE.search(style):
            return False
        cur = cur.parent
    return True


def _build_id_map(tree: LexborHTMLParser) -> dict[str, LexborNode]:
    mapping: dict[str, LexborNode] = {}
    for el in tree.css("[id]"):
        el_id = (el.attributes.get("id") or "").strip()
        if el_id and el_id not in mapping:
            mapping[el_id] = el
    return mapping


def _build_label_for_map(tree: LexborHTMLParser) -> dict[str, LexborNode]:
    mapping: dict[str, LexborNode] = {}
    for lbl in tree.css("label[for]"):
        target = (lbl.attributes.get("for") or "").strip()
        if target and target not in mapping:
            mapping[target] = lbl
    return mapping


def _extract_control_label(
    node: LexborNode,
    id_map: dict[str, LexborNode],
    label_for_map: dict[str, LexborNode],
) -> str:
    attrs = node.attributes
    node_id = (attrs.get("id") or "").strip()
    if node_id and node_id in label_for_map:
        txt = _node_text(label_for_map[node_id])
        if txt:
            return txt

    cur = node.parent
    for _ in range(4):
        if cur is None or (cur.tag or "").lower() in {"-document", "body", "html"}:
            break
        if (cur.tag or "").lower() == "label":
            txt = _node_text(cur)
            if txt:
                return txt
        cur = cur.parent

    labelled_by = (attrs.get("aria-labelledby") or "").strip()
    if labelled_by:
        parts = []
        for ref_id in labelled_by.split():
            ref_node = id_map.get(ref_id)
            if ref_node is not None:
                part = _node_text(ref_node)
                if part:
                    parts.append(part)
        if parts:
            return " ".join(parts)

    for attr_name in ("aria-label", "title"):
        val = _normalize_text(attrs.get(attr_name) or "")
        if val:
            return val

    cur = node.parent
    for _ in range(3):
        if cur is None or (cur.tag or "").lower() in {"-document", "body", "html"}:
            break
        txt = _node_text(cur)
        if txt and len(txt) <= 300:
            return txt
        cur = cur.parent

    return _normalize_text(attrs.get("name") or attrs.get("value") or "")


def _is_opt_in_radio(label_text: str, node: LexborNode) -> bool:
    attrs = node.attributes
    text = _normalize_text(label_text)
    if text and _RADIO_OPTOUT_RE.search(text):
        return False
    if text and _RADIO_OPTIN_RE.search(text):
        return True

    val = (attrs.get("value") or "").strip().lower()
    meta = " ".join(
        filter(
            None,
            [
                attrs.get("name") or "",
                attrs.get("id") or "",
                attrs.get("class") or "",
            ],
        )
    )
    if val in _RADIO_OPTIN_VALUES and _RADIO_OPTIN_RE.search(meta):
        return True
    if not text and _RADIO_OPTIN_RE.search(meta):
        return True
    return False


def _describe_node(node: LexborNode) -> str:
    tag = (node.tag or "").lower()
    attrs = node.attributes
    node_id = (attrs.get("id") or "").strip()
    if node_id:
        return f"#{node_id}"
    cls = (attrs.get("class") or "").strip().split()
    if cls:
        return f"{tag}.{'.'.join(cls[:2])}"
    role = (attrs.get("role") or "").strip()
    if role:
        return f"{tag}[role='{role}']"
    return tag


def _detect_pre_ticked(
    tree: LexborHTMLParser,
    id_map: dict[str, LexborNode],
    label_for_map: dict[str, LexborNode],
) -> list[dict[str, Any]]:
    traps: list[dict[str, Any]] = []
    seen: set[int] = set()

    candidates: list[tuple[str, LexborNode]] = []
    for node in tree.css('input[type="checkbox"][checked]'):
        if (node.attributes.get("checked") or "").strip().lower() != "false":
            candidates.append(("checkbox", node))
    for node in tree.css('input[type="radio"][checked]'):
        if (node.attributes.get("checked") or "").strip().lower() != "false":
            candidates.append(("radio", node))
    for node in tree.css('[role="checkbox"][aria-checked="true"]'):
        candidates.append(("aria_checkbox", node))

    for control_type, node in candidates:
        nid = _node_id(node)
        if nid in seen or not _is_visible(node):
            continue
        seen.add(nid)

        label_text = _extract_control_label(node, id_map, label_for_map)
        if control_type == "radio" and not _is_opt_in_radio(label_text, node):
            continue

        attrs = node.attributes
        traps.append(
            {
                "category": "pre_ticked",
                "control_type": control_type,
                "text": label_text,
                "name": attrs.get("name") or "",
                "id": attrs.get("id") or "",
            }
        )
    return traps


def _is_excluded_container(node: LexborNode) -> bool:
    """Return True if node is inside an editable or chat container unless in form/checkout."""
    cur: LexborNode | None = node
    in_excluded = False
    while cur is not None and (cur.tag or "").lower() != "-document":
        tag = (cur.tag or "").lower()
        attrs = cur.attributes
        # Allowed containers: form, or id/class containing checkout/cart
        if tag == "form":
            return False
        classes = (attrs.get("class") or "").lower()
        id_val = (attrs.get("id") or "").lower()
        if "checkout" in classes or "checkout" in id_val or "cart" in classes or "cart" in id_val:
            return False

        if tag in {"textarea", "pre", "code"} or (attrs.get("contenteditable") or "").lower() == "true":
            in_excluded = True

        cur = cur.parent

    return in_excluded


def _has_ancestor_in(node: LexborNode, id_set: set[int]) -> bool:
    cur = node.parent
    while cur is not None and (cur.tag or "").lower() != "-document":
        if _node_id(cur) in id_set:
            return True
        cur = cur.parent
    return False


def _detect_clauses(tree: LexborHTMLParser) -> list[dict[str, Any]]:
    selector = ", ".join(_CLAUSE_TAGS)
    visible_nodes: list[tuple[LexborNode, str]] = []
    for node in tree.css(selector):
        if not _is_visible(node) or _is_excluded_container(node):
            continue
        txt = _node_text(node)
        if txt:
            visible_nodes.append((node, txt))

    traps: list[dict[str, Any]] = []
    for category, rx in (("auto_renewal", _AUTO_RENEWAL_RE), ("hidden_fee", _HIDDEN_FEE_RE)):
        matched: list[tuple[LexborNode, str, str]] = []
        matched_ids: set[int] = set()
        for node, txt in visible_nodes:
            m = rx.search(txt)
            if m:
                matched.append((node, txt, m.group(0)))
                matched_ids.add(_node_id(node))

        if not matched:
            continue

        # Identify which matched nodes have a matched descendant so wrappers are suppressed.
        has_matched_descendant: dict[int, list[LexborNode]] = {nid: [] for nid in matched_ids}
        for node, _, _ in matched:
            cur = node.parent
            while cur is not None and (cur.tag or "").lower() != "-document":
                pid = _node_id(cur)
                if pid in has_matched_descendant:
                    has_matched_descendant[pid].append(node)
                cur = cur.parent

        # Deduplicate: if both ancestor and descendant match, keep ONLY innermost leaf block.
        suppressed_ids: set[int] = set()
        for node, _, _ in matched:
            nid = _node_id(node)
            desc = has_matched_descendant.get(nid, [])
            if desc:
                suppressed_ids.add(nid)

        for node, txt, matched_phrase in matched:
            nid = _node_id(node)
            if nid in suppressed_ids:
                continue
            traps.append(
                {
                    "category": category,
                    "tag": (node.tag or "").lower(),
                    "text": txt,
                    "matched": matched_phrase,
                }
            )
    return traps


def _detect_confirmshaming(tree: LexborHTMLParser) -> list[dict[str, Any]]:
    selector = 'button, a, span, [role="button"], input[type="button"], input[type="submit"]'
    matched: list[tuple[LexborNode, str, str]] = []
    matched_ids: set[int] = set()

    for node in tree.css(selector):
        if not _is_visible(node) or _is_excluded_container(node):
            continue
        txt = _node_text(node)
        if not txt:
            continue
        m = _CONFIRMSHAMING_RE.search(txt)
        if m:
            nid = _node_id(node)
            if nid not in matched_ids:
                matched.append((node, txt, m.group(0)))
                matched_ids.add(nid)

    # Suppress ancestor wrapper when child button/span matches
    has_matched_descendant: dict[int, list[LexborNode]] = {nid: [] for nid in matched_ids}
    for node, _, _ in matched:
        cur = node.parent
        while cur is not None and (cur.tag or "").lower() != "-document":
            pid = _node_id(cur)
            if pid in has_matched_descendant:
                has_matched_descendant[pid].append(node)
            cur = cur.parent

    traps: list[dict[str, Any]] = []
    for node, txt, matched_phrase in matched:
        nid = _node_id(node)
        if has_matched_descendant.get(nid):
            continue
        traps.append(
            {
                "category": "confirmshaming",
                "tag": (node.tag or "").lower(),
                "text": txt,
                "matched": matched_phrase,
            }
        )
    return traps


def _detect_cookie_banner(tree: LexborHTMLParser) -> dict[str, Any]:
    container_nodes: list[LexborNode] = []
    container_ids: set[int] = set()

    for sel in _CMP_ID_SELECTORS:
        for node in tree.css(sel):
            nid = _node_id(node)
            if nid not in container_ids and _is_visible(node):
                container_nodes.append(node)
                container_ids.add(nid)

    for sel in _CMP_GENERIC_SELECTORS:
        for node in tree.css(sel):
            nid = _node_id(node)
            if nid in container_ids or not _is_visible(node):
                continue
            tag = (node.tag or "").lower()
            role = (node.attributes.get("role") or "").strip().lower()
            if tag not in _CMP_CONTAINER_TAGS and role not in {"dialog", "alertdialog", "banner", "region"}:
                continue
            txt = _node_text(node)
            if txt and _CMP_TEXT_RE.search(txt):
                container_nodes.append(node)
                container_ids.add(nid)

    top_containers = [n for n in container_nodes if not _has_ancestor_in(n, container_ids)]
    container_descriptors = [_describe_node(n) for n in top_containers]

    reject_buttons: list[str] = []
    reject_controls: list[dict[str, str]] = []
    seen_btn_ids: set[int] = set()

    btn_selector = (
        'button, a, [role="button"], input[type="button"], input[type="submit"], '
        'button[title*="No, thank you" i], button[title*="Reject" i], '
        '#onetrust-reject-all-handler, .qc-cmp2-summary-buttons button[mode="secondary"], [data-testid*="reject" i]'
    )
    for container in top_containers:
        container_txt = _node_text(container)
        has_privacy_ctx = bool(_CMP_TEXT_RE.search(container_txt))
        for btn in container.css(btn_selector):
            bid = _node_id(btn)
            if bid in seen_btn_ids or not _is_visible(btn):
                continue
            attrs = btn.attributes
            txt = _node_text(btn) or _normalize_text(attrs.get("title") or "") or _normalize_text(attrs.get("aria-label") or "")
            if not txt:
                continue
            if _CONFIRMSHAMING_RE.search(txt):
                continue
            if _NO_THANKS_RE.search(txt) and not has_privacy_ctx:
                continue
            m = _REJECT_BUTTON_RE.search(txt)
            if m:
                seen_btn_ids.add(bid)
                if txt not in reject_buttons:
                    reject_buttons.append(txt)
                reject_controls.append(
                    {
                        "text": txt,
                        "tag": (btn.tag or "").lower(),
                        "matched": m.group(0),
                    }
                )

    has_banner = bool(top_containers)
    return {
        "present": has_banner,
        "containers": container_descriptors,
        "reject_buttons": reject_buttons,
        "reject_controls": reject_controls,
        "has_reject_button": bool(reject_buttons),
    }


def _build_gpc_audit(gpc_enabled: bool, has_banner: bool) -> dict[str, Any]:
    if gpc_enabled:
        observation = (
            "Sec-GPC: 1 active; observed behavior: consent banner still displayed on page."
            if has_banner
            else "Sec-GPC: 1 active; observed behavior: no consent banner displayed on page."
        )
    else:
        observation = (
            "Sec-GPC inactive; observed behavior: consent banner displayed on page."
            if has_banner
            else "Sec-GPC inactive; observed behavior: no consent banner displayed on page."
        )

    return {
        "sec_gpc_header": bool(gpc_enabled),
        "dom_signal": bool(gpc_enabled),
        "banner_present": has_banner,
        "observation": observation,
    }


def scan_page_traps(html: str, url: str = "", gpc_enabled: bool = True) -> dict[str, Any]:
    """Scan an HTML document for pre-ticked opt-ins, fine-print clauses, confirmshaming, and cookie banners."""
    tree = LexborHTMLParser(html or "")
    id_map = _build_id_map(tree)
    label_for_map = _build_label_for_map(tree)

    pre_ticked = _detect_pre_ticked(tree, id_map, label_for_map)
    clauses = _detect_clauses(tree)
    confirmshaming = _detect_confirmshaming(tree)
    traps = [*pre_ticked, *clauses, *confirmshaming]

    cookie_banner = _detect_cookie_banner(tree)
    gpc_audit = _build_gpc_audit(gpc_enabled=gpc_enabled, has_banner=bool(cookie_banner["present"]))

    return {
        "url": url,
        "traps": traps,
        "pre_ticked_count": len(pre_ticked),
        "clause_count": len(clauses),
        "confirmshaming_count": len(confirmshaming),
        "cookie_banner": cookie_banner,
        "gpc_audit": gpc_audit,
    }

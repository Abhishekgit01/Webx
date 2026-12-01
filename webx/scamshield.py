#!/usr/bin/env python3
"""Scam Shield — deterministic phishing & India KYC defense scorer.

Consumes webx/data/scam_rules.json (single source of truth shared with
webx-extension/scamshield_scanner.js) and optionally webx/data/phish_blocklist.txt.
Zero outbound network calls; verdict is 100% deterministic.
"""

from __future__ import annotations

import ipaddress
import json
import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

DATA_DIR = Path(__file__).resolve().parent / "data"
RULES_PATH = DATA_DIR / "scam_rules.json"
BLOCKLIST_PATH = DATA_DIR / "phish_blocklist.txt"


def load_rules(rules_path: Path = RULES_PATH) -> dict[str, Any]:
    """Load the shared scam_rules.json."""
    return json.loads(rules_path.read_text(encoding="utf-8"))


def load_blocklist(blocklist_path: Path = BLOCKLIST_PATH) -> set[str]:
    """Load local phishing blocklist (domains or URLs), 100% local."""
    if not blocklist_path.is_file():
        return set()
    entries: set[str] = set()
    for line in blocklist_path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip().lower()
        if not s or s.startswith("#"):
            continue
        entries.add(s)
    return entries


def registrable_domain(host: str, two_part_tlds: list[str] | set[str]) -> str:
    """Extract public-suffix-aware registrable domain from a hostname."""
    h = str(host or "").strip().lower().rstrip(".")
    if ":" in h and not h.startswith("["):
        h = h.split(":", 1)[0]
    h = h.strip("[]")
    if not h:
        return ""
    try:
        ipaddress.ip_address(h)
        return h
    except ValueError:
        pass
    parts = [p for p in h.split(".") if p]
    if len(parts) <= 2:
        return ".".join(parts)
    two_part = f"{parts[-2]}.{parts[-1]}"
    if two_part in two_part_tlds and len(parts) >= 3:
        return f"{parts[-3]}.{two_part}"
    return two_part


def _levenshtein(a: str, b: str) -> int:
    """Compute Levenshtein edit distance between two short strings."""
    if a == b:
        return 0
    if len(a) < len(b):
        a, b = b, a
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        curr = [i]
        for j, cb in enumerate(b, start=1):
            cost = 0 if ca == cb else 1
            curr.append(min(curr[-1] + 1, prev[j] + 1, prev[j - 1] + cost))
        prev = curr
    return prev[-1]


def _is_ip_host(host: str) -> tuple[bool, bool]:
    """Return (is_ip, is_loopback)."""
    h = str(host or "").strip().strip("[]")
    try:
        ip = ipaddress.ip_address(h)
        return True, bool(ip.is_loopback)
    except ValueError:
        return False, False


def _has_punycode_or_mixed_script(host: str) -> bool:
    """Detect xn-- punycode labels or non-ASCII homoglyph characters."""
    h = str(host or "").lower()
    if any(lbl.startswith("xn--") for lbl in h.split(".")):
        return True
    return any(ord(ch) > 127 for ch in h)


class _DOMExtractor(HTMLParser):
    """Lightweight stdlib HTML parser to extract text, forms, inputs, and iframes."""

    def __init__(self) -> None:
        super().__init__()
        self.in_skip = 0
        self.text_chunks: list[str] = []
        self.forms: list[dict[str, Any]] = []
        self.inputs: list[dict[str, Any]] = []
        self.iframes: list[dict[str, Any]] = []
        self._current_form: dict[str, Any] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t in ("script", "style", "noscript", "template", "svg"):
            self.in_skip += 1
            return
        if t == "form":
            form_obj = {
                "action": attr_map.get("action", ""),
                "method": attr_map.get("method", "get"),
                "hidden_count": 0,
                "has_paste_block": "return false" in attr_map.get("onpaste", "").lower()
                or "preventdefault" in attr_map.get("onpaste", "").lower(),
                "has_context_block": "return false" in attr_map.get("oncontextmenu", "").lower()
                or "preventdefault" in attr_map.get("oncontextmenu", "").lower(),
            }
            self.forms.append(form_obj)
            self._current_form = form_obj
        elif t in ("input", "textarea", "select"):
            itype = attr_map.get("type", "text").lower()
            if itype == "hidden" and self._current_form is not None:
                self._current_form["hidden_count"] += 1
            onpaste = attr_map.get("onpaste", "").lower()
            onctx = attr_map.get("oncontextmenu", "").lower()
            self.inputs.append(
                {
                    "tag": t,
                    "type": itype,
                    "name": attr_map.get("name", ""),
                    "id": attr_map.get("id", ""),
                    "placeholder": attr_map.get("placeholder", ""),
                    "aria_label": attr_map.get("aria-label", ""),
                    "autocomplete": attr_map.get("autocomplete", ""),
                    "paste_blocked": "return false" in onpaste or "preventdefault" in onpaste,
                    "context_blocked": "return false" in onctx or "preventdefault" in onctx,
                }
            )
        elif t == "iframe":
            style = attr_map.get("style", "").lower()
            hidden_attr = "hidden" in attr_map or attr_map.get("aria-hidden", "").lower() == "true"
            transparent = "opacity:0" in style.replace(" ", "") or "opacity: 0" in style or "visibility:hidden" in style.replace(" ", "")
            self.iframes.append(
                {
                    "src": attr_map.get("src", ""),
                    "hidden_or_transparent": hidden_attr or transparent,
                    "inside_form": self._current_form is not None,
                }
            )

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript", "template", "svg") and self.in_skip > 0:
            self.in_skip -= 1
        elif t == "form":
            self._current_form = None

    def handle_data(self, data: str) -> None:
        if self.in_skip == 0 and data and data.strip():
            self.text_chunks.append(data.strip())


def score_page(
    *,
    url: str,
    text: str = "",
    html: str = "",
    inputs: list[dict[str, Any]] | None = None,
    forms: list[dict[str, Any]] | None = None,
    iframes: list[dict[str, Any]] | None = None,
    rules: dict[str, Any] | None = None,
    blocklist: set[str] | None = None,
) -> dict[str, Any]:
    """Deterministically score a page for phishing/KYC scam indicators."""
    rules_data = rules or load_rules()
    bl = blocklist if blocklist is not None else load_blocklist()
    two_part_tlds = set(rules_data.get("two_part_tlds", []))

    parsed = urlparse(str(url or "").strip())
    scheme = (parsed.scheme or "https").lower()
    host = (parsed.hostname or "").lower()
    reg_domain = registrable_domain(host, two_part_tlds)

    # Build official domain -> brand lookup
    official_to_brand: dict[str, str] = {}
    for b in rules_data.get("brands", []):
        for dom in b.get("official_domains", []):
            official_to_brand[dom.lower()] = b["name"]
    for dom in rules_data.get("official_allowlist_domains", []):
        official_to_brand.setdefault(dom.lower(), "")

    # 1. Official allowlist short-circuit
    if reg_domain and (reg_domain in official_to_brand or host in official_to_brand):
        matched = official_to_brand.get(host) or official_to_brand.get(reg_domain) or None
        return {
            "verdict": "safe",
            "score": 0,
            "reasons": [],
            "matched_brand": matched or None,
            "official_domain": reg_domain,
            "form_destinations": [],
            "sensitive_fields": [],
        }

    # Parse HTML if provided and structured inputs/forms not explicitly passed
    extracted_text = text
    if html:
        parser = _DOMExtractor()
        parser.feed(html)
        if not extracted_text:
            extracted_text = " ".join(parser.text_chunks)
        if inputs is None:
            inputs = parser.inputs
        if forms is None:
            forms = parser.forms
        if iframes is None:
            iframes = parser.iframes

    inputs = inputs or []
    forms = forms or []
    iframes = iframes or []
    lower_text = (extracted_text or "").lower()

    reasons: list[dict[str, Any]] = []
    matched_brand: str | None = None
    official_domain: str | None = None

    def add_reason(
        code: str,
        weight: int,
        category: str,
        why: str,
        evidence_quote: str | None = None,
    ) -> None:
        item: dict[str, Any] = {
            "code": code,
            "weight": weight,
            "category": category,
            "why": why,
        }
        if evidence_quote:
            item["evidence_quote"] = evidence_quote[:160]
        reasons.append(item)

    # 2. Blocklist check (100% local)
    norm_url = str(url or "").strip().lower()
    if bl and (norm_url in bl or host in bl or reg_domain in bl):
        add_reason(
            "blocklist_hit",
            70,
            "blocklist",
            f"Domain '{reg_domain or host}' matches local phishing blocklist.",
            reg_domain or host,
        )

    # 3. Domain signals
    if host:
        is_ip, is_loopback = _is_ip_host(host)
        if is_ip and not is_loopback:
            add_reason(
                "ip_host",
                25,
                "domain",
                f"Page is hosted on a raw IP address ({host}) rather than an official domain.",
                host,
            )

        if _has_punycode_or_mixed_script(host):
            add_reason(
                "punycode_homoglyph",
                35,
                "domain",
                f"Hostname '{host}' uses punycode or non-ASCII homoglyph characters.",
                host,
            )

        # Brand impersonation via tokens in hostname
        host_tokens = set(re.split(r"[^a-z0-9]+", host))
        for b in rules_data.get("brands", []):
            b_officials = [d.lower() for d in b.get("official_domains", [])]
            if reg_domain in b_officials:
                continue
            hit_tok = None
            for tok in b.get("tokens", []):
                t_low = tok.lower()
                if t_low in host_tokens or (len(t_low) >= 4 and t_low in host):
                    hit_tok = tok
                    break
            if hit_tok:
                matched_brand = b["name"]
                official_domain = b_officials[0] if b_officials else None
                add_reason(
                    "brand_impersonation",
                    40,
                    "domain",
                    f"Hostname '{host}' references '{b['name']}' ('{hit_tok}') but is not on official domain {official_domain}.",
                    host,
                )
                break

        # Edit-distance <= 2 lookalike check
        if not matched_brand and reg_domain and len(reg_domain) >= 5:
            reg_sld = reg_domain.split(".")[0]
            for b in rules_data.get("brands", []):
                for off_dom in b.get("official_domains", []):
                    off_low = off_dom.lower()
                    off_sld = off_low.split(".")[0]
                    dist_full = _levenshtein(reg_domain, off_low)
                    dist_sld = _levenshtein(reg_sld, off_sld) if len(off_sld) >= 4 else 99
                    if (0 < dist_full <= 2) or (0 < dist_sld <= 2 and reg_domain != off_low):
                        matched_brand = b["name"]
                        official_domain = off_low
                        add_reason(
                            "edit_distance_lookalike",
                            35,
                            "domain",
                            f"Domain '{reg_domain}' is visually similar (edit distance <= 2) to official {off_low}.",
                            reg_domain,
                        )
                        break
                if matched_brand:
                    break

        if host.count(".") >= 4 or host.count("-") >= 3:
            add_reason(
                "excess_subdomains_or_hyphens",
                15,
                "domain",
                f"Hostname '{host}' uses excessive subdomains or hyphens.",
                host,
            )

        risky = rules_data.get("risky_hosts", {})
        if (
            reg_domain in risky.get("shorteners", [])
            or reg_domain in risky.get("free_hosts", [])
            or any(host.endswith(tld) for tld in risky.get("suspicious_tlds", []))
        ):
            add_reason(
                "risky_host",
                20,
                "domain",
                f"Hosted on a high-risk TLD, URL shortener, or free site builder ({reg_domain or host}).",
                reg_domain or host,
            )

        if scheme == "http" and host not in ("localhost", "127.0.0.1"):
            add_reason(
                "non_https",
                10,
                "domain",
                "Page is served over unencrypted HTTP instead of HTTPS.",
                host,
            )

    # 4. Sensitive fields on non-official domain
    detected_fields: list[dict[str, Any]] = []
    detected_kinds: set[str] = set()
    field_specs = rules_data.get("sensitive_fields", [])
    for inp in inputs:
        if str(inp.get("type", "")).lower() == "hidden":
            continue
        hay = " ".join(
            str(inp.get(k, "") or "")
            for k in ("name", "id", "placeholder", "aria_label", "aria-label", "autocomplete", "label")
        ).lower()
        for spec in field_specs:
            if any(pat.lower() in hay for pat in spec.get("patterns", [])):
                kind = spec["kind"]
                detected_kinds.add(kind)
                detected_fields.append(
                    {
                        "kind": kind,
                        "name": inp.get("name") or inp.get("id") or kind,
                    }
                )
                break

    if detected_fields:
        weight = 30 + (10 if len(detected_kinds) >= 2 else 0)
        kinds_str = ", ".join(sorted(detected_kinds))
        add_reason(
            "sensitive_fields_on_non_official",
            weight,
            "field",
            f"Requests sensitive credentials ({kinds_str}) on a non-official domain.",
            kinds_str,
        )

    # 5. Content signals
    urgency_hits: list[str] = []
    for _lang, phrases in rules_data.get("urgency_phrases", {}).items():
        for ph in phrases:
            if ph.lower() in lower_text:
                urgency_hits.append(ph)
                if len(urgency_hits) >= 2:
                    break
        if len(urgency_hits) >= 2:
            break
    if urgency_hits:
        add_reason(
            "urgency_phrase",
            20 + (10 if len(urgency_hits) >= 2 else 0),
            "content",
            f"Uses high-pressure urgency wording: '{urgency_hits[0]}'.",
            urgency_hits[0],
        )

    cred_hits = [p for p in rules_data.get("credential_request_phrases", []) if p.lower() in lower_text]
    if cred_hits:
        add_reason(
            "credential_or_upi_request",
            25,
            "content",
            f"Prompts user to enter OTP/PIN/fee: '{cred_hits[0]}'.",
            cred_hits[0],
        )

    remote_hits = [p for p in rules_data.get("remote_access_apps", []) if p.lower() in lower_text]
    if remote_hits:
        add_reason(
            "remote_access_or_apk",
            30,
            "content",
            f"Prompts to install remote-access tool or APK ({remote_hits[0]}).",
            remote_hits[0],
        )

    # 6. Structure signals
    form_destinations: list[str] = []
    for frm in forms:
        action = str(frm.get("action") or "").strip()
        if action and (action.startswith("http://") or action.startswith("https://") or action.startswith("//")):
            act_url = f"https:{action}" if action.startswith("//") else action
            act_host = (urlparse(act_url).hostname or "").lower()
            act_reg = registrable_domain(act_host, two_part_tlds)
            if act_reg and act_reg != reg_domain and act_reg not in official_to_brand:
                if act_reg not in form_destinations:
                    form_destinations.append(act_reg)

    if form_destinations:
        add_reason(
            "off_origin_form",
            35,
            "structure",
            f"Form submits sensitive data to external domain: {', '.join(form_destinations)}.",
            form_destinations[0],
        )

    if any(ifr.get("hidden_or_transparent") and ifr.get("inside_form", True) for ifr in iframes):
        add_reason(
            "hidden_iframe_over_form",
            30,
            "structure",
            "Contains a hidden or transparent iframe near/over a form.",
        )

    if any(frm.get("has_paste_block") or frm.get("has_context_block") for frm in forms) or any(
        inp.get("paste_blocked") or inp.get("context_blocked") for inp in inputs
    ):
        add_reason(
            "paste_or_rightclick_disabled",
            20,
            "structure",
            "Disables paste or right-click on form inputs.",
        )

    if detected_fields and any(int(frm.get("hidden_count", 0)) >= 3 for frm in forms):
        add_reason(
            "hidden_harvest_fields",
            15,
            "structure",
            "Form contains >= 3 hidden fields alongside sensitive inputs.",
        )

    # 7. Verdict computation with false-positive gates
    score = sum(int(r["weight"]) for r in reasons)
    cats = {r["category"] for r in reasons}
    codes = {r["code"] for r in reasons}

    has_domain_struct_bl = bool(cats & {"domain", "structure", "blocklist"})
    has_field_content = bool(cats & {"field", "content"})

    # Anti-false-positive gates:
    # - Urgency words alone, or a login form alone, can NEVER yield scam or suspicious.
    only_urgency = codes <= {"urgency_phrase"}
    only_login_form = codes <= {"sensitive_fields_on_non_official"}

    if only_urgency or only_login_form:
        verdict = "safe"
    elif score >= 70 and has_domain_struct_bl and has_field_content:
        verdict = "scam"
    elif score >= 70 and "blocklist_hit" in codes:
        verdict = "scam"
    elif score >= 40 and has_domain_struct_bl:
        verdict = "suspicious"
    else:
        verdict = "safe"

    return {
        "verdict": verdict,
        "score": score,
        "reasons": reasons,
        "matched_brand": matched_brand,
        "official_domain": official_domain,
        "form_destinations": form_destinations,
        "sensitive_fields": detected_fields,
    }

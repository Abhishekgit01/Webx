"""Cursor Explain (Hover X-Ray + Link & Button X-Ray) — Step 5.

Two-tier explanation engine capped strictly at 2 short lines (<= 160 chars total):
- Tier 1: Instant 0 ms deterministic X-Ray for links, buttons, prices/units, and
  common web/privacy/finance/legal/checkout terms & acronyms.
- Tier 2: Local LLM fallback via Tier 0 ProviderRouter with strict JSON schema,
  in-memory (origin, text_hash) cache, and fail-soft extractive summary.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse


MAX_TOTAL_CHARS = 160
MAX_LINE_CHARS = 88

TRACKING_PARAMS = {
    "fbclid",
    "gclid",
    "ref",
    "mc_cid",
    "mc_eid",
}

IRREVERSIBLE_RE = re.compile(
    r"\b(submit|pay|purchase|place\s+order|buy\s+now|checkout|delete|remove\s+account|"
    r"subscribe|accept\s+all|agree\s+and\s+pay|confirm\s+payment|confirm\s+order)\b",
    re.IGNORECASE,
)

DOMAIN_IN_TEXT_RE = re.compile(
    r"\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|org|net|edu|gov|io|co|in|uk|de|app|dev|bank|example))\b",
    re.IGNORECASE,
)

PRICE_RE = re.compile(
    r"(?:USD|EUR|GBP|INR|Rs\.?|\$|€|£|₹)\s*[\d,]+(?:\.\d{1,2})?(?:\s*/\s*(?:mo|month|yr|year|kg|g|l|unit|pc))?",
    re.IGNORECASE,
)

TERM_GLOSSARY: dict[str, tuple[str, str, str]] = {
    "apr": ("Annual Percentage Rate (yearly borrowing cost)", "Includes interest rate plus standard loan fees.", "info"),
    "emi": ("Equated Monthly Installment", "Fixed monthly payment splitting principal + interest.", "info"),
    "gpc": ("Global Privacy Control signal", "Tells sites not to sell or share your personal data.", "none"),
    "ccpa": ("California Consumer Privacy Act", "Gives residents rights to know, delete & opt out of data sale.", "none"),
    "dpdp": ("Digital Personal Data Protection Act", "Requires clear consent and limits unnecessary data use.", "none"),
    "gdpr": ("General Data Protection Regulation", "EU privacy law requiring lawful basis and easy opt-out.", "none"),
    "auto-renew": ("Automatic recurring billing", "Renews & charges automatically unless canceled beforehand.", "caution"),
    "auto renew": ("Automatic recurring billing", "Renews & charges automatically unless canceled beforehand.", "caution"),
    "restocking fee": ("Return deduction fee", "Seller deducts a percentage when you return an item.", "caution"),
    "arbitration": ("Mandatory private dispute resolution", "Waives your right to sue in court or join class actions.", "caution"),
    "indemnify": ("Financial liability shift", "You agree to cover the company's legal losses or claims.", "caution"),
    "non-refundable": ("No money back after purchase", "Payments cannot be refunded once charged or activated.", "caution"),
    "third-party cookies": ("Cross-site tracking cookies", "Track your browsing across different websites for ads.", "info"),
    "sso": ("Single Sign-On", "Sign in using an existing account instead of a new password.", "none"),
    "oauth": ("Delegated account authorization", "Lets an app access limited data without sharing your password.", "none"),
    "2fa": ("Two-Factor Authentication", "Adds a second verification step beyond your password.", "none"),
    "sku": ("Stock Keeping Unit", "Store-specific product identifier for exact variant/model.", "none"),
    "mrp": ("Maximum Retail Price", "Highest legal retail price set by the manufacturer.", "none"),
    "cvv": ("Card Verification Value", "3- or 4-digit security code on your payment card.", "info"),
    "chargeback": ("Bank payment reversal", "Disputing a charge through your card issuer.", "info"),
    "binding": ("Legally enforceable agreement", "Creates obligations you cannot unilaterally undo.", "caution"),
}

EXPLAIN_JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "line1": {"type": "string"},
        "line2": {"type": "string"},
        "risk": {"type": "string", "enum": ["none", "info", "caution"]},
    },
    "required": ["line1", "line2", "risk"],
}


def _clip(text: str, limit: int) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(clean) <= limit:
        return clean
    return clean[: max(1, limit - 1)].rstrip() + "…"


def _enforce_two_line_cap(line1: str, line2: str) -> tuple[str, str]:
    l1 = _clip(line1, MAX_LINE_CHARS)
    remaining = max(24, MAX_TOTAL_CHARS - len(l1))
    l2 = _clip(line2, min(MAX_LINE_CHARS, remaining))
    if len(l1) + len(l2) > MAX_TOTAL_CHARS:
        l2 = _clip(l2, max(16, MAX_TOTAL_CHARS - len(l1)))
    return l1, l2


def strip_tracking_params(url: str) -> tuple[str, list[str]]:
    """Strip common tracking query parameters from a URL."""
    parsed = urlparse(url)
    if not parsed.query:
        return url, []
    kept: list[tuple[str, str]] = []
    stripped: list[str] = []
    for key, val in parse_qsl(parsed.query, keep_blank_values=True):
        kl = key.lower()
        if kl.startswith("utm_") or kl in TRACKING_PARAMS:
            stripped.append(key)
        else:
            kept.append((key, val))
    new_query = urlencode(kept, doseq=True)
    clean = urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, new_query, parsed.fragment))
    return clean, stripped


def _domains_match(claimed: str, actual: str) -> bool:
    c = claimed.lower().lstrip("www.")
    a = actual.lower().lstrip("www.")
    if not c or not a:
        return True
    return a == c or a.endswith("." + c)


def explain_link(text: str, href: str, page_url: str = "") -> dict[str, Any]:
    """Deterministic Link X-Ray: destination domain, spoof mismatch, tracking strip."""
    resolved = urljoin(page_url, href) if page_url else href
    parsed_href = urlparse(resolved)
    parsed_page = urlparse(page_url) if page_url else None
    dest_host = (parsed_href.hostname or "").lower()
    page_host = (parsed_page.hostname or "").lower() if parsed_page else ""

    if not dest_host and resolved.startswith(("mailto:", "tel:", "javascript:")):
        scheme = resolved.split(":", 1)[0]
        l1, l2 = _enforce_two_line_cap(f"Action link ({scheme}:)", _clip(text or resolved, 72))
        return {
            "type_label": "Link X-Ray",
            "line1": l1,
            "line2": l2,
            "risk": "caution" if scheme == "javascript" else "info",
            "tier": 1,
            "cached": False,
            "clean_url": None,
            "stripped_params": [],
            "irreversible": False,
            "mismatch_warning": False,
        }

    clean_url, stripped = strip_tracking_params(resolved)
    same_site = bool(page_host and (dest_host == page_host or dest_host.endswith("." + page_host)))
    dest_label = "Same site" if same_site else f"External site: {dest_host or 'unknown'}"

    mismatch_warning = False
    claimed_domains = DOMAIN_IN_TEXT_RE.findall(text or "")
    for claimed in claimed_domains:
        if dest_host and not _domains_match(claimed, dest_host):
            mismatch_warning = True
            break

    if mismatch_warning:
        line1 = f"Warning: Link text says {claimed_domains[0]}, goes to {dest_host}"
        line2 = "Possible spoof/phishing mismatch — verify before clicking."
        risk = "caution"
    else:
        line1 = dest_label
        if stripped:
            line2 = f"Stripped {len(stripped)} tracker(s) ({', '.join(stripped[:3])})"
            risk = "info"
        else:
            path_hint = parsed_href.path if parsed_href.path and parsed_href.path != "/" else ""
            line2 = f"Opens {dest_host}{path_hint}" if dest_host else "Opens destination link"
            risk = "info" if not same_site else "none"

    l1, l2 = _enforce_two_line_cap(line1, line2)
    return {
        "type_label": "Link X-Ray",
        "line1": l1,
        "line2": l2,
        "risk": risk,
        "tier": 1,
        "cached": False,
        "clean_url": clean_url if stripped else None,
        "stripped_params": stripped,
        "irreversible": False,
        "mismatch_warning": mismatch_warning,
    }


def explain_button(name: str, form_context: str = "", control_type: str = "button") -> dict[str, Any]:
    """Deterministic Button / Control X-Ray with irreversible action detection."""
    label = _clip(name or "Unnamed control", 55)
    combined = f"{label} {form_context}".strip()
    is_irreversible = bool(IRREVERSIBLE_RE.search(combined))

    if is_irreversible:
        line1 = f"Triggers '{label}'"
        line2 = "Irreversible action — asks before submitting"
        risk = "caution"
    else:
        ctx = f" in {form_context}" if form_context else ""
        line1 = f"Activates '{label}'{ctx}"
        line2 = "Safe UI/navigation action (reversible)."
        risk = "none"

    l1, l2 = _enforce_two_line_cap(line1, line2)
    return {
        "type_label": "Button X-Ray",
        "line1": l1,
        "line2": l2,
        "risk": risk,
        "tier": 1,
        "cached": False,
        "clean_url": None,
        "stripped_params": [],
        "irreversible": is_irreversible,
        "mismatch_warning": False,
    }


def explain_price(text: str) -> dict[str, Any] | None:
    """Normalize price/currency/unit context if element is primarily a price."""
    raw = str(text or "").strip()
    m = PRICE_RE.search(raw)
    if not m or len(raw) > 64:
        return None
    price_str = m.group(0)
    digits = re.sub(r"[^\d.]", "", price_str)
    if "₹" in price_str or "Rs" in price_str:
        note = "Indian Rupee amount (check GST/shipping at checkout)."
    elif "€" in price_str or "EUR" in price_str:
        note = "Euro amount (check VAT & delivery fees)."
    elif "£" in price_str or "GBP" in price_str:
        note = "British Pound amount (check VAT & delivery)."
    else:
        note = "Listed price (verify tax, shipping, or recurring billing)."
    l1, l2 = _enforce_two_line_cap(f"Price: {price_str} (numeric {digits or price_str})", note)
    return {
        "type_label": "Price X-Ray",
        "line1": l1,
        "line2": l2,
        "risk": "info",
        "tier": 1,
        "cached": False,
        "clean_url": None,
        "stripped_params": [],
        "irreversible": False,
        "mismatch_warning": False,
    }


def explain_term(text: str, title_attr: str = "") -> dict[str, Any] | None:
    """Instant gloss from local dictionary or <abbr title=...>."""
    raw = str(text or "").strip()
    lower = raw.lower()
    # Check exact or contained glossary terms (for short/medium phrases)
    if len(raw) <= 240:
        for term, (l1_raw, l2_raw, risk) in TERM_GLOSSARY.items():
            if re.search(rf"\b{re.escape(term)}\b", lower):
                l1, l2 = _enforce_two_line_cap(f"{term.upper() if len(term) <= 5 else term.title()}: {l1_raw}", l2_raw)
                return {
                    "type_label": "Term",
                    "line1": l1,
                    "line2": l2,
                    "risk": risk,
                    "tier": 1,
                    "cached": False,
                    "clean_url": None,
                    "stripped_params": [],
                    "irreversible": False,
                    "mismatch_warning": False,
                }
    if title_attr and len(raw) <= 32:
        l1, l2 = _enforce_two_line_cap(f"{raw}: {title_attr}", "Expanded abbreviation from page markup.")
        return {
            "type_label": "Term",
            "line1": l1,
            "line2": l2,
            "risk": "none",
            "tier": 1,
            "cached": False,
            "clean_url": None,
            "stripped_params": [],
            "irreversible": False,
            "mismatch_warning": False,
        }
    return None


@dataclass
class CursorExplainEngine:
    """Two-tier Cursor Explain engine with (origin, text_hash) cache."""

    router: Any = None
    _cache: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict)

    def explain(
        self,
        *,
        tag: str,
        text: str = "",
        role: str = "",
        href: str = "",
        page_url: str = "",
        form_context: str = "",
        title_attr: str = "",
        input_type: str = "",
    ) -> dict[str, Any]:
        t = (tag or "").lower()
        r = (role or "").lower()

        # Sensitive field guard: never explain password/payment inputs
        if input_type.lower() in {"password"}:
            l1, l2 = _enforce_two_line_cap("Protected password field", "Cursor Explain stays hidden on sensitive inputs.")
            return {
                "type_label": "Protected",
                "line1": l1,
                "line2": l2,
                "risk": "none",
                "tier": 1,
                "cached": False,
                "clean_url": None,
                "stripped_params": [],
                "irreversible": False,
                "mismatch_warning": False,
            }

        # Tier 1a: Link X-Ray
        if t == "a" and href:
            return explain_link(text, href, page_url)

        # Tier 1b: Button / Control X-Ray
        if t == "button" or r == "button" or (t == "input" and input_type.lower() in {"submit", "button", "reset"}):
            return explain_button(text, form_context=form_context, control_type=input_type or t)

        # Tier 1c: Price / unit X-Ray
        price_res = explain_price(text)
        if price_res is not None:
            return price_res

        # Tier 1d: Glossary / <abbr>
        term_res = explain_term(text, title_attr=title_attr)
        if term_res is not None:
            return term_res

        # Tier 2: Cached or Local LLM fallback with fail-soft extractive summary
        origin = urlparse(page_url).netloc or "local"
        text_norm = re.sub(r"\s+", " ", text or "").strip()
        text_hash = hashlib.sha256(text_norm.encode("utf-8")).hexdigest()[:16]
        cache_key = (origin, text_hash)
        if cache_key in self._cache:
            cached_res = dict(self._cache[cache_key])
            cached_res["cached"] = True
            return cached_res

        res = self._explain_tier2(text_norm, tag=t, role=r)
        self._cache[cache_key] = dict(res)
        return res

    def _explain_tier2(self, text: str, tag: str = "", role: str = "") -> dict[str, Any]:
        if self.router is not None and text:
            try:
                messages = [
                    {
                        "role": "system",
                        "content": (
                            "Explain the web snippet in 2 ultra-short plain-language lines "
                            "(total <= 150 chars). Flag traps/fees/waivers as risk=caution."
                        ),
                    },
                    {"role": "user", "content": text[:600]},
                ]
                out = self.router.generate_structured(
                    messages,
                    EXPLAIN_JSON_SCHEMA,
                    max_tokens=80,
                    timeout=4.0,
                )
                l1, l2 = _enforce_two_line_cap(out.get("line1", ""), out.get("line2", ""))
                risk = out.get("risk", "info")
                if risk not in {"none", "info", "caution"}:
                    risk = "info"
                if l1:
                    return {
                        "type_label": "Clause Explain",
                        "line1": l1,
                        "line2": l2,
                        "risk": risk,
                        "tier": 2,
                        "cached": False,
                        "clean_url": None,
                        "stripped_params": [],
                        "irreversible": False,
                        "mismatch_warning": False,
                    }
            except Exception:
                pass

        # Fail-soft deterministic 2-line extractive summary
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
        if len(sentences) >= 2:
            l1, l2 = _enforce_two_line_cap(sentences[0], sentences[1])
        elif sentences:
            s = sentences[0]
            l1, l2 = _enforce_two_line_cap(s[:78], s[78:] if len(s) > 78 else f"Element: {role or tag or 'text'}")
        else:
            l1, l2 = _enforce_two_line_cap(f"Page {role or tag or 'element'}", "No additional description available.")

        caution_hit = bool(re.search(r"\b(fee|penalty|auto-?renew|waive|arbitration|cancel|binding)\b", text, re.I))
        return {
            "type_label": "Clause Explain",
            "line1": l1,
            "line2": l2,
            "risk": "caution" if caution_hit else "info",
            "tier": 2,
            "cached": False,
            "clean_url": None,
            "stripped_params": [],
            "irreversible": False,
            "mismatch_warning": False,
        }

"""Semantic form autopilot with strict sensitive-control refusal (Step 3)."""

from __future__ import annotations

import re
from typing import Any

PROFILE_FIELDS: list[str] = [
    "full_name",
    "first_name",
    "last_name",
    "email",
    "phone",
    "organization",
    "role",
    "city",
    "postal_code",
    "country",
    "website",
    "github",
    "linkedin",
    "bio_notes",
]

DEMO_PROFILE: dict[str, str] = {
    "full_name": "Aarav Sharma",
    "first_name": "Aarav",
    "last_name": "Sharma",
    "email": "aarav.sharma@example.com",
    "phone": "+91 98765 43210",
    "organization": "WebX Labs",
    "role": "Senior Systems Engineer",
    "city": "Bengaluru",
    "postal_code": "560001",
    "country": "India",
    "website": "https://aaravsharma.dev",
    "github": "https://github.com/aaravsharma",
    "linkedin": "https://linkedin.com/in/aaravsharma",
    "bio_notes": "Building safe, reliable web automation and developer tools.",
}

_HINT_ATTRS: tuple[str, ...] = (
    "label",
    "aria_label",
    "aria-label",
    "placeholder",
    "name",
    "id",
    "autocomplete",
)

_SENSITIVE_TYPES: frozenset[str] = frozenset({"password", "hidden"})

_SENSITIVE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"password", re.I),
    re.compile(r"passcode", re.I),
    re.compile(r"one\s*time\s*code|\botp\b|verification\s+code|authentication\s+code|security\s+code", re.I),
    re.compile(r"\bcc\s+(?:number|csc|exp)\b", re.I),
    re.compile(r"\b(?:credit\s+card|creditcard|card\s+number|cardnumber)\b", re.I),
    re.compile(r"\b(?:cvv\d*|cvc\d*|ssn)\b", re.I),
    re.compile(r"\bsocial\s+security\b", re.I),
)

_POSTAL_PIN_EXEMPTION_RE = re.compile(
    r"\b(?:pin\s+code|pincode|postal\s+pin|pin\s+postal|zip\s+pin)\b", re.I
)
_POSTAL_CONTEXT_RE = re.compile(r"\bpostal\b", re.I)
_BANK_PIN_CONTEXT_RE = re.compile(
    r"\b(?:bank|atm|card|debit|credit|security|login|unlock|pass)\b", re.I
)
_PIN_WORD_RE = re.compile(r"\bpin\b", re.I)

_GENERIC_NAME_EXCLUSIONS_RE = re.compile(
    r"\b(?:"
    r"username|user\s+name|login\s+name|screen\s+name|nick\s*name|"
    r"middle\s*name|file\s*name|domain\s+name|project\s+name|team\s+name|"
    r"product\s+name|account\s+name|card\s+name|cardholder\s+name|bank\s+name|"
    r"street\s+name|city\s+name|pet\s+name|company|org|organization|organisation|"
    r"employer|school|college|university|institution|country|user"
    r")\b",
    re.I,
)

_PAGE_TITLE_EXCLUSIONS_RE = re.compile(
    r"\b(?:page|article|post|blog|document|doc|book|video|project|seo|meta|section|heading)\s+title\b"
    r"|\bpagetitle\b",
    re.I,
)


def _normalize_text(text: str) -> str:
    """Normalize camelCase, hyphens, underscores, and punctuation to lowercase space-separated tokens."""
    if not text:
        return ""
    s = str(text)
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", s)
    s = re.sub(r"\be[-_\s]*mail\b", "email", s, flags=re.I)
    s = re.sub(r"[^a-z0-9]+", " ", s.lower())
    return re.sub(r"\s+", " ", s).strip()


def _control_hints(control: dict[str, Any]) -> list[str]:
    """Return non-empty text hints from standard control attributes."""
    hints: list[str] = []
    seen: set[str] = set()
    for attr in _HINT_ATTRS:
        val = control.get(attr)
        if val is None:
            continue
        text = str(val).strip()
        if text and text not in seen:
            seen.add(text)
            hints.append(text)
    return hints


def is_sensitive_control(control: dict[str, Any]) -> bool:
    """Return True if the control is a sensitive input that must never be autofilled."""
    if not isinstance(control, dict):
        return False

    ctrl_type = str(control.get("type") or "").strip().lower()
    if ctrl_type in _SENSITIVE_TYPES:
        return True

    combined = " ".join(_control_hints(control))
    if not combined:
        return False

    norm = _normalize_text(combined)
    for rx in _SENSITIVE_PATTERNS:
        if rx.search(norm):
            return True

    # Allow postal PIN codes ("pin code", "pincode", "postal ... pin") while blocking bank/security PINs.
    norm_for_pin = _POSTAL_PIN_EXEMPTION_RE.sub(" ", norm)
    if _PIN_WORD_RE.search(norm_for_pin):
        if _POSTAL_CONTEXT_RE.search(norm) and not _BANK_PIN_CONTEXT_RE.search(norm):
            return False
        return True

    return False


# Ordered from high-specificity multi-word / platform rules to generic fallbacks.
_RULES: tuple[tuple[str, re.Pattern[str], float, re.Pattern[str] | None], ...] = (
    # Platform-specific URLs/profiles before generic "url" / "name"
    (
        "github",
        re.compile(r"\bgit\s*hub\s+(?:profile|url|link|handle|username)\b", re.I),
        0.96,
        None,
    ),
    ("github", re.compile(r"\bgit\s*hub\b", re.I), 0.94, None),
    (
        "linkedin",
        re.compile(r"\blinked\s*in\s+(?:profile|url|link|handle|username)\b", re.I),
        0.96,
        None,
    ),
    ("linkedin", re.compile(r"\blinked\s*in\b", re.I), 0.94, None),
    # Specific person-name fields before generic "name"
    (
        "first_name",
        re.compile(r"\b(?:first\s*name|given\s*name|fname)\b", re.I),
        0.95,
        None,
    ),
    (
        "last_name",
        re.compile(r"\b(?:last\s*name|family\s*name|surname|lname)\b", re.I),
        0.95,
        None,
    ),
    (
        "full_name",
        re.compile(
            r"\b(?:applicant\s+name|candidate\s+name|full\s*name|your\s+name)\b",
            re.I,
        ),
        0.94,
        None,
    ),
    # Contact fields
    ("email", re.compile(r"\bemail\s+address\b", re.I), 0.96, None),
    ("email", re.compile(r"\bemail\b", re.I), 0.93, None),
    (
        "phone",
        re.compile(
            r"\b(?:mobile\s+no|mobile\s+number|phone\s+number|contact\s+number|"
            r"whats\s*app\s+number|telephone|whats\s*app)\b",
            re.I,
        ),
        0.94,
        None,
    ),
    ("phone", re.compile(r"\b(?:mobile|phone|tel)\b", re.I), 0.90, None),
    # Postal code (including pin code / pincode)
    (
        "postal_code",
        re.compile(
            r"\b(?:pin\s*code|postal\s+pin|zip\s*code|postal\s*code|post\s*code)\b",
            re.I,
        ),
        0.95,
        None,
    ),
    ("postal_code", re.compile(r"\bzip\b", re.I), 0.88, None),
    # High-specificity long-form prompts before single-word role/organization
    (
        "bio_notes",
        re.compile(r"\b(?:why\s+do\s+you\s+want|cover\s+letter)\b", re.I),
        0.90,
        None,
    ),
    # HTML autocomplete="organization-title" maps to role rather than organization
    (
        "role",
        re.compile(r"\borganization\s+title\b|\bjob\s+title\b|\bdesignation\b", re.I),
        0.93,
        None,
    ),
    # Organization (before generic "name" fallback)
    (
        "organization",
        re.compile(
            r"\b(?:company|organization|organisation|org|college|university|"
            r"school|institution|employer)\s+name\b",
            re.I,
        ),
        0.93,
        None,
    ),
    (
        "organization",
        re.compile(
            r"\b(?:organization|organisation|company|college|institution|"
            r"university|school|employer|org)\b",
            re.I,
        ),
        0.89,
        None,
    ),
    # Role
    ("role", re.compile(r"\b(?:role|position)\b", re.I), 0.88, None),
    # Location
    (
        "city",
        re.compile(r"\b(?:address\s+level2|home\s*town|city|town)\b", re.I),
        0.90,
        None,
    ),
    (
        "country",
        re.compile(r"\b(?:country\s+name|country|nation)\b", re.I),
        0.91,
        None,
    ),
    # Website (specific before generic "url")
    (
        "website",
        re.compile(
            r"\b(?:personal\s+site|web\s*site|portfolio|home\s*page)\b",
            re.I,
        ),
        0.90,
        None,
    ),
    # Bio / notes
    (
        "bio_notes",
        re.compile(r"\b(?:bio|notes?|about|summary|comments?|message)\b", re.I),
        0.84,
        None,
    ),
    # Generic fallbacks
    ("role", re.compile(r"\btitle\b", re.I), 0.75, _PAGE_TITLE_EXCLUSIONS_RE),
    ("website", re.compile(r"\burl\b", re.I), 0.72, None),
    ("full_name", re.compile(r"\bname\b", re.I), 0.72, _GENERIC_NAME_EXCLUSIONS_RE),
)


def match_control_to_profile(
    control: dict[str, Any],
    profile: dict[str, Any],
) -> dict[str, Any] | None:
    """Match a form control to a non-empty profile field using semantic synonyms."""
    if not isinstance(control, dict) or not isinstance(profile, dict):
        return None
    if is_sensitive_control(control):
        return None

    hints = _control_hints(control)
    if not hints:
        return None

    combined_norm = _normalize_text(" ".join(hints))
    if not combined_norm:
        return None

    for field, pattern, confidence, exclusion in _RULES:
        if not pattern.search(combined_norm):
            continue
        if exclusion is not None and exclusion.search(combined_norm):
            continue

        raw_value = profile.get(field)
        if raw_value is None or str(raw_value).strip() == "":
            return None

        matched_on = ""
        for hint in hints:
            hint_norm = _normalize_text(hint)
            if pattern.search(hint_norm) and (
                exclusion is None or not exclusion.search(hint_norm)
            ):
                matched_on = hint
                break
        if not matched_on:
            matched_on = hints[0]

        return {
            "profile_field": field,
            "value": str(raw_value),
            "matched_on": matched_on,
            "confidence": confidence,
        }

    return None


def _summarize_control(control: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Build a plan entry retaining control metadata without clobbering extra keys."""
    entry: dict[str, Any] = {"control": dict(control), **extra}
    for key in ("ref", "selector", "id", "name", "label", "type"):
        if key in control and key not in entry:
            entry[key] = control[key]
    return entry


def build_fill_plan(
    controls: list[dict[str, Any]],
    profile: dict[str, Any],
    url: str = "",
) -> dict[str, Any]:
    """Build a safe autofill plan separating mappings, skipped sensitive controls, and unmapped controls."""
    mappings: list[dict[str, Any]] = []
    skipped_sensitive: list[dict[str, Any]] = []
    unmapped: list[dict[str, Any]] = []

    for control in controls or []:
        if not isinstance(control, dict):
            continue
        if is_sensitive_control(control):
            skipped_sensitive.append(
                _summarize_control(control, reason="sensitive_control")
            )
            continue

        match = match_control_to_profile(control, profile)
        if match is not None:
            mappings.append(_summarize_control(control, **match))
        else:
            unmapped.append(_summarize_control(control, reason="no_match"))

    return {
        "url": url,
        "mappings": mappings,
        "skipped_sensitive": skipped_sensitive,
        "unmapped": unmapped,
        "requires_submit_approval": True,
    }

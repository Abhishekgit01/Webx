"""Shared PII detection and redaction for cloud-egress and local-memory boundaries."""

from __future__ import annotations

import re

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
# Candidate digit runs with common phone separators; validated by digit count below.
PHONE_CANDIDATE_RE = re.compile(r"(?<![\w.])(?:\+?\d|\(\d)[\d\s().-]{6,}\d(?!\w)")
SECRET_WORD_RE = re.compile(r"\b(?:password|passwd|pwd|cvv|csc|pin|secret|token|ssn)\b", re.I)
SECRET_ASSIGN_RE = re.compile(
    r"\b(?:password|passwd|pwd|cvv|csc|pin|secret|token|ssn)\b\s*[:=]\s*\S+",
    re.I,
)


def _is_phone_candidate(value: str) -> bool:
    digits = re.sub(r"\D", "", value)
    return 10 <= len(digits) <= 15


def contains_sensitive_pii(text: str) -> bool:
    """Return True when text contains an email, phone number, or secret keyword/value."""
    s = str(text or "")
    if not s:
        return False
    if EMAIL_RE.search(s) or SECRET_WORD_RE.search(s):
        return True
    return any(_is_phone_candidate(m.group(0)) for m in PHONE_CANDIDATE_RE.finditer(s))


def redact_pii(text: str) -> str:
    """Replace email addresses, phone numbers, and secret assignments with placeholders."""
    s = str(text or "")
    if not s:
        return ""
    s = EMAIL_RE.sub("[REDACTED_EMAIL]", s)
    s = PHONE_CANDIDATE_RE.sub(
        lambda m: "[REDACTED_PHONE]" if _is_phone_candidate(m.group(0)) else m.group(0),
        s,
    )
    s = SECRET_ASSIGN_RE.sub("[REDACTED]", s)
    return s


contains_pii = contains_sensitive_pii

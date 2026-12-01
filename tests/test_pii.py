"""PII detection/redaction tests for cloud-egress and local-memory boundaries."""

from __future__ import annotations

import sqlite3

from webx.memory_store import LocalMemoryStore
from webx.pii import contains_sensitive_pii, redact_pii


def test_detects_and_redacts_email_phone_and_secret():
    samples = [
        "Email aarav@example.com about the order.",
        "Call +91 98765 43210 after lunch.",
        "Phone: (555) 123-4567",
        "Use 9876543210 for verification.",
        "password=supersecret123",
    ]
    for text in samples:
        assert contains_sensitive_pii(text) is True, text
        clean = redact_pii(text)
        assert contains_sensitive_pii(clean) is False or "[REDACTED" in clean, clean
    assert redact_pii("Email aarav@example.com") == "Email [REDACTED_EMAIL]"
    assert redact_pii("Call +91 98765 43210") == "Call [REDACTED_PHONE]"
    assert "supersecret123" not in redact_pii("password=supersecret123")


def test_does_not_flag_plain_words_dates_or_prices():
    for text in (
        "Shared phone number for the profile",
        "Delivery on 2026-12-01 costs ₹18,990",
        "Compared headphones and saved the receipt",
    ):
        assert contains_sensitive_pii(text) is False, text
        assert redact_pii(text) == text


def test_memory_store_never_persists_raw_email_phone_or_password(tmp_path):
    db_path = tmp_path / "mem.db"
    store = LocalMemoryStore(db_path=db_path)
    store.record(
        title="Checkout for aarav@example.com",
        url="https://shop.example/pay?phone=9876543210",
        domain="shop.example",
        kind="checkout",
        summary="Paid with +91 98765 43210 and password=supersecret123",
        shared_fields=["aarav@example.com", "+91 98765 43210", "phone", "password"],
    )
    hits = store.search("checkout")
    assert len(hits) == 1
    hit = hits[0]
    assert "aarav@example.com" not in hit["title"]
    assert "9876543210" not in hit["url"]
    assert "9876543210" not in hit["summary"] and "supersecret123" not in hit["summary"]
    assert "phone" in hit["shared_fields"]
    assert "password" not in hit["shared_fields"]

    with sqlite3.connect(db_path) as conn:
        dump = "\n".join(conn.iterdump())
    for raw in ("aarav@example.com", "9876543210", "98765 43210", "supersecret123"):
        assert raw not in dump, raw

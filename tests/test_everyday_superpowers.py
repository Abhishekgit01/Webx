"""Unit tests for Step 4 Everyday Superpowers: Task Mode, Form Autopilot, and Trap & GPC Shield."""

from __future__ import annotations

import json
from pathlib import Path

from webx.form_autopilot import DEMO_PROFILE, PROFILE_FIELDS, build_fill_plan
from webx.task_mode import rank_answers_across_pages
from webx.trap_shield import scan_page_traps


ROOT = Path(__file__).resolve().parent.parent


def test_task_mode_multi_page_ranking_and_documents() -> None:
    policy_html = """
    <html>
      <head><title>Booking &amp; Cancellation Policy</title></head>
      <body>
        <nav><a href="/">Home</a> <a href="/help">Cancellation Fee &amp; Deadline</a></nav>
        <aside><p>Promoted travel insurance offer for 2026.</p></aside>
        <main>
          <h1>Help Center</h1>
          <h2>Cancellation &amp; Refund Policy</h2>
          <p>Cancellations made within 48 hours of booking qualify for a full refund with a $15 processing fee.</p>
          <p>Standard support hours are Monday through Friday.</p>
          <h2>Required Documents</h2>
          <ul>
            <li>Government photo ID or passport</li>
            <li>Original booking receipt</li>
          </ul>
        </main>
        <footer><p>Copyright 2026 Shop Example. Cancellation terms apply.</p></footer>
      </body>
    </html>
    """
    faq_html = """
    <html>
      <head><title>Shipping FAQ</title></head>
      <body>
        <main>
          <h1>Shipping FAQ</h1>
          <p>Orders ship within 3 business days via standard ground courier.</p>
          <p>Tracking numbers are emailed once your parcel leaves the warehouse.</p>
        </main>
      </body>
    </html>
    """
    pages = [
        {"url": "https://shop.example/help", "title": "Booking & Cancellation Policy", "tab_id": 1, "html": policy_html},
        {"url": "https://shop.example/faq", "title": "Shipping FAQ", "tab_id": 2, "html": faq_html},
    ]

    cits = rank_answers_across_pages("What is the cancellation fee and deadline?", pages, top_k=3)
    assert cits, "Expected at least one citation"
    top = cits[0]
    assert "48 hours" in top["quote"]
    assert "$15 processing fee" in top["quote"]
    assert top["confidence"] in ("high", "medium")
    assert "deadline" in top["matched_signals"]
    assert "fee" in top["matched_signals"]
    for c in cits:
        assert "Copyright 2026" not in c["quote"]
        assert "Promoted travel insurance" not in c["quote"]

    doc_cits = rank_answers_across_pages("What documents are required?", pages, top_k=3)
    assert doc_cits
    doc_quotes = " ".join(c["quote"] for c in doc_cits[:2])
    assert "Government photo ID or passport" in doc_quotes or "Original booking receipt" in doc_quotes


def test_form_autopilot_synonym_matching_and_sensitive_refusal() -> None:
    assert len(PROFILE_FIELDS) == 14
    controls = [
        {"ref": "ap-1", "label": "Applicant Name", "type": "text", "name": "applicant"},
        {"ref": "ap-2", "label": "Mobile No.", "type": "tel", "name": "contact"},
        {"ref": "ap-3", "label": "Pin Code", "type": "text", "name": "pincode"},
        {"ref": "ap-4", "label": "Institution/Company", "type": "text", "name": "org"},
        {"ref": "ap-5", "label": "GitHub Profile", "type": "url", "name": "gh"},
        {"ref": "ap-6", "label": "Email", "type": "email", "name": "mail"},
        {"ref": "ap-7", "label": "Role", "type": "text", "name": "position"},
        {"ref": "ap-8", "label": "About / Bio Notes", "type": "textarea", "name": "about"},
        {"ref": "ap-9", "label": "Account Password", "type": "password", "autocomplete": "current-password", "name": "pw"},
        {"ref": "ap-10", "label": "Card Number", "type": "text", "autocomplete": "cc-number", "name": "cardnumber"},
        {"ref": "ap-11", "label": "CVV", "type": "text", "name": "cvv"},
    ]

    plan = build_fill_plan(controls, DEMO_PROFILE, url="https://apply.example/form")
    assert plan["requires_submit_approval"] is True

    by_ref = {m["ref"]: m["profile_field"] for m in plan["mappings"]}
    assert by_ref == {
        "ap-1": "full_name",
        "ap-2": "phone",
        "ap-3": "postal_code",
        "ap-4": "organization",
        "ap-5": "github",
        "ap-6": "email",
        "ap-7": "role",
        "ap-8": "bio_notes",
    }

    skipped_refs = {s["ref"] for s in plan["skipped_sensitive"]}
    assert skipped_refs == {"ap-9", "ap-10", "ap-11"}
    for s_ref in skipped_refs:
        assert s_ref not in by_ref


def test_trap_shield_detection_and_gpc_observation_wording() -> None:
    html = """
    <html>
      <body>
        <div id="cookie-banner" role="dialog">
          <p>We use cookies and trackers.</p>
          <button id="reject-cookies">Reject all</button>
        </div>
        <form>
          <label><input type="checkbox" checked name="newsletter" /> Subscribe to marketing emails</label>
          <label><input type="checkbox" checked name="warranty" /> Add $12 protection plan</label>
          <p>Subscription auto-renews monthly and you will be automatically billed $19.99 after 7 days unless cancelled.</p>
          <small>A $4.95 convenience fee applies.</small>
          <button type="button">No thanks, I hate saving money</button>
        </form>
      </body>
    </html>
    """
    res = scan_page_traps(html, url="https://checkout.example/cart", gpc_enabled=True)
    assert res["pre_ticked_count"] == 2
    assert res["clause_count"] >= 2
    assert res["confirmshaming_count"] >= 1
    assert res["cookie_banner"]["present"] is True
    assert "Reject all" in res["cookie_banner"]["reject_buttons"]

    categories = {t["category"] for t in res["traps"]}
    assert {"pre_ticked", "auto_renewal", "hidden_fee", "confirmshaming"}.issubset(categories)

    obs = res["gpc_audit"]["observation"].lower()
    assert "observed behavior" in obs
    for forbidden in ("illegal", "violates", "gdpr violation", "non-compliant", "unlawful"):
        assert forbidden not in obs


def test_gpc_rule_and_manifest_wiring() -> None:
    gpc_path = ROOT / "webx-extension" / "rules" / "gpc.json"
    rules = json.loads(gpc_path.read_text(encoding="utf-8"))
    assert isinstance(rules, list) and len(rules) >= 1
    rule = rules[0]
    assert rule["action"]["type"] == "modifyHeaders"
    headers = rule["action"]["requestHeaders"]
    assert any(h["header"] == "Sec-GPC" and h["operation"] == "set" and h["value"] == "1" for h in headers)

    manifest_path = ROOT / "webx-extension" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    cs = manifest["content_scripts"]
    assert any(
        entry.get("world") == "MAIN" and "gpc_inject.js" in entry.get("js", [])
        for entry in cs
    )
    dnr = manifest["declarative_net_request"]["rule_resources"]
    assert any(r.get("id") == "gpc" and r.get("path") == "rules/gpc.json" and r.get("enabled") is True for r in dnr)


def test_guardian_sourcepoint_modal_targets_no_thank_you() -> None:
    html = """
    <html>
      <body>
        <div id="sp_message_container_123" role="dialog" class="sp_message">
          <div id="notice">
            <h2>It's your choice</h2>
            <p>We and our partners use cookies and personal data to deliver services and measure ads.</p>
            <button type="button" title="Yes, I accept">Yes, I accept</button>
            <button type="button" title="No, thank you">No, thank you</button>
            <button type="button" title="Manage cookies">Manage cookies</button>
          </div>
        </div>
      </body>
    </html>
    """
    res = scan_page_traps(html, url="https://www.theguardian.com/", gpc_enabled=True)
    banner = res["cookie_banner"]
    assert banner["present"] is True
    assert "No, thank you" in banner["reject_buttons"]
    assert "Yes, I accept" not in banner["reject_buttons"]

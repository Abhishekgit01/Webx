"""Unit tests for Step 5: Cursor Explain, Smart Page Brief, and Bridge Guard."""

from __future__ import annotations

from pathlib import Path

from webx.cursor_explain import CursorExplainEngine, MAX_TOTAL_CHARS
from webx.page_brief import generate_page_brief


ROOT = Path(__file__).resolve().parent.parent


class _StubRouter:
    def __init__(self, payload: dict | None = None, should_fail: bool = False):
        self.payload = payload or {}
        self.should_fail = should_fail
        self.calls = 0

    def generate_structured(self, messages, json_schema, max_tokens=80, timeout=4.0):
        self.calls += 1
        if self.should_fail:
            raise RuntimeError("Ollama offline")
        return self.payload


def test_link_xray_strips_trackers_and_flags_spoof_mismatch():
    engine = CursorExplainEngine()

    # Tracked external link
    clean_res = engine.explain(
        tag="a",
        text="Read quarterly report",
        href="https://partner.example.com/report?id=42&utm_source=newsletter&fbclid=abc123&gclid=xyz",
        page_url="https://shop.local/deals",
    )
    assert clean_res["type_label"] == "Link X-Ray"
    assert "External site: partner.example.com" in clean_res["line1"]
    assert clean_res["clean_url"] == "https://partner.example.com/report?id=42"
    assert set(clean_res["stripped_params"]) == {"utm_source", "fbclid", "gclid"}
    assert clean_res["mismatch_warning"] is False
    assert len(clean_res["line1"]) + len(clean_res["line2"]) <= MAX_TOTAL_CHARS

    # Mismatched anchor text vs href (phishing/spoof warning)
    spoof_res = engine.explain(
        tag="a",
        text="Sign in to mybank.com",
        href="https://evil.example/login?utm_medium=email",
        page_url="https://mail.local/inbox",
    )
    assert spoof_res["mismatch_warning"] is True
    assert spoof_res["risk"] == "caution"
    assert "evil.example" in spoof_res["line1"]
    assert "spoof" in spoof_res["line2"].lower() or "phishing" in spoof_res["line2"].lower()


def test_button_xray_flags_irreversible_vs_safe():
    engine = CursorExplainEngine()

    risky = engine.explain(tag="button", text="Place Order & Pay", form_context="checkout")
    assert risky["type_label"] == "Button X-Ray"
    assert risky["irreversible"] is True
    assert risky["risk"] == "caution"
    assert "Irreversible action" in risky["line2"]

    safe = engine.explain(tag="button", text="Next Page", form_context="catalog")
    assert safe["irreversible"] is False
    assert safe["risk"] == "none"


def test_glossary_and_tier2_llm_fallback_cache_and_fail_soft():
    router = _StubRouter(
        payload={
            "line1": "Subscription renews monthly unless canceled 48h prior. " * 3,
            "line2": "Early termination incurs a $25 administrative fee. " * 3,
            "risk": "caution",
        }
    )
    engine = CursorExplainEngine(router=router)

    # Tier 1 glossary
    gloss = engine.explain(tag="span", text="APR")
    assert gloss["tier"] == 1
    assert "Annual Percentage Rate" in gloss["line1"]
    assert len(gloss["line1"]) + len(gloss["line2"]) <= MAX_TOTAL_CHARS

    # Tier 2 LLM fallback with strict 2-line cap + cache
    clause = "All disputes shall be resolved exclusively via private panel outside public courts."
    first = engine.explain(tag="p", text=clause, page_url="https://terms.example.com/eula")
    assert first["tier"] == 2
    assert first["cached"] is False
    assert first["risk"] == "caution"
    assert len(first["line1"]) + len(first["line2"]) <= MAX_TOTAL_CHARS
    assert router.calls == 1

    second = engine.explain(tag="p", text=clause, page_url="https://terms.example.com/eula")
    assert second["cached"] is True
    assert router.calls == 1

    # Fail-soft when router fails/offline
    offline_engine = CursorExplainEngine(router=_StubRouter(should_fail=True))
    fallback = offline_engine.explain(
        tag="p",
        text="You will be charged a $25 cancellation fee if you cancel within 14 days.",
        page_url="https://example.org/policy",
    )
    assert fallback["tier"] == 2
    assert fallback["risk"] == "caution"
    assert "$25 cancellation fee" in fallback["line1"]
    assert len(fallback["line1"]) + len(fallback["line2"]) <= MAX_TOTAL_CHARS


def test_smart_page_brief_types_and_context_pills():
    search_html = """
    <html><head><title>Washing Machine 7kg</title></head><body>
      <h1>Results for washing machine 7kg</h1>
      <p>Compare top front-load washers with verified ratings and warranty coverage.</p>
      <div class="product-card">Model A</div>
      <div class="product-card">Model B</div>
      <div class="product-card">Model C</div>
      <div class="product-card">Model D</div>
    </body></html>
    """
    search_brief = generate_page_brief("https://shop.local/search?k=washing+machine+7kg", search_html)
    assert search_brief["page_type"] == "Product Search"
    assert 1 <= len(search_brief["tldr_lines"]) <= 3
    pill_ids = [p["id"] for p in search_brief["pills"]]
    assert "compare_search" in pill_ids
    assert "toggle_explain" in pill_ids

    form_traps_html = """
    <html><head><title>Checkout & Register</title></head><body>
      <h1>Complete your registration</h1>
      <p>Fill out your contact details below to finish your order.</p>
      <form>
        <input name="full_name" type="text">
        <input name="email" type="email">
        <input name="phone" type="tel">
        <input name="city" type="text">
        <label><input type="checkbox" checked> Auto-renew my subscription monthly</label>
        <button></button>
      </form>
    </body></html>
    """
    form_brief = generate_page_brief("https://store.local/checkout", form_traps_html)
    assert form_brief["page_type"] == "Checkout / Traps"
    fp_ids = [p["id"] for p in form_brief["pills"]]
    assert "autofill_form" in fp_ids
    assert "disarm_traps" in fp_ids
    assert "heal_a11y" in fp_ids
    assert "toggle_explain" in fp_ids

    policy_html = """
    <html><head><title>Cancellation Policy</title></head><body>
      <h1>Cancellation and Refund Policy</h1>
      <p>Orders may be canceled within 14 days of purchase for a partial refund.</p>
      <p>A $25 cancellation fee applies after dispatch.</p>
    </body></html>
    """
    policy_brief = generate_page_brief("https://store.local/policy", policy_html)
    assert policy_brief["page_type"] == "Article / Policy"
    assert len(policy_brief["tldr_lines"]) >= 2


def test_gpc_inject_and_overlay_bridge_guarded_to_localhost():
    gpc_js = (ROOT / "webx-extension" / "gpc_inject.js").read_text(encoding="utf-8")
    overlay_js = (ROOT / "webx-extension" / "overlay.js").read_text(encoding="utf-8")

    assert 'host === "127.0.0.1"' in gpc_js
    assert 'host === "localhost"' in gpc_js
    assert 'isLocalTestHost && typeof window !== "undefined" && !window.__webxOverlay' in gpc_js

    assert 'location.hostname === "127.0.0.1"' in overlay_js
    assert 'location.hostname === "localhost"' in overlay_js
    assert "if (isLocalTestHost)" in overlay_js

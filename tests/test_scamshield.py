"""Unit and Python/JS parity tests for Scam Shield."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from webx.family_alert import build_alert_message, send_family_alert
from webx.scamshield import load_rules, registrable_domain, score_page

ROOT = Path(__file__).resolve().parent.parent
JS_SCANNER = ROOT / "webx-extension" / "scamshield_scanner.js"
EXT_RULES = ROOT / "webx-extension" / "data" / "scam_rules.json"


def _run_js_scorer(fixture: dict) -> dict:
    rules = load_rules()
    script = (
        f"const {{ scorePageData }} = require({json.dumps(str(JS_SCANNER))});\n"
        f"const rules = {json.dumps(rules)};\n"
        f"const input = {json.dumps(fixture)};\n"
        "console.log(JSON.stringify(scorePageData(input, rules)));\n"
    )
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(proc.stdout)


def test_rules_synced_with_extension():
    assert EXT_RULES.is_file()
    assert json.loads(EXT_RULES.read_text(encoding="utf-8")) == load_rules()


def test_registrable_domain_public_suffix():
    tlds = set(load_rules()["two_part_tlds"])
    assert registrable_domain("login.onlinesbi.sbi", tlds) == "onlinesbi.sbi"
    assert registrable_domain("retail.sbi.co.in", tlds) == "sbi.co.in"
    assert registrable_domain("eportal.incometax.gov.in", tlds) == "incometax.gov.in"
    assert registrable_domain("sbi-kyc.evil.xyz", tlds) == "evil.xyz"


def test_urgency_only_and_login_only_never_scam_or_suspicious():
    res_urg = score_page(
        url="https://news-blog.example.com/article",
        text="Your KYC expiring soon, last date today to claim cashback!",
        blocklist=set(),
    )
    assert res_urg["verdict"] == "safe"

    res_login = score_page(
        url="https://myportal.example.com/login",
        html='<form action="/auth"><input type="password" name="current-password" /><input name="otp" /></form>',
        blocklist=set(),
    )
    assert res_login["verdict"] == "safe"


def test_lookalike_domain_otp_off_origin_is_scam():
    res = score_page(
        url="https://sbi-kyc-update.xyz/verify",
        html=(
            "<html><body><p>Your SBI KYC expiring today, account will be blocked.</p>"
            '<form action="https://collect-data.top/steal" method="post">'
            '<input name="otp" placeholder="Enter OTP" />'
            "</form></body></html>"
        ),
        blocklist=set(),
    )
    assert res["verdict"] == "scam"
    assert res["score"] >= 70
    assert res["matched_brand"] == "SBI"
    assert "collect-data.top" in res["form_destinations"]


def test_official_domain_with_login_is_safe():
    res = score_page(
        url="https://retail.onlinesbi.sbi/retail/login.htm",
        html=(
            "<html><body><p>KYC update notice</p>"
            '<form action="https://retail.onlinesbi.sbi/auth"><input name="otp" /><input type="password" /></form>'
            "</body></html>"
        ),
        blocklist=set(),
    )
    assert res["verdict"] == "safe"
    assert res["score"] == 0


def test_punycode_homoglyph_and_indic_urgency_detected():
    res_puny = score_page(
        url="https://xn--sb-y1a.xyz/kyc",
        html='<form action="https://evil.top/p"><input name="upi_pin" placeholder="UPI PIN" /></form>',
        blocklist=set(),
    )
    codes = {r["code"] for r in res_puny["reasons"]}
    assert "punycode_homoglyph" in codes
    assert res_puny["verdict"] == "scam"

    res_kn = score_page(
        url="https://hdfc-verify.xyz/",
        text="ನಿಮ್ಮ ಕೆವೈಸಿ ಅವಧಿ ಮುಗಿದಿದೆ, ಖಾತೆ ಬ್ಲಾಕ್ ಆಗುತ್ತದೆ.",
        inputs=[{"name": "otp", "placeholder": "ಒಟಿಪಿ"}],
        blocklist=set(),
    )
    assert res_kn["verdict"] == "scam"
    assert any(r["code"] == "urgency_phrase" for r in res_kn["reasons"])

    res_hi = score_page(
        url="https://paytm-claim.top/",
        text="आपका खाता बंद हो जाएगा, केवाईसी अपडेट करें।",
        inputs=[{"name": "upi_pin", "placeholder": "यूपीआई पिन"}],
        blocklist=set(),
    )
    assert res_hi["verdict"] == "scam"


def test_python_and_js_parity_on_shared_fixtures():
    fixtures = [
        {
            "url": "https://onlinesbi.sbi/login",
            "text": "Welcome to SBI",
            "inputs": [{"name": "otp", "type": "text"}],
            "forms": [{"action": "https://onlinesbi.sbi/submit"}],
            "iframes": [],
        },
        {
            "url": "https://example.org/blog",
            "text": "Last date today to claim cashback!",
            "inputs": [],
            "forms": [],
            "iframes": [],
        },
        {
            "url": "https://paytm-kyc-help.xyz/claim",
            "text": "Your KYC expiring within 24 hours. Enter OTP to claim cashback.",
            "inputs": [{"name": "otp", "placeholder": "OTP"}],
            "forms": [{"action": "https://stealer.top/post"}],
            "iframes": [],
        },
        {
            "url": "https://xn--hdcf-1qa.com/login",
            "text": "Enter net banking password",
            "inputs": [{"name": "txnpwd", "type": "password"}],
            "forms": [{"action": "https://xn--hdcf-1qa.com/auth"}],
            "iframes": [],
        },
    ]
    for fx in fixtures:
        py_res = score_page(**fx, blocklist=set())
        js_res = _run_js_scorer(fx)
        assert py_res["verdict"] == js_res["verdict"], f"Mismatch on {fx['url']}: {py_res} vs {js_res}"
        assert py_res["score"] == js_res["score"]


def test_family_alert_payload_contains_no_page_content():
    captured = []
    msg = build_alert_message("https://sub.sbi-kyc.xyz/steal?secret_otp=123456&page=full", "SBI")
    assert msg == "Suspicious page blocked: sbi-kyc.xyz, SBI"
    assert "secret_otp" not in msg
    assert "123456" not in msg

    res = send_family_alert(
        domain="https://sub.sbi-kyc.xyz/form?otp=9999",
        brand="SBI",
        config={"enabled": True, "webhook_url": "https://hooks.example.test/alert"},
        sender_fn=lambda url, body: captured.append((url, body)),
    )
    assert res["ok"] is True
    assert len(captured) == 1
    assert captured[0][1]["text"] == "Suspicious page blocked: sbi-kyc.xyz, SBI"
    assert "9999" not in json.dumps(captured[0][1])

    res_off = send_family_alert(domain="sbi-kyc.xyz", brand="SBI", config={"enabled": False})
    assert res_off["ok"] is False
    assert res_off["sent"] is False

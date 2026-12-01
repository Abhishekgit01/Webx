#!/usr/bin/env python3
"""Optional Family Alert for Scam Shield (OFF by default).

Sends a single-line alert containing ONLY the registrable domain and matched brand:
  "Suspicious page blocked: <registrable domain>, <brand>"
Never sends page content, form data, or full URLs.
Credentials (Telegram bot token / chat ID or webhook URL) are stored in the
AES-256-GCM Vault (webx/vault.py).
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from webx.scamshield import load_rules, registrable_domain
from webx.vault import decrypt_vault, encrypt_vault

DEFAULT_ALERT_VAULT_PATH = Path(".webx_cache") / "family_alert_vault.json"


def build_alert_message(domain_or_url: str, brand: str | None = None) -> str:
    """Format the minimal 1-line alert containing ONLY registrable domain + brand."""
    raw = str(domain_or_url or "").strip()
    if "://" in raw:
        host = urlparse(raw).hostname or ""
    else:
        host = raw.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    rules = load_rules()
    reg = registrable_domain(host, set(rules.get("two_part_tlds", []))) or "unknown"
    brand_clean = re_sanitize_brand(brand)
    return f"Suspicious page blocked: {reg}, {brand_clean}"


def re_sanitize_brand(brand: str | None) -> str:
    b = " ".join(str(brand or "").split())[:48]
    return b if b else "Unknown"


def save_alert_config(
    config: dict[str, Any],
    passphrase: str,
    vault_path: Path = DEFAULT_ALERT_VAULT_PATH,
) -> dict[str, Any]:
    """Encrypt and persist family alert config in AES-256-GCM Vault."""
    clean = {
        "enabled": bool(config.get("enabled", False)),
        "telegram_bot_token": str(config.get("telegram_bot_token") or "").strip(),
        "telegram_chat_id": str(config.get("telegram_chat_id") or "").strip(),
        "webhook_url": str(config.get("webhook_url") or "").strip(),
    }
    envelope = encrypt_vault(clean, passphrase)
    vault_path.parent.mkdir(parents=True, exist_ok=True)
    vault_path.write_text(json.dumps(envelope, indent=2), encoding="utf-8")
    return {"ok": True, "enabled": clean["enabled"]}


def load_alert_config(
    passphrase: str,
    vault_path: Path = DEFAULT_ALERT_VAULT_PATH,
) -> dict[str, Any]:
    """Load and decrypt family alert config from AES-256-GCM Vault."""
    if not vault_path.is_file():
        return {"enabled": False, "telegram_bot_token": "", "telegram_chat_id": "", "webhook_url": ""}
    envelope = json.loads(vault_path.read_text(encoding="utf-8"))
    return decrypt_vault(envelope, passphrase)


def send_family_alert(
    *,
    domain: str,
    brand: str | None = None,
    config: dict[str, Any] | None = None,
    passphrase: str = "",
    vault_path: Path = DEFAULT_ALERT_VAULT_PATH,
    sender_fn: Any = None,
) -> dict[str, Any]:
    """Send 1-line domain+brand alert if enabled. Never sends page content or full URL."""
    cfg = config if config is not None else (load_alert_config(passphrase, vault_path) if passphrase else {"enabled": False})
    if not cfg.get("enabled", False):
        return {"ok": False, "sent": False, "reason": "Family alert is disabled (off by default)."}

    message = build_alert_message(domain, brand)
    payload = {"text": message}

    bot_token = str(cfg.get("telegram_bot_token") or "").strip()
    chat_id = str(cfg.get("telegram_chat_id") or "").strip()
    webhook_url = str(cfg.get("webhook_url") or "").strip()

    if bot_token and chat_id:
        target_url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
        req_body = {"chat_id": chat_id, "text": message}
    elif webhook_url:
        target_url = webhook_url
        req_body = payload
    else:
        return {"ok": False, "sent": False, "reason": "No Telegram bot or webhook configured."}

    if sender_fn is not None:
        sender_fn(target_url, req_body)
        return {"ok": True, "sent": True, "message": message}

    req = urllib.request.Request(
        target_url,
        data=json.dumps(req_body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            status = getattr(resp, "status", 200)
        return {"ok": 200 <= status < 300, "sent": True, "message": message}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "sent": False, "reason": str(exc), "message": message}

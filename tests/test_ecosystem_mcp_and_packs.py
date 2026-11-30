"""Unit tests for Policy-Gated Webx MCP Server (stdio) and Ed25519 .webxskill.json packs."""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import threading

import pytest

from webx.bridge_server import create_bridge_server
from webx.skills_pack import sign_skill_pack, verify_skill_pack

ROOT = Path(__file__).resolve().parent.parent


def test_skill_pack_sign_verify_tamper_and_pii_scrubber(tmp_path):
    key_path = tmp_path / "key.json"
    clean_skill = {
        "id": "demo-skill",
        "name": "Demo Checkout",
        "target_url": "http://127.0.0.1:8767/gauntlet.html",
        "steps": [
            {"type": "type", "selector": "#field-email", "fieldKey": "email", "value": "{{vault.email}}"},
            {"type": "click", "selector": "#continue-btn", "fingerprint": {"tag": "button", "text": "Continue"}},
        ],
    }
    pack = sign_skill_pack(clean_skill, key_path=key_path)
    res = verify_skill_pack(pack)
    assert res["ok"] is True
    assert res["valid_signature"] is True
    assert res["pii_clean"] is True
    assert res["required_vault_fields"] == ["email"]

    # 1-byte tamper rejection
    tampered = copy.deepcopy(pack)
    tampered["name"] = "Demo Checkouu"
    res_bad = verify_skill_pack(tampered)
    assert res_bad["ok"] is False
    assert res_bad["valid_signature"] is False

    # PII scrubber rejects literal email, phone, and password
    for bad_step in (
        {"type": "type", "selector": "#e", "fieldKey": "email", "value": "alice@example.com"},
        {"type": "type", "selector": "#p", "fieldKey": "phone", "value": "+91 98765 43210"},
        {"type": "type", "selector": "#pw", "fieldKey": "password", "value": "hunter2"},
    ):
        with pytest.raises(ValueError):
            sign_skill_pack({"name": "Leaky", "steps": [bad_step]}, key_path=key_path)


def test_mcp_server_stdio_initialize_list_and_call(tmp_path):
    server = create_bridge_server(host="127.0.0.1", port=0)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    env = {**os.environ, "WEBX_BRIDGE_URL": f"http://127.0.0.1:{port}"}
    proc = subprocess.Popen(
        [sys.executable, "-m", "webx.mcp_server"],
        cwd=str(ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        def _rpc(rid: int, method: str, params: dict | None = None) -> dict:
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}) + "\n")
            proc.stdin.flush()
            return json.loads(proc.stdout.readline())

        init_r = _rpc(1, "initialize", {"protocolVersion": "2024-11-05"})
        assert init_r["result"]["serverInfo"]["name"] == "webx-mcp-server"

        list_r = _rpc(2, "tools/list")
        names = {tool["name"] for tool in list_r["result"]["tools"]}
        assert {
            "webx_health",
            "webx_visual_explain",
            "webx_dispatch_browser_task",
            "webx_get_latest_receipt",
            "webx_verify_skill_pack",
        }.issubset(names)

        health_r = _rpc(3, "tools/call", {"name": "webx_health", "arguments": {}})
        health_body = json.loads(health_r["result"]["content"][0]["text"])
        assert health_body["ok"] is True

        pack = json.loads((ROOT / "demo" / "express_checkout.webxskill.json").read_text(encoding="utf-8"))
        ver_r = _rpc(4, "tools/call", {"name": "webx_verify_skill_pack", "arguments": {"skill_json": pack}})
        ver_body = json.loads(ver_r["result"]["content"][0]["text"])
        assert ver_body["ok"] is True
        assert ver_body["valid_signature"] is True
    finally:
        if proc.stdin:
            proc.stdin.close()
        proc.terminate()
        proc.wait(timeout=3)
        server.shutdown()
        server.server_close()

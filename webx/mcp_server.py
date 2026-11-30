"""Zero-dependency MCP JSON-RPC 2.0 stdio server for Webx."""

from __future__ import annotations

import json
import os
import sys
import time
from typing import Any

import httpx

BRIDGE_URL = os.getenv("WEBX_BRIDGE_URL", "http://127.0.0.1:8766").rstrip("/")

MCP_TOOLS = [
    {
        "name": "webx_health",
        "description": "Return local Webx bridge, Ollama gemma3:4b, Underdog Woof TTS, and Whisper STT health.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "webx_visual_explain",
        "description": "Trigger non-blocking /visual_explain (eager_tts=false) and return storyboard JSON + cache status.",
        "inputSchema": {
            "type": "object",
            "properties": {"topic": {"type": "string"}},
            "required": ["topic"],
        },
    },
    {
        "name": "webx_dispatch_browser_task",
        "description": "Queue a policy-gated browser task (organize_tabs, scan_traps, run_skill, page_brief) on the active Brave tab and return its Ed25519 receipt hash + network proof.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["organize_tabs", "scan_traps", "run_skill", "page_brief"]},
                "params": {"type": "object"},
            },
            "required": ["action"],
        },
    },
    {
        "name": "webx_get_latest_receipt",
        "description": "Return the latest signed receipt summary, SHA-256 chain tip, and local_only proof.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "webx_verify_skill_pack",
        "description": "Verify an Ed25519-signed .webxskill.json bundle and confirm zero raw PII/secrets.",
        "inputSchema": {
            "type": "object",
            "properties": {"skill_json": {"type": "object"}},
            "required": ["skill_json"],
        },
    },
]


def _bridge_get(path: str, timeout: float = 5.0) -> dict[str, Any]:
    r = httpx.get(f"{BRIDGE_URL}{path}", timeout=timeout)
    r.raise_for_status()
    return r.json()


def _bridge_post(path: str, payload: dict[str, Any], timeout: float = 15.0) -> dict[str, Any]:
    r = httpx.post(f"{BRIDGE_URL}{path}", json=payload, timeout=timeout)
    r.raise_for_status()
    return r.json()


def call_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    args = arguments or {}
    if name == "webx_health":
        return _bridge_get("/health")

    if name == "webx_visual_explain":
        topic = str(args.get("topic") or "").strip()
        if not topic:
            return {"ok": False, "error": "Missing topic"}
        return _bridge_post("/visual_explain", {"topic": topic, "eager_tts": False}, timeout=20.0)

    if name == "webx_dispatch_browser_task":
        action = str(args.get("action") or "").strip()
        params = args.get("params") if isinstance(args.get("params"), dict) else {}
        dispatched = _bridge_post("/mcp/dispatch", {"action": action, "params": params}, timeout=5.0)
        task_id = dispatched.get("task_id")
        if not task_id:
            return {"ok": False, "error": "Failed to enqueue MCP browser task"}
        deadline = time.monotonic() + float(args.get("timeout_sec") or 12.0)
        while time.monotonic() < deadline:
            res = _bridge_get(f"/mcp/result?task_id={task_id}", timeout=5.0)
            if res.get("status") == "done":
                return res
            time.sleep(0.25)
        return {"ok": False, "task_id": task_id, "status": "timeout", "error": "Timed out waiting for Brave extension"}

    if name == "webx_get_latest_receipt":
        return _bridge_get("/mcp/latest_receipt", timeout=5.0)

    if name == "webx_verify_skill_pack":
        pack = args.get("skill_json")
        if not isinstance(pack, dict):
            return {"ok": False, "error": "skill_json must be an object"}
        return _bridge_post("/skills/verify", pack, timeout=5.0)

    return {"ok": False, "error": f"Unknown tool: {name}"}


def handle_jsonrpc(msg: dict[str, Any]) -> dict[str, Any] | None:
    req_id = msg.get("id")
    method = str(msg.get("method") or "")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

    if method == "notifications/initialized":
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "webx-mcp-server", "version": "1.0.0"},
            },
        }

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}}

    if method == "tools/call":
        t_name = str(params.get("name") or "")
        t_args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        try:
            out = call_tool(t_name, t_args)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(out)}],
                    "isError": not bool(out.get("ok", True)),
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps({"ok": False, "error": str(exc)})}],
                    "isError": True,
                },
            }

    if req_id is None:
        return None
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def main() -> int:
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        resp = handle_jsonrpc(msg)
        if resp is not None:
            sys.stdout.write(json.dumps(resp) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())

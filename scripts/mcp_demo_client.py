"""1-Command MCP Stage Client speaking JSON-RPC 2.0 over stdio to webx/mcp_server.py."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent


def _rpc(proc: subprocess.Popen[str], req_id: int, method: str, params: dict | None = None) -> dict:
    msg = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}}
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()
    line = proc.stdout.readline()
    return json.loads(line) if line else {}


def main() -> int:
    parser = argparse.ArgumentParser(description="Webx MCP stdio demo client")
    parser.add_argument("--action", default="scan_traps", choices=["organize_tabs", "scan_traps", "run_skill", "page_brief", "health"])
    parser.add_argument("--bridge-url", default="http://127.0.0.1:8766")
    args = parser.parse_args()

    env = {**os.environ, "WEBX_BRIDGE_URL": args.bridge_url}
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
        init_res = _rpc(proc, 1, "initialize", {"protocolVersion": "2024-11-05"})
        tools_res = _rpc(proc, 2, "tools/list", {})
        if args.action == "health":
            call_res = _rpc(proc, 3, "tools/call", {"name": "webx_health", "arguments": {}})
        else:
            call_res = _rpc(
                proc,
                3,
                "tools/call",
                {"name": "webx_dispatch_browser_task", "arguments": {"action": args.action, "params": {}}},
            )
        text = (((call_res.get("result") or {}).get("content") or [{}])[0]).get("text") or "{}"
        parsed = json.loads(text)
        out = {
            "ok": bool(parsed.get("ok", True)),
            "server": (init_res.get("result") or {}).get("serverInfo"),
            "tool_count": len((tools_res.get("result") or {}).get("tools") or []),
            "action": args.action,
            "result": parsed,
        }
        print(json.dumps(out, indent=2))
        return 0 if out["ok"] else 1
    finally:
        if proc.stdin:
            proc.stdin.close()
        proc.terminate()
        proc.wait(timeout=3)


if __name__ == "__main__":
    sys.exit(main())

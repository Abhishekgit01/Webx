"""Official Python MCP SDK stdio server for Webx (Track 01 / Beyond the Browser).

Exposes Webx's privacy-first browser skills and memory handoffs as MCP tools:
  - reject_consent(url)
  - extract_price(url)
  - blocked_trackers(url)
  - handoff(key, value, source, target)
  - verify_receipt(run_id)
  - run_mission(mission)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

try:
    from mcp.server.mcpserver import MCPServer
except ImportError:  # pragma: no cover - fallback for mcp v1
    from mcp.server.fastmcp import FastMCP as MCPServer

from .agent import WebxAgent
from .browser import BrowserSession
from .config import load_settings
from .memory import AgentMemory
from .skills import dismiss_consent, extract_first_product

mcp = MCPServer("webx")


@mcp.tool()
def reject_consent(url: str) -> dict[str, Any]:
    """Open URL, reject non-essential cookie banners, and return verification + screenshot evidence."""
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    with BrowserSession(settings) as session:
        page = session.open_tab(url)
        page.wait_for_timeout(1000)
        consent = dismiss_consent(page, settings)
        shot = session.screenshot(page, "mcp-consent-rejected")
        return {
            "url": url,
            "consent": consent,
            "trackers": session.blocked_tracker_summary(),
            "screenshot": shot,
        }


@mcp.tool()
def extract_price(url: str) -> dict[str, Any]:
    """Open URL, reject consent if present, extract the primary product price, and return evidence."""
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    with BrowserSession(settings) as session:
        page = session.open_tab(url)
        page.wait_for_timeout(1000)
        consent = dismiss_consent(page, settings)
        product = extract_first_product(page, settings)
        shot = session.screenshot(page, "mcp-price-extracted")
        return {
            "url": url,
            "product": product,
            "consent": consent,
            "trackers": session.blocked_tracker_summary(),
            "screenshot": shot,
        }


@mcp.tool()
def blocked_trackers(url: str) -> dict[str, Any]:
    """Load URL under Webx's DuckDuckGo Tracker Radar route-abort rules and report blocked trackers by owner."""
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    with BrowserSession(settings) as session:
        page = session.open_tab(url)
        page.wait_for_timeout(1500)
        summary = session.blocked_tracker_summary()
        return {
            "url": url,
            "count": summary["count"],
            "owners": summary["owners"],
            "summary": summary["summary"],
            "urls": session.blocked_trackers[:25],
        }


@mcp.tool()
def handoff(key: str, value: str, source: str, target: str) -> dict[str, Any]:
    """Record an explicit cross-tab memory handoff in artifacts/latest/memory.json."""
    settings = load_settings()
    mem_path = Path(settings.artifacts_dir) / "latest" / "memory.json"
    memory = AgentMemory(mem_path)
    memory.set_fact(key, value, source=source)
    memory.record_handoff(key, value, source=source, target=target)
    return {
        "ok": True,
        "key": key,
        "value": value,
        "source": source,
        "target": target,
        "memory_path": str(mem_path),
    }


@mcp.tool()
def verify_receipt(run_id: str = "latest") -> dict[str, Any]:
    """Inspect a completed run's run.json and memory.json to verify form submission and evidence."""
    settings = load_settings()
    base = Path(settings.artifacts_dir) / ("latest" if run_id == "latest" else run_id)
    run_file = base / "run.json"
    if not run_file.exists():
        return {"ok": False, "verified": False, "error": f"No run.json found at {run_file}"}
    data = json.loads(run_file.read_text(encoding="utf-8"))
    result = data.get("result") or {}
    return {
        "ok": bool(result.get("success")),
        "verified": bool(result.get("form_submitted")),
        "run_id": result.get("run_id") or run_id,
        "price": result.get("price"),
        "product": result.get("product"),
        "trackers_blocked": result.get("trackers_blocked", 0),
        "report_path": str(base / "report.md"),
        "run_path": str(run_file),
    }


@mcp.tool()
def run_mission(mission: str) -> dict[str, Any]:
    """Run Webx's full 5-phase browser mission and return structured result + artifact paths."""
    settings = load_settings(headless=True, pace=0, slow_mo=0, audio=False)
    agent = WebxAgent(settings=settings)
    result = agent.run(mission)
    return {
        "ok": bool(result.get("success")),
        "result": result,
        "artifacts_dir": str(Path(settings.artifacts_dir) / "latest"),
    }


if __name__ == "__main__":
    mcp.run(transport="stdio")

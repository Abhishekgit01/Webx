"""Playwright E2E verification for Memory-Aware Living Prerequisite Graph (Closed Shadow DOM, dom_untouched)."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from webx.bridge_server import create_bridge_server
from webx.browser import find_browser
from webx.config import load_settings

EXT_DIR = ROOT / "webx-extension"


class _ArticleHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        html = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Black hole - Wikipedia</title></head>
<body>
  <article>
    <h1>Black hole</h1>
    <p>A black hole is a region of spacetime where gravity is so strong that nothing can escape from it.</p>
    <p>The theory of general relativity predicts that a sufficiently compact mass can deform spacetime to form a black hole.</p>
    <p>The boundary of no escape is called the event horizon, where escape velocity equals the speed of light.</p>
  </article>
</body>
</html>"""
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args) -> None:
        return


def main() -> int:
    settings = load_settings()
    brave_exe = "/usr/bin/brave" if Path("/usr/bin/brave").exists() else str(find_browser(settings))

    article_srv = ThreadingHTTPServer(("127.0.0.1", 0), _ArticleHandler)
    article_port = article_srv.server_address[1]
    threading.Thread(target=article_srv.serve_forever, daemon=True).start()

    with tempfile.TemporaryDirectory(prefix="webx-pg-cache-") as cache_dir:
        bridge_srv = None
        bridge_started = False
        try:
            bridge_srv = create_bridge_server(host="127.0.0.1", port=8766, cache_dir=cache_dir)
            threading.Thread(target=bridge_srv.serve_forever, daemon=True).start()
            bridge_started = True
        except OSError:
            pass  # Bridge already running on 8766

        try:
            with tempfile.TemporaryDirectory(prefix="webx-prereq-graph-") as profile_dir:
                with sync_playwright() as p:
                    ctx = p.chromium.launch_persistent_context(
                        profile_dir,
                        executable_path=brave_exe,
                        headless=True,
                        args=[
                            "--headless=new",
                            "--no-sandbox",
                            f"--disable-extensions-except={EXT_DIR}",
                            f"--load-extension={EXT_DIR}",
                        ],
                    )
                    try:
                        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                        ext_id = sw.url.split("/")[2]

                        page = ctx.new_page()
                        page.goto(f"http://127.0.0.1:{article_port}/", wait_until="domcontentloaded")
                        page.wait_for_timeout(700)

                        # Snapshot host article DOM before opening graph
                        before_html = page.evaluate("() => document.querySelector('article').innerHTML")

                        # Open standalone Living Prerequisite Graph inside Closed Shadow DOM via sidepanel -> background -> content
                        sp = ctx.new_page()
                        sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                        sp.wait_for_timeout(300)

                        # Trigger Comfort Lens -> Learn First or voice prereq:openGraph
                        page.bring_to_front()
                        open_res = sp.evaluate("""async () => {
                          const tabs = await chrome.tabs.query({ currentWindow: true });
                          const target = tabs.find((t) => t.url && t.url.startsWith("http://127.0.0.1"));
                          if (!target) return { ok: false, error: "no target tab" };
                          return await chrome.tabs.sendMessage(target.id, { __webx: true, type: "prereq:openGraph", payload: {} });
                        }""")
                        assert open_res and open_res.get("ok"), f"openGraph failed: {open_res}"
                        page.wait_for_timeout(1200)

                        # Verify host article DOM is untouched and closed shadow DOM is mounted
                        after_html = page.evaluate("() => document.querySelector('article').innerHTML")
                        has_closed_host = page.evaluate("() => Boolean(document.querySelector('[data-wx-sp]') || document.querySelector('[data-wx-pg]'))")
                        shadow_exposed = page.evaluate("() => { const h = document.querySelector('[data-wx-pg]') || document.querySelector('[data-wx-sp]'); return h ? h.shadowRoot !== null : false; }")

                        assert before_html == after_html, f"Host article DOM mutated!\nBEFORE={before_html!r}\nAFTER={after_html!r}"
                        assert has_closed_host, "Closed Shadow DOM host not mounted!"
                        assert shadow_exposed is False, "Shadow DOM must be mode=closed!"

                        # Verify /prereq/graph + /prereq/mark_known persistence via bridge
                        import urllib.request
                        req_g = urllib.request.Request(
                            "http://127.0.0.1:8766/prereq/graph",
                            data=json.dumps({
                                "title": "Black hole",
                                "url": f"http://127.0.0.1:{article_port}/",
                                "text": "A black hole is a region of spacetime where gravity and general relativity form an event horizon.",
                            }).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req_g, timeout=15) as rg:
                            g_data = json.loads(rg.read().decode("utf-8"))
                        assert g_data.get("ok") and len(g_data.get("nodes", [])) >= 5
                        first_term = g_data["nodes"][0]["term"]

                        req_mk = urllib.request.Request(
                            "http://127.0.0.1:8766/prereq/mark_known",
                            data=json.dumps({"term": first_term, "url": f"http://127.0.0.1:{article_port}/"}).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req_mk, timeout=5) as rmk:
                            mk_data = json.loads(rmk.read().decode("utf-8"))
                        assert mk_data.get("ok") is True

                        # Re-fetch graph and confirm node flipped to known
                        with urllib.request.urlopen(req_g, timeout=15) as rg2:
                            g_data2 = json.loads(rg2.read().decode("utf-8"))
                        flipped = next((n for n in g_data2["nodes"] if n["term"].lower() == first_term.lower()), None)
                        assert flipped and flipped["status"] == "known", f"Expected {first_term} to be known, got {flipped}"

                        print(json.dumps({
                            "passed": True,
                            "dom_untouched": True,
                            "closed_shadow_dom": True,
                            "nodes_count": len(g_data2["nodes"]),
                            "edges_count": len(g_data2["edges"]),
                            "flipped_term": first_term,
                            "flipped_status": flipped["status"],
                        }, indent=2))
                    finally:
                        ctx.close()
        finally:
            if bridge_started and bridge_srv is not None:
                bridge_srv.shutdown()
                bridge_srv.server_close()
            article_srv.shutdown()
            article_srv.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

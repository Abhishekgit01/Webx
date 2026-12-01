"""Tests for the 5-Skill PolySkill Showcase Library, Voice Triggers, and Portable SKILL.md Bundles."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from webx.voice_router import route_deterministic

EXT_DIR = ROOT / "webx-extension"
SKILLS_DIR = ROOT / "skills"
SKILL_IDS = [
    "shopping-cheapest-under",
    "video-search-play",
    "docs-research-brief",
    "github-top-repo",
    "safe-form-guard",
]


class _MultiDomainHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        return

    def do_GET(self) -> None:
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        p = u.path

        # --- Video fixture (exact yt-searchbox + SPA + Sponsored + Shorts shelf) ---
        if p == "/yt":
            html = """<!doctype html><html><head><title>YouTube Fixture</title></head><body>
              <yt-searchbox>
                <form onsubmit="event.preventDefault(); history.pushState({}, '', '/yt/results?search_query=' + encodeURIComponent(this.search_query.value)); document.getElementById('yt-res').hidden = false;">
                  <input name="search_query" role="combobox" class="ytSearchboxComponentInput" placeholder="Search" />
                  <button type="button" class="ytSearchboxComponentClearButton" aria-label="Clear search query" onclick="this.form.search_query.value=''">X</button>
                  <button type="button" aria-label="Search with your voice">Mic</button>
                  <button type="submit" class="ytSearchboxComponentSearchButton" aria-label="Search">Search</button>
                </form>
              </yt-searchbox>
              <div id="yt-res" hidden>
                <ytd-ad-slot-renderer><span>Sponsored</span><a id="video-title" href="/watch?v=ad1">Sponsored Ad Video</a></ytd-ad-slot-renderer>
                <ytd-reel-shelf-renderer><a id="video-title" href="/shorts/s1">Shorts Clip</a></ytd-reel-shelf-renderer>
                <ytd-video-renderer><a id="video-title" href="/watch?v=nn42">Neural Networks Explained Simply</a></ytd-video-renderer>
              </div></body></html>"""
        elif p == "/yt/results":
            html = """<!doctype html><html><head><title>YouTube Results</title></head><body>
              <ytd-ad-slot-renderer><span>Sponsored</span><a id="video-title" href="/watch?v=ad1">Sponsored Ad Video</a></ytd-ad-slot-renderer>
              <ytd-reel-shelf-renderer><a id="video-title" href="/shorts/s1">Shorts Clip</a></ytd-reel-shelf-renderer>
              <ytd-video-renderer><a id="video-title" href="/watch?v=nn42">Neural Networks Explained Simply</a></ytd-video-renderer>
            </body></html>"""
        elif p == "/watch":
            html = """<!doctype html><html><head><title>Neural Networks Explained</title></head><body>
              <h1>Neural Networks Explained Simply</h1>
              <video id="movie_player" controls></video>
            </body></html>"""

        # --- Docs/Wiki fixture (narrow viewport collapsed toggle -> direct /wiki/ redirect) ---
        elif p == "/wiki":
            html = """<!doctype html><html><head><title>Wiki Home</title></head><body>
              <a class="search-toggle" href="#search" onclick="event.preventDefault(); document.getElementById('wiki-search-box').style.display='block';">Search</a>
              <form id="wiki-search-box" action="/wiki/Transformer_architecture" method="GET" style="display:none">
                <input class="cdx-text-input__input" type="search" aria-label="Search Wikipedia" name="search" />
                <button class="cdx-search-input__end-button" type="submit">Search</button>
              </form></body></html>"""
        elif p == "/wiki/Transformer_architecture":
            body_text = "A transformer is a deep learning architecture based on multi-head self-attention. " * 6
            html = f"""<!doctype html><html><head><title>Transformer architecture</title></head><body>
              <main id="mw-content-text"><h1 id="firstHeading">Transformer architecture</h1><p>{body_text}</p></main>
            </body></html>"""

        # --- GitHub fixture ---
        elif p == "/gh":
            html = """<!doctype html><html><head><title>GitHub Fixture</title></head><body>
              <form action="/gh/search" method="GET">
                <input id="query-builder-test" type="search" aria-label="Search GitHub" name="q" />
                <button type="submit">Search</button>
              </form></body></html>"""
        elif p == "/gh/search":
            q = (qs.get("q") or [""])[0]
            s = (qs.get("s") or [""])[0]
            if s == "stars":
                repos = '<div data-testid="results-list"><article><a href="/browser-use/browser-use">browser-use/browser-use</a><span>55k stars</span></article></div>'
            else:
                repos = '<div data-testid="results-list"><article><a href="/other/repo">other/repo</a><span>120 stars</span></article></div>'
            html = f"""<!doctype html><html><head><title>GitHub Search</title></head><body>
              <a href="/gh/search?q={q}&s=stars&o=desc">Most stars</a>
              {repos}
            </body></html>"""
        elif p == "/browser-use/browser-use":
            html = """<!doctype html><html><head><title>browser-use/browser-use</title></head><body>
              <h1>browser-use/browser-use</h1><p>Repository page</p>
            </body></html>"""

        # --- Safe Form Guard fixture (httpbin.org/forms/post exact bare-input markup) ---
        elif p == "/form":
            html = """<!doctype html><html><head><title>httpbin form</title></head><body>
              <form action="/submitted" method="POST">
                <p><label>Customer name: <input name="custname"></label></p>
                <p><label>Telephone: <input type="tel" name="custtel"></label></p>
                <p><label>E-mail address: <input type="email" name="custemail"></label></p>
                <p><label>Delivery instructions: <textarea name="comments"></textarea></label></p>
                <p><button>Submit order</button></p>
              </form></body></html>"""
        else:
            html = "<h1>404</h1>"

        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def test_portable_skill_bundles() -> None:
    for sid in SKILL_IDS:
        skill_md = SKILLS_DIR / sid / "SKILL.md"
        replay_json = SKILLS_DIR / sid / "scripts" / "replay.json"
        assert skill_md.exists(), f"Missing {skill_md}"
        assert replay_json.exists(), f"Missing {replay_json}"
        txt = skill_md.read_text(encoding="utf-8")
        m = re.match(r"^---\n(.*?)\n---", txt, re.S)
        assert m, f"Invalid YAML frontmatter in {skill_md}"
        assert f"name: {sid}" in m.group(1)
        assert "description:" in m.group(1)
        data = json.loads(replay_json.read_text(encoding="utf-8"))
        assert data["name"] == sid
        assert isinstance(data["steps"], list) and len(data["steps"]) >= 2
        assert data["manifest"]["id"] == sid


def test_multi_skill_voice_triggers() -> None:
    v1 = route_deterministic("run video skill for neural networks explained")
    assert v1 and v1["action"] == "polyskill_run" and v1["params"]["skill"] == "video-search-play"

    v2 = route_deterministic("research skill Transformer architecture")
    assert v2 and v2["action"] == "polyskill_run" and v2["params"]["skill"] == "docs-research-brief"

    v3 = route_deterministic("github skill local llm browser agent")
    assert v3 and v3["action"] == "polyskill_run" and v3["params"]["skill"] == "github-top-repo"


def test_all_new_skills_in_extension() -> None:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _MultiDomainHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"

    try:
        with tempfile.TemporaryDirectory(prefix="webx_5skills_") as user_data_dir:
            exe = os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            if not exe:
                for cand in ("/usr/bin/brave", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/google-chrome"):
                    if Path(cand).exists():
                        exe = cand
                        break
            assert exe, "No Chromium/Brave executable found"

            with sync_playwright() as pw:
                ctx = pw.chromium.launch_persistent_context(
                    user_data_dir,
                    executable_path=exe,
                    headless=True,
                    args=["--headless=new", f"--disable-extensions-except={EXT_DIR}", f"--load-extension={EXT_DIR}"],
                )
                try:
                    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
                    ext_id = sw.url.split("/")[2]
                    sp = ctx.new_page()
                    sp.goto(f"chrome-extension://{ext_id}/sidepanel/sidepanel.html", wait_until="domcontentloaded")
                    sp.locator("#quick-skills-btn").click()

                    # Verify all 5 skills appear in selector and dynamically swap inputs
                    opts = sp.locator("#polyskill-skill-select option").all_inner_texts()
                    assert len(opts) == 5
                    sp.locator("#polyskill-skill-select").select_option("video-search-play")
                    assert sp.locator("#polyskill-query-input").is_visible()
                    assert "youtube.com" in sp.locator("#polyskill-cap-strip").inner_text()

                    def run_on(path: str, skill: str, params: dict) -> dict:
                        p = ctx.new_page()
                        u = f"{base}{path}"
                        p.goto(u, wait_until="domcontentloaded")
                        res = sp.evaluate(
                            """async ([urlPrefix, sk, pr]) => {
                              const tab = (await chrome.tabs.query({})).find(t => t.url && t.url.startsWith(urlPrefix));
                              return await chrome.runtime.sendMessage({
                                __webx: true, type: 'polyskill:run',
                                payload: { tabId: tab.id, skill: sk, params: pr, rankMode: 'none' }
                              });
                            }""",
                            [u, skill, params],
                        )
                        return res

                    # 1. video-search-play
                    rv = run_on("/yt", "video-search-play", {"query": "neural networks explained"})
                    assert rv.get("ok") is True, f"video-search-play failed: {json.dumps(rv)}"
                    assert rv["steps"][1]["id"] == "open_video"
                    assert "sponsored" not in rv["steps"][1]["control"].lower()

                    # 2. docs-research-brief
                    rd = run_on("/wiki", "docs-research-brief", {"topic": "Transformer architecture"})
                    assert rd.get("ok") is True, f"docs-research-brief failed: {json.dumps(rd)}"
                    assert rd["steps"][1]["id"] == "open_article"

                    # 3. github-top-repo
                    rg = run_on("/gh", "github-top-repo", {"query": "local llm browser agent"})
                    assert rg.get("ok") is True, f"github-top-repo failed: {json.dumps(rg)}"
                    assert rg["steps"][2]["id"] == "open_repo"

                    # 4. safe-form-guard (httpbin bare inputs + skipped PII + intentional PolicyGate halt + Ed25519 receipt)
                    rf = run_on("/form", "safe-form-guard", {"name": "Abhishek", "note": "Webx Dry-Run Check"})
                    assert rf.get("ok") is False
                    assert rf.get("haltedByPolicy") is True
                    assert rf.get("guardianPinRequired") is True
                    assert rf["steps"][0]["ok"] is True and rf["steps"][0]["id"] == "fill_safe_fields"
                    assert "custname" in rf["steps"][0]["detail"] and "comments" in rf["steps"][0]["detail"]
                    assert "custtel" in rf["steps"][0]["detail"] and "custemail" in rf["steps"][0]["detail"]
                    assert rf["steps"][1]["id"] == "guard_submit" and rf["steps"][1]["guardianPinRequired"] is True
                    assert "Submit order" in rf["steps"][1]["detail"]
                    assert rf.get("signedBundle") is not None
                finally:
                    ctx.close()
    finally:
        srv.shutdown()


def test_policy_gate_allows_search_submit_and_blocks_consequential() -> None:
    import subprocess
    script = """
      global.window = global;
      global.self = global;
      require('./webx-extension/policy.js');
      require('./webx-extension/polyskill_trust.js');
      const gate = new global.WebxPolicy.PolicyGate();
      const trust = global.__polySkillTrust;
      const assert = require('assert');

      // Read-only search triggers MUST be allowed
      for (const name of ['nav-search-submit-button', 'search-submit', 'Search']) {
        const d = gate.evaluate({ action: 'click', targetRole: 'submit', targetName: name });
        assert.strictEqual(d.decision, 'allow', 'Expected allow for ' + name + ', got ' + JSON.stringify(d));
        const c = trust.enforceCapability(null, { site: 'amazon.in', action: 'search', targetName: name, targetRole: 'submit' });
        assert.strictEqual(c.allowed, true, 'Expected trust allow for ' + name + ', got ' + JSON.stringify(c));
      }

      // Consequential / non-search submit MUST remain blocked
      for (const name of ['Submit order', 'Buy Now', 'Proceed to Checkout', 'Submit']) {
        const d = gate.evaluate({ action: 'click', targetRole: 'submit', targetName: name });
        assert.strictEqual(d.decision, 'needs_approval', 'Expected needs_approval for ' + name + ', got ' + JSON.stringify(d));
        const c = trust.enforceCapability(null, { site: 'amazon.in', action: 'search', targetName: name, targetRole: 'submit' });
        assert.strictEqual(c.allowed, false, 'Expected trust block for ' + name);
        assert.strictEqual(c.guardianPinRequired, true, 'Expected guardianPinRequired for ' + name);
      }
      console.log('OK');
    """
    res = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
    assert res.returncode == 0, f"PolicyGate check failed: {res.stderr}\n{res.stdout}"

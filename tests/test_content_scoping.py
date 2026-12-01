"""Tests for main-content scoping, hasProcessStructure(), diagram placement, and explain beats."""

from __future__ import annotations

from pathlib import Path

from playwright.sync_api import sync_playwright

from webx.browser import find_browser
from webx.config import load_settings
from webx.explain_beats import generate_explain_beats
from webx.narrated_diagram import generate_diagram

ROOT = Path(__file__).resolve().parent.parent
NARRATED_JS = (ROOT / "webx-extension" / "narrated_diagram.js").read_text(encoding="utf-8")
LENS_CANVAS_JS = (ROOT / "webx-extension" / "lens_canvas.js").read_text(encoding="utf-8")
DIAGRAM_SCHEMA_JS = (ROOT / "webx-extension" / "diagram_schema.js").read_text(encoding="utf-8")

BLACK_HOLE_HTML = """<!doctype html>
<html>
<head><style>
  body { margin: 0; font-family: sans-serif; }
  .sticky-hdr { position: fixed; top: 0; left: 0; right: 0; height: 56px; background: #fff; }
</style></head>
<body>
  <header class="sticky-hdr">
    <a href="#mw-content-text">Jump to content</a>
    <button>Main menu</button>
    <a href="/create">Create account</a>
    <a href="/login">Log in</a>
  </header>
  <nav class="vector-toc" role="navigation">
    <h2>Contents</h2><button>hide</button>
    <ol>
      <li><a href="#History">History</a><button>Toggle History subsection</button></li>
      <li><a href="#Properties">Properties</a></li>
      <li><a href="#Formation">Formation</a></li>
    </ol>
  </nav>
  <div id="mw-content-text">
    <div class="mw-parser-output">
      <p>A black hole is a region of spacetime where gravity is so strong that nothing, including light, can escape. Albert Einstein's theory of general relativity predicts that a sufficiently compact mass can deform spacetime to form a black hole. The boundary of no escape is called the event horizon.</p>
      <h2>History</h2>
      <p>John Michell and Pierre-Simon Laplace first considered objects whose gravitational fields are too strong for light to escape in the 18th century.</p>
      <h2>Properties</h2>
      <p>Stellar black holes typically have masses ranging from about 5 to 10 M☉ and exhibit an event horizon.</p>
      <h2>References</h2>
      <p>1. Misner, Thorne, Wheeler (1973).</p>
      <h2>External links</h2>
      <p>NASA Black Hole portal.</p>
    </div>
  </div>
</body>
</html>"""

ADOBE_TERMS_HTML = """<!doctype html>
<html><body>
  <nav><a href="/">Home</a><a href="/plans">Plans</a></nav>
  <main>
    <h1>Creative Cloud Offer Terms</h1>
    <p>Start with a 7-day free trial at ₹398.99/mo for the first year. After the offer term, your subscription will automatically renew at ₹699.01/mo. This is a 12-month commitment and an early termination cancellation fee applies.</p>
  </main>
</body></html>"""

HOW_IT_WORKS_HTML = """<!doctype html>
<html><body>
  <header><a href="/login">Log in</a></header>
  <article>
    <h1>Webx Voice Pipeline</h1>
    <h2>How It Works</h2>
    <ol>
      <li>Capture microphone audio via Web Audio VAD.</li>
      <li>Transcribe locally with whisper.cpp or Scribe v3.</li>
      <li>Route intent through PolicyGate before DOM execution.</li>
      <li>Stream spoken reply via ElevenLabs or Underdog-Woof.</li>
    </ol>
  </article>
</body></html>"""


def test_content_scoping_and_process_toggle_across_fixtures():
    browser_exe = find_browser(load_settings())
    assert browser_exe, "No Chromium/Brave browser executable found"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=browser_exe, headless=True)
        try:
            page = browser.new_page(viewport={"width": 1280, "height": 800})

            # 1. Wikipedia Black hole: toggle hidden, no UI chrome in fallback, card below sticky header
            page.set_content(BLACK_HOLE_HTML)
            page.add_script_tag(content=LENS_CANVAS_JS)
            page.add_script_tag(content=DIAGRAM_SCHEMA_JS)
            page.add_script_tag(content=NARRATED_JS)

            bh = page.evaluate("""() => {
              const nd = window.__webxNarratedDiagram;
              const root = nd.getMainContentRoot();
              const hasProc = nd.hasProcessStructure();
              const fallback = nd.buildOfflineFallbackDiagram('explain', null, 'en');
              const rendered = nd.renderDiagram(fallback);
              return {
                rootId: root && (root.id || root.className),
                hasProc,
                labels: fallback.nodes.map(n => n.label),
                quotes: fallback.nodes.map(n => n.quote),
                renderedOk: rendered && rendered.ok,
              };
            }""")
            assert bh["hasProc"] is False
            joined = " | ".join(bh["labels"]).lower()
            for chrome in ("jump to content", "create account", "contents", "toggle history", "references", "external links"):
                assert chrome not in joined
            assert any("History" in lbl for lbl in bh["labels"])
            assert any("Properties" in lbl for lbl in bh["labels"])
            assert bh["renderedOk"] is True

            # 2. Adobe-style terms page: toggle shown
            page.set_content(ADOBE_TERMS_HTML)
            page.add_script_tag(content=LENS_CANVAS_JS)
            page.add_script_tag(content=DIAGRAM_SCHEMA_JS)
            page.add_script_tag(content=NARRATED_JS)
            assert page.evaluate("() => window.__webxNarratedDiagram.hasProcessStructure()") is True

            # 3. How-it-works page: toggle shown
            page.set_content(HOW_IT_WORKS_HTML)
            page.add_script_tag(content=LENS_CANVAS_JS)
            page.add_script_tag(content=DIAGRAM_SCHEMA_JS)
            page.add_script_tag(content=NARRATED_JS)
            assert page.evaluate("() => window.__webxNarratedDiagram.hasProcessStructure()") is True
        finally:
            browser.close()


def test_explain_beats_lead_takeaway_and_non_person_highlights():
    text = (
        "A black hole is a region of spacetime where gravity is so strong that nothing can escape. "
        "Albert Einstein's theory of general relativity predicts compact masses form black holes. "
        "The boundary of no escape is called the event horizon.\n\n"
        "Stellar black holes typically have masses from 5 to 10 M☉.\n\n"
        "In 1974, Stephen Hawking predicted Hawking radiation from quantum effects.\n\n"
        "In 2019, the EHT collaboration released an image of M87."
    )
    res = generate_explain_beats(
        text=text,
        title="Black hole - Wikipedia",
        lang="en",
        chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    beats = res["beats"]
    assert len(beats) >= 3
    # Takeaway must come from the lead section, not the 2019 M87 trivia at the end
    assert "M87" not in beats[-1]["spoken"]
    assert "event horizon" in beats[-1]["spoken"].lower()
    # Highlights should not include person-name fragments like Albert or Einstein
    all_hl = [h for b in beats for h in b.get("highlights", [])]
    assert "Albert" not in all_hl
    assert "Einstein" not in all_hl
    assert any("event horizon" in h.lower() or "general relativity" in h.lower() or "M☉" in h or "EHT" in h for h in all_hl)


def test_python_diagram_fallback_filters_ui_chrome(tmp_path: Path):
    res = generate_diagram(
        intent="explain",
        page_context={
            "title": "Black hole",
            "url": "https://en.wikipedia.org/wiki/Black_hole",
            "visible_text_excerpt": "Jump to content\nCreate account\nHistory\nReferences\n",
            "headings": [
                {"heading": "Contents", "quote": "hide"},
                {"heading": "History", "quote": "Considered in the 18th century."},
                {"heading": "Properties", "quote": "Characterized by mass and spin."},
                {"heading": "References", "quote": "Citations list."},
            ],
        },
        lang="en",
        cache_dir=tmp_path,
        use_ollama=False,
    )
    labels = [n["label"] for n in res["diagram"]["nodes"]]
    assert "History" in labels and "Properties" in labels
    assert "Contents" not in labels and "References" not in labels

"""Unit tests for webx.task_mode content extraction, signal scoring, and cross-tab ranking."""

from __future__ import annotations

from selectolax.lexbor import LexborHTMLParser

from webx import task_mode
from webx.task_mode import (
    build_narration,
    classify_question_signals,
    extract_content_blocks,
    rank_answers_across_pages,
    score_block,
)


def test_extract_content_blocks_removes_noise_and_tracks_headings() -> None:
    html = """
    <html>
      <head><title>Acme Refund &amp; Return Policy</title></head>
      <body>
        <header><p>Site Header Promo Banner</p></header>
        <nav><p>Home | Shop | Support</p></nav>
        <div role="navigation"><p>Nav role link text here</p></div>
        <div role="banner"><p>Banner role text should be removed</p></div>
        <div role="contentinfo"><p>Contentinfo role footer text</p></div>
        <aside><p>Sidebar related links and ads</p></aside>
        <div id="cookie-banner"><p>We use cookies to track preferences.</p></div>
        <div id="onetrust-banner-sdk"><p>OneTrust consent settings banner.</p></div>
        <div id="CybotCookiebotDialog"><p>Cookiebot dialog consent text.</p></div>
        <div data-webx-consent="true"><p>Webx consent prompt text.</p></div>
        <script>var secret = "ignore script text";</script>
        <style>.hidden { display: none; }</style>
        <noscript><p>Enable JavaScript to view.</p></noscript>

        <main>
          <h1>Return Policy</h1>
          <p>Ok</p>
          <p>Items may be returned within 30 days of delivery for a full refund.</p>
          <h2>Required Documents</h2>
          <ul>
            <li>Passport</li>
            <li>$25 fee</li>
            <li>Learn more</li>
          </ul>
          <article>
            <h3>Exceptions</h3>
            <p>Final sale items are non-refundable unless damaged on arrival.</p>
          </article>
          <div class="policy-text">Restocking fee is 15% for opened electronics.</div>
          <table><tr><td>Processing takes 5 business days.</td></tr></table>
        </main>
        <footer><p>Copyright 2026 Acme Corp. All rights reserved.</p></footer>
      </body>
    </html>
    """
    res = extract_content_blocks(html, url="https://acme.example/policy")
    assert res["title"] == "Acme Refund & Return Policy"
    assert res["url"] == "https://acme.example/policy"

    texts = [b["text"] for b in res["blocks"]]
    # Noise containers removed
    joined = "\n".join(texts)
    for noise in (
        "Site Header Promo",
        "Home | Shop",
        "Nav role link",
        "Banner role text",
        "Contentinfo role",
        "Sidebar related",
        "OneTrust",
        "Cookiebot",
        "Webx consent",
        "ignore script",
        "Enable JavaScript",
        "Copyright 2026",
    ):
        assert noise not in joined

    # Short junk filtered out, short currency/requirement words kept
    assert "Ok" not in texts
    assert "Learn more" not in texts
    assert "Passport" in texts
    assert "$25 fee" in texts

    # Headings tracked in DOM order and sequential block_idx
    by_text = {b["text"]: b for b in res["blocks"]}
    assert by_text["Items may be returned within 30 days of delivery for a full refund."]["heading"] == "Return Policy"
    assert by_text["Passport"]["heading"] == "Required Documents"
    assert by_text["Final sale items are non-refundable unless damaged on arrival."]["heading"] == "Exceptions"
    assert by_text["Final sale items are non-refundable unless damaged on arrival."]["in_main"] is True
    assert [b["block_idx"] for b in res["blocks"]] == list(range(len(res["blocks"])))

    # Selectors are valid CSS resolving to matching nodes
    tree = LexborHTMLParser(html)
    for b in res["blocks"]:
        matched = tree.css_first(b["selector"])
        assert matched is not None


def test_extract_content_blocks_fallback_when_trafilatura_returns_none(monkeypatch) -> None:
    monkeypatch.setattr(task_mode.trafilatura, "extract", lambda *a, **kw: None)
    html = "<main><article><h1>Policy</h1><p>Full refund within 14 days.</p></article></main>"
    res = extract_content_blocks(html, url="https://example.com/min")
    assert len(res["blocks"]) == 1
    blk = res["blocks"][0]
    assert blk["text"] == "Full refund within 14 days."
    assert blk["in_main"] is True
    assert blk["trafilatura_match"] is False


def test_classify_question_signals() -> None:
    assert classify_question_signals("When is the deadline to apply?") == {"deadline"}
    assert classify_question_signals("How much is the cancellation fee?") == {"fee", "exception"}
    assert classify_question_signals("What documents do I need to bring for ID proof?") == {"documents"}
    assert classify_question_signals("Can I waive a non-refundable ticket?") == {"exception"}
    # Avoid substring false positives ("valid", "buy", "define", "update")
    assert classify_question_signals("Can you define a valid update to buy?") == set()


def test_score_block_stem_heading_signals_and_confidence() -> None:
    block = {
        "text": "Cancellations made within 24 hours incur a $25 cancellation fee unless waived.",
        "heading": "Cancellation Policy",
        "tag": "p",
        "in_main": True,
        "trafilatura_match": True,
    }
    q = "What is the fee if I cancel within 24 hours?"
    signals = classify_question_signals(q)
    assert signals == {"deadline", "fee", "exception"}

    score, matched, conf = score_block(q, block, signals=signals)
    assert score >= 5.5
    assert conf == "high"
    assert set(matched) == {"deadline", "fee", "exception"}

    # Unrelated block gets 0 even with in_main + trafilatura_match
    unrelated = {
        "text": "Our headquarters moved to Seattle last autumn.",
        "heading": "About Us",
        "tag": "p",
        "in_main": True,
        "trafilatura_match": True,
    }
    u_score, u_matched, u_conf = score_block(q, unrelated, signals=signals)
    assert u_score == 0.0
    assert u_matched == []
    assert u_conf == "low"

    # Boilerplate gets penalized
    boilerplate = {
        "text": "© 2026 Acme. All rights reserved. Cookie Preferences | Privacy Policy | Refund Fee | Cancel",
        "heading": "",
        "tag": "p",
        "in_main": False,
        "trafilatura_match": False,
    }
    b_score, _, _ = score_block(q, boilerplate, signals=signals)
    assert b_score < score


def test_rank_answers_across_pages_and_narration() -> None:
    pages = [
        {
            "tab_id": 1,
            "url": "https://airline.example/faq",
            "title": "Airline FAQ",
            "html": """
            <html><body><main>
              <h1>Baggage</h1>
              <p>Checked bags up to 23 kg are included on international routes.</p>
            </main></body></html>
            """,
        },
        {
            "tab_id": 2,
            "url": "https://airline.example/refunds",
            "title": "Airline Refund Rules",
            "html": """
            <html><body><main>
              <h1>Cancellation Fee</h1>
              <p>A $75 cancellation fee applies within 48 hours before departure, except for refundable fares.</p>
            </main></body></html>
            """,
        },
        {
            "tab_id": 3,
            "url": "https://airline.example/notes",
            "title": "Pre-extracted Notes",
            "blocks": [
                {
                    "text": "No fee is charged if you cancel more than 7 days before travel.",
                    "heading": "Free Cancellation",
                    "tag": "p",
                    "selector": "#free-cancel",
                    "block_idx": 0,
                    "in_main": True,
                    "trafilatura_match": False,
                }
            ],
        },
    ]

    citations = rank_answers_across_pages(
        "How much is the cancellation fee and when can I cancel?",
        pages,
        top_k=2,
    )
    assert len(citations) == 2
    assert citations[0]["tab_id"] == 2
    assert citations[0]["tab_title"] == "Airline Refund Rules"
    assert citations[0]["confidence"] == "high"
    assert "fee" in citations[0]["matched_signals"]
    assert set(citations[0].keys()) == {
        "quote",
        "tab_title",
        "url",
        "tab_id",
        "heading",
        "selector",
        "block_idx",
        "score",
        "confidence",
        "matched_signals",
    }

    narration = build_narration("How much is the cancellation fee?", citations)
    assert "Airline Refund Rules" in narration
    assert "$75" in narration

    empty_narration = build_narration("How much is the cancellation fee?", [])
    assert "couldn't find" in empty_narration.lower()


def test_question_echo_penalized_and_tab_diversity():
    question = "What is the cancellation fee or return window?"
    pages = [
        {
            "tab_id": 1,
            "title": "Prompt Checklist",
            "url": "https://chat.local/thread",
            "blocks": [
                {
                    "text": "Open 2 tabs and ask: What is the cancellation fee or return window?",
                    "heading": "Test Steps",
                    "tag": "p",
                    "selector": "#prompt-1",
                    "block_idx": 0,
                    "in_main": True,
                },
                {
                    "text": "Also ask: What is the cancellation fee or return window?",
                    "heading": "Test Steps",
                    "tag": "p",
                    "selector": "#prompt-2",
                    "block_idx": 1,
                    "in_main": True,
                },
            ],
        },
        {
            "tab_id": 2,
            "title": "IndiGo Cancellation Policy",
            "url": "https://airline.local/policy",
            "blocks": [
                {
                    "text": "Domestic flight cancellations incur a ₹3,000 fee up to 3 days before departure",
                    "heading": "Cancellation Fee",
                    "tag": "p",
                    "selector": "#fee-rule",
                    "block_idx": 0,
                    "in_main": True,
                }
            ],
        },
    ]

    citations = rank_answers_across_pages(question, pages, top_k=3)
    assert citations, "Expected at least one ranked citation"
    assert citations[0]["tab_id"] == 2
    assert "₹3,000" in citations[0]["quote"]

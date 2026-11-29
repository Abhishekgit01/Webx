"""Unit tests for Close/Pause Kill-switch, Trap Deduplication, Price History & Table Ripper."""

from __future__ import annotations

import time
from pathlib import Path

from webx.price_history import (
    build_price_history_lookup,
    calculate_lowest_seen,
    canonicalize_product_url,
    detect_store,
    extract_asin,
    generate_sparkline_svg,
    is_site_paused,
    normalize_hostname,
    record_price_point,
    supports_price_history,
    toggle_site_pause,
)
from webx.table_ripper import extract_tables, table_to_markdown, table_to_tsv
from webx.trap_shield import scan_page_traps

ROOT = Path(__file__).resolve().parent.parent


def test_nested_trap_badge_deduplication_and_excluded_containers():
    # 1. Nested matching: container and leaf both match the same trap category
    html = """
    <html>
      <body>
        <div class="terms-wrapper">
          <div class="renewal-container">
            <p class="renewal-text">
              Your subscription will <span class="highlight">auto-renew every month</span> automatically.
            </p>
          </div>
        </div>
        <div class="fee-wrapper">
          <small class="fee-text">
            A convenience fee of $4.95 applies.
          </small>
        </div>
      </body>
    </html>
    """
    res = scan_page_traps(html, url="https://example.com/checkout")
    traps = res["traps"]

    auto_renewals = [t for t in traps if t["category"] == "auto_renewal"]
    hidden_fees = [t for t in traps if t["category"] == "hidden_fee"]

    # Exactly 1 auto_renewal trap kept — the innermost leaf element (span), NOT wrapper divs
    assert len(auto_renewals) == 1
    assert auto_renewals[0]["tag"] in ("span", "p")

    # Exactly 1 hidden_fee trap kept
    assert len(hidden_fees) == 1
    assert hidden_fees[0]["tag"] == "small"

    # 2. Excluded containers: contenteditable, textarea, pre, code outside of form
    noisy_html = """
    <html>
      <body>
        <div contenteditable="true">
          <p>User chat note: I want to auto-renew my subscription later.</p>
        </div>
        <textarea>A convenience fee might be added here.</textarea>
        <pre><code>curl -X POST /api -d "service fee non-refundable"</code></pre>
      </body>
    </html>
    """
    noisy_res = scan_page_traps(noisy_html, url="https://example.com/chat")
    assert len(noisy_res["traps"]) == 0, f"Expected 0 traps in editable/chat containers, got {noisy_res['traps']}"

    # 3. Same elements INSIDE an actual <form> or checkout container ARE inspected
    checkout_html = """
    <html>
      <body>
        <form class="checkout-form">
          <small>A non-refundable service fee applies to this order.</small>
          <p>By clicking pay you agree to recurring charge of $9.99/mo.</p>
        </form>
      </body>
    </html>
    """
    checkout_res = scan_page_traps(checkout_html, url="https://example.com/cart")
    assert len(checkout_res["traps"]) == 2


def test_per_site_pause_list():
    assert normalize_hostname("https://CHATGPT.COM/c/123-abc") == "chatgpt.com"
    assert normalize_hostname("docs.google.com:443") == "docs.google.com"
    assert normalize_hostname("http://127.0.0.1:8766/health") == "127.0.0.1"

    paused_dict = {"chatgpt.com": True, "docs.google.com": True}
    assert is_site_paused("https://chatgpt.com/c/123", paused_dict) is True
    assert is_site_paused("https://docs.google.com/document/d/xyz", paused_dict) is True
    assert is_site_paused("https://amazon.in/dp/123", paused_dict) is False

    paused_set = {"chatgpt.com"}
    assert is_site_paused("chatgpt.com", paused_set) is True
    assert is_site_paused("google.com", paused_set) is False

    # Toggle functionality
    state = {}
    state = toggle_site_pause("https://docs.google.com/document", state)
    assert state == {"docs.google.com": True}
    state = toggle_site_pause("docs.google.com", state)
    assert state == {}


def test_asin_extraction_and_price_history_sparkline():
    # 1. ASIN extraction
    assert extract_asin("https://www.amazon.in/dp/B08L5VJYV7?ref=xyz") == "B08L5VJYV7"
    assert extract_asin("https://www.amazon.com/gp/product/B09G9FPHY6/") == "B09G9FPHY6"
    assert extract_asin("https://amazon.co.uk/item/d/B07XYZ1234") == "B07XYZ1234"
    assert extract_asin("https://example.com/product/123") is None

    # 2. Store detection & canonicalization
    assert detect_store("https://www.amazon.in/dp/B08L5VJYV7") == "amazon_in"
    assert detect_store("https://www.amazon.com/dp/B09G9FPHY6") == "amazon"
    assert detect_store("https://www.flipkart.com/realme-phone/p/itm123") == "flipkart"
    assert detect_store("https://www.myntra.com/shoes/123") == "myntra"
    assert detect_store("https://www.croma.com/tv/p/234") == "croma"
    assert supports_price_history("https://www.flipkart.com/item/p/itm1") is True
    assert supports_price_history("https://unknownstore.example/item") is False

    canonical = canonicalize_product_url("https://www.amazon.in/Product-Title/dp/B08L5VJYV7/?ref=sr_1_1&psc=1&utm_source=ad")
    assert canonical == "https://www.amazon.in/dp/B08L5VJYV7"

    # 3. Timeline recording, deduplication & lowest seen
    timeline: list[dict] = []
    t0 = 1000000.0
    timeline = record_price_point(timeline, 1999.0, "₹", ts=t0)
    assert len(timeline) == 1
    assert timeline[0]["price"] == 1999.0

    # Same price within 6h (21600s) is deduped
    timeline = record_price_point(timeline, 1999.0, "₹", ts=t0 + 3600)
    assert len(timeline) == 1

    # Price drop after 1 hour is recorded
    timeline = record_price_point(timeline, 1699.0, "₹", ts=t0 + 7200)
    assert len(timeline) == 2

    lowest = calculate_lowest_seen(timeline)
    assert lowest is not None
    assert lowest["price"] == 1699.0
    assert lowest["currency"] == "₹"

    # Sparkline SVG generation
    svg = generate_sparkline_svg(timeline, width=120, height=28)
    assert "<svg" in svg
    assert "<polyline" in svg
    assert 'stroke="#0D9462"' in svg
    assert "<circle" in svg

    # Single point yields empty sparkline
    assert generate_sparkline_svg([{"price": 100, "currency": "$"}]) == ""

    # 4. External lookup construction
    ph_lookup = build_price_history_lookup("https://www.amazon.in/dp/B08L5VJYV7")
    assert ph_lookup["engine"] == "pricehistoryapp"
    assert ph_lookup["target_url"] == "https://pricehistoryapp.com/"
    assert ph_lookup["asin"] == "B08L5VJYV7"

    keepa_lookup = build_price_history_lookup("https://www.amazon.in/dp/B08L5VJYV7", engine="keepa")
    assert keepa_lookup["engine"] == "keepa"
    assert "keepa.com/#!product/10-B08L5VJYV7" in keepa_lookup["target_url"]


def test_table_ripper_tsv_and_markdown():
    html = """
    <html>
      <body>
        <table id="specs-table">
          <caption>Cloud Compute Instances</caption>
          <thead>
            <tr>
              <th>Instance</th>
              <th>vCPUs</th>
              <th>RAM</th>
              <th>Hourly Price</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>t4g.nano</td>
              <td>2</td>
              <td>0.5 GB</td>
              <td>$0.0042</td>
            </tr>
            <tr>
              <td>t4g.micro</td>
              <td>2</td>
              <td>1.0 GB</td>
              <td>$0.0084</td>
            </tr>
            <tr>
              <td>t4g.small</td>
              <td>2</td>
              <td>2.0 GB</td>
              <td>$0.0168</td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
    """
    tables = extract_tables(html, min_rows=3, min_cols=2)
    assert len(tables) == 1
    t = tables[0]

    assert t["id"] == "specs-table"
    assert t["caption"] == "Cloud Compute Instances"
    assert t["row_count"] == 3
    assert t["col_count"] == 4
    assert t["headers"] == ["Instance", "vCPUs", "RAM", "Hourly Price"]

    # Minimum cell detected in numeric column 3 (Hourly Price: $0.0042)
    assert len(t["min_cells"]) >= 1
    min_cell = next(m for m in t["min_cells"] if m["col"] == 3)
    assert min_cell["row"] == 0
    assert min_cell["num"] == 0.0042

    # TSV formatting
    tsv = table_to_tsv(t["headers"], t["rows"])
    lines = tsv.split("\n")
    assert len(lines) == 4
    assert lines[0] == "Instance\tvCPUs\tRAM\tHourly Price"
    assert lines[1] == "t4g.nano\t2\t0.5 GB\t$0.0042"

    # Markdown formatting
    md = table_to_markdown(t["headers"], t["rows"])
    assert "| Instance" in md
    assert "| ---" in md
    assert "| t4g.nano" in md
    assert "| t4g.small" in md

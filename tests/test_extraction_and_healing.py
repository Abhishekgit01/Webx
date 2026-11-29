"""Unit tests for E1 perception, E2 extraction hub, and E3 self-healing."""

from __future__ import annotations

from webx.extraction import extract_main_content, extract_product_with_selectolax, normalize_price


def test_price_parser_normalization() -> None:
    disp, val, method = normalize_price("GBP 51.77")
    assert val == 51.77
    assert "51.77" in disp
    assert method == "price-parser"

    disp2, val2, _ = normalize_price("$1,249.50")
    assert disp2 == "$1,249.50"
    assert val2 == 1249.50


def test_selectolax_jsonld_before_upsell_data_price() -> None:
    html = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Product", "name": "FADO Table Lamp", "offers": {"price": "29.99", "priceCurrency": "USD"}}
      </script>
    </head><body>
      <h1>FADO Table Lamp</h1>
      <span data-price="4.99">Bulb $4.99</span>
    </body></html>
    """
    res = extract_product_with_selectolax(html, "https://example.com/lamp")
    assert res is not None
    assert res["price"] == "$29.99"
    assert res["price_value"] == 29.99
    assert "json-ld" in res["method"]


def test_trafilatura_main_content_extraction() -> None:
    html = """
    <html><body>
      <nav>Home | About | Login</nav>
      <main><article>
        <h1>Why Browser Agents Need Receipts</h1>
        <p>Cookie banners and trackers break naive automation. Webx verifies every action.</p>
      </article></main>
      <footer>Copyright 2026</footer>
    </body></html>
    """
    res = extract_main_content(html, "https://example.com/article")
    assert res["ok"] is True
    assert "Webx verifies every action" in res["content"]

"""Unit tests for Step 1: Compare Prices extraction, edge cases, and ranking."""

from __future__ import annotations

from webx.compare import compare_products, same_product
from webx.extraction import extract_product_with_selectolax, normalize_price


def test_eu_decimal_commas_and_indian_grouping() -> None:
    d1, v1, m1 = normalize_price("€29,99")
    assert v1 == 29.99 and d1 == "€29.99" and m1 == "eu-comma"

    d2, v2, m2 = normalize_price("1.299,50 €")
    assert v2 == 1299.50 and d2 == "€1,299.50" and m2 == "eu-comma"

    d3, v3, m3 = normalize_price("₹1,29,999")
    assert v3 == 129999.0 and d3 == "₹129,999.00" and m3 == "indian-grouping"

    d4, v4, _ = normalize_price("Rs. 500")
    assert v4 == 500.0 and d4 == "₹500.00"

    d5, v5, _ = normalize_price("INR 1,29,999")
    assert v5 == 129999.0 and d5 == "₹129,999.00"

    d6, v6, _ = normalize_price("Rs 49,999")
    assert v6 == 49999.0 and d6 == "₹49,999.00"


def test_regex_only_without_product_signal_is_unreadable_and_never_scored() -> None:
    from webx.extraction import extract_options
    from webx.scoring import score_options

    news_html = "<html><body><h1>World News</h1><p>Subscribe today for just €1.00 per month.</p></body></html>"
    out = extract_options(news_html, "https://news.example/en")
    assert out["tier"] == "unreadable"
    assert out["options"] == []

    # Even with a product signal, regex-only is tier="estimated_regex", never "structured", and never enters scoring
    prod_html = "<html><body><h1>Basic Tee</h1><p>Rs. 500</p><button>Add to cart</button></body></html>"
    out2 = extract_options(prod_html, "https://shop.example/tee")
    assert out2["tier"] == "estimated_regex"
    assert out2["options"][0]["price"] == "₹500.00"
    assert out2["options"][0]["currency"] == "INR"
    scored = score_options(out2["options"])
    assert scored["comparable_count"] == 0

    # Optional corroboration flag (off by default)
    assert out2["confidence"] == "low"
    out_corr = extract_options(prod_html, "https://shop.example/tee", corroborate_regex=True)
    assert out_corr["confidence"] == "medium"


def test_page_type_classifier_prevents_listing_as_single_product() -> None:
    from webx.extraction import classify_page_type, extract_options

    listing_html = """
    <html><body>
      <div itemtype="https://schema.org/Product"><span itemprop="price">$10.00</span></div>
      <div itemtype="https://schema.org/Product"><span itemprop="price">$20.00</span></div>
      <div itemtype="https://schema.org/Product"><span itemprop="price">$30.00</span></div>
      <div itemtype="https://schema.org/Product"><span itemprop="price">$40.00</span></div>
      <ul class="grid">
        <li class="card"><h3>Item A</h3><span>$10.00</span></li>
        <li class="card"><h3>Item B</h3><span>$20.00</span></li>
        <li class="card"><h3>Item C</h3><span>$30.00</span></li>
        <li class="card"><h3>Item D</h3><span>$40.00</span></li>
        <li class="card"><h3>Item E</h3><span>$50.00</span></li>
        <li class="card"><h3>Item F</h3><span>$60.00</span></li>
      </ul>
    </body></html>
    """
    assert classify_page_type(listing_html, "https://shop.example/list") == "listing"
    out = extract_options(listing_html, "https://shop.example/list")
    assert out["page_type"] == "listing"
    assert out["tier"] == "listing"
    assert len(out["options"]) == 6

    # Product page with a 2-card "related products" footer must stay "product"
    product_with_related = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Product", "name": "Trail Jacket", "offers": {"price": "59.00", "priceCurrency": "USD"}}
      </script>
    </head><body>
      <h1>Trail Jacket</h1>
      <button>Add to cart</button>
      <ul class="related">
        <li class="card"><h3>Socks</h3><span>$9.00</span></li>
        <li class="card"><h3>Cap</h3><span>$15.00</span></li>
      </ul>
    </body></html>
    """
    assert classify_page_type(product_with_related, "https://shop.example/trail-jacket") == "product"


def test_strikethrough_skipped_and_sale_flagged() -> None:
    html = """
    <html><body>
      <h1>Trail Jacket</h1>
      <del class="price">$99.00</del>
      <span class="sale-price">$59.00</span>
    </body></html>
    """
    res = extract_product_with_selectolax(html, "https://example.com/jacket")
    assert res is not None
    assert res["price_value"] == 59.0
    assert res["price_type"] == "sale"
    assert res["confidence"] == "low"


def test_aggregate_offer_and_out_of_stock_excluded_from_best() -> None:
    agg_html = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Product", "name": "Desk Lamp", "brand": "Acme", "sku": "L1",
         "offers": {"@type": "AggregateOffer", "lowPrice": "19.99", "highPrice": "39.99", "priceCurrency": "USD", "availability": "https://schema.org/InStock"}}
      </script>
    </head><body><h1>Desk Lamp</h1></body></html>
    """
    oos_html = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Product", "name": "Desk Lamp", "brand": "Acme", "sku": "L1",
         "offers": {"@type": "Offer", "price": "15.00", "priceCurrency": "USD", "availability": "https://schema.org/OutOfStock"}}
      </script>
    </head><body><h1>Desk Lamp</h1></body></html>
    """
    r_agg = extract_product_with_selectolax(agg_html, "https://a.example/lamp")
    r_oos = extract_product_with_selectolax(oos_html, "https://b.example/lamp")
    assert r_agg["price_type"] == "range"
    assert r_oos["availability"] == "OutOfStock"

    comp = compare_products([r_agg, r_oos])
    assert comp["best"] is None
    assert "Best unclear" in comp["reason"]


def test_upsell_widget_ignored_for_jsonld_and_shipping_preserved() -> None:
    html = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Product", "name": "FADO Table Lamp", "brand": "IKEA", "gtin13": "1234567890123",
         "offers": {"@type": "Offer", "price": "29.99", "priceCurrency": "USD", "availability": "https://schema.org/InStock",
                    "shippingDetails": {"shippingRate": {"value": "5.00", "currency": "USD"}}}}
      </script>
    </head><body>
      <h1>FADO Table Lamp</h1>
      <span data-price="4.99">Bulb $4.99</span>
    </body></html>
    """
    res = extract_product_with_selectolax(html, "https://ikea.example/fado")
    assert res["price_value"] == 29.99
    assert res["shipping"] == "5.00 USD"
    assert res["identifiers"]["gtin13"] == "1234567890123"


def test_multiple_currencies_and_same_product_check() -> None:
    r1 = {"title": "FADO Table Lamp", "brand": "IKEA", "identifiers": {"sku": "700"}, "price": "$29.99", "price_value": 29.99, "currency": "USD", "availability": "InStock", "confidence": "high", "price_type": "exact", "method": "json-ld", "url": "https://us.example"}
    r2 = {"title": "FADO Table Lamp", "brand": "IKEA", "identifiers": {"sku": "700"}, "price": "€24.99", "price_value": 24.99, "currency": "EUR", "availability": "InStock", "confidence": "high", "price_type": "exact", "method": "json-ld", "url": "https://eu.example"}
    r3 = {"title": "Running Shoes", "brand": "Nike", "identifiers": {"sku": "999"}, "price": "$20.00", "price_value": 20.0, "currency": "USD", "availability": "InStock", "confidence": "high", "price_type": "exact", "method": "json-ld", "url": "https://shoes.example"}

    # Different products never ranked as equals
    mismatch = compare_products([r1, r3])
    assert mismatch["comparable"] is False
    assert mismatch["best"] is None

    # Multiple currencies without exchange rate -> Best unclear
    multi = compare_products([r1, r2])
    assert multi["best"] is None
    assert "multiple currencies" in multi["reason"]

    # With explicit user exchange rate -> ranked
    converted = compare_products([r1, r2], exchange_rates={"USD": 1.0, "EUR": 1.1})
    assert converted["best"]["url"] == "https://eu.example"


def test_low_confidence_never_declares_best() -> None:
    r_low = {"title": "Lamp", "brand": "", "identifiers": {}, "price": "$19.99", "price_value": 19.99, "currency": "USD", "availability": "InStock", "confidence": "low", "price_type": "exact", "method": "text-regex", "url": "https://low.example"}
    ok, _ = same_product(r_low, r_low)
    assert ok is True
    comp = compare_products([r_low])
    assert comp["best"] is None
    assert "no structured-data confidence" in comp["reason"]

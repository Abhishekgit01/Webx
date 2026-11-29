"""Property tests and failure injection for Step 1B (Tier 1-3 extraction & Bayesian value scoring)."""

from __future__ import annotations

from typing import Any

from webx.extraction import extract_listing_cards, extract_options
from webx.providers.base import LLMProvider
from webx.providers.router import ProviderRouter
from webx.scoring import apply_priorities, parse_priorities, score_options


def _opt(
    title: str,
    price_val: float,
    *,
    rating: float | None = None,
    reviews: int | None = None,
    currency: str = "USD",
    tier: str = "structured",
    avail: str = "InStock",
    url: str = "https://shop.example/p",
) -> dict[str, Any]:
    return {
        "title": title,
        "price": f"${price_val:.2f}",
        "price_value": price_val,
        "currency": currency,
        "availability": avail,
        "rating": rating,
        "review_count": reviews,
        "tier": tier,
        "confidence": "high" if tier == "structured" else "low",
        "source_evidence": {"url": url, "method": tier, "matched_snippet": str(price_val)},
    }


def test_lower_price_at_equal_quality_raises_value() -> None:
    a = _opt("Lamp A", 20.0, rating=4.5, reviews=100)
    b = _opt("Lamp B", 40.0, rating=4.5, reviews=100)
    res = score_options([a, b])
    assert a["value_index"] > b["value_index"]
    assert res["badges"]["best_value"]["title"] == "Lamp A"
    assert res["badges"]["lowest_price"]["title"] == "Lamp A"


def test_more_reviews_at_equal_mean_above_prior_raises_adjusted_rating() -> None:
    # Prior C = mean([3.0, 4.8, 4.8]) = 4.2. With R=4.8 > C, more reviews -> higher adjusted_rating.
    low_n = _opt("Few Reviews", 25.0, rating=4.8, reviews=5)
    high_n = _opt("Many Reviews", 25.0, rating=4.8, reviews=200)
    anchor = _opt("Low Anchor", 25.0, rating=3.0, reviews=50)
    res = score_options([low_n, high_n, anchor], prior_m=25.0)
    assert high_n["adjusted_rating"] > low_n["adjusted_rating"]
    assert res["badges"]["best_rated_adjusted"]["title"] == "Many Reviews"


def test_missing_rating_gives_not_enough_data() -> None:
    a = _opt("No Rating 1", 20.0, rating=None, reviews=None)
    b = _opt("Only One Rated", 25.0, rating=4.5, reviews=50)
    res = score_options([a, b])
    assert res["badges"]["best_value"] is None
    assert "not enough data" in res["why"]["best_value"]


def test_currencies_never_mixed() -> None:
    usd = _opt("Lamp US", 20.0, rating=4.5, reviews=50, currency="USD")
    eur = _opt("Lamp EU", 18.0, rating=4.6, reviews=50, currency="EUR")
    res = score_options([usd, eur])
    assert res["badges"]["best_value"] is None
    assert "currencies never mixed" in res["why"]["best_value"]


def test_tier2_listing_cards_extracted() -> None:
    html = """
    <html><body><ul class="products">
      <li class="card"><h3>Desk Lamp A</h3><span class="price">$29.99</span><span>4.6 out of 5</span><span>120 reviews</span><img src="/a.jpg"/></li>
      <li class="card"><h3>Desk Lamp B</h3><span class="price">$39.99</span><span>4.8 out of 5</span><span>40 reviews</span><img src="/b.jpg"/></li>
    </ul></body></html>
    """
    cards = extract_listing_cards(html, "https://shop.example/lamps")
    assert len(cards) == 2
    assert cards[0]["tier"] == "listing"
    assert cards[0]["rating"] == 4.6 and cards[0]["review_count"] == 120
    out = extract_options(html, "https://shop.example/lamps")
    assert out["tier"] == "listing"


def test_tier3_estimated_never_ranked_equal_and_misleading_quote_rejected() -> None:
    class _FakeSnapPage:
        def evaluate(self, _script, _limit=40):
            return [{"ref": "e1", "role": "heading", "name": "Special Offer 49 dollars", "state": ""}]
        def locator(self, _sel):
            raise RuntimeError("no aria_snapshot")
        def content(self):
            return "<html><body><div>Special Offer</div></body></html>"

    class _FakeLLM(LLMProvider):
        def __init__(self, payload):
            self.name = "fake"
            self.scope = "local"
            self.model = "fake-2b"
            self._payload = payload
        def capabilities(self): return {"provider": "fake"}
        def health(self): return {"ok": True, "provider": "fake", "detail": "ok"}
        def generate_structured(self, messages, json_schema, max_tokens=160, timeout=15.0):
            return self._payload

    # Misleading/hallucinated quote not in snapshot -> must return unreadable ("couldn't read")
    bad_router = ProviderRouter(chains={"llm": [_FakeLLM({"found": True, "title": "Fake", "price_text": "$1.00", "quoted_source": "$1.00 ONLY TODAY"})]})
    bad_res = extract_options("<html><body><div>Special Offer</div></body></html>", "https://t3.example", page=_FakeSnapPage(), router=bad_router)
    assert bad_res["tier"] == "unreadable"

    # Valid quoted Tier 3 -> labelled estimated_model, excluded from Tier 1/2 scoring
    good_router = ProviderRouter(chains={"llm": [_FakeLLM({"found": True, "title": "Special Offer", "price_text": "$49.00", "quoted_source": "Special Offer 49 dollars"})]})
    good_res = extract_options("<html><body><div>Special Offer</div></body></html>", "https://t3.example", page=_FakeSnapPage(), router=good_router)
    assert good_res["tier"] == "estimated_model"
    assert good_res["confidence"] == "low"
    scored = score_options(good_res["options"])
    assert scored["comparable_count"] == 0 and scored["estimated_excluded"] == 1


def test_priorities_require_confirmation() -> None:
    p = parse_priorities("under $30 in stock")
    assert p["confirmed"] is False and p["max_price"] == 30.0 and p["in_stock_only"] is True
    opts = [_opt("Cheap", 20.0), _opt("Expensive", 50.0)]
    assert len(apply_priorities(opts, p)) == 2
    p["confirmed"] = True
    assert [o["title"] for o in apply_priorities(opts, p)] == ["Cheap"]

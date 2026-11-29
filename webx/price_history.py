"""1-Click Price History: ASIN extraction, local timeline sparklines, and external lookups."""

from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

# Supported domains for 1-click price history
_AMAZON_HOST_RE = re.compile(r"^(?:[a-z0-9-]+\.)?amazon\.(?:in|com|co\.uk|de|fr|it|es|ca|co\.jp)$", re.I)
_FLIPKART_HOST_RE = re.compile(r"^(?:[a-z0-9-]+\.)?flipkart\.com$", re.I)
_MYNTRA_HOST_RE = re.compile(r"^(?:[a-z0-9-]+\.)?myntra\.com$", re.I)
_CROMA_HOST_RE = re.compile(r"^(?:[a-z0-9-]+\.)?croma\.com$", re.I)

# ASIN extraction patterns
_ASIN_RE = re.compile(r"(?:/dp/|/gp/product/|/d/|asin=)([A-Z0-9]{10})(?:[/?&#]|$)", re.I)

# Keepa Amazon domain IDs
_KEEPA_DOMAIN_IDS: dict[str, int] = {
    "amazon.com": 1,
    "amazon.co.uk": 2,
    "amazon.de": 3,
    "amazon.fr": 4,
    "amazon.co.jp": 5,
    "amazon.ca": 6,
    "amazon.it": 8,
    "amazon.es": 9,
    "amazon.in": 10,
}

_TRACKING_PARAMS = frozenset(
    {
        "ref",
        "ref_",
        "tag",
        "linkCode",
        "camp",
        "creative",
        "creativeASIN",
        "ascsubtag",
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "fbclid",
        "gclid",
        "dchild",
        "keywords",
        "qid",
        "sr",
        "crid",
        "sprefix",
        "psc",
    }
)


def extract_asin(url: str) -> str | None:
    """Extract 10-character Amazon ASIN from URL, or None if not found."""
    if not url:
        return None
    m = _ASIN_RE.search(url)
    if m:
        return m.group(1).upper()
    return None


def detect_store(url: str) -> str | None:
    """Detect supported retailer store identifier from URL."""
    if not url:
        return None
    try:
        host = urlparse(url).netloc.lower()
    except Exception:
        return None

    if "amazon.in" in host:
        return "amazon_in"
    if _AMAZON_HOST_RE.match(host):
        return "amazon"
    if _FLIPKART_HOST_RE.match(host):
        return "flipkart"
    if _MYNTRA_HOST_RE.match(host):
        return "myntra"
    if _CROMA_HOST_RE.match(host):
        return "croma"
    return None


def supports_price_history(url: str) -> bool:
    """Return True if the URL belongs to a supported store for price history lookup."""
    return detect_store(url) is not None


def canonicalize_product_url(url: str) -> str:
    """Strip marketing & tracking query parameters to form a clean canonical URL."""
    if not url:
        return ""
    try:
        parsed = urlparse(url.strip())
        host = parsed.netloc.lower()
        asin = extract_asin(url)
        if asin and _AMAZON_HOST_RE.match(host):
            # Form clean amazon dp URL
            scheme = parsed.scheme or "https"
            return f"{scheme}://{host}/dp/{asin}"

        # Otherwise strip tracking params from query
        qs = parse_qs(parsed.query, keep_blank_values=False)
        clean_qs = {k: v for k, v in qs.items() if k.lower() not in _TRACKING_PARAMS and not k.startswith("utm_")}
        new_query = urlencode(clean_qs, doseq=True)
        return urlunparse((parsed.scheme or "https", host, parsed.path, "", new_query, ""))
    except Exception:
        return url.split("?")[0]


def record_price_point(
    history: list[dict[str, Any]],
    price: float,
    currency: str = "₹",
    ts: float | int | None = None,
    min_interval_seconds: int = 21600,  # 6 hours
    max_points: int = 30,
) -> list[dict[str, Any]]:
    """Append a price point to the timeline, deduping if unchanged within 6 hours.

    Capped at max_points (default 30).
    """
    now = float(time.time() if ts is None else ts)
    price_val = round(float(price), 2)
    cur = currency.strip() or "₹"

    result = [dict(p) for p in history]
    if result:
        last = result[-1]
        last_price = round(float(last.get("price", 0)), 2)
        last_cur = str(last.get("currency", "")).strip()
        last_ts = float(last.get("ts", 0))

        # Deduplicate if price & currency unchanged within min_interval_seconds (6h)
        if last_price == price_val and last_cur == cur and (now - last_ts) < min_interval_seconds:
            return result

    result.append({"price": price_val, "currency": cur, "ts": now})
    if len(result) > max_points:
        result = result[-max_points:]
    return result


def calculate_lowest_seen(history: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Find the lowest observed price and its currency from history points."""
    if not history:
        return None
    valid = [p for p in history if isinstance(p.get("price"), (int, float))]
    if not valid:
        return None
    lowest = min(valid, key=lambda x: float(x["price"]))
    return {
        "price": round(float(lowest["price"]), 2),
        "currency": lowest.get("currency", "₹"),
        "ts": lowest.get("ts"),
    }


def generate_sparkline_svg(
    history: list[dict[str, Any]],
    width: int = 120,
    height: int = 28,
    stroke_color: str = "#0D9462",
) -> str:
    """Render a compact inline SVG sparkline when >= 2 price points exist.

    Returns an empty string if fewer than 2 valid points exist.
    """
    valid = [p for p in history if isinstance(p.get("price"), (int, float))]
    if len(valid) < 2:
        return ""

    prices = [float(p["price"]) for p in valid]
    min_p = min(prices)
    max_p = max(prices)
    p_range = max_p - min_p

    padding = 4
    w = max(40, width)
    h = max(16, height)
    plot_w = w - (padding * 2)
    plot_h = h - (padding * 2)

    n = len(prices)
    points: list[tuple[float, float]] = []
    for i, p in enumerate(prices):
        x = padding + (i / (n - 1)) * plot_w
        if p_range == 0:
            y = padding + plot_h / 2
        else:
            # higher price = lower y (SVG origin at top)
            y = padding + (1.0 - (p - min_p) / p_range) * plot_h
        points.append((round(x, 1), round(y, 1)))

    pts_str = " ".join(f"{x},{y}" for x, y in points)
    last_x, last_y = points[-1]
    min_idx = prices.index(min_p)
    min_x, min_y = points[min_idx]

    return (
        f'<svg width="{w}" height="{h}" viewBox="0 0 {w} {h}" fill="none" '
        f'xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Price history sparkline">'
        f'<polyline points="{pts_str}" fill="none" stroke="{stroke_color}" stroke-width="2" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
        f'<circle cx="{min_x}" cy="{min_y}" r="2.5" fill="#09744D"/>'
        f'<circle cx="{last_x}" cy="{last_y}" r="2" fill="{stroke_color}"/>'
        f"</svg>"
    )


def build_price_history_lookup(url: str, engine: str = "pricehistoryapp") -> dict[str, Any]:
    """Construct external price history lookup details (Keepa or pricehistoryapp)."""
    canonical_url = canonicalize_product_url(url)
    asin = extract_asin(url)
    store = detect_store(url)

    if engine == "keepa" and asin:
        # Determine Keepa domain ID
        try:
            host = urlparse(url).netloc.lower()
            clean_host = re.sub(r"^www\.", "", host)
            domain_id = _KEEPA_DOMAIN_IDS.get(clean_host, 1)
        except Exception:
            domain_id = 1
        return {
            "engine": "keepa",
            "store": store or "amazon",
            "asin": asin,
            "canonical_url": canonical_url,
            "target_url": f"https://keepa.com/#!product/{domain_id}-{asin}",
            "auto_fill_required": False,
        }

    # Default: pricehistoryapp.com (ideal for Indian & global stores)
    return {
        "engine": "pricehistoryapp",
        "store": store or "general",
        "asin": asin,
        "canonical_url": canonical_url,
        "target_url": "https://pricehistoryapp.com/",
        "product_url": canonical_url,
        "auto_fill_required": True,
        "input_selector": "input[type='text'], input[type='search'], input[placeholder*='URL' i]",
    }


def normalize_hostname(url_or_host: str) -> str:
    """Normalize a URL or host string to clean lowercase hostname (without port)."""
    if not url_or_host:
        return ""
    text = str(url_or_host).strip().lower()
    if "://" in text:
        try:
            h = urlparse(text).hostname
            if h:
                return h.lower()
        except Exception:
            pass
    # Strip potential path or port
    clean = text.split("/")[0]
    return clean.split(":")[0]


def is_site_paused(url_or_host: str, paused_sites: Any) -> bool:
    """Check if the given site/URL is in the paused list."""
    host = normalize_hostname(url_or_host)
    if not host:
        return False
    if isinstance(paused_sites, dict):
        return bool(paused_sites.get(host))
    if isinstance(paused_sites, (set, list, tuple)):
        return host in paused_sites
    return False


def toggle_site_pause(url_or_host: str, paused_sites: dict[str, bool]) -> dict[str, bool]:
    """Toggle paused state for hostname in a dict, returning a new dict."""
    host = normalize_hostname(url_or_host)
    if not host:
        return dict(paused_sites or {})
    res = dict(paused_sites or {})
    if res.get(host):
        del res[host]
    else:
        res[host] = True
    return res

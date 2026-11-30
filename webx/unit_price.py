"""Deterministic Unit-Price X-Ray, Hidden-Fee Detector, URL Cleaner, Clipboard Entity Extractor & Hibernated Memory Search."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

TRACKING_PARAMS = frozenset({
    "fbclid", "gclid", "dclid", "msclkid", "igshid", "si", "mc_cid", "mc_eid",
    "ref", "ref_", "psc", "yclid", "_hsenc", "_hsmi", "mkt_tok", "spm",
})

_PRICE_RE = re.compile(r"(₹|Rs\.?|INR|\$|€)\s*([\d,]+(?:\.\d{1,2})?)", re.I)
_QTY_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(kg|g|grams?|ml|l|ltr|liters?|gb|tb|mb|months?|mo|year|yr)\b",
    re.I,
)
_FEE_LINE_RE = re.compile(
    r"(convenience\s+fee|platform\s+fee|handling\s+fee|delivery\s+fee|service\s+fee|gst|tax)\D{0,24}(₹|Rs\.?|INR|\$|€)\s*([\d,]+(?:\.\d{1,2})?)",
    re.I,
)

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"(?:\+91[\s-]?)?[6-9]\d{9}\b|\+\d{1,3}[\s-]?\d{6,12}\b")
_IFSC_RE = re.compile(r"\b[A-Z]{4}0[A-Z0-9]{6}\b")
_DATE_RE = re.compile(r"\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b", re.I)
_ORDER_RE = re.compile(r"\b(?:ORD|INV|TXN|REF|AWB)[-_#]?[A-Z0-9]{4,16}\b", re.I)


def _norm_currency(sym: str) -> str:
    s = (sym or "").strip().lower()
    if s in ("₹", "rs", "rs.", "inr"):
        return "₹"
    if s == "$":
        return "$"
    if s == "€":
        return "€"
    return sym


def _fmt_price(val: float) -> str:
    if val >= 100:
        return f"{val:,.0f}"
    if val >= 10:
        return f"{val:.1f}".rstrip("0").rstrip(".")
    return f"{val:.2f}".rstrip("0").rstrip(".")


def parse_unit_price(text: str) -> dict[str, Any] | None:
    """Parse a price + quantity string and return normalized unit-price label."""
    s = str(text or "")
    pm = _PRICE_RE.search(s)
    qm = _QTY_RE.search(s)
    if not pm or not qm:
        return None
    cur = _norm_currency(pm.group(1))
    try:
        price = float(pm.group(2).replace(",", ""))
        qty = float(qm.group(1))
    except ValueError:
        return None
    if price <= 0 or qty <= 0:
        return None

    unit = qm.group(2).lower()
    if unit in ("g", "gram", "grams"):
        per_100g = (price / qty) * 100.0
        return {"currency": cur, "price": price, "unit_price": round(per_100g, 2), "label": f"{cur}{_fmt_price(per_100g)} / 100g"}
    if unit == "kg":
        per_100g = (price / (qty * 1000.0)) * 100.0
        return {"currency": cur, "price": price, "unit_price": round(per_100g, 2), "label": f"{cur}{_fmt_price(per_100g)} / 100g"}
    if unit == "ml":
        per_100ml = (price / qty) * 100.0
        return {"currency": cur, "price": price, "unit_price": round(per_100ml, 2), "label": f"{cur}{_fmt_price(per_100ml)} / 100ml"}
    if unit in ("l", "ltr") or unit.startswith("liter"):
        per_100ml = (price / (qty * 1000.0)) * 100.0
        return {"currency": cur, "price": price, "unit_price": round(per_100ml, 2), "label": f"{cur}{_fmt_price(per_100ml)} / 100ml"}
    if unit == "gb":
        per_gb = price / qty
        return {"currency": cur, "price": price, "unit_price": round(per_gb, 2), "label": f"{cur}{_fmt_price(per_gb)} / GB"}
    if unit == "tb":
        per_gb = price / (qty * 1024.0)
        return {"currency": cur, "price": price, "unit_price": round(per_gb, 2), "label": f"{cur}{_fmt_price(per_gb)} / GB"}
    if unit == "mb":
        per_gb = (price / qty) * 1024.0
        return {"currency": cur, "price": price, "unit_price": round(per_gb, 2), "label": f"{cur}{_fmt_price(per_gb)} / GB"}
    if unit.startswith("year") or unit == "yr":
        per_mo = price / (qty * 12.0)
        return {"currency": cur, "price": price, "unit_price": round(per_mo, 2), "label": f"{cur}{_fmt_price(per_mo)} / mo"}
    if unit.startswith("mo"):
        per_mo = price / qty
        return {"currency": cur, "price": price, "unit_price": round(per_mo, 2), "label": f"{cur}{_fmt_price(per_mo)} / mo"}
    return None


def detect_hidden_fees(text: str) -> dict[str, Any]:
    """Detect hidden checkout fees (convenience, platform, handling, GST) and compute true total."""
    s = str(text or "")
    fees: list[dict[str, Any]] = []
    currency = "₹"
    for m in _FEE_LINE_RE.finditer(s):
        label = re.sub(r"\s+", " ", m.group(1)).strip().title()
        cur = _norm_currency(m.group(2))
        currency = cur
        try:
            amt = float(m.group(3).replace(",", ""))
        except ValueError:
            continue
        fees.append({"label": label, "amount": amt, "currency": cur})

    all_prices: list[float] = []
    for pm in _PRICE_RE.finditer(s):
        try:
            all_prices.append(float(pm.group(2).replace(",", "")))
            currency = _norm_currency(pm.group(1))
        except ValueError:
            pass
    fee_sum = round(sum(f["amount"] for f in fees), 2)
    base_price = round(max(all_prices), 2) if all_prices else 0.0
    true_total = round(base_price + fee_sum, 2) if base_price > 0 else fee_sum
    return {
        "currency": currency,
        "base_price": base_price,
        "fees": fees,
        "fee_total": fee_sum,
        "true_total": true_total,
    }


def strip_tracking_params(raw_url: str) -> dict[str, Any]:
    """Strip common tracking query parameters and return clean URL + removed count."""
    url = str(raw_url or "").strip()
    if not url:
        return {"clean_url": "", "removed_count": 0}
    try:
        parsed = urlparse(url)
    except Exception:
        return {"clean_url": url, "removed_count": 0}
    kept: list[tuple[str, str]] = []
    removed = 0
    for k, v in parse_qsl(parsed.query, keep_blank_values=True):
        kl = k.lower()
        if kl.startswith("utm_") or kl in TRACKING_PARAMS:
            removed += 1
        else:
            kept.append((k, v))
    clean_q = urlencode(kept, doseq=True)
    clean_url = urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, clean_q, parsed.fragment))
    return {"clean_url": clean_url, "removed_count": removed}


def extract_clipboard_entities(text: str) -> list[dict[str, str]]:
    """Extract structured chips (Email, Phone, IFSC, Date, Amount, Order ID) from copied text."""
    s = str(text or "").strip()
    if not s:
        return []
    chips: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def _add(kind: str, val: str) -> None:
        v = val.strip()
        if v and (kind, v) not in seen:
            seen.add((kind, v))
            chips.append({"type": kind, "value": v})

    for m in _EMAIL_RE.finditer(s):
        _add("Email", m.group(0))
    for m in _IFSC_RE.finditer(s):
        _add("IFSC", m.group(0))
    for m in _ORDER_RE.finditer(s):
        _add("Order ID", m.group(0))
    for m in _PHONE_RE.finditer(s):
        _add("Phone", m.group(0))
    for m in _DATE_RE.finditer(s):
        _add("Date", m.group(0))
    for m in _PRICE_RE.finditer(s):
        _add("Amount", f"{_norm_currency(m.group(1))}{m.group(2)}")
    return chips


def search_hibernated_memory(query: str, records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Search saved hibernated tab snapshots without waking sleeping tabs."""
    q_tokens = [tok for tok in re.findall(r"[a-z0-9]+", str(query or "").lower()) if len(tok) >= 2]
    if not q_tokens or not isinstance(records, list):
        return []
    hits: list[dict[str, Any]] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        hay = " ".join([
            str(rec.get("title") or ""),
            str(rec.get("url") or ""),
            str(rec.get("summary") or ""),
            " ".join(str(p) for p in (rec.get("prices") or [])),
            " ".join(str(k) for k in (rec.get("key_facts") or [])),
        ]).lower()
        score = sum(1 for tok in q_tokens if tok in hay)
        if score > 0:
            hits.append({**rec, "score": score, "sleeping": True})
    hits.sort(key=lambda r: r["score"], reverse=True)
    return hits

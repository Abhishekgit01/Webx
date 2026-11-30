"""Unit tests for Mega-Pack 1: 7 Everyday Browser Superpowers."""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import urllib.request

from webx.bridge_server import create_bridge_server
from webx.unit_price import (
    detect_hidden_fees,
    extract_clipboard_entities,
    parse_unit_price,
    search_hibernated_memory,
    strip_tracking_params,
)


def test_unit_price_normalization():
    p1 = parse_unit_price("Organic Oats 425g pack for ₹100")
    assert p1 is not None and p1["label"] == "₹23.5 / 100g"

    p2 = parse_unit_price("256 GB NVMe SSD at Rs. 18,944")
    assert p2 is not None and p2["label"] == "₹74 / GB"

    p3 = parse_unit_price("1.5 kg detergent $15")
    assert p3 is not None and p3["label"] == "$1 / 100g"


def test_hidden_fee_detection():
    res = detect_hidden_fees("Subtotal ₹1,499\nConvenience Fee ₹49\nPlatform Fee ₹15\nGST ₹85")
    assert res["base_price"] == 1499.0
    assert res["fee_total"] == 149.0
    assert res["true_total"] == 1648.0
    assert len(res["fees"]) == 3


def test_strip_tracking_params():
    dirty = "https://example.com/dp/B09XS7JWHH?utm_source=ig&utm_medium=social&fbclid=abc&gclid=xyz&ref=nav&color=black"
    res = strip_tracking_params(dirty)
    assert res["removed_count"] == 5
    assert res["clean_url"] == "https://example.com/dp/B09XS7JWHH?color=black"


def test_clipboard_entity_extraction():
    txt = "Send ₹1,250 to aarav@example.com, IFSC HDFC0001234, Phone +91 9876543210 on 2026-11-30 for ORD-9921AB."
    chips = extract_clipboard_entities(txt)
    kinds = {c["type"]: c["value"] for c in chips}
    assert kinds["Email"] == "aarav@example.com"
    assert kinds["IFSC"] == "HDFC0001234"
    assert kinds["Order ID"] == "ORD-9921AB"
    assert kinds["Date"] == "2026-11-30"
    assert "Phone" in kinds and "Amount" in kinds


def test_hibernated_memory_search():
    records = [
        {"tabId": 11, "title": "Sony WH-1000XM5", "url": "https://shop.example/xm5", "summary": "Noise cancelling headphones ₹26,990", "prices": ["₹26,990"], "key_facts": ["30h battery"]},
        {"tabId": 12, "title": "Exam Timetable", "url": "https://uni.example/exam", "summary": "Algorithms exam on Friday 10 AM", "prices": [], "key_facts": ["Room 302"]},
    ]
    hits = search_hibernated_memory("headphones battery", records)
    assert len(hits) == 1
    assert hits[0]["tabId"] == 11
    assert hits[0]["sleeping"] is True


def test_bridge_link_peek_endpoint(tmp_path):
    class _Page(BaseHTTPRequestHandler):
        def do_GET(self):
            body = b"<html><head><title>Webx Peek Target</title></head><body><p>First important sentence about privacy. Second detailed sentence about local inference.</p></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            return

    site = ThreadingHTTPServer(("127.0.0.1", 0), _Page)
    site_port = site.server_address[1]
    threading.Thread(target=site.serve_forever, daemon=True).start()

    bridge = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path)
    bport = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{bport}/link_peek",
            data=json.dumps({"url": f"http://127.0.0.1:{site_port}/article"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["title"] == "Webx Peek Target"
        assert len(data["bullets"]) >= 1
    finally:
        bridge.shutdown()
        bridge.server_close()
        site.shutdown()
        site.server_close()

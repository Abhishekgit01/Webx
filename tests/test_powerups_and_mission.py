"""Unit tests for Mega-Pack 2: Mindmap, Multi-Diagram Specs, File Dropzone, CMP Rules, and Mission Mode."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
import threading
import urllib.request
import zipfile

from webx.bridge_server import create_bridge_server
from webx.doc_dropzone import DocDropzoneEngine
from webx.mindmap_gen import MindmapGenerator, build_deterministic_mindmap
from webx.visual_explainer import VALID_PRESETS, validate_explainer_storyboard

ROOT = Path(__file__).resolve().parent.parent


def test_mindmap_deterministic_and_bridge_route(tmp_path):
    tree = build_deterministic_mindmap(
        goal="Study Plan",
        tabs=[{"tabId": 1, "title": "Algorithms Notes", "text": "Dynamic programming. Graph traversal."}],
    )
    assert tree["root"] == "Study Plan"
    assert len(tree["children"]) == 1

    mg = MindmapGenerator(chat_fn=lambda _p: (_ for _ in ()).throw(RuntimeError("offline")))
    bridge = create_bridge_server(host="127.0.0.1", port=0, mindmap_generator=mg, cache_dir=tmp_path)
    port = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/mindmap",
            data=json.dumps({"goal": "Exam", "tabs": [{"tabId": 2, "title": "Trees", "text": "Binary trees."} ]}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        assert data["ok"] is True
        assert data["tree"]["root"] == "Exam"
    finally:
        bridge.shutdown()
        bridge.server_close()


def test_multi_diagram_presets_validated():
    for preset in ("flowchart", "sequence", "timeline_gantt", "state_machine"):
        assert preset in VALID_PRESETS
        sb = validate_explainer_storyboard({
            "title": "Demo",
            "diagram_preset": preset,
            "hotspots": [{"id": 1, "label": "Step 1", "x": 30, "y": 50, "fact": "First step"}],
            "turns": [{"speaker": "Juno", "text": "Step one.", "hotspot_id": 1}],
        })
        assert sb is not None and sb["diagram_preset"] == preset


def test_doc_dropzone_docx_csv_txt_and_image_via_bridge(tmp_path):
    # Build minimal DOCX in memory
    docx_buf = io.BytesIO()
    with zipfile.ZipFile(docx_buf, "w") as zf:
        zf.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>Name: Aarav Sharma</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>Email: aarav@example.com</w:t></w:r></w:p></w:body></w:document>',
        )

    dz = DocDropzoneEngine(
        chat_fn=lambda _req: {
            "message": {
                "content": json.dumps({
                    "name": "Meera Rao",
                    "email": "meera@example.com",
                    "phone": "9876543210",
                    "amount": "₹1,250",
                    "notes": "Receipt photo",
                })
            }
        }
    )
    bridge = create_bridge_server(host="127.0.0.1", port=0, doc_dropzone=dz, cache_dir=tmp_path)
    port = bridge.server_address[1]
    threading.Thread(target=bridge.serve_forever, daemon=True).start()
    try:
        def _post(fname: str, raw_bytes: bytes, mime: str = "") -> dict:
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/ingest_file",
                data=json.dumps({
                    "filename": fname,
                    "content_b64": base64.b64encode(raw_bytes).decode("ascii"),
                    "mime_type": mime,
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                return json.loads(resp.read().decode("utf-8"))

        r_docx = _post("profile.docx", docx_buf.getvalue())
        assert r_docx["ok"] and r_docx["fields"]["email"] == "aarav@example.com"

        r_csv = _post("items.csv", b"Item,Price\nLaptop,54000\n")
        assert r_csv["ok"] and "Laptop | 54000" in r_csv["text"]

        r_txt = _post("note.txt", b"Phone: +91 9876543210\nORD-1029AB")
        assert r_txt["ok"] and r_txt["fields"]["id_number"] == "ORD-1029AB"

        r_img = _post("bill.png", b"\x89PNG\r\n\x1a\nfake", mime="image/png")
        assert r_img["ok"] and r_img["file_kind"] == "image" and r_img["fields"]["name"] == "Meera Rao"
    finally:
        bridge.shutdown()
        bridge.server_close()


def test_cmp_rules_json_schema():
    data = json.loads((ROOT / "webx-extension" / "cmp_rules.json").read_text(encoding="utf-8"))
    assert data["version"] == "1.0"
    cmps = {r["cmp"]: r["selectors"] for r in data["rules"]}
    for required in ("OneTrust", "Cookiebot", "Didomi", "CookieYes", "India-Ecommerce"):
        assert required in cmps and len(cmps[required]) >= 1

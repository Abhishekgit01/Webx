"""Tests for shared diagram schema & Python/JS validator parity."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from webx.diagram_schema import validate_diagram

ROOT = Path(__file__).resolve().parent.parent
JS_SCHEMA = ROOT / "webx-extension" / "diagram_schema.js"


def _run_js_validator(payload: dict) -> dict:
    script = (
        f"const {{ validateDiagram }} = require({json.dumps(str(JS_SCHEMA))});\n"
        f"const payload = {json.dumps(payload)};\n"
        "console.log(JSON.stringify(validateDiagram(payload)));\n"
    )
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(proc.stdout)


def test_valid_diagrams_and_parity():
    valid_fixtures = [
        {
            "type": "workflow",
            "title": "Checkout Flow",
            "lang": "en",
            "nodes": [
                {"id": "n1", "label": "Cart", "kind": "start"},
                {"id": "n2", "label": "Pay", "kind": "end"},
            ],
            "edges": [{"from": "n1", "to": "n2", "style": "normal"}],
            "narration": [{"voice": "juno", "text": "Start at cart then pay.", "focus_nodes": ["n1", "n2"], "focus_edges": [0]}],
        },
        {
            "type": "lifecycle",
            "title": "Terms Timeline",
            "lang": "kn",
            "nodes": [
                {"id": "n1", "label": "Day 0 Trial", "kind": "start", "quote": "7 day trial"},
                {"id": "n2", "label": "Price Jump", "kind": "danger", "quote": "auto-renews"},
            ],
            "edges": [{"from": "n1", "to": "n2", "label": "day 8", "style": "blocked"}],
            "narration": [
                {"voice": "juno", "text": "Trial starts.", "focus_nodes": ["n1"], "focus_edges": []},
                {"voice": "mira", "text": "Price jumps.", "focus_nodes": ["n2"], "focus_edges": [0]},
            ],
        },
    ]
    for fx in valid_fixtures:
        py_res = validate_diagram(fx)
        js_res = _run_js_validator(fx)
        assert py_res["ok"] is True
        assert js_res["ok"] is True
        assert py_res["cleaned"] == js_res["cleaned"]


def test_invalid_diagrams_rejected_with_parity():
    too_many_nodes = {
        "type": "workflow",
        "title": "Too Big",
        "lang": "en",
        "nodes": [{"id": f"n{i}", "label": f"Node {i}", "kind": "step"} for i in range(10)],
        "edges": [],
        "narration": [{"voice": "juno", "text": "Hi", "focus_nodes": ["n0"], "focus_edges": []}],
    }
    dangling_edge = {
        "type": "workflow",
        "title": "Dangling",
        "lang": "en",
        "nodes": [{"id": "n1", "label": "One", "kind": "start"}],
        "edges": [{"from": "n1", "to": "n99", "style": "normal"}],
        "narration": [{"voice": "juno", "text": "Hi", "focus_nodes": ["n1"], "focus_edges": []}],
    }
    unknown_focus = {
        "type": "workflow",
        "title": "Bad Focus",
        "lang": "en",
        "nodes": [{"id": "n1", "label": "One", "kind": "start"}],
        "edges": [],
        "narration": [{"voice": "juno", "text": "Hi", "focus_nodes": ["n404"], "focus_edges": []}],
    }
    markup_label = {
        "type": "workflow",
        "title": "XSS",
        "lang": "en",
        "nodes": [{"id": "n1", "label": "<script>alert(1)</script>", "kind": "start"}],
        "edges": [],
        "narration": [{"voice": "juno", "text": "Hi", "focus_nodes": ["n1"], "focus_edges": []}],
    }
    empty_narration = {
        "type": "workflow",
        "title": "Silent",
        "lang": "en",
        "nodes": [{"id": "n1", "label": "One", "kind": "start"}],
        "edges": [],
        "narration": [],
    }
    for bad in [too_many_nodes, dangling_edge, unknown_focus, markup_label, empty_narration]:
        py_res = validate_diagram(bad)
        js_res = _run_js_validator(bad)
        assert py_res["ok"] is False and len(py_res["errors"]) >= 1
        assert js_res["ok"] is False and len(js_res["errors"]) >= 1

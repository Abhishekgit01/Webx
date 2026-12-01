"""Tests for the wHACKiest commit classifier, hooks, and personalized README generator."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from whackiest.commit_classifier import (
    VALID_PREFIXES,
    classify_diff,
    heuristic_classify,
    validate_commit_message,
)
from whackiest.hook_runner import run_commit_msg, run_prepare_commit_msg
from whackiest.readme_generator import generate_readme, inspect_repository


@pytest.mark.parametrize(
    ("expected_prefix", "diff_text", "files", "added_files"),
    [
        (
            "whack",
            "diff --git a/src/notifications.py b/src/notifications.py\n"
            "new file mode 100644\n"
            "+def send_desktop_notification(title, body):\n"
            "+    return {'feature': 'notifications', 'title': title}\n",
            ["src/notifications.py"],
            ["src/notifications.py"],
        ),
        (
            "unbreak",
            "diff --git a/src/parser.py b/src/parser.py\n"
            "--- a/src/parser.py\n+++ b/src/parser.py\n"
            "+try:\n"
            "+    value = json.loads(raw)\n"
            "+except ValueError as err:\n"
            "+    # fix crash on malformed payload\n"
            "+    return fallback_guard(err)\n",
            ["src/parser.py"],
            [],
        ),
        (
            "polish",
            "diff --git a/ui/styles.css b/ui/styles.css\n"
            "--- a/ui/styles.css\n+++ b/ui/styles.css\n"
            "+.modal-button {\n"
            "+  padding: 12px;\n"
            "+  color: #ffffff;\n"
            "+  animation: fadeIn 150ms ease;\n"
            "+}\n",
            ["ui/styles.css"],
            [],
        ),
        (
            "brainwave",
            "diff --git a/providers/ollama_client.py b/providers/ollama_client.py\n"
            "--- a/providers/ollama_client.py\n+++ b/providers/ollama_client.py\n"
            "+def run_inference(prompt, model='bonsai-2:4b'):\n"
            "+    # LLM embedding and cosine classifier\n"
            "+    return call_ollama(prompt, model=model)\n",
            ["providers/ollama_client.py"],
            [],
        ),
        (
            "experiment",
            "diff --git a/proto/spike_agent.py b/proto/spike_agent.py\n"
            "--- a/proto/spike_agent.py\n+++ b/proto/spike_agent.py\n"
            "+# WIP sandbox prototype for A/B trial\n"
            "+def run_poc_experiment():\n"
            "+    return 'scratch'\n",
            ["proto/spike_agent.py"],
            [],
        ),
        (
            "blueprint",
            "diff --git a/core/architecture_policy.py b/core/architecture_policy.py\n"
            "--- a/core/architecture_policy.py\n+++ b/core/architecture_policy.py\n"
            "+# Refactor middleware interface and decouple schema\n"
            "+class BaseRouterInterface:\n"
            "+    pass\n",
            ["core/architecture_policy.py"],
            [],
        ),
        (
            "scribble",
            "diff --git a/docs/GUIDE.md b/docs/GUIDE.md\n"
            "--- a/docs/GUIDE.md\n+++ b/docs/GUIDE.md\n"
            "+## Usage Guide\n"
            "+Documentation for configuring the CLI.\n",
            ["docs/GUIDE.md"],
            [],
        ),
        (
            "tune",
            "diff --git a/core/cache_pool.py b/core/cache_pool.py\n"
            "--- a/core/cache_pool.py\n+++ b/core/cache_pool.py\n"
            "+@lru_cache(maxsize=512)\n"
            "+def fast_lookup(key):\n"
            "+    # optimize latency with batch stream memoization\n"
            "+    return _cache.get(key)\n",
            ["core/cache_pool.py"],
            [],
        ),
        (
            "checkpoint",
            "diff --git a/tests/test_auth.py b/tests/test_auth.py\n"
            "--- a/tests/test_auth.py\n+++ b/tests/test_auth.py\n"
            "+def test_token_validation():\n"
            "+    assert validate_token('abc') is True\n",
            ["tests/test_auth.py"],
            [],
        ),
    ],
)
def test_all_nine_prefixes_classified(expected_prefix, diff_text, files, added_files):
    res = heuristic_classify(diff_text=diff_text, files=files, added_files=added_files)
    assert res["primary"]["prefix"] == expected_prefix
    assert res["primary"]["prefix"] in VALID_PREFIXES
    assert 0.0 <= res["primary"]["confidence"] <= 1.0
    assert res["primary"]["description"]


def test_ambiguous_multi_category_diff():
    diff_text = (
        "diff --git a/ui/overlay.js b/ui/overlay.js\n"
        "--- a/ui/overlay.js\n+++ b/ui/overlay.js\n"
        "+// update tooltip animation and hover padding\n"
        "diff --git a/tests/test_overlay.py b/tests/test_overlay.py\n"
        "--- a/tests/test_overlay.py\n+++ b/tests/test_overlay.py\n"
        "+def test_overlay_renders():\n"
        "+    assert True\n"
    )
    res = classify_diff(
        diff_text=diff_text,
        files=["ui/overlay.js", "tests/test_overlay.py"],
        use_ollama=False,
    )
    assert res["is_ambiguous"] is True
    assert len(res["alternatives"]) >= 2
    prefixes = {res["primary"]["prefix"], *(a["prefix"] for a in res["alternatives"])}
    assert "polish" in prefixes
    assert "checkpoint" in prefixes


def test_commit_msg_validator():
    for prefix in VALID_PREFIXES:
        ok, _ = validate_commit_message(f"{prefix}: sample valid message")
        assert ok is True

    ok_merge, _ = validate_commit_message("Merge branch 'main' into feat/test")
    assert ok_merge is True

    ok_revert, _ = validate_commit_message('Revert "whack: add thing"')
    assert ok_revert is True

    for bad in [
        "feat: wrong conventional prefix",
        "fix: also invalid",
        "whack:",
        "whack: ",
        "just a random commit message",
        "",
    ]:
        ok, _ = validate_commit_message(bad)
        assert ok is False


def test_hook_runner_reusable_in_any_git_repo(tmp_path: Path):
    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    test_file = tmp_path / "tests" / "test_sample.py"
    test_file.parent.mkdir(parents=True)
    test_file.write_text("def test_ok():\n    assert 1 == 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "tests/test_sample.py"], cwd=tmp_path, check=True)

    msg_file = tmp_path / "COMMIT_EDITMSG"
    msg_file.write_text("\n# Please enter the commit message\n", encoding="utf-8")

    rc = run_prepare_commit_msg(
        msg_file=str(msg_file),
        repo_dir=str(tmp_path),
        non_interactive=True,
    )
    assert rc == 0
    written = msg_file.read_text(encoding="utf-8")
    assert written.startswith("checkpoint: ")
    assert run_commit_msg(str(msg_file)) == 0


def test_readme_generator_adapts_by_category_and_preserves_blocks(tmp_path: Path):
    # 1. AI/ML repo
    ai_repo = tmp_path / "ai_repo"
    ai_repo.mkdir()
    (ai_repo / "requirements.txt").write_text("torch\ntransformers\nollama\npytest\n", encoding="utf-8")
    (ai_repo / "PROBLEM_STATEMENT.md").write_text("Build a local LLM RAG classifier.", encoding="utf-8")
    (ai_repo / "model_inference.py").write_text('"""Run neural embedding inference."""\n', encoding="utf-8")
    (ai_repo / "README.md").write_text(
        "# Old\n\n"
        "## Team Notes\n\nCustom user-authored section.\n\n"
        "<!-- WHACKIEST:PRESERVE:START -->\nCustom badge or sponsor block\n<!-- WHACKIEST:PRESERVE:END -->\n",
        encoding="utf-8",
    )
    ai_meta = inspect_repository(ai_repo)
    assert ai_meta["category"] == "AI/ML"
    ai_readme = generate_readme(ai_repo, use_llm=False)
    assert "## Problem Statement" in ai_readme
    assert "## Architecture & Model Stack" in ai_readme
    assert "## Evaluation & Benchmarks" in ai_readme
    assert "## Team Notes" in ai_readme
    assert "Custom user-authored section." in ai_readme
    assert "<!-- WHACKIEST:PRESERVE:START -->" in ai_readme
    assert "Custom badge or sponsor block" in ai_readme

    # 2. Fintech repo
    fin_repo = tmp_path / "fin_repo"
    fin_repo.mkdir()
    (fin_repo / "ledger.py").write_text('"""Double-entry payment ledger and KYC compliance audit."""\n', encoding="utf-8")
    (fin_repo / "PROBLEM_STATEMENT.md").write_text(
        "Fintech settlement, invoice reconciliation, AML/KYC audit trail, PCI compliance.",
        encoding="utf-8",
    )
    fin_meta = inspect_repository(fin_repo)
    assert fin_meta["category"] == "Fintech"
    fin_readme = generate_readme(fin_repo, use_llm=False)
    assert "## Financial Use Case" in fin_readme
    assert "## Transaction & Security Workflows" in fin_readme
    assert "## Compliance / Audit Controls" in fin_readme

    # 3. Web Application repo
    web_repo = tmp_path / "web_repo"
    web_repo.mkdir()
    (web_repo / "package.json").write_text(
        json.dumps({"name": "shop-ui", "dependencies": {"react": "^18.0.0", "vite": "^5.0.0"}}),
        encoding="utf-8",
    )
    (web_repo / "index.html").write_text("<html></html>", encoding="utf-8")
    web_meta = inspect_repository(web_repo)
    assert web_meta["category"] == "Web Application"
    web_readme = generate_readme(web_repo, use_llm=False)
    assert "## System Architecture" in web_readme
    assert "## Tech Stack" in web_readme
    assert "## Installation & Local Dev" in web_readme

    # 4. Developer Tool / Browser Extension repo
    ext_repo = tmp_path / "ext_repo"
    ext_repo.mkdir()
    (ext_repo / "manifest.json").write_text(
        json.dumps({"manifest_version": 3, "name": "dev-inspector", "description": "Chrome devtools helper"}),
        encoding="utf-8",
    )
    (ext_repo / "background.js").write_text("// Chrome extension service worker\n", encoding="utf-8")
    ext_meta = inspect_repository(ext_repo)
    assert ext_meta["category"] == "Developer Tool / Browser Extension"
    ext_readme = generate_readme(ext_repo, use_llm=False)
    assert "## Core Capabilities" in ext_readme
    assert "## Architecture & Trust Model" in ext_readme
    assert "## Verification & Testing" in ext_readme


def test_bridge_whackiest_endpoints(tmp_path: Path, monkeypatch):
    import threading
    import urllib.request
    from webx.bridge_server import create_bridge_server

    monkeypatch.setenv("WHACKIEST_OFFLINE", "1")
    server = create_bridge_server(host="127.0.0.1", port=0, cache_dir=tmp_path / "cache")
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        req1 = urllib.request.Request(
            f"http://127.0.0.1:{port}/whackiest/classify",
            data=json.dumps({
                "diff": "diff --git a/tests/test_new.py b/tests/test_new.py\n+def test_x():\n+    assert True\n",
                "files": ["tests/test_new.py"],
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req1, timeout=5) as resp1:
            body1 = json.loads(resp1.read().decode("utf-8"))
        assert body1["ok"] is True
        assert body1["primary"]["prefix"] == "checkpoint"

        req2 = urllib.request.Request(
            f"http://127.0.0.1:{port}/whackiest/readme-preview",
            data=json.dumps({"repo_dir": str(Path(__file__).resolve().parent.parent), "offline": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=10) as resp2:
            body2 = json.loads(resp2.read().decode("utf-8"))
        assert body2["ok"] is True
        assert body2["category"]
        assert isinstance(body2["sections"], list) and len(body2["sections"]) >= 3
        assert "# webx" in body2["markdown"].lower()
    finally:
        server.shutdown()
        server.server_close()

#!/usr/bin/env python3
"""wHACKiest Adaptive & Personalized README Generator.

Inspects any Git repository, auto-detects its category (AI/ML, Fintech,
Web Application, Developer Tool / Browser Extension, or Hybrid) and tech stack,
preserves custom sections and <!-- WHACKIEST:PRESERVE:START/END --> blocks,
and generates a tailored README via GitHub Models / Gemini API or a rich
deterministic offline builder.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

EXCLUDED_DIRS = {
    ".git",
    "node_modules",
    "models",
    "benchmarks",
    "__pycache__",
    ".venv",
    "venv",
    ".pytest_cache",
    ".ruff_cache",
    ".webx_cache",
    "dist",
    "build",
}

EXCLUDED_FILES = {".env", ".env.local", ".env.production", ".env.development"}

PRESERVE_RE = re.compile(
    r"(<!--\s*WHACKIEST:PRESERVE:START\s*-->.*?<!--\s*WHACKIEST:PRESERVE:END\s*-->)",
    re.DOTALL,
)

CATEGORY_SECTIONS: dict[str, list[str]] = {
    "AI/ML": [
        "Problem Statement",
        "Architecture & Model Stack",
        "Datasets / Knowledge Sources",
        "Evaluation & Benchmarks",
        "Setup & Usage",
    ],
    "Fintech": [
        "Financial Use Case",
        "Transaction & Security Workflows",
        "Compliance / Audit Controls",
        "Architecture",
        "Setup & Usage",
    ],
    "Web Application": [
        "Features",
        "System Architecture",
        "Tech Stack",
        "Installation & Local Dev",
        "Usage",
    ],
    "Developer Tool / Browser Extension": [
        "Core Capabilities",
        "Architecture & Trust Model",
        "Commands / Integrations",
        "Installation",
        "Verification & Testing",
    ],
}

GITHUB_MODELS_URL = "https://models.github.ai/inference/chat/completions"
GITHUB_MODELS_MODEL = "openai/gpt-4o-mini"


def _safe_read_text(path: Path, max_chars: int = 8000) -> str:
    """Safely read a text file, never reading excluded secret/binary files."""
    if path.name in EXCLUDED_FILES or not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="replace")[:max_chars]
    except OSError:
        return ""


def _scan_tree(repo_dir: Path, max_depth: int = 3, max_entries: int = 160) -> list[str]:
    """Build a filtered relative path list excluding sensitive/noisy directories."""
    entries: list[str] = []

    def _walk(current: Path, depth: int) -> None:
        if depth > max_depth or len(entries) >= max_entries:
            return
        try:
            children = sorted(current.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            return
        for child in children:
            if len(entries) >= max_entries:
                break
            if child.is_dir():
                if child.name in EXCLUDED_DIRS or child.name.startswith(".") and child.name != ".github":
                    continue
                entries.append(f"{child.relative_to(repo_dir).as_posix()}/")
                _walk(child, depth + 1)
            else:
                if child.name in EXCLUDED_FILES:
                    continue
                entries.append(child.relative_to(repo_dir).as_posix())

    _walk(repo_dir, 0)
    return entries


def _extract_python_docstring(path: Path) -> str:
    """Extract module docstring from a Python file safely."""
    text = _safe_read_text(path, max_chars=4000)
    if not text:
        return ""
    try:
        tree = ast.parse(text)
        doc = ast.get_docstring(tree)
        return (doc or "").strip()
    except SyntaxError:
        return ""


def _extract_js_header_comment(path: Path) -> str:
    """Extract leading JSDoc or line comment from a JS/TS file."""
    text = _safe_read_text(path, max_chars=2000).lstrip()
    if text.startswith("/**") or text.startswith("/*"):
        end = text.find("*/")
        if end != -1:
            block = text[: end + 2]
            cleaned = re.sub(r"^/\*+|\*+/$|^\s*\*\s?", "", block, flags=re.MULTILINE)
            return " ".join(line.strip() for line in cleaned.splitlines() if line.strip())
    lines: list[str] = []
    for line in text.splitlines()[:10]:
        s = line.strip()
        if s.startswith("//"):
            lines.append(s.lstrip("/").strip())
        elif s:
            break
    return " ".join(lines)


def inspect_repository(repo_dir: Path, problem_file: Path | None = None) -> dict[str, Any]:
    """Perform deep repository inspection and detect category + tech stack."""
    tree = _scan_tree(repo_dir)

    # Problem statement
    ps_text = ""
    ps_candidates = [problem_file] if problem_file else []
    ps_candidates.extend(
        [
            repo_dir / "PROBLEM_STATEMENT.md",
            repo_dir / "problem_statement.md",
            repo_dir / "docs" / "PROBLEM_STATEMENT.md",
        ]
    )
    for cand in ps_candidates:
        if cand and cand.is_file():
            ps_text = _safe_read_text(cand, max_chars=6000)
            if ps_text:
                break

    existing_readme = _safe_read_text(repo_dir / "README.md", max_chars=20000)

    # Manifests & package configs (top-level and 1-level-deep)
    pkg_json: dict[str, Any] = {}
    manifest_json: dict[str, Any] = {}
    pyproject_text = ""
    requirements_text = ""

    for rel in ["package.json", *[f"{d.rstrip('/')}/package.json" for d in tree if d.endswith("/") and d.count("/") == 1]]:
        p = repo_dir / rel
        if p.is_file():
            try:
                pkg_json = json.loads(_safe_read_text(p, max_chars=12000))
                break
            except json.JSONDecodeError:
                pass

    for rel in ["manifest.json", *[f"{d.rstrip('/')}/manifest.json" for d in tree if d.endswith("/") and d.count("/") == 1]]:
        p = repo_dir / rel
        if p.is_file():
            try:
                manifest_json = json.loads(_safe_read_text(p, max_chars=12000))
                break
            except json.JSONDecodeError:
                pass

    if (repo_dir / "pyproject.toml").is_file():
        pyproject_text = _safe_read_text(repo_dir / "pyproject.toml", max_chars=6000)
    if (repo_dir / "requirements.txt").is_file():
        requirements_text = _safe_read_text(repo_dir / "requirements.txt", max_chars=4000)

    workflows = [p for p in tree if p.startswith(".github/workflows/") and p.endswith((".yml", ".yaml"))]

    # Key entrypoint docstrings/comments
    entrypoint_notes: dict[str, str] = {}
    for rel in tree:
        if rel.endswith(".py") and any(
            k in rel.lower() for k in ("__init__.py", "cli.py", "main.py", "app.py", "server.py", "bridge_server.py")
        ):
            doc = _extract_python_docstring(repo_dir / rel)
            if doc:
                entrypoint_notes[rel] = doc.splitlines()[0][:180]
        elif rel.endswith((".js", ".ts")) and any(
            k in rel.lower() for k in ("background.js", "overlay.js", "index.js", "app.js", "server.js", "sidepanel.js")
        ):
            cmt = _extract_js_header_comment(repo_dir / rel)
            if cmt:
                entrypoint_notes[rel] = cmt[:180]
        if len(entrypoint_notes) >= 8:
            break

    # Tech stack detection
    corpus = "\n".join(
        [
            " ".join(tree),
            ps_text,
            pyproject_text,
            requirements_text,
            json.dumps(pkg_json),
            json.dumps(manifest_json),
        ]
    ).lower()

    tech_stack: list[str] = []
    tech_markers = [
        ("Python", (".py" in corpus or "pyproject.toml" in corpus or "requirements.txt" in corpus)),
        ("JavaScript / Node.js", (".js" in corpus or "package.json" in corpus)),
        ("TypeScript", (".ts" in corpus or "typescript" in corpus)),
        ("Chrome Extension (Manifest V3)", ("manifest_version" in corpus and "3" in str(manifest_json.get("manifest_version", "")))),
        ("FastAPI", "fastapi" in corpus),
        ("Playwright", "playwright" in corpus),
        ("React", "\"react\"" in corpus or "react-dom" in corpus),
        ("Next.js", "next" in pkg_json.get("dependencies", {})),
        ("PyTorch / Transformers", any(k in corpus for k in ("torch", "transformers", "huggingface"))),
        ("Ollama / Local LLM", "ollama" in corpus),
        ("pytest", "pytest" in corpus),
        ("Docker", "dockerfile" in corpus),
        ("GitHub Actions", bool(workflows)),
    ]
    for label, matched in tech_markers:
        if matched:
            tech_stack.append(label)

    # Category scoring
    cat_scores: dict[str, int] = {
        "AI/ML": 0,
        "Fintech": 0,
        "Web Application": 0,
        "Developer Tool / Browser Extension": 0,
    }

    ai_kws = ("llm", "ollama", "model", "embedding", "inference", "rag", "pytorch", "tensorflow", "huggingface", "agent", "neural", "dataset", "classifier")
    fintech_kws = ("payment", "ledger", "invoice", "stripe", "kyc", "aml", "compliance", "audit", "fintech", "banking", "transaction", "checkout", "pci", "settlement")
    webapp_kws = ("react", "next", "vue", "svelte", "fastapi", "flask", "django", "express", "frontend", "dashboard", "tailwind", "vite", "html")
    devtool_kws = ("manifest_version", "chrome", "extension", "cli", "hook", "git", "sdk", "plugin", "devtools", "sidepanel", "playwright", "linter")

    for kw in ai_kws:
        if kw in corpus:
            cat_scores["AI/ML"] += 1
    for kw in fintech_kws:
        if kw in corpus:
            cat_scores["Fintech"] += 1
    for kw in webapp_kws:
        if kw in corpus:
            cat_scores["Web Application"] += 1
    for kw in devtool_kws:
        if kw in corpus:
            cat_scores["Developer Tool / Browser Extension"] += 1

    if manifest_json.get("manifest_version"):
        cat_scores["Developer Tool / Browser Extension"] += 4

    ranked_cats = sorted(cat_scores.items(), key=lambda item: item[1], reverse=True)
    top_cat, top_score = ranked_cats[0]
    second_cat, second_score = ranked_cats[1]

    if top_score == 0:
        category = "Developer Tool / Browser Extension"
        active_categories = [category]
    elif second_score >= max(3, int(top_score * 0.65)):
        category = "Hybrid"
        active_categories = [top_cat, second_cat]
    else:
        category = top_cat
        active_categories = [top_cat]

    # Project name & description
    project_name = (
        manifest_json.get("name")
        or pkg_json.get("name")
        or _extract_pyproject_field(pyproject_text, "name")
        or repo_dir.resolve().name
    )
    project_desc = (
        manifest_json.get("description")
        or pkg_json.get("description")
        or _extract_pyproject_field(pyproject_text, "description")
        or ""
    )

    return {
        "project_name": project_name,
        "project_description": project_desc,
        "category": category,
        "active_categories": active_categories,
        "tech_stack": tech_stack,
        "tree": tree,
        "workflows": workflows,
        "entrypoint_notes": entrypoint_notes,
        "problem_statement": ps_text,
        "existing_readme": existing_readme,
        "scripts": pkg_json.get("scripts", {}),
        "pyproject_scripts": _extract_pyproject_scripts(pyproject_text),
    }


def _extract_pyproject_field(pyproject_text: str, field: str) -> str:
    m = re.search(rf'^{field}\s*=\s*"([^"]+)"', pyproject_text, re.MULTILINE)
    return m.group(1).strip() if m else ""


def _extract_pyproject_scripts(pyproject_text: str) -> list[str]:
    in_scripts = False
    cmds: list[str] = []
    for line in pyproject_text.splitlines():
        s = line.strip()
        if s.startswith("["):
            in_scripts = s == "[project.scripts]"
            continue
        if in_scripts and "=" in s and not s.startswith("#"):
            cmds.append(s.split("=", 1)[0].strip())
    return cmds


def extract_preserved_content(existing_readme: str) -> tuple[list[str], list[tuple[str, str]]]:
    """Extract WHACKIEST:PRESERVE blocks and custom ## sections from existing README."""
    preserved_blocks = PRESERVE_RE.findall(existing_readme)

    # Strip preserved blocks before parsing ## sections so we don't duplicate them
    cleaned = PRESERVE_RE.sub("", existing_readme)
    standard_headings = {h.lower() for hs in CATEGORY_SECTIONS.values() for h in hs}
    standard_headings.update({"overview", "table of contents", "license", "tech stack"})

    custom_sections: list[tuple[str, str]] = []
    matches = list(re.finditer(r"^##\s+(.+)$", cleaned, re.MULTILINE))
    for i, m in enumerate(matches):
        heading = m.group(1).strip()
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(cleaned)
        body = cleaned[start:end].strip()
        if heading.lower() not in standard_headings and body:
            custom_sections.append((heading, body))

    return preserved_blocks, custom_sections


def _get_adaptive_sections(active_categories: list[str]) -> list[str]:
    """Combine adaptive section headings without duplicates."""
    sections: list[str] = []
    for cat in active_categories:
        for sec in CATEGORY_SECTIONS.get(cat, []):
            if sec not in sections:
                sections.append(sec)
    return sections


def _build_deterministic_readme(meta: dict[str, Any]) -> str:
    """Build a rich, repository-tailored README without external API calls."""
    name = meta["project_name"]
    desc = meta["project_description"] or f"{name} — {meta['category']} project."
    category = meta["category"]
    active_cats = meta["active_categories"]
    sections = _get_adaptive_sections(active_cats)
    tech_stack = meta["tech_stack"] or ["Python"]
    tree = meta["tree"]
    notes = meta["entrypoint_notes"]
    workflows = meta["workflows"]

    lines: list[str] = [f"# {name}", "", desc, ""]
    lines.append(f"> **Project Category:** {category} ({' + '.join(active_cats)})")
    lines.append(f"> **Detected Stack:** {', '.join(tech_stack)}")
    lines.append("")

    # Build tailored content for each adaptive section
    top_dirs = [p for p in tree if p.endswith("/") and p.count("/") == 1][:10]
    test_files = [p for p in tree if "test" in p.lower()][:6]

    for sec in sections:
        lines.append(f"## {sec}")
        lines.append("")
        if sec == "Problem Statement":
            if meta["problem_statement"]:
                excerpt = "\n".join(meta["problem_statement"].strip().splitlines()[:12])
                lines.append(excerpt)
            else:
                lines.append(f"{name} addresses: {desc}")
        elif sec in ("Architecture & Model Stack", "System Architecture", "Architecture & Trust Model", "Architecture"):
            if top_dirs:
                lines.append("Repository layout:")
                lines.append("")
                for d in top_dirs:
                    lines.append(f"- `{d}`")
                lines.append("")
            if notes:
                lines.append("Key entrypoints:")
                lines.append("")
                for path, summary in notes.items():
                    lines.append(f"- `{path}`: {summary}")
            else:
                lines.append(f"Built with {', '.join(tech_stack)}.")
        elif sec in ("Core Capabilities", "Features", "Financial Use Case"):
            lines.append(f"- Category: **{category}**")
            for t in tech_stack:
                lines.append(f"- Powered by **{t}**")
            if notes:
                for path, summary in list(notes.items())[:4]:
                    lines.append(f"- `{path}` — {summary}")
        elif sec in ("Datasets / Knowledge Sources", "Transaction & Security Workflows", "Compliance / Audit Controls"):
            lines.append(f"Configured workflows and repository modules for **{sec.lower()}**:")
            lines.append("")
            for d in top_dirs[:5]:
                lines.append(f"- `{d}`")
        elif sec in ("Tech Stack",):
            for t in tech_stack:
                lines.append(f"- {t}")
        elif sec in ("Commands / Integrations",):
            if meta["pyproject_scripts"]:
                lines.append("CLI entrypoints:")
                for cmd in meta["pyproject_scripts"]:
                    lines.append(f"- `{cmd}`")
            if meta["scripts"]:
                lines.append("Package scripts:")
                for k, v in meta["scripts"].items():
                    lines.append(f"- `npm run {k}` (`{v}`)")
            if workflows:
                lines.append("CI/CD workflows:")
                for wf in workflows:
                    lines.append(f"- `{wf}`")
            if not (meta["pyproject_scripts"] or meta["scripts"] or workflows):
                lines.append(f"Integrates with {', '.join(tech_stack)}.")
        elif sec in ("Setup & Usage", "Installation", "Installation & Local Dev", "Usage"):
            lines.append("```bash")
            if "requirements.txt" in tree or "pyproject.toml" in tree:
                lines.append("python3 -m pip install -r requirements.txt")
            if "package.json" in tree:
                lines.append("npm install")
            if meta["pyproject_scripts"]:
                lines.append(f"{meta['pyproject_scripts'][0]} --help")
            lines.append("```")
        elif sec in ("Verification & Testing", "Evaluation & Benchmarks"):
            lines.append("```bash")
            if "pytest" in tech_stack or test_files:
                lines.append("python3 -m pytest -q")
            if meta["scripts"].get("test"):
                lines.append("npm test")
            lines.append("```")
            if test_files:
                lines.append("")
                lines.append("Detected test suites:")
                for tf in test_files:
                    lines.append(f"- `{tf}`")
        lines.append("")

    # Append preserved blocks and custom sections
    preserved_blocks, custom_sections = extract_preserved_content(meta["existing_readme"])
    if custom_sections:
        for heading, body in custom_sections:
            lines.append(f"## {heading}")
            lines.append("")
            lines.append(body)
            lines.append("")

    for block in preserved_blocks:
        lines.append(block)
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def _call_github_models(prompt: str, token: str, timeout: float = 20.0) -> str | None:
    """Generate README via GitHub Models inference API."""
    payload = {
        "model": GITHUB_MODELS_MODEL,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are an expert technical writer. Generate a clean, accurate, "
                    "repository-specific README.md in Markdown using ONLY facts from the "
                    "provided repository metadata. Never invent files or commands."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
    }
    req = urllib.request.Request(
        GITHUB_MODELS_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        return data["choices"][0]["message"]["content"].strip()
    except (urllib.error.URLError, TimeoutError, OSError, KeyError, IndexError, json.JSONDecodeError):
        return None


def _call_gemini(prompt: str, api_key: str, timeout: float = 20.0) -> str | None:
    """Generate README via Gemini API if GEMINI_API_KEY is configured."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={api_key}"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.2},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        return data["candidates"][0]["content"]["parts"][0]["text"].strip()
    except (urllib.error.URLError, TimeoutError, OSError, KeyError, IndexError, json.JSONDecodeError):
        return None


def generate_readme(
    repo_dir: str | Path = ".",
    problem_file: str | Path | None = None,
    use_llm: bool = True,
) -> str:
    """Analyze repository and return personalized README.md content."""
    repo_path = Path(repo_dir).resolve()
    ps_path = Path(problem_file).resolve() if problem_file else None
    meta = inspect_repository(repo_path, problem_file=ps_path)

    preserved_blocks, custom_sections = extract_preserved_content(meta["existing_readme"])
    adaptive_sections = _get_adaptive_sections(meta["active_categories"])

    generated: str | None = None
    if use_llm and os.environ.get("WHACKIEST_OFFLINE", "").lower() not in ("1", "true", "yes"):
        prompt = (
            f"Project: {meta['project_name']}\n"
            f"Description: {meta['project_description']}\n"
            f"Category: {meta['category']} ({', '.join(meta['active_categories'])})\n"
            f"Tech stack: {', '.join(meta['tech_stack'])}\n"
            f"Required ## sections in order: {', '.join(adaptive_sections)}\n"
            f"Directory tree sample:\n" + "\n".join(meta["tree"][:60]) + "\n\n"
            f"Entrypoint notes:\n{json.dumps(meta['entrypoint_notes'], indent=2)}\n\n"
            f"Problem statement:\n{meta['problem_statement'][:2000]}\n"
        )
        gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if gh_token:
            generated = _call_github_models(prompt, gh_token)
        elif gemini_key:
            generated = _call_gemini(prompt, gemini_key)

    if not generated:
        return _build_deterministic_readme(meta)

    # Ensure preserved blocks and custom sections are never lost even in LLM mode
    out = generated.rstrip() + "\n"
    for heading, body in custom_sections:
        if f"## {heading}" not in out:
            out += f"\n## {heading}\n\n{body}\n"
    for block in preserved_blocks:
        if block not in out:
            out += f"\n{block}\n"
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="wHACKiest Adaptive README Generator")
    parser.add_argument("--repo-dir", default=".", help="Path to target repository")
    parser.add_argument("--problem-file", default=None, help="Optional PROBLEM_STATEMENT.md path")
    parser.add_argument("--output", default="README.md", help="Output README path")
    parser.add_argument("--offline", action="store_true", help="Force deterministic offline builder")
    args = parser.parse_args(argv)

    content = generate_readme(
        repo_dir=args.repo_dir,
        problem_file=args.problem_file,
        use_llm=not args.offline,
    )
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(content, encoding="utf-8")
    print(f"[wHACKiest] Generated README at {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Self-healing element target fingerprints and similarity relocator (E3)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .events import EventBus


def capture_fingerprint(page, selector: str) -> dict[str, Any] | None:
    """Capture a structural/semantic fingerprint for the first visible match of selector."""
    script = r"""
    (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const attrs = {};
      for (const a of el.attributes) {
        if (['id', 'name', 'type', 'placeholder', 'aria-label', 'role'].includes(a.name) || a.name.startsWith('data-')) {
          attrs[a.name] = a.value.slice(0, 120);
        }
      }
      const pathParts = [];
      let cur = el;
      for (let i = 0; i < 4 && cur && cur.tagName; i++) {
        pathParts.unshift(cur.tagName.toLowerCase());
        cur = cur.parentElement;
      }
      const prev = el.previousElementSibling ? (el.previousElementSibling.innerText || '').trim().slice(0, 60) : '';
      const next = el.nextElementSibling ? (el.nextElementSibling.innerText || '').trim().slice(0, 60) : '';
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        name: (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().slice(0, 100),
        text: (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 100),
        attrs,
        dom_path: pathParts.join('>'),
        neighbors: [prev, next].filter(Boolean),
      };
    }
    """
    try:
        return page.evaluate(script, selector)
    except Exception:
        return None


def relocate_by_similarity(
    page,
    fingerprint: dict[str, Any],
    *,
    min_score: float = 0.45,
    bus: EventBus | None = None,
    target_key: str = "target",
) -> tuple[Any | None, float]:
    """Relocate a missing element by comparing role, name, text, attributes, path, and neighbors."""
    if not fingerprint:
        return None, 0.0
    script = r"""
    (fp) => {
      const isVisible = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1;
      };
      const nodes = document.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="textbox"]');
      let bestIdx = -1;
      let bestScore = 0;
      let idx = 0;
      for (const el of nodes) {
        if (!isVisible(el)) continue;
        const ref = `heal-${++idx}`;
        el.setAttribute('data-webx-heal', ref);
        let score = 0;
        const role = el.getAttribute('role') || el.tagName.toLowerCase();
        if (role === fp.role) score += 0.2;
        if (el.tagName.toLowerCase() === fp.tag) score += 0.1;
        const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().toLowerCase();
        if (fp.name && name && (name === fp.name.toLowerCase() || name.includes(fp.name.toLowerCase()))) score += 0.3;
        const text = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (fp.text && text && (text === fp.text.toLowerCase() || text.includes(fp.text.toLowerCase()))) score += 0.25;
        const fpAttrs = fp.attrs || {};
        for (const [k, v] of Object.entries(fpAttrs)) {
          if (v && el.getAttribute(k) === v) { score += 0.15; break; }
        }
        const prev = el.previousElementSibling ? (el.previousElementSibling.innerText || '').trim().slice(0, 60) : '';
        if (fp.neighbors && fp.neighbors.length && prev && fp.neighbors.includes(prev)) score += 0.1;
        if (score > bestScore) { bestScore = score; bestIdx = ref; }
      }
      return bestIdx !== -1 ? { ref: bestIdx, score: Math.min(1, Number(bestScore.toFixed(2))) } : null;
    }
    """
    try:
        hit = page.evaluate(script, fingerprint)
        if not hit or hit.get("score", 0) < min_score:
            return None, 0.0
        loc = page.locator(f"[data-webx-heal='{hit['ref']}']").first
        if loc.count() and loc.is_visible(timeout=500):
            if bus:
                bus.emit(
                    "action",
                    f"healed:{target_key}",
                    status="success",
                    detail=f"Relocated target via fingerprint similarity ({hit['score']})",
                    data={"healed": True, "score": hit["score"], "target": target_key},
                )
            return loc, float(hit["score"])
    except Exception:
        return None, 0.0
    return None, 0.0


def save_fingerprint(path: Path, key: str, fingerprint: dict[str, Any]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        existing = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        existing[key] = fingerprint
        path.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")
    except Exception:
        pass

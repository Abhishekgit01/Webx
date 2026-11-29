"""Unified compact accessibility perception for Webx (E1).

Uses Playwright's aria_snapshot() first and enriches/falls back to a compact
DOM accessibility tree returning [{ref, role, name, state}]. Never returns raw DOM.
"""

from __future__ import annotations

import re
from typing import Any

_ARIA_LINE_RE = re.compile(
    r"^\s*-\s+(?P<role>[a-zA-Z0-9_-]+)(?:\s+\"(?P<name>[^\"]*)\")?(?:\s*\[(?P<state>[^\]]+)\])?"
)
_INTERACTIVE_ROLES = {
    "button",
    "link",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
    "switch",
    "menuitem",
    "tab",
    "heading",
    "navigation",
    "main",
    "dialog",
}


def get_accessibility_snapshot(page, limit: int = 50) -> list[dict[str, Any]]:
    """Return a compact accessibility snapshot [{ref, role, name, state}] for the active page."""
    items: list[dict[str, Any]] = []

    # 1. Try Playwright's native aria_snapshot()
    try:
        aria_yaml = page.locator("body").aria_snapshot(timeout=2000)
        if aria_yaml:
            idx = 0
            for line in aria_yaml.splitlines():
                if len(items) >= limit:
                    break
                m = _ARIA_LINE_RE.match(line)
                if not m:
                    continue
                role = m.group("role").lower()
                name = (m.group("name") or "").strip()
                state = (m.group("state") or "").strip()
                if role not in _INTERACTIVE_ROLES and not name:
                    continue
                if not name and role not in {"main", "navigation", "dialog"}:
                    continue
                idx += 1
                items.append({"ref": f"e{idx}", "role": role, "name": name[:100], "state": state})
    except Exception:
        pass

    # 2. Tag interactive DOM elements with data-webx-ref and fill gaps if aria_snapshot was empty
    script = r"""
    (limit) => {
      const out = [];
      const isVisible = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1;
      };
      const nodes = document.querySelectorAll(
        'button, a[href], input, select, textarea, [role="button"], [role="link"], [role="dialog"], main, nav'
      );
      let idx = 0;
      for (const el of nodes) {
        if (out.length >= limit) break;
        if (!isVisible(el)) continue;
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'nav' ? 'navigation' : tag);
        const name = (
          el.getAttribute('aria-label') ||
          el.innerText ||
          el.value ||
          el.getAttribute('placeholder') ||
          el.getAttribute('title') ||
          ''
        ).replace(/\s+/g, ' ').trim().slice(0, 100);
        const states = [];
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
        if (el.checked || el.getAttribute('aria-checked') === 'true') states.push('checked');
        const expanded = el.getAttribute('aria-expanded');
        if (expanded === 'true' || expanded === 'false') states.push(`expanded=${expanded}`);
        const ref = `e${++idx}`;
        el.setAttribute('data-webx-ref', ref);
        if (!name && role !== 'main' && role !== 'navigation') continue;
        out.push({ ref, role, name, state: states.join(',') });
      }
      return out;
    }
    """
    try:
        dom_items = page.evaluate(script, limit) or []
        if not items:
            return dom_items
        # Prefer DOM-tagged refs when available so [data-webx-ref] is always clickable
        if dom_items:
            return dom_items
    except Exception:
        pass
    return items

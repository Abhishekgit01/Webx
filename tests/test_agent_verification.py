"""Tests for target_resolver index 0, button preference, post-condition verification, and honest summaries."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

from webx.browser import find_browser
from webx.config import load_settings
from webx.loop import ExecutionPlan, LoopExecutor, PlanStep

ROOT = Path(__file__).resolve().parent.parent
RESOLVER_JS = ROOT / "webx-extension" / "target_resolver.js"


def test_target_resolver_index_zero_out_of_range_stale_and_saucedemo_button():
    script = f"""
    const resolver = require({json.dumps(str(RESOLVER_JS))});
    const makeEl = (tag, role, name, nearbyText = '') => ({{
      tagName: tag.toUpperCase(),
      innerText: name,
      textContent: name,
      nearbyText,
      attrs: {{ role }},
      getAttribute(k) {{ return this.attrs[k] || null; }},
      setAttribute(k, v) {{ this.attrs[k] = v; }},
    }});

    const map = [
      {{ index: 0, ref: 'e1', role: 'link', name: 'Sauce Labs Backpack', nearbyText: 'Sauce Labs Backpack $29.99 Add to cart', el: makeEl('a', 'link', 'Sauce Labs Backpack') }},
      {{ index: 1, ref: 'e2', role: 'button', name: 'Add to cart', nearbyText: 'Sauce Labs Backpack $29.99 Add to cart', el: makeEl('button', 'button', 'Add to cart') }},
      {{ index: 2, ref: 'e3', role: 'link', name: 'Sauce Labs Bike Light', nearbyText: 'Sauce Labs Bike Light $9.99', el: makeEl('a', 'link', 'Sauce Labs Bike Light') }},
    ];

    // 1. Index 0 resolves explicitly (not falsy!)
    const r0 = resolver.resolveElementFromMap(map, {{ index: 0 }}, 'https://www.saucedemo.com/inventory.html');
    // 2. Instruction "add the backpack" prefers <button>Add to cart</button> over <a>Sauce Labs Backpack</a>
    const rAdd = resolver.resolveElementFromMap(map, {{ targetName: 'Sauce Labs Backpack', nearbyText: 'Sauce Labs Backpack', instruction: 'Add the backpack' }}, 'https://www.saucedemo.com/inventory.html');
    // 3. Stale index (index 1 now has wrong label, should re-resolve to index 0 by label)
    const rStale = resolver.resolveElementFromMap(map, {{ index: 1, targetName: 'Sauce Labs Bike Light' }}, 'https://www.saucedemo.com/inventory.html');
    // 4. Out-of-range index returns detailed error with snapshot_size, url, first_5_labels
    const rOor = resolver.resolveElementFromMap(map, {{ index: 99 }}, 'https://www.saucedemo.com/inventory.html');

    // 5. Summary never says completed if a step failed or skipped
    const sumFail = resolver.summarizeStepResults([
      {{ action: 'click', target_name: 'Add to cart', status: 'verified' }},
      {{ action: 'click', target_name: 'Checkout', status: 'failed', error: 'no observable effect' }},
      {{ action: 'click', target_name: 'Finish', status: 'skipped', error: 'Denied by user' }},
    ], {{ goal: 'Add the backpack and check out', url: 'https://www.saucedemo.com/inventory.html', cartCount: 0 }});

    console.log(JSON.stringify({{
      r0_ok: r0.ok, r0_idx: r0.entry.index,
      rAdd_ok: rAdd.ok, rAdd_role: rAdd.entry.role, rAdd_name: rAdd.entry.name,
      rStale_ok: rStale.ok, rStale_healed: rStale.healed, rStale_idx: rStale.entry.index,
      rOor_ok: rOor.ok, rOor_err: rOor.error, rOor_size: rOor.snapshot_size, rOor_first5: rOor.first_5_labels,
      sum_ok: sumFail.ok, sum_status: sumFail.status, sum_text: sumFail.summary,
    }}));
    """
    out = subprocess.check_output(["node", "-e", script], text=True)
    data = json.loads(out.strip().splitlines()[-1])
    assert data["r0_ok"] is True and data["r0_idx"] == 0
    assert data["rAdd_ok"] is True and data["rAdd_role"] == "button" and data["rAdd_name"] == "Add to cart"
    assert data["rStale_ok"] is True and data["rStale_healed"] is True and data["rStale_idx"] == 2
    assert data["rOor_ok"] is False
    assert "snapshot_size=3" in data["rOor_err"]
    assert "saucedemo.com/inventory.html" in data["rOor_err"]
    assert len(data["rOor_first5"]) == 3
    assert data["sum_ok"] is False
    assert data["sum_status"] != "completed"
    assert "Did:" in data["sum_text"] and "Could not:" in data["sum_text"]
    assert "skipped" in data["sum_text"]


def test_python_loop_click_with_no_change_marks_failed():
    snap = [{"ref": "e1", "role": "button", "name": "Add to cart"}]
    plan = ExecutionPlan(
        goal="Add backpack",
        initial_goal_origins=["https://www.saucedemo.com"],
        steps=[
            PlanStep(
                id="s1",
                action="click",
                target_origin="https://www.saucedemo.com",
                target_role="button",
                target_name="Add to cart",
                ref="e1",
                description="Add backpack",
            )
        ],
    )
    loop = LoopExecutor(
        plan,
        snapshot_fn=lambda: snap,
        action_fn=lambda _s, _v: {"ok": True, "url_changed": False},
    )
    res = loop.run()
    assert res["ok"] is False
    assert res["status"] == "failed"
    assert "Could not:" in res["summary"]
    assert plan.steps[0].status == "failed"


def test_saucedemo_inventory_add_to_cart_badge_verified():
    html = """<!doctype html><html><body>
      <header><a class="shopping_cart_link" href="/cart.html"><span class="shopping_cart_badge" style="display:none"></span></a></header>
      <div class="inventory_item">
        <a href="/item/4">Sauce Labs Backpack</a>
        <div class="inventory_item_price">$29.99</div>
        <button id="add-backpack">Add to cart</button>
      </div>
      <script>
        document.getElementById('add-backpack').addEventListener('click', (e) => {
          e.target.textContent = 'Remove';
          const b = document.querySelector('.shopping_cart_badge');
          b.style.display = 'inline';
          b.textContent = '1';
        });
      </script>
    </body></html>"""
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=find_browser(load_settings()), headless=True)
        try:
            pg = b.new_page()
            pg.set_content(html)
            pg.add_script_tag(path=str(RESOLVER_JS))
            res = pg.evaluate("""() => {
              const r = window.__webxTargetResolver;
              const map = r.buildElementMap(document, () => true, 80);
              const pick = r.resolveElementFromMap(map, { targetName: 'Sauce Labs Backpack', nearbyText: 'Sauce Labs Backpack', instruction: 'Add the backpack' });
              const beforeBadge = Number.parseInt(document.querySelector('.shopping_cart_badge').textContent || '0', 10) || 0;
              pick.el.click();
              const afterBadge = Number.parseInt(document.querySelector('.shopping_cart_badge').textContent || '0', 10) || 0;
              return { tag: pick.el.tagName, role: pick.entry.role, textBefore: pick.entry.name, textAfter: pick.el.textContent, beforeBadge, afterBadge };
            }""")
            assert res["tag"] == "BUTTON"
            assert res["beforeBadge"] == 0
            assert res["afterBadge"] == 1
            assert res["textAfter"] == "Remove"
        finally:
            b.close()

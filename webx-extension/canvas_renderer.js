/* Webx Canvas: Audited Zero-Eval Declarative UI Renderer (A2UI-style).
 * Strictly uses document.createElement + textContent. Zero raw HTML injection or dynamic code execution.
 */
(() => {
  "use strict";

  const ALLOWED_TYPES = new Set([
    "metric_strip",
    "slider_calculator",
    "interactive_checklist",
    "timeline",
    "pros_cons",
    "action_row",
  ]);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function makeTabChip(tabId, label, handlers) {
    if (typeof tabId !== "number") return null;
    const btn = el("button", "canvas-tab-chip", label || `Tab ${tabId}`);
    btn.type = "button";
    btn.addEventListener("click", () => {
      if (handlers && typeof handlers.onFocusTab === "function") {
        handlers.onFocusTab(tabId);
      } else if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ __webx: true, type: "tab:focus", payload: { tabId } }).catch(() => { });
      }
    });
    return btn;
  }

  function renderMetricStrip(comp, handlers) {
    const wrap = el("div", "canvas-metric-strip");
    for (const item of comp.items || []) {
      const box = el("div", `canvas-metric-card canvas-tone-${item.tone || "neutral"}`);
      box.appendChild(el("span", "canvas-metric-label", item.label || "Metric"));
      box.appendChild(el("strong", "canvas-metric-value", item.value || "—"));
      const chip = makeTabChip(item.tabId, "Source tab", handlers);
      if (chip) box.appendChild(chip);
      wrap.appendChild(box);
    }
    return wrap;
  }

  function renderSliderCalculator(comp, handlers) {
    const wrap = el("section", "canvas-calc");
    const values = {};
    for (const s of comp.sliders || []) {
      values[s.id] = Number(s.value || 0);
    }

    const resultBox = el("div", "canvas-calc-result");
    const resultMain = el("strong", "canvas-calc-main");
    const resultSub = el("span", "canvas-calc-sub");
    resultBox.appendChild(resultMain);
    resultBox.appendChild(resultSub);
    wrap.appendChild(resultBox);

    const slidersWrap = el("div", "canvas-sliders");
    const itemsList = el("ul", "canvas-ranked-items");

    function recalculate() {
      const cur = comp.currency || "₹";
      const base = Number(comp.base_amount || 0);
      const formula = comp.formula || "total_cost";

      if (formula === "emi") {
        const downPct = Number(values.down_pct ?? 20);
        const months = Math.max(1, Number(values.months ?? 12));
        const apr = Math.max(0, Number(values.rate ?? 12));
        const principal = Math.max(0, base * (1 - downPct / 100));
        const r = apr / 1200;
        const emi = r === 0
          ? principal / months
          : (principal * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);
        const total = emi * months;
        resultMain.textContent = `${cur}${Math.round(emi).toLocaleString("en-IN")} / mo`;
        resultSub.textContent = `Principal ${cur}${Math.round(principal).toLocaleString("en-IN")} · Total ${cur}${Math.round(total).toLocaleString("en-IN")} over ${months} mo`;
      } else if (formula === "budget_weight" && Array.isArray(comp.items) && comp.items.length) {
        const pw = Number(values.price_weight ?? 65) / 100;
        const maxBudget = Number(values.max_budget ?? Infinity);
        const prices = comp.items.map((i) => Number(i.price || 0)).filter((n) => n > 0);
        const minP = prices.length ? Math.min(...prices) : 1;
        const maxP = prices.length ? Math.max(...prices) : 1;
        const span = Math.max(1, maxP - minP);

        const scored = comp.items.map((item) => {
          const p = Number(item.price || 0);
          const r = Number(item.rating || 4.0);
          const pNorm = 1 - (p - minP) / span;
          const qNorm = r / 5;
          const score = pw * pNorm + (1 - pw) * qNorm;
          const withinBudget = p <= maxBudget;
          return { ...item, score, withinBudget };
        });
        scored.sort((a, b) => Number(b.withinBudget) - Number(a.withinBudget) || b.score - a.score);

        const top = scored[0];
        resultMain.textContent = top ? `Top pick: ${top.name}` : "Ranked Options";
        resultSub.textContent = top
          ? `${cur}${Number(top.price || 0).toLocaleString("en-IN")} · Score ${Math.round(top.score * 100)}% (Price weight ${Math.round(pw * 100)}%)`
          : "";

        itemsList.textContent = "";
        scored.forEach((it, idx) => {
          const li = el("li", `canvas-rank-row${it.withinBudget ? "" : " is-over-budget"}`);
          const left = el("span", "canvas-rank-name", `#${idx + 1} ${it.name}`);
          const right = el("span", "canvas-rank-meta", `${cur}${Number(it.price || 0).toLocaleString("en-IN")} · ★${Number(it.rating || 4).toFixed(1)}`);
          li.appendChild(left);
          li.appendChild(right);
          const chip = makeTabChip(it.tabId, "Open tab", handlers);
          if (chip) li.appendChild(chip);
          itemsList.appendChild(li);
        });
      } else {
        const sumSliders = Object.values(values).reduce((acc, v) => acc + Number(v || 0), 0);
        const total = base + sumSliders;
        resultMain.textContent = `${cur}${Math.round(total).toLocaleString("en-IN")}`;
        resultSub.textContent = `Base ${cur}${Math.round(base).toLocaleString("en-IN")} + adjustments`;
      }
    }

    for (const s of comp.sliders || []) {
      const row = el("div", "canvas-slider-row");
      const head = el("div", "canvas-slider-head");
      const lbl = el("label", "canvas-slider-label", s.label);
      const valOut = el("span", "canvas-slider-val", `${s.value}${s.unit || ""}`);
      head.appendChild(lbl);
      head.appendChild(valOut);

      const input = document.createElement("input");
      input.type = "range";
      input.className = "canvas-slider-input";
      input.dataset.sliderId = s.id;
      input.min = String(s.min);
      input.max = String(s.max);
      input.step = String(s.step);
      input.value = String(s.value);
      input.setAttribute("aria-label", s.label);
      lbl.setAttribute("for", `canvas-sl-${s.id}`);
      input.id = `canvas-sl-${s.id}`;

      input.addEventListener("input", () => {
        values[s.id] = Number(input.value);
        valOut.textContent = `${input.value}${s.unit || ""}`;
        recalculate();
      });

      row.appendChild(head);
      row.appendChild(input);
      slidersWrap.appendChild(row);
    }

    wrap.appendChild(slidersWrap);
    if (Array.isArray(comp.items) && comp.items.length) {
      wrap.appendChild(itemsList);
    }
    recalculate();
    return wrap;
  }

  function renderChecklist(comp, handlers) {
    const wrap = el("section", "canvas-checklist");
    const storageKey = comp.storage_key || "default_checklist";

    const progRow = el("div", "canvas-progress-row");
    const progLabel = el("span", "canvas-progress-label", "0% complete");
    const progTrack = el("div", "canvas-progress-track");
    const progFill = el("div", "canvas-progress-fill");
    progTrack.appendChild(progFill);
    progRow.appendChild(progLabel);
    progRow.appendChild(progTrack);
    wrap.appendChild(progRow);

    const list = el("ul", "canvas-check-items");
    const stateMap = {};
    for (const it of comp.items || []) {
      stateMap[it.id] = Boolean(it.checked);
    }

    function updateProgress() {
      const ids = Object.keys(stateMap);
      const done = ids.filter((id) => stateMap[id]).length;
      const pct = ids.length ? Math.round((done / ids.length) * 100) : 0;
      progLabel.textContent = `${done}/${ids.length} done (${pct}%)`;
      progFill.style.width = `${pct}%`;
    }

    function saveChecklist() {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get("webxCanvasChecklists").then((stored) => {
          const all = (stored && stored.webxCanvasChecklists) || {};
          all[storageKey] = { ...stateMap };
          return chrome.storage.local.set({ webxCanvasChecklists: all });
        }).catch(() => { });
      }
    }

    const checkboxMap = {};
    for (const item of comp.items || []) {
      const li = el("li", "canvas-check-row");
      const label = el("label", "canvas-check-label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "canvas-checkbox";
      cb.checked = Boolean(stateMap[item.id]);
      cb.dataset.itemId = item.id;
      checkboxMap[item.id] = cb;

      cb.addEventListener("change", () => {
        stateMap[item.id] = cb.checked;
        updateProgress();
        saveChecklist();
      });

      const txtSpan = el("span", "canvas-check-text", item.text);
      label.appendChild(cb);
      label.appendChild(txtSpan);
      li.appendChild(label);

      const chip = makeTabChip(item.tabId, "Source", handlers);
      if (chip) li.appendChild(chip);
      list.appendChild(li);
    }

    wrap.appendChild(list);
    updateProgress();

    // Hydrate persisted state from chrome.storage.local
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get("webxCanvasChecklists").then((stored) => {
        const saved = stored && stored.webxCanvasChecklists && stored.webxCanvasChecklists[storageKey];
        if (saved && typeof saved === "object") {
          for (const [id, val] of Object.entries(saved)) {
            if (id in stateMap) {
              stateMap[id] = Boolean(val);
              if (checkboxMap[id]) checkboxMap[id].checked = Boolean(val);
            }
          }
          updateProgress();
        }
      }).catch(() => { });
    }

    return wrap;
  }

  function renderTimeline(comp, handlers) {
    const ol = el("ol", "canvas-timeline");
    for (const ev of comp.events || []) {
      const li = el("li", `canvas-tl-item canvas-tone-${ev.tone || "neutral"}`);
      const head = el("div", "canvas-tl-head");
      head.appendChild(el("span", "tag", ev.date_or_window || "Window"));
      const chip = makeTabChip(ev.tabId, "Tab", handlers);
      if (chip) head.appendChild(chip);
      li.appendChild(head);
      li.appendChild(el("strong", "canvas-tl-title", ev.label || ""));
      if (ev.detail && ev.detail !== ev.label) {
        li.appendChild(el("p", "canvas-tl-detail", ev.detail));
      }
      ol.appendChild(li);
    }
    return ol;
  }

  function renderProsCons(comp) {
    const wrap = el("section", "canvas-pros-cons");
    if (comp.subject) wrap.appendChild(el("strong", "canvas-pc-subject", comp.subject));
    const grid = el("div", "canvas-pc-grid");

    const prosCard = el("div", "canvas-pc-col canvas-pc-pros");
    prosCard.appendChild(el("span", "canvas-pc-head", "Pros"));
    const pList = el("ul", "canvas-pc-list");
    for (const p of comp.pros || []) pList.appendChild(el("li", "", p));
    prosCard.appendChild(pList);

    const consCard = el("div", "canvas-pc-col canvas-pc-cons");
    consCard.appendChild(el("span", "canvas-pc-head", "Cons"));
    const cList = el("ul", "canvas-pc-list");
    for (const c of comp.cons || []) cList.appendChild(el("li", "", c));
    consCard.appendChild(cList);

    grid.appendChild(prosCard);
    grid.appendChild(consCard);
    wrap.appendChild(grid);

    if (comp.verdict) {
      wrap.appendChild(el("p", "canvas-pc-verdict", `Verdict: ${comp.verdict}`));
    }
    return wrap;
  }

  function renderActionRow(comp, handlers) {
    const row = el("div", "canvas-action-row");
    for (const act of comp.actions || []) {
      const btn = el("button", "btn-secondary canvas-action-btn", act.label || "Run");
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (handlers && typeof handlers.onAction === "function") {
          handlers.onAction(act);
        }
      });
      row.appendChild(btn);
    }
    return row;
  }

  function render(container, spec, handlers = {}) {
    if (!container || !spec || typeof spec !== "object") return false;
    container.textContent = "";

    const root = el("div", "canvas-root");
    const badge = el("span", "canvas-verified-badge", "Declarative UI · Zero-Eval Verified");
    root.appendChild(badge);

    if (spec.title) root.appendChild(el("h3", "canvas-title", spec.title));
    if (spec.subtitle) root.appendChild(el("p", "canvas-subtitle", spec.subtitle));

    const components = Array.isArray(spec.components) ? spec.components : [];
    components.forEach((comp, idx) => {
      if (!comp || !ALLOWED_TYPES.has(comp.type)) return;
      let node = null;
      if (comp.type === "metric_strip") node = renderMetricStrip(comp, handlers);
      else if (comp.type === "slider_calculator") node = renderSliderCalculator(comp, handlers);
      else if (comp.type === "interactive_checklist") node = renderChecklist(comp, handlers);
      else if (comp.type === "timeline") node = renderTimeline(comp, handlers);
      else if (comp.type === "pros_cons") node = renderProsCons(comp);
      else if (comp.type === "action_row") node = renderActionRow(comp, handlers);

      if (node) {
        node.classList.add("canvas-stagger-item");
        node.style.animationDelay = `${idx * 90}ms`;
        root.appendChild(node);
      }
    });

    container.appendChild(root);
    return true;
  }

  window.WebxCanvasRenderer = { render };
})();

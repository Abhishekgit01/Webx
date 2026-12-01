/* Webx Living Prerequisite Graph (Closed Shadow DOM SVG DAG + Drill-Down Drawer).
 * Strict invariants:
 * - Zero host DOM mutations (renders inside Closed Shadow DOM)
 * - Zero innerHTML, outerHTML, or eval (createElementNS + createElement + textContent only)
 */
(function (global) {
  "use strict";

  if (global.__webxPrereqGraph) return;

  const SVG_NS = "http://www.w3.org/2000/svg";

  const PG_CSS = `
    .wx-pg-panel {
      pointer-events: auto;
      background: #FFFFFF;
      color: #0F172A;
      border: 1px solid #CBD5E1;
      border-radius: 14px;
      padding: 14px;
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.18);
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-width: 100%;
    }
    .wx-pg-panel[data-theme="dark"] {
      background: #0F172A;
      color: #F8FAFC;
      border-color: #334155;
    }
    .wx-pg-panel[data-theme="sepia"] {
      background: #FFFDF7;
      color: #2D2418;
      border-color: #D6C3A3;
    }
    .wx-pg-standalone {
      position: fixed;
      inset: 24px;
      z-index: 2147483646;
      overflow: auto;
    }
    .wx-pg-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .wx-pg-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .wx-pg-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
    }
    .wx-pg-progress {
      font-size: 11px;
      font-weight: 700;
      padding: 3px 10px;
      border-radius: 999px;
      background: #ECFDF5;
      color: #059669;
      border: 1px solid #A7F3D0;
    }
    .wx-pg-legend {
      display: flex;
      gap: 10px;
      font-size: 11px;
      align-items: center;
      flex-wrap: wrap;
    }
    .wx-pg-dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 999px;
      margin-right: 4px;
    }
    .wx-pg-dot-known { background: #059669; }
    .wx-pg-dot-learn { background: #D97706; }
    .wx-pg-svg-wrap {
      width: 100%;
      overflow: auto;
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 12px;
      background: rgba(248, 250, 252, 0.72);
      padding: 8px;
    }
    .wx-pg-panel[data-theme="dark"] .wx-pg-svg-wrap {
      background: rgba(30, 41, 59, 0.65);
    }
    .wx-pg-node { cursor: pointer; }
    .wx-pg-node-known rect {
      fill: #ECFDF5;
      stroke: #059669;
      stroke-width: 2;
      transition: fill 0.25s ease, stroke 0.25s ease;
    }
    .wx-pg-node-learn rect {
      fill: #FFFBEB;
      stroke: #D97706;
      stroke-width: 2;
      animation: wxPgPulse 2.2s ease-in-out infinite;
      transition: fill 0.25s ease, stroke 0.25s ease;
    }
    .wx-pg-node-selected rect {
      stroke-width: 3;
      filter: drop-shadow(0 4px 10px rgba(5, 150, 105, 0.25));
    }
    @keyframes wxPgPulse {
      0%, 100% { stroke-opacity: 1; }
      50% { stroke-opacity: 0.45; }
    }
    .wx-pg-node text {
      font-family: "Noto Sans", system-ui, -apple-system, sans-serif;
      font-size: 12px;
      font-weight: 600;
      fill: #0F172A;
      pointer-events: none;
    }
    .wx-pg-node-sub {
      font-size: 10px !important;
      font-weight: 500 !important;
      fill: #475569 !important;
    }
    .wx-pg-drawer {
      border: 1px solid rgba(148, 163, 184, 0.35);
      border-radius: 12px;
      padding: 12px;
      background: rgba(248, 250, 252, 0.9);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .wx-pg-panel[data-theme="dark"] .wx-pg-drawer {
      background: rgba(30, 41, 59, 0.92);
    }
    .wx-pg-crumbs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      font-size: 11px;
    }
    .wx-pg-crumb {
      border: none;
      background: transparent;
      color: #059669;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      padding: 2px 4px;
    }
    .wx-pg-crumb[aria-current="step"] { color: inherit; cursor: default; }
    .wx-pg-analogy {
      font-size: 12px;
      line-height: 1.45;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(5, 150, 105, 0.08);
      border-left: 3px solid #059669;
    }
    .wx-pg-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .wx-pg-btn {
      min-height: 38px;
      padding: 6px 12px;
      border-radius: 10px;
      border: 1px solid #CBD5E1;
      background: #FFFFFF;
      color: #0F172A;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .wx-pg-btn-primary {
      background: #059669;
      color: #FFFFFF;
      border-color: #059669;
    }
    .wx-pg-chip {
      min-height: 32px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(5, 150, 105, 0.4);
      background: #ECFDF5;
      color: #065F46;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
  `;

  function sendBg(type, payload) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
          chrome.runtime.sendMessage({ __webx: true, type, payload }, (res) => {
            if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
            else resolve(res || { ok: false });
          });
          return;
        }
      } catch (_e) { }
      resolve({ ok: false, error: "Extension messaging unavailable." });
    });
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function makeBtn(label, cls, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `wx-pg-btn ${cls || ""}`.trim();
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  function ensureStylesInRoot(rootNode) {
    if (!rootNode || rootNode.querySelector("style[data-wx-pg-style='1']")) return;
    const style = document.createElement("style");
    style.setAttribute("data-wx-pg-style", "1");
    style.textContent = PG_CSS;
    rootNode.appendChild(style);
  }

  let standaloneHost = null;
  let standaloneShadow = null;
  let standaloneLayer = null;

  function ensureStandaloneLayer() {
    if (standaloneLayer && standaloneHost && standaloneHost.isConnected) return standaloneLayer;
    standaloneHost = document.createElement("div");
    standaloneHost.setAttribute("data-wx-pg", "1");
    standaloneShadow = standaloneHost.attachShadow({ mode: "closed" });
    ensureStylesInRoot(standaloneShadow);
    standaloneLayer = document.createElement("div");
    standaloneShadow.appendChild(standaloneLayer);
    (document.documentElement || document.body).appendChild(standaloneHost);
    return standaloneLayer;
  }

  function renderGraphPanel(opts = {}) {
    const container = opts.container || ensureStandaloneLayer();
    const rootNode = container.getRootNode ? container.getRootNode() : null;
    if (rootNode && rootNode !== document) ensureStylesInRoot(rootNode);

    const title = String(opts.title || document.title || "Article").trim();
    const url = String(opts.url || location.href || "").trim();
    const text = String(opts.text || "").trim();
    const theme = String(opts.theme || "light");
    const standalone = !opts.container;

    container.textContent = "";
    const panel = document.createElement("section");
    panel.className = standalone ? "wx-pg-panel wx-pg-standalone" : "wx-pg-panel";
    panel.setAttribute("data-theme", theme);
    panel.setAttribute("data-testid", "wx-prereq-graph");

    const head = document.createElement("div");
    head.className = "wx-pg-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "wx-pg-title-wrap";
    const h3 = document.createElement("h3");
    h3.className = "wx-pg-title";
    h3.textContent = "Living Prerequisite Graph";
    const progressBadge = document.createElement("span");
    progressBadge.className = "wx-pg-progress";
    progressBadge.setAttribute("data-testid", "wx-pg-progress");
    progressBadge.textContent = "Loading…";
    titleWrap.appendChild(h3);
    titleWrap.appendChild(progressBadge);
    head.appendChild(titleWrap);

    const closeBtn = makeBtn("✕", "", () => {
      panel.remove();
      if (standaloneHost) {
        standaloneHost.remove();
        standaloneHost = null;
        standaloneShadow = null;
        standaloneLayer = null;
      }
      if (typeof opts.onClose === "function") opts.onClose();
    });
    closeBtn.setAttribute("aria-label", "Close prerequisite graph");
    head.appendChild(closeBtn);
    panel.appendChild(head);

    const legend = document.createElement("div");
    legend.className = "wx-pg-legend";
    const l1 = document.createElement("span");
    const d1 = document.createElement("span");
    d1.className = "wx-pg-dot wx-pg-dot-known";
    const i18nPg = typeof window !== "undefined" ? window.__webxI18n : null;
    l1.appendChild(d1);
    l1.appendChild(document.createTextNode(i18nPg ? i18nPg.t("already_known") : "Already Known (SQLite FTS5 / Marked)"));
    const l2 = document.createElement("span");
    const d2 = document.createElement("span");
    d2.className = "wx-pg-dot wx-pg-dot-learn";
    l2.appendChild(d2);
    l2.appendChild(document.createTextNode(i18nPg ? i18nPg.t("learn_first") : "Learn First"));
    legend.appendChild(l1);
    legend.appendChild(l2);
    panel.appendChild(legend);

    const svgWrap = document.createElement("div");
    svgWrap.className = "wx-pg-svg-wrap";
    panel.appendChild(svgWrap);

    const drawer = document.createElement("div");
    drawer.className = "wx-pg-drawer";
    drawer.setAttribute("data-testid", "wx-pg-drawer");
    drawer.hidden = true;
    panel.appendChild(drawer);

    container.appendChild(panel);

    let graphData = { root: title, nodes: [], edges: [] };
    let selectedId = null;
    let breadcrumbStack = [];
    const explainCache = new Map();

    function updateProgress() {
      const total = graphData.nodes.length;
      const known = graphData.nodes.filter((n) => n.status === "known").length;
      progressBadge.textContent = `${known} / ${total} prerequisites unlocked`;
    }

    function renderSvg() {
      svgWrap.textContent = "";
      const nodes = graphData.nodes || [];
      if (!nodes.length) {
        const empty = document.createElement("div");
        empty.style.fontSize = "12px";
        empty.textContent = "No prerequisite nodes extracted.";
        svgWrap.appendChild(empty);
        return;
      }

      // Normalize columns (supports expanded negative levels by shifting minLevel -> 0)
      const levels = nodes.map((n) => Number(n.level || 0));
      const minLevel = Math.min(...levels);
      const cols = new Map();
      for (const n of nodes) {
        const colIdx = Number(n.level || 0) - minLevel;
        if (!cols.has(colIdx)) cols.set(colIdx, []);
        cols.get(colIdx).push(n);
      }

      const colKeys = Array.from(cols.keys()).sort((a, b) => a - b);
      const maxRows = Math.max(...colKeys.map((k) => cols.get(k).length));
      const nodeW = 162;
      const nodeH = 48;
      const colGap = 64;
      const rowGap = 18;
      const padX = 16;
      const padY = 16;

      const svgW = Math.max(540, padX * 2 + colKeys.length * nodeW + Math.max(0, colKeys.length - 1) * colGap);
      const svgH = Math.max(190, padY * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap);

      const posById = new Map();
      colKeys.forEach((colKey, cIdx) => {
        const colNodes = cols.get(colKey);
        const colHeight = colNodes.length * nodeH + Math.max(0, colNodes.length - 1) * rowGap;
        const startY = Math.max(padY, (svgH - colHeight) / 2);
        const x = padX + cIdx * (nodeW + colGap);
        colNodes.forEach((n, rIdx) => {
          const y = startY + rIdx * (nodeH + rowGap);
          posById.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
        });
      });

      const svg = svgEl("svg", {
        width: svgW,
        height: svgH,
        viewBox: `0 0 ${svgW} ${svgH}`,
        role: "img",
        "aria-label": "Prerequisite dependency graph",
      });

      const defs = svgEl("defs");
      const marker = svgEl("marker", {
        id: "wx-pg-arrow",
        markerWidth: 8,
        markerHeight: 6,
        refX: 7,
        refY: 3,
        orient: "auto",
      });
      marker.appendChild(svgEl("polygon", { points: "0 0, 8 3, 0 6", fill: "#64748B" }));
      defs.appendChild(marker);
      svg.appendChild(defs);

      // Draw curved dependency arrows
      for (const edge of graphData.edges || []) {
        const fromPos = posById.get(edge.from);
        const toPos = posById.get(edge.to);
        if (!fromPos || !toPos) continue;
        const x1 = fromPos.x + nodeW;
        const y1 = fromPos.cy;
        const x2 = toPos.x - 2;
        const y2 = toPos.cy;
        const dx = Math.max(24, (x2 - x1) * 0.5);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        svg.appendChild(svgEl("path", {
          d,
          fill: "none",
          stroke: "#94A3B8",
          "stroke-width": 1.8,
          "marker-end": "url(#wx-pg-arrow)",
        }));
      }

      // Draw nodes
      for (const node of nodes) {
        const pos = posById.get(node.id);
        if (!pos) continue;
        const isKnown = node.status === "known";
        const g = svgEl("g", {
          class: `wx-pg-node ${isKnown ? "wx-pg-node-known" : "wx-pg-node-learn"}${selectedId === node.id ? " wx-pg-node-selected" : ""}`,
          "data-node-id": node.id,
          "data-status": node.status || "learn_first",
          transform: `translate(${pos.x}, ${pos.y})`,
          tabindex: "0",
          role: "button",
        });

        const tip = svgEl("title");
        tip.textContent = isKnown
          ? (node.seen_in ? `Seen in: ${node.seen_in}` : "Marked known")
          : `Learn first: ${node.term}`;
        g.appendChild(tip);

        g.appendChild(svgEl("rect", {
          x: 0,
          y: 0,
          width: nodeW,
          height: nodeH,
          rx: 10,
          ry: 10,
        }));

        const label = svgEl("text", { x: 10, y: 20 });
        const rawTerm = String(node.term || "");
        const displayTerm = rawTerm.length > 18 ? `${rawTerm.slice(0, 17)}…` : rawTerm;
        label.textContent = isKnown ? `✓ ${displayTerm}` : displayTerm;
        g.appendChild(label);

        const sub = svgEl("text", { x: 10, y: 36, class: "wx-pg-node-sub" });
        const subTxt = isKnown
          ? (node.seen_in ? `Seen: ${String(node.seen_in).slice(0, 18)}` : "Known")
          : (Number(node.level) === 2 ? "Target topic" : "Tap to learn");
        sub.textContent = subTxt;
        g.appendChild(sub);

        const activate = () => openNodeDrawer(node, true);
        g.addEventListener("click", activate);
        g.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            activate();
          }
        });
        svg.appendChild(g);
      }

      svgWrap.appendChild(svg);
      updateProgress();
    }

    async function openNodeDrawer(node, resetTrail = false) {
      if (!node) return;
      selectedId = node.id;
      if (resetTrail) {
        breadcrumbStack = [{ id: node.id, term: node.term, level: node.level, one_liner: node.one_liner }];
      } else if (!breadcrumbStack.some((b) => b.id === node.id)) {
        breadcrumbStack.push({ id: node.id, term: node.term, level: node.level, one_liner: node.one_liner });
      }
      renderSvg();

      drawer.hidden = false;
      drawer.textContent = "";

      const crumbs = document.createElement("nav");
      crumbs.className = "wx-pg-crumbs";
      crumbs.setAttribute("aria-label", "Prerequisite breadcrumb");
      const rootBtn = document.createElement("button");
      rootBtn.type = "button";
      rootBtn.className = "wx-pg-crumb";
      rootBtn.textContent = graphData.root || title;
      rootBtn.addEventListener("click", () => {
        selectedId = null;
        breadcrumbStack = [];
        drawer.hidden = true;
        renderSvg();
      });
      crumbs.appendChild(rootBtn);

      breadcrumbStack.forEach((crumb, idx) => {
        const sep = document.createElement("span");
        sep.textContent = " → ";
        crumbs.appendChild(sep);
        const cb = document.createElement("button");
        cb.type = "button";
        cb.className = "wx-pg-crumb";
        cb.textContent = crumb.term;
        if (idx === breadcrumbStack.length - 1) {
          cb.setAttribute("aria-current", "step");
        } else {
          cb.addEventListener("click", () => {
            breadcrumbStack = breadcrumbStack.slice(0, idx + 1);
            const targetNode = graphData.nodes.find((n) => n.id === crumb.id);
            if (targetNode) openNodeDrawer(targetNode, false);
          });
        }
        crumbs.appendChild(cb);
      });
      drawer.appendChild(crumbs);

      const h4 = document.createElement("strong");
      h4.style.fontSize = "14px";
      h4.textContent = node.term;
      drawer.appendChild(h4);

      const parentTopic = breadcrumbStack.length > 1
        ? breadcrumbStack[breadcrumbStack.length - 2].term
        : (graphData.root || title);
      const cacheKey = `${node.term.toLowerCase()}::${parentTopic.toLowerCase()}`;
      let detail = explainCache.get(cacheKey);
      if (!detail) {
        const loading = document.createElement("div");
        loading.style.fontSize = "12px";
        loading.textContent = `Explaining "${node.term}"…`;
        drawer.appendChild(loading);
        const res = await sendBg("prereq:explain", {
          term: node.term,
          parent_topic: parentTopic,
          context_snippet: node.one_liner || text.slice(0, 320),
        });
        if (selectedId !== node.id) return;
        loading.remove();
        detail = (res && res.ok) ? res : {
          ok: true,
          term: node.term,
          explanation: node.one_liner || `${node.term} is a foundational concept for understanding ${parentTopic}.`,
          analogy: `Think of ${node.term} as a stepping stone before tackling ${parentTopic}.`,
          deeper_prereqs: [],
        };
        explainCache.set(cacheKey, detail);
      }

      const exp = document.createElement("div");
      exp.style.fontSize = "13px";
      exp.style.lineHeight = "1.5";
      exp.textContent = detail.explanation || "";
      drawer.appendChild(exp);

      if (detail.analogy) {
        const ana = document.createElement("div");
        ana.className = "wx-pg-analogy";
        ana.textContent = `Analogy: ${detail.analogy}`;
        drawer.appendChild(ana);
      }

      const i18nBtn = typeof window !== "undefined" ? window.__webxI18n : null;
      const actions = document.createElement("div");
      actions.className = "wx-pg-actions";
      actions.appendChild(makeBtn(i18nBtn ? i18nBtn.t("listen") : "🔊 Listen", "", async () => {
        const spoken = `${node.term}. ${detail.explanation || ""} ${detail.analogy || ""}`.trim();
        const ttsRes = await sendBg("voice:speak", { text: spoken, voice: "Juno" });
        if (ttsRes && ttsRes.playedOffscreen) return;
        if (ttsRes && ttsRes.ok && ttsRes.audioBase64) {
          try {
            const audio = new Audio(`data:${ttsRes.mimeType || "audio/wav"};base64,${ttsRes.audioBase64}`);
            audio.playbackRate = ttsRes.mimeType === "audio/mpeg" ? 1.0 : 1.14;
            audio.play().catch(() => { });
            return;
          } catch (_e) { }
        }
        if (typeof speechSynthesis !== "undefined") {
          try {
            speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(spoken);
            u.lang = i18nBtn ? i18nBtn.bcp47For(i18nBtn.getLang()) : "en-US";
            u.rate = 1.18;
            speechSynthesis.speak(u);
          } catch (_e) { }
        }
      }));

      const gotItBtn = makeBtn(i18nBtn ? i18nBtn.t("got_it") : "Got it ✓", "wx-pg-btn-primary", async () => {
        node.status = "known";
        node.seen_in = "Marked known";
        renderSvg();
        await sendBg("prereq:mark_known", { term: node.term, url });
        if (typeof opts.onMarkKnown === "function") opts.onMarkKnown(node.term);
        gotItBtn.textContent = i18nBtn ? i18nBtn.t("unlocked") : "Unlocked ✓";
        gotItBtn.disabled = true;
      });
      gotItBtn.setAttribute("data-testid", "wx-pg-got-it");
      if (node.status === "known") {
        gotItBtn.textContent = i18nBtn ? i18nBtn.t("unlocked") : "Unlocked ✓";
        gotItBtn.disabled = true;
      }
      actions.appendChild(gotItBtn);
      drawer.appendChild(actions);

      const deeper = Array.isArray(detail.deeper_prereqs) ? detail.deeper_prereqs.filter(Boolean) : [];
      if (deeper.length && breadcrumbStack.length < 4) {
        const row = document.createElement("div");
        row.className = "wx-pg-actions";
        const lbl = document.createElement("span");
        lbl.style.fontSize = "11px";
        lbl.style.fontWeight = "700";
        lbl.textContent = "Expand Deeper (+):";
        row.appendChild(lbl);

        for (const dt of deeper) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "wx-pg-chip";
          chip.textContent = `+ ${dt}`;
          chip.addEventListener("click", () => {
            if (breadcrumbStack.length >= 4) return;
            let child = graphData.nodes.find((n) => n.term.toLowerCase() === dt.toLowerCase());
            if (!child) {
              child = {
                id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                term: dt,
                level: Number(node.level || 0) - 1,
                one_liner: `Prerequisite for ${node.term}`,
                status: "learn_first",
                seen_in: "",
              };
              graphData.nodes.unshift(child);
              graphData.edges.push({ from: child.id, to: node.id });
            }
            openNodeDrawer(child, false);
          });
          row.appendChild(chip);
        }
        drawer.appendChild(row);
      }
    }

    (async () => {
      const res = await sendBg("prereq:graph", {
        title,
        url,
        text: text.slice(0, 4500),
      });
      if (res && res.ok && Array.isArray(res.nodes) && res.nodes.length) {
        graphData = {
          root: res.root || title,
          nodes: res.nodes,
          edges: Array.isArray(res.edges) ? res.edges : [],
        };
      } else {
        graphData = {
          root: title,
          nodes: [
            { id: "n0", term: "Foundations", level: 0, one_liner: `Core concepts behind ${title}.`, status: "learn_first", seen_in: "" },
            { id: "n1", term: title, level: 2, one_liner: text.slice(0, 140) || title, status: "learn_first", seen_in: "" },
          ],
          edges: [{ from: "n0", to: "n1" }],
        };
      }
      renderSvg();
    })();

    return panel;
  }

  global.__webxPrereqGraph = {
    renderInContainer: renderGraphPanel,
    openStandalone: (opts = {}) => renderGraphPanel(opts),
  };
})(typeof window !== "undefined" ? window : globalThis);

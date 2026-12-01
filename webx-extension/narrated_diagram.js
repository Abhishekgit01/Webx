/* Webx Narrated Live Diagrams — Deterministic SVG Renderer + Juno & Mira Sync.
 * Closed Shadow DOM only via window.__webxLensCanvas.
 * ZERO innerHTML / outerHTML / eval. SVG via createElementNS, text via textContent.
 */
(function (root) {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (root.__webxNarratedDiagram && root.__webxNarratedDiagram._initialized) return;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const BRIDGE_BASE = "http://127.0.0.1:8766";

  const KIND_COLORS = {
    start: { fill: "rgba(5, 150, 105, 0.22)", stroke: "#10b981", text: "#ecfdf5" },
    step: { fill: "rgba(5, 150, 105, 0.18)", stroke: "#059669", text: "#f8fafc" },
    end: { fill: "rgba(5, 150, 105, 0.24)", stroke: "#34d399", text: "#ecfdf5" },
    decision: { fill: "rgba(217, 119, 6, 0.22)", stroke: "#f59e0b", text: "#fef3c7" },
    gate: { fill: "rgba(217, 119, 6, 0.22)", stroke: "#f59e0b", text: "#fef3c7" },
    danger: { fill: "rgba(220, 38, 38, 0.26)", stroke: "#ef4444", text: "#fee2e2" },
    actor: { fill: "rgba(71, 85, 105, 0.28)", stroke: "#94a3b8", text: "#f1f5f9" },
    store: { fill: "rgba(71, 85, 105, 0.28)", stroke: "#94a3b8", text: "#f1f5f9" },
  };

  let speechGenerationId = 0;
  let activeAudio = null;
  let paceTimer = null;
  let paused = false;
  let currentBeatIdx = 0;
  let currentDiagram = null;
  let prefetchMap = new Map();
  let nodeEls = new Map();
  let edgeEls = new Map();
  let revealedNodes = new Set();
  let revealedEdges = new Set();
  let captionEl = null;
  let speakerEl = null;
  let progressEl = null;
  let pauseBtnEl = null;
  let escBound = false;

  function i18nT(key, fallback) {
    const i18n = root.__webxI18n;
    if (i18n && typeof i18n.t === "function") {
      const val = i18n.t(key);
      if (val && val !== key) return val;
    }
    return fallback || key;
  }

  function bcp47For(lang) {
    const i18n = root.__webxI18n;
    if (i18n && typeof i18n.bcp47For === "function") return i18n.bcp47For(lang);
    return lang === "kn" ? "kn-IN" : "en-IN";
  }

  function prefersReducedMotion() {
    try {
      return Boolean(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_e) {
      return false;
    }
  }

  function stopAudioOnly() {
    if (paceTimer) { clearTimeout(paceTimer); paceTimer = null; }
    if (activeAudio) {
      try { activeAudio.pause(); } catch (_e) {}
      activeAudio = null;
    }
    if (root.speechSynthesis) {
      try { root.speechSynthesis.cancel(); } catch (_e) {}
    }
  }

  function stopDiagram() {
    speechGenerationId += 1;
    stopAudioOnly();
    prefetchMap.clear();
    currentDiagram = null;
    nodeEls.clear();
    edgeEls.clear();
    revealedNodes.clear();
    revealedEdges.clear();
    const canvas = root.__webxLensCanvas;
    if (canvas) {
      if (typeof canvas.unmountCard === "function") {
        canvas.unmountCard("narrated-diagram");
        canvas.unmountCard("diagram-cinema");
      } else if (typeof canvas.clear === "function") {
        canvas.clear();
      }
    }
  }

  function bindGlobalListeners() {
    if (escBound) return;
    escBound = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && currentDiagram) stopDiagram();
    }, true);
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.__webx && msg.type === "webx:tts_stop_all") {
            speechGenerationId += 1;
            stopAudioOnly();
          }
        });
      } catch (_e) {}
    }
  }

  function findAndLocateQuote(quote) {
    if (!quote) return false;
    const q = String(quote).trim().toLowerCase();
    if (!q) return false;
    const needle = q.slice(0, Math.min(q.length, 48));
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    let best = null;
    while (node) {
      const tag = (node.tagName || "").toUpperCase();
      if (!["SCRIPT", "STYLE", "NOSCRIPT", "SVG"].includes(tag)) {
        const txt = (node.textContent || "").trim().toLowerCase();
        if (txt.includes(needle) && txt.length < 400) {
          best = node;
          if (["P", "LI", "SPAN", "H1", "H2", "H3", "DIV"].includes(tag)) break;
        }
      }
      node = walker.nextNode();
    }
    if (best) {
      try { best.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_e) {}
      const canvas = root.__webxLensCanvas;
      if (canvas && typeof canvas.drawSpotlight === "function") {
        canvas.drawSpotlight(best, { label: quote.slice(0, 42) });
      }
      return true;
    }
    return false;
  }

  function computeLayout(diagram) {
    const nodes = diagram.nodes || [];
    const edges = diagram.edges || [];
    const isVertical = diagram.type === "sequence" || diagram.type === "lifecycle";

    const indeg = new Map(nodes.map((n) => [n.id, 0]));
    const adj = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) {
      if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1);
      if (adj.has(e.from)) adj.get(e.from).push(e.to);
    }

    const layerOf = new Map();
    const q = [];
    for (const n of nodes) {
      if ((indeg.get(n.id) || 0) === 0) {
        layerOf.set(n.id, 0);
        q.push(n.id);
      }
    }
    if (q.length === 0 && nodes.length > 0) {
      layerOf.set(nodes[0].id, 0);
      q.push(nodes[0].id);
    }
    while (q.length) {
      const cur = q.shift();
      const d = layerOf.get(cur) || 0;
      for (const nxt of adj.get(cur) || []) {
        const nextD = Math.min(nodes.length - 1, d + 1);
        if (!layerOf.has(nxt) || layerOf.get(nxt) < nextD) {
          layerOf.set(nxt, nextD);
          q.push(nxt);
        }
      }
    }
    nodes.forEach((n, idx) => {
      if (!layerOf.has(n.id)) layerOf.set(n.id, idx);
    });

    const lanes = Array.from(new Set(nodes.map((n) => n.lane || "").filter(Boolean)));
    const layers = new Map();
    for (const n of nodes) {
      const l = layerOf.get(n.id) || 0;
      if (!layers.has(l)) layers.set(l, []);
      layers.get(l).push(n);
    }

    const nodeW = 152;
    const nodeH = 54;
    const gapX = 48;
    const gapY = 36;
    const padX = 24;
    const padY = 24;

    const positions = new Map();
    let maxW = 480;
    let maxH = 220;

    if (isVertical) {
      for (const [lIdx, grp] of Array.from(layers.entries()).sort((a, b) => a[0] - b[0])) {
        grp.forEach((n, rIdx) => {
          const laneIdx = n.lane && lanes.length ? lanes.indexOf(n.lane) : rIdx;
          const x = padX + laneIdx * (nodeW + gapX);
          const y = padY + lIdx * (nodeH + gapY);
          positions.set(n.id, { x, y, w: nodeW, h: nodeH });
          maxW = Math.max(maxW, x + nodeW + padX);
          maxH = Math.max(maxH, y + nodeH + padY);
        });
      }
    } else {
      for (const [lIdx, grp] of Array.from(layers.entries()).sort((a, b) => a[0] - b[0])) {
        grp.forEach((n, rIdx) => {
          const laneIdx = n.lane && lanes.length ? lanes.indexOf(n.lane) : rIdx;
          const x = padX + lIdx * (nodeW + gapX);
          const y = padY + laneIdx * (nodeH + gapY);
          positions.set(n.id, { x, y, w: nodeW, h: nodeH });
          maxW = Math.max(maxW, x + nodeW + padX);
          maxH = Math.max(maxH, y + nodeH + padY);
        });
      }
    }

    return { positions, width: Math.min(840, maxW), height: maxH, rawWidth: maxW };
  }

  async function fetchLineTts(line, lang) {
    if (!line || !line.text) return null;
    const cacheKey = `${line.voice}::${lang}::${line.text}`;
    if (prefetchMap.has(cacheKey)) return prefetchMap.get(cacheKey);
    const voiceName = line.voice === "mira" ? "Mira" : "Juno";
    const p = fetch(`${BRIDGE_BASE}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: line.text, voice: voiceName, language: lang, tts_mode: "auto" }),
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const blob = await res.blob();
        return blob && blob.size ? URL.createObjectURL(blob) : null;
      })
      .catch(() => null);
    prefetchMap.set(cacheKey, p);
    return p;
  }

  function applyBeatVisuals(beatIdx) {
    if (!currentDiagram) return;
    const narration = currentDiagram.narration || [];
    const line = narration[beatIdx];
    if (!line) return;

    const focusNodes = new Set(line.focus_nodes || []);
    const focusEdges = new Set((line.focus_edges || []).map(String));
    for (const fn of focusNodes) revealedNodes.add(fn);

    const edges = currentDiagram.edges || [];
    edges.forEach((e, idx) => {
      const key = `${e.from}->${e.to}`;
      if (focusEdges.has(String(idx)) || focusEdges.has(key) || (focusNodes.has(e.from) && focusNodes.has(e.to))) {
        revealedEdges.add(idx);
      }
    });

    const reduced = prefersReducedMotion();
    for (const [nid, g] of nodeEls.entries()) {
      const isFocused = focusNodes.has(nid);
      const isSeen = revealedNodes.has(nid);
      g.style.opacity = isFocused ? "1" : (isSeen || reduced ? "0.62" : "0.18");
      g.style.filter = isFocused ? "drop-shadow(0 0 8px rgba(16, 185, 129, 0.75))" : "none";
    }
    for (const [idx, pathEl] of edgeEls.entries()) {
      const isFocused = focusEdges.has(String(idx)) || revealedEdges.has(idx);
      pathEl.style.opacity = isFocused || reduced ? "1" : "0.22";
    }

    if (speakerEl) {
      speakerEl.textContent = line.voice === "mira" ? "Mira" : "Juno";
      speakerEl.style.background = line.voice === "mira" ? "#7c3aed" : "#059669";
    }
    if (captionEl) captionEl.textContent = line.text;
    if (progressEl) progressEl.textContent = `${beatIdx + 1} / ${narration.length}`;
  }

  async function playBeat(idx) {
    if (!currentDiagram) return;
    const narration = currentDiagram.narration || [];
    if (idx < 0 || idx >= narration.length) return;

    const myGen = ++speechGenerationId;
    paused = false;
    if (pauseBtnEl) pauseBtnEl.textContent = i18nT("pause", "Pause");
    stopAudioOnly();

    currentBeatIdx = idx;
    const line = narration[idx];
    applyBeatVisuals(idx);

    // Prefetch next line audio
    if (idx + 1 < narration.length) {
      fetchLineTts(narration[idx + 1], currentDiagram.lang);
    }

    const reduced = prefersReducedMotion();
    const audioUrl = reduced ? null : await fetchLineTts(line, currentDiagram.lang);
    if (myGen !== speechGenerationId) return;

    const advance = () => {
      if (myGen !== speechGenerationId || paused) return;
      if (idx + 1 < narration.length) playBeat(idx + 1);
    };

    if (audioUrl) {
      const audio = new Audio(audioUrl);
      activeAudio = audio;
      audio.addEventListener("ended", advance, { once: true });
      audio.play().catch(() => {
        paceTimer = setTimeout(advance, Math.max(2400, line.text.length * 55));
      });
      return;
    }

    if (!reduced && root.speechSynthesis && typeof SpeechSynthesisUtterance === "function") {
      try {
        const u = new SpeechSynthesisUtterance(line.text);
        u.lang = bcp47For(currentDiagram.lang);
        u.pitch = line.voice === "mira" ? 1.12 : 0.95;
        u.onend = advance;
        root.speechSynthesis.speak(u);
        return;
      } catch (_e) {}
    }

    paceTimer = setTimeout(advance, Math.max(2200, line.text.length * 50));
  }

  function renderDiagram(rawDiagram) {
    bindGlobalListeners();
    const schema = root.__webxDiagramSchema;
    const res = schema ? schema.validateDiagram(rawDiagram) : { ok: true, cleaned: rawDiagram };
    if (!res.ok || !res.cleaned) return { ok: false, errors: res.errors || ["Invalid diagram"] };

    stopDiagram();
    const diagram = res.cleaned;
    currentDiagram = diagram;
    const canvas = root.__webxLensCanvas;
    if (!canvas) return { ok: false, errors: ["LensCanvas unavailable"] };

    const layout = computeLayout(diagram);
    const card = document.createElement("section");
    card.setAttribute("role", "region");
    card.setAttribute("aria-label", diagram.title);
    card.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);width:min(880px,calc(100vw - 28px));max-height:70vh;overflow:auto;background:rgba(15,23,42,0.95);color:#f8fafc;border:1px solid rgba(16,185,129,0.45);border-radius:14px;padding:14px 16px;font:500 13px/1.4 system-ui,sans-serif;pointer-events:auto;box-shadow:0 18px 48px rgba(0,0,0,0.45);";

    // Header
    const hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;";

    const titleWrap = document.createElement("div");
    titleWrap.style.cssText = "display:flex;align-items:center;gap:8px;";
    const h3 = document.createElement("strong");
    h3.textContent = diagram.title;
    h3.style.fontSize = "15px";
    titleWrap.appendChild(h3);
    const badge = document.createElement("span");
    badge.textContent = `${diagram.type.toUpperCase()} · ${diagram.lang.toUpperCase()}`;
    badge.style.cssText = "font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(5,150,105,0.25);border:1px solid #10b981;color:#a7f3d0;";
    titleWrap.appendChild(badge);
    hdr.appendChild(titleWrap);

    const ctrls = document.createElement("div");
    ctrls.style.cssText = "display:flex;align-items:center;gap:6px;";
    function makeBtn(label, onClick) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = "min-height:44px;min-width:44px;padding:0 12px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#f8fafc;font:600 12px/1 system-ui,sans-serif;cursor:pointer;";
      b.addEventListener("click", onClick);
      return b;
    }

    ctrls.appendChild(makeBtn(i18nT("prev", "Prev"), () => playBeat(Math.max(0, currentBeatIdx - 1))));
    pauseBtnEl = makeBtn(i18nT("pause", "Pause"), () => {
      paused = !paused;
      if (paused) {
        speechGenerationId += 1;
        stopAudioOnly();
        pauseBtnEl.textContent = i18nT("resume", "Resume");
      } else {
        pauseBtnEl.textContent = i18nT("pause", "Pause");
        playBeat(currentBeatIdx);
      }
    });
    ctrls.appendChild(pauseBtnEl);
    ctrls.appendChild(makeBtn(i18nT("next", "Next"), () => playBeat(Math.min((diagram.narration.length || 1) - 1, currentBeatIdx + 1))));
    ctrls.appendChild(makeBtn(i18nT("stop_esc", "Close (Esc)"), () => stopDiagram()));
    hdr.appendChild(ctrls);
    card.appendChild(hdr);

    // SVG Canvas
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${layout.rawWidth} ${layout.height}`);
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", String(Math.min(360, layout.height)));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${diagram.title} diagram`);

    const defs = document.createElementNS(SVG_NS, "defs");
    const marker = document.createElementNS(SVG_NS, "marker");
    marker.setAttribute("id", "wx-arrow");
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "8");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto-start-reverse");
    const mPath = document.createElementNS(SVG_NS, "path");
    mPath.setAttribute("d", "M 0 1 L 10 5 L 0 9 z");
    mPath.setAttribute("fill", "#94a3b8");
    marker.appendChild(mPath);
    defs.appendChild(marker);
    svg.appendChild(defs);

    // Edges
    (diagram.edges || []).forEach((e, idx) => {
      const p1 = layout.positions.get(e.from);
      const p2 = layout.positions.get(e.to);
      if (!p1 || !p2) return;
      const x1 = p1.x + p1.w / 2;
      const y1 = p1.y + p1.h / 2;
      const x2 = p2.x + p2.w / 2;
      const y2 = p2.y + p2.h / 2;
      const mx = (x1 + x2) / 2;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", `M ${x1} ${y1} Q ${mx} ${y1} ${x2} ${y2}`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", e.style === "blocked" ? "#ef4444" : "#94a3b8");
      path.setAttribute("stroke-width", "2");
      path.setAttribute("marker-end", "url(#wx-arrow)");
      path.setAttribute("aria-label", `${e.from} to ${e.to}${e.label ? ": " + e.label : ""}`);
      if (e.style === "async" || e.style === "blocked") {
        path.setAttribute("stroke-dasharray", "6 4");
      }
      svg.appendChild(path);
      edgeEls.set(idx, path);

      if (e.label) {
        const elbl = document.createElementNS(SVG_NS, "text");
        elbl.setAttribute("x", String(mx));
        elbl.setAttribute("y", String((y1 + y2) / 2 - 6));
        elbl.setAttribute("text-anchor", "middle");
        elbl.setAttribute("fill", "#cbd5e1");
        elbl.setAttribute("font-size", "10");
        elbl.textContent = e.label;
        svg.appendChild(elbl);
      }
    });

    // Nodes
    const narrationOrder = [];
    for (const line of diagram.narration || []) {
      for (const fn of line.focus_nodes || []) {
        if (!narrationOrder.includes(fn)) narrationOrder.push(fn);
      }
    }

    (diagram.nodes || []).forEach((n) => {
      const pos = layout.positions.get(n.id);
      if (!pos) return;
      const pal = KIND_COLORS[n.kind] || KIND_COLORS.step;
      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
      g.setAttribute("aria-label", `${n.kind}: ${n.label}${n.quote ? " (Locate on Page)" : ""}`);
      g.style.cursor = n.quote ? "pointer" : "default";
      if (n.quote) {
        g.addEventListener("click", () => findAndLocateQuote(n.quote));
      }

      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", String(pos.x));
      rect.setAttribute("y", String(pos.y));
      rect.setAttribute("width", String(pos.w));
      rect.setAttribute("height", String(pos.h));
      rect.setAttribute("rx", "10");
      rect.setAttribute("fill", pal.fill);
      rect.setAttribute("stroke", pal.stroke);
      rect.setAttribute("stroke-width", "2");
      g.appendChild(rect);

      const txt = document.createElementNS(SVG_NS, "text");
      txt.setAttribute("x", String(pos.x + pos.w / 2));
      txt.setAttribute("y", String(pos.y + (n.quote ? 24 : 31)));
      txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("fill", pal.text);
      txt.setAttribute("font-size", "12");
      txt.setAttribute("font-weight", "600");
      txt.textContent = n.label;
      g.appendChild(txt);

      if (n.quote) {
        const src = document.createElementNS(SVG_NS, "text");
        src.setAttribute("x", String(pos.x + pos.w / 2));
        src.setAttribute("y", String(pos.y + 42));
        src.setAttribute("text-anchor", "middle");
        src.setAttribute("fill", "#93c5fd");
        src.setAttribute("font-size", "10");
        src.textContent = `${i18nT("locate_on_page", "Locate on Page")} ↗`;
        g.appendChild(src);
      }

      svg.appendChild(g);
      nodeEls.set(n.id, g);
    });

    card.appendChild(svg);

    // Screen-reader text-only fallback list
    const srList = document.createElement("ol");
    srList.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);";
    (diagram.nodes || []).forEach((n, idx) => {
      const li = document.createElement("li");
      li.textContent = `Step ${idx + 1}: ${n.label}`;
      srList.appendChild(li);
    });
    card.appendChild(srList);

    canvas.mountCard("narrated-diagram", card);

    // Cinema dock caption bar (never covered by diagram card)
    const dock = document.createElement("div");
    dock.style.cssText = "position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.95);color:#f8fafc;padding:10px 16px;border-radius:12px;border:1px solid #10b981;font:500 13px/1.4 system-ui,sans-serif;pointer-events:auto;display:flex;align-items:center;gap:10px;max-width:640px;";
    speakerEl = document.createElement("span");
    speakerEl.style.cssText = "padding:2px 8px;border-radius:999px;font:700 11px/1.3 system-ui,sans-serif;color:#fff;";
    captionEl = document.createElement("span");
    progressEl = document.createElement("span");
    progressEl.style.cssText = "font:600 11px/1 ui-monospace,monospace;color:#94a3b8;";
    dock.appendChild(speakerEl);
    dock.appendChild(captionEl);
    dock.appendChild(progressEl);
    canvas.mountCard("diagram-cinema", dock);

    playBeat(0);
    return { ok: true, nodeCount: (diagram.nodes || []).length };
  }

  function buildOfflineFallbackDiagram(intent, pageContext, lang) {
    const text = String((pageContext && pageContext.visible_text_excerpt) || (document.body && document.body.innerText) || "").slice(0, 3500);
    const title = String((pageContext && pageContext.title) || document.title || "Page Overview").slice(0, 72);
    const langClean = ["en", "kn", "hi", "ta", "te", "ml", "mr", "bn"].includes(lang) ? lang : "en";

    if (intent === "terms_timeline") {
      const prices = text.match(/(?:₹|Rs\.?|INR|US\$|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?/gi) || [];
      const p1 = prices[0] || "";
      const p2 = prices[1] || "";
      const findQ = (rx) => {
        const m = text.match(rx);
        if (!m) return "";
        const idx = text.indexOf(m[0]);
        return text.slice(Math.max(0, idx - 30), Math.min(text.length, idx + 110)).replace(/\s+/g, " ").trim();
      };
      const nodes = [{ id: "n1", label: "Day 0: Start / Trial", kind: "start", quote: findQ(/trial|start|sign up/i) || title }];
      if (p1) nodes.push({ id: "n2", label: `Charge: ${p1}`.slice(0, 28), kind: "step", quote: findQ(/first\s+charge|introductory|\/mo|\/month/i) || p1 });
      const qJump = findQ(/auto[- ]?renew|automatically\s+renew|then-current\s+rate/i);
      if (qJump) nodes.push({ id: "n3", label: (p2 ? `Jumps to ${p2}` : "Auto-Renew Jump").slice(0, 28), kind: "danger", quote: qJump });
      const qCommit = findQ(/\d+[- ]?month\s+commitment|annual\s+commitment/i);
      if (qCommit) nodes.push({ id: "n4", label: "Commitment Lock-In", kind: "gate", quote: qCommit });
      const qCancel = findQ(/cancellation\s+fee|early\s+termination|non[- ]?refundable/i);
      if (qCancel) nodes.push({ id: "n5", label: "Cancellation Fee", kind: "danger", quote: qCancel });
      if (nodes.length === 1) nodes.push({ id: "n2", label: "Check Renewal Terms", kind: "gate", quote: title });

      const edges = [];
      const narration = [];
      for (let i = 0; i < nodes.length; i += 1) {
        if (i > 0) {
          const isDanger = nodes[i].kind === "danger";
          edges.push({ from: nodes[i - 1].id, to: nodes[i].id, label: isDanger ? "auto-renews" : "next", style: isDanger ? "blocked" : "normal" });
        }
        const voice = i % 2 === 0 ? "juno" : "mira";
        const spoken = nodes[i].kind === "danger" && p1 && p2 && nodes[i].label.includes("Jumps")
          ? `Watch out: here is where the price jumps from ${p1} to ${p2}.`
          : `Step ${i + 1}: ${nodes[i].label}.`;
        narration.push({ voice, text: spoken, focus_nodes: [nodes[i].id], focus_edges: [] });
      }
      return { type: "lifecycle", title: `Terms Timeline: ${title}`.slice(0, 80), lang: langClean, nodes, edges, narration };
    }

    const lines = text.split(/\n+/).map((s) => s.trim()).filter((s) => s.length >= 10 && s.length <= 160).slice(0, 6);
    const chunks = lines.length >= 2 ? lines : [title, "Review Key Details"];
    const nodes = chunks.map((ch, idx) => ({
      id: `n${idx + 1}`,
      label: ch.slice(0, 26),
      kind: idx === 0 ? "start" : (idx === chunks.length - 1 ? "end" : "step"),
      quote: ch.slice(0, 180),
    }));
    const edges = nodes.slice(1).map((n, idx) => ({ from: nodes[idx].id, to: n.id, style: "normal" }));
    const narration = nodes.map((n, idx) => ({
      voice: idx % 2 === 0 ? "juno" : "mira",
      text: `${chunks[idx].slice(0, 140)}.`,
      focus_nodes: [n.id],
      focus_edges: [],
    }));
    return { type: "workflow", title: title || "Process Overview", lang: langClean, nodes, edges, narration };
  }

  async function openFromPage(intent = "explain", opts = {}) {
    const lang = opts.lang || (root.__webxI18n && root.__webxI18n.getLang ? root.__webxI18n.getLang() : "en");
    const pageContext = opts.pageContext || {
      title: document.title || "",
      url: root.location.href,
      visible_text_excerpt: (document.body && document.body.innerText || "").slice(0, 3500),
      extracted_facts: opts.extracted_facts || [],
    };
    let diagram = null;
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const res = await chrome.runtime.sendMessage({
          __webx: true,
          type: "diagram:generate",
          payload: { intent, page_context: pageContext, lang },
        });
        if (res && res.ok && res.diagram) diagram = res.diagram;
      } catch (_e) {}
    }
    if (!diagram) {
      diagram = buildOfflineFallbackDiagram(intent, pageContext, lang);
    }
    return renderDiagram(diagram);
  }

  function hasProcessStructure() {
    const text = (document.body && document.body.innerText || "").slice(0, 6000);
    if (/\b(?:how\s+it\s+works|step\s+1|auto[- ]?renew|cancellation\s+fee|pricing)\b/i.test(text)) return true;
    const headings = document.querySelectorAll("h1, h2, h3").length;
    return headings >= 3;
  }

  root.__webxNarratedDiagram = {
    _initialized: true,
    renderDiagram,
    stopDiagram,
    playBeat,
    openFromPage,
    buildOfflineFallbackDiagram,
    hasProcessStructure,
    nextBeat: () => currentDiagram && playBeat(Math.min((currentDiagram.narration.length || 1) - 1, currentBeatIdx + 1)),
    prevBeat: () => currentDiagram && playBeat(Math.max(0, currentBeatIdx - 1)),
    findAndLocateQuote,
    getState: () => ({
      active: Boolean(currentDiagram),
      beatIndex: currentBeatIdx,
      totalBeats: currentDiagram ? currentDiagram.narration.length : 0,
      nodeCount: nodeEls.size,
      speechGenerationId,
    }),
  };
})(typeof window !== "undefined" ? window : globalThis);

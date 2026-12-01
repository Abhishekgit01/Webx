/* Webx Live Visual Explainer Stage ("Show & Tell" with Juno & Mira).
 * Declarative pure-DOM / pure-SVG (createElement / createElementNS + textContent only).
 * 100% MV3 CSP compliant. Zero host DOM mutation.
 */
(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function buildDiagramSvg(preset, sliderVal, sliderMeta) {
    const svg = svgEl("svg", {
      viewBox: "0 0 400 240",
      class: "wx-explainer-svg",
      role: "img",
      "aria-label": `${preset || "diagram"} interactive diagram`,
    });

    const minV = sliderMeta ? Number(sliderMeta.min || 1) : 1;
    const maxV = sliderMeta ? Number(sliderMeta.max || 50) : 50;
    const norm = maxV > minV ? Math.max(0, Math.min(1, (Number(sliderVal || minV) - minV) / (maxV - minV))) : 0.3;

    const defs = svgEl("defs");
    const glow = svgEl("radialGradient", { id: "wx-bh-glow", cx: "50%", cy: "50%", r: "50%" });
    glow.appendChild(svgEl("stop", { offset: "0%", "stop-color": "#059669", "stop-opacity": "0.9" }));
    glow.appendChild(svgEl("stop", { offset: "55%", "stop-color": "#34d399", "stop-opacity": "0.35" }));
    glow.appendChild(svgEl("stop", { offset: "100%", "stop-color": "#0f172a", "stop-opacity": "0" }));
    defs.appendChild(glow);
    svg.appendChild(defs);

    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: 400, height: 240, rx: 14, fill: "#0f172a" }));

    if (preset === "black_hole") {
      const ehR = Math.round(18 + norm * 32);
      const diskRx = Math.round(78 + norm * 36);
      const diskRy = Math.round(22 + norm * 10);

      svg.appendChild(svgEl("circle", { cx: 200, cy: 120, r: diskRx + 14, fill: "url(#wx-bh-glow)" }));

      // Relativistic jets
      svg.appendChild(svgEl("line", {
        x1: 200, y1: 120 - ehR, x2: 200, y2: 18,
        stroke: "#34d399", "stroke-width": 4, "stroke-linecap": "round", "stroke-dasharray": "6 5",
        class: "wx-svg-pulse-line",
      }));
      svg.appendChild(svgEl("line", {
        x1: 200, y1: 120 + ehR, x2: 200, y2: 222,
        stroke: "#34d399", "stroke-width": 4, "stroke-linecap": "round", "stroke-dasharray": "6 5",
        class: "wx-svg-pulse-line",
      }));

      // Accretion disk rings
      svg.appendChild(svgEl("ellipse", {
        cx: 200, cy: 120, rx: diskRx, ry: diskRy,
        fill: "none", stroke: "#34d399", "stroke-width": 5, "stroke-opacity": "0.7",
        class: "wx-svg-spin-slow",
      }));
      svg.appendChild(svgEl("ellipse", {
        cx: 200, cy: 120, rx: Math.round(diskRx * 0.76), ry: Math.round(diskRy * 0.76),
        fill: "none", stroke: "#a7f3d0", "stroke-width": 2.5, "stroke-dasharray": "10 6",
        class: "wx-svg-spin-rev",
      }));

      // Event horizon sphere
      const ehCircle = svgEl("circle", {
        cx: 200, cy: 120, r: ehR,
        fill: "#020617", stroke: "#10b981", "stroke-width": 3,
        "data-eh-radius": String(ehR),
      });
      svg.appendChild(ehCircle);
      return svg;
    }

    if (preset === "tree_graph") {
      const depth = Math.max(2, Math.min(4, Math.round(Number(sliderVal || 3))));
      const nodes = [{ x: 200, y: 42, label: "Root" }];
      if (depth >= 2) {
        nodes.push({ x: 115, y: 110, label: "L", px: 200, py: 42 });
        nodes.push({ x: 285, y: 110, label: "R", px: 200, py: 42 });
      }
      if (depth >= 3) {
        nodes.push({ x: 70, y: 185, label: "LL", px: 115, py: 110 });
        nodes.push({ x: 158, y: 185, label: "LR", px: 115, py: 110 });
        nodes.push({ x: 242, y: 185, label: "RL", px: 285, py: 110 });
        nodes.push({ x: 330, y: 185, label: "RR", px: 285, py: 110 });
      }
      if (depth >= 4) {
        for (const bx of [70, 158, 242, 330]) {
          nodes.push({ x: bx - 18, y: 222, label: "", px: bx, py: 185, small: true });
          nodes.push({ x: bx + 18, y: 222, label: "", px: bx, py: 185, small: true });
        }
      }
      for (const n of nodes) {
        if (n.px !== undefined) {
          svg.appendChild(svgEl("line", {
            x1: n.px, y1: n.py, x2: n.x, y2: n.y,
            stroke: "#34d399", "stroke-width": 2.2, "stroke-opacity": "0.65",
          }));
        }
      }
      for (const n of nodes) {
        svg.appendChild(svgEl("circle", {
          cx: n.x, cy: n.y, r: n.small ? 8 : 16,
          fill: "#064e3b", stroke: "#34d399", "stroke-width": 2.2,
        }));
        if (n.label) {
          const t = svgEl("text", {
            x: n.x, y: n.y + 4, "text-anchor": "middle",
            fill: "#ecfdf5", "font-size": "10", "font-weight": "700",
          });
          t.textContent = n.label;
          svg.appendChild(t);
        }
      }
      return svg;
    }

    if (preset === "cycle_flow") {
      const r = 68;
      svg.appendChild(svgEl("circle", {
        cx: 200, cy: 120, r, fill: "none", stroke: "#10b981",
        "stroke-width": 4, "stroke-dasharray": "12 8", class: "wx-svg-spin-slow",
      }));
      const pts = [
        { x: 200, y: 44, label: "1" },
        { x: 274, y: 152, label: "2" },
        { x: 126, y: 152, label: "3" },
      ];
      for (const p of pts) {
        svg.appendChild(svgEl("circle", {
          cx: p.x, cy: p.y, r: 20, fill: "#065f46", stroke: "#34d399", "stroke-width": 2.5,
        }));
        const txt = svgEl("text", {
          x: p.x, y: p.y + 4, "text-anchor": "middle",
          fill: "#ffffff", "font-size": "12", "font-weight": "700",
        });
        txt.textContent = p.label;
        svg.appendChild(txt);
      }
      return svg;
    }

    if (preset === "flowchart") {
      const steps = ["Input", "Process", "Verify", "Output"];
      steps.forEach((lbl, idx) => {
        const x = 22 + idx * 94;
        svg.appendChild(svgEl("rect", { x, y: 96, width: 74, height: 44, rx: 10, fill: "#064e3b", stroke: "#34d399", "stroke-width": 2 }));
        const t = svgEl("text", { x: x + 37, y: 122, "text-anchor": "middle", fill: "#ecfdf5", "font-size": "11", "font-weight": "700" });
        t.textContent = lbl;
        svg.appendChild(t);
        if (idx < steps.length - 1) {
          svg.appendChild(svgEl("line", { x1: x + 74, y1: 118, x2: x + 94, y2: 118, stroke: "#34d399", "stroke-width": 2.2 }));
        }
      });
      return svg;
    }

    if (preset === "sequence") {
      [75, 200, 325].forEach((x, idx) => {
        svg.appendChild(svgEl("rect", { x: x - 34, y: 20, width: 68, height: 26, rx: 8, fill: "#1e293b", stroke: "#34d399", "stroke-width": 1.6 }));
        const t = svgEl("text", { x, y: 37, "text-anchor": "middle", fill: "#f8fafc", "font-size": "10", "font-weight": "700" });
        t.textContent = ["User", "Bridge", "Local AI"][idx];
        svg.appendChild(t);
        svg.appendChild(svgEl("line", { x1: x, y1: 46, x2: x, y2: 215, stroke: "#475569", "stroke-dasharray": "5 4", "stroke-width": 1.6 }));
      });
      svg.appendChild(svgEl("line", { x1: 75, y1: 88, x2: 200, y2: 88, stroke: "#34d399", "stroke-width": 2.4 }));
      svg.appendChild(svgEl("line", { x1: 200, y1: 132, x2: 325, y2: 132, stroke: "#34d399", "stroke-width": 2.4 }));
      svg.appendChild(svgEl("line", { x1: 325, y1: 176, x2: 75, y2: 176, stroke: "#38bdf8", "stroke-dasharray": "6 4", "stroke-width": 2 }));
      return svg;
    }

    if (preset === "timeline_gantt") {
      [0, 1, 2].forEach((i) => {
        const y = 52 + i * 54;
        const w = 120 + i * 40;
        const x = 40 + i * 70;
        svg.appendChild(svgEl("rect", { x, y, width: w, height: 28, rx: 8, fill: "#059669", stroke: "#a7f3d0", "stroke-width": 1.5 }));
        const t = svgEl("text", { x: x + 12, y: y + 18, fill: "#ffffff", "font-size": "11", "font-weight": "700" });
        t.textContent = `Phase ${i + 1}`;
        svg.appendChild(t);
      });
      return svg;
    }

    if (preset === "state_machine") {
      const states = [{ x: 85, y: 120, l: "Idle" }, { x: 200, y: 65, l: "Active" }, { x: 315, y: 120, l: "Verified" }];
      svg.appendChild(svgEl("line", { x1: 85, y1: 120, x2: 200, y2: 65, stroke: "#34d399", "stroke-width": 2 }));
      svg.appendChild(svgEl("line", { x1: 200, y1: 65, x2: 315, y2: 120, stroke: "#34d399", "stroke-width": 2 }));
      states.forEach((st) => {
        svg.appendChild(svgEl("circle", { cx: st.x, cy: st.y, r: 28, fill: "#064e3b", stroke: "#34d399", "stroke-width": 2.2 }));
        const t = svgEl("text", { x: st.x, y: st.y + 4, "text-anchor": "middle", fill: "#ecfdf5", "font-size": "11", "font-weight": "700" });
        t.textContent = st.l;
        svg.appendChild(t);
      });
      return svg;
    }

    // Default layers / annotated_photo diagram
    const scale = 0.85 + norm * 0.25;
    const widths = [250, 210, 170];
    widths.forEach((w, idx) => {
      const rw = Math.round(w * scale);
      const rx = Math.round(200 - rw / 2);
      const ry = 42 + idx * 54;
      svg.appendChild(svgEl("rect", {
        x: rx, y: ry, width: rw, height: 36, rx: 10,
        fill: idx === 0 ? "#065f46" : idx === 1 ? "#0f766e" : "#1e293b",
        stroke: "#34d399", "stroke-width": 2,
      }));
    });
    return svg;
  }

  function speakBrowserFallback(turn, onEnd) {
    if (typeof speechSynthesis === "undefined") {
      setTimeout(onEnd, 1800);
      return;
    }
    const startedAt = Date.now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const elapsed = Date.now() - startedAt;
      if (elapsed < 250) {
        setTimeout(onEnd, 1800);
      } else {
        onEnd();
      }
    };
    try {
      speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(turn.text || "");
      utt.rate = 1.02;
      utt.pitch = turn.speaker === "Mira" ? 1.12 : 0.96;
      utt.onend = finish;
      utt.onerror = finish;
      speechSynthesis.speak(utt);
    } catch (_e) {
      setTimeout(onEnd, 1800);
    }
  }

  function render(container, data, handlers = {}) {
    if (!container) return null;
    container.textContent = "";

    const spec = data && typeof data === "object" ? data : {};
    const hotspots = Array.isArray(spec.hotspots) ? spec.hotspots : [];
    const turns = Array.isArray(spec.turns) ? spec.turns : [];

    const root = el("section", "wx-explainer-stage");
    root.setAttribute("aria-label", spec.title || "Visual Explainer");

    // Header
    const header = el("div", "wx-explainer-header");
    const titleBox = el("div", "wx-explainer-title-box");
    const badge = el("span", "wx-explainer-badge", "Show & Tell · Juno & Mira");
    const titleEl = el("h3", "wx-explainer-title", spec.title || "Visual Explainer");
    const subEl = el("p", "wx-explainer-subtitle", spec.subtitle || "");
    titleBox.appendChild(badge);
    titleBox.appendChild(titleEl);
    if (spec.subtitle) titleBox.appendChild(subEl);
    header.appendChild(titleBox);

    const headerActions = el("div", "wx-explainer-header-actions");
    const hasPhoto = Boolean(spec.image_data_url);
    let viewMode = hasPhoto ? "photo" : "diagram";
    let modeToggleBtn = null;
    if (hasPhoto) {
      modeToggleBtn = el("button", "wx-explainer-pill-btn", "Interactive Diagram");
      modeToggleBtn.type = "button";
      modeToggleBtn.setAttribute("data-testid", "explainer-mode-toggle");
      headerActions.appendChild(modeToggleBtn);
    }
    if (handlers.onPopOut) {
      const popBtn = el("button", "wx-explainer-pill-btn", "Pop out");
      popBtn.type = "button";
      popBtn.setAttribute("data-testid", "explainer-popout-btn");
      popBtn.addEventListener("click", () => handlers.onPopOut(root, spec));
      headerActions.appendChild(popBtn);
    }
    if (handlers.onExpand) {
      const expandBtn = el("button", "wx-explainer-pill-btn", "Expand");
      expandBtn.type = "button";
      expandBtn.addEventListener("click", () => handlers.onExpand(spec));
      headerActions.appendChild(expandBtn);
    }
    if (handlers.onClose) {
      const closeBtn = el("button", "wx-explainer-pill-btn", "Close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", () => {
        stopPlayback();
        handlers.onClose();
      });
      headerActions.appendChild(closeBtn);
    }
    header.appendChild(headerActions);
    root.appendChild(header);

    // Viewport (Photo / Interactive SVG + Synced Hotspot Pins)
    const viewport = el("div", "wx-explainer-viewport");
    const mediaLayer = el("div", "wx-explainer-media-layer");
    const callout = el("div", "wx-explainer-callout");
    callout.hidden = true;
    const calloutTitle = el("strong", "wx-explainer-callout-title", "");
    const calloutFact = el("p", "wx-explainer-callout-fact", "");
    callout.appendChild(calloutTitle);
    callout.appendChild(calloutFact);

    let sliderVal = spec.slider ? Number(spec.slider.value || spec.slider.min || 1) : 10;

    function renderMediaLayer() {
      mediaLayer.textContent = "";
      if (viewMode === "photo" && spec.image_data_url) {
        const img = el("img", "wx-explainer-photo");
        img.src = spec.image_data_url;
        img.alt = spec.title || "Topic visual";
        mediaLayer.appendChild(img);
      } else {
        mediaLayer.appendChild(buildDiagramSvg(spec.diagram_preset || "layers", sliderVal, spec.slider));
      }
      if (modeToggleBtn) {
        modeToggleBtn.textContent = viewMode === "photo" ? "Interactive Diagram" : "Real Photo";
      }
    }

    renderMediaLayer();
    viewport.appendChild(mediaLayer);

    const pinMap = new Map();
    hotspots.forEach((h) => {
      const pin = el("button", "wx-explainer-pin", String(h.id));
      pin.type = "button";
      pin.style.left = `${h.x}%`;
      pin.style.top = `${h.y}%`;
      pin.setAttribute("aria-label", `${h.id}: ${h.label}`);
      pin.setAttribute("data-hotspot-id", String(h.id));
      pin.addEventListener("click", () => {
        const matchIdx = turns.findIndex((t) => Number(t.hotspot_id) === Number(h.id));
        highlightHotspot(h.id);
        if (matchIdx >= 0) {
          jumpToTurn(matchIdx, true);
        }
      });
      viewport.appendChild(pin);
      pinMap.set(Number(h.id), { pin, hotspot: h });
    });

    viewport.appendChild(callout);
    root.appendChild(viewport);

    // Interactive slider (if provided)
    if (spec.slider) {
      const sliderRow = el("div", "wx-explainer-slider-row");
      const sliderLabel = el("label", "wx-explainer-slider-label", spec.slider.label);
      const readout = el(
        "span",
        "wx-explainer-slider-readout",
        `${sliderVal}${spec.slider.unit ? " " + spec.slider.unit : ""}`
      );
      readout.setAttribute("data-testid", "explainer-slider-readout");
      const range = document.createElement("input");
      range.type = "range";
      range.className = "wx-explainer-slider";
      range.min = String(spec.slider.min);
      range.max = String(spec.slider.max);
      range.value = String(sliderVal);
      range.setAttribute("aria-label", spec.slider.label);
      range.addEventListener("input", () => {
        sliderVal = Number(range.value);
        readout.textContent = `${sliderVal}${spec.slider.unit ? " " + spec.slider.unit : ""}`;
        viewMode = "diagram";
        renderMediaLayer();
      });
      const topRow = el("div", "wx-explainer-slider-top");
      topRow.appendChild(sliderLabel);
      topRow.appendChild(readout);
      sliderRow.appendChild(topRow);
      sliderRow.appendChild(range);
      root.appendChild(sliderRow);
    }

    if (modeToggleBtn) {
      modeToggleBtn.addEventListener("click", () => {
        viewMode = viewMode === "photo" ? "diagram" : "photo";
        renderMediaLayer();
      });
    }

    // Live Two-Host Audio Bar
    const audioBar = el("div", "wx-explainer-audio-bar");
    const controlsRow = el("div", "wx-explainer-controls");

    const playBtn = el("button", "wx-explainer-play-btn", "▶");
    playBtn.type = "button";
    playBtn.setAttribute("aria-label", "Play or pause Juno and Mira");

    const prevBtn = el("button", "wx-explainer-nav-btn", "Prev");
    prevBtn.type = "button";
    const nextBtn = el("button", "wx-explainer-nav-btn", "Next");
    nextBtn.type = "button";

    const speakerBadge = el("span", "wx-explainer-speaker", "Juno");
    const speakerDot = el("span", "wx-explainer-speaker-dot is-juno");
    speakerBadge.prepend(speakerDot);

    const eq = el("div", "wx-explainer-eq");
    eq.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 5; i += 1) {
      eq.appendChild(el("span", "wx-explainer-eq-bar"));
    }

    const turnCounter = el("span", "wx-explainer-counter", turns.length ? `1 / ${turns.length}` : "0 / 0");

    controlsRow.appendChild(playBtn);
    controlsRow.appendChild(prevBtn);
    controlsRow.appendChild(nextBtn);
    controlsRow.appendChild(speakerBadge);
    controlsRow.appendChild(eq);
    controlsRow.appendChild(turnCounter);
    if (global.WebxVoiceBargeIn && handlers.onFollowUp) {
      const bargeBtn = el("button", "wx-explainer-nav-btn", "Hands-free barge-in");
      bargeBtn.type = "button";
      bargeBtn.setAttribute("aria-pressed", "false");
      let bargeCtrl = null;
      bargeBtn.addEventListener("click", async () => {
        if (bargeCtrl && bargeCtrl.isActive()) {
          bargeCtrl.stop();
          bargeBtn.setAttribute("aria-pressed", "false");
          bargeBtn.textContent = "Hands-free barge-in";
          return;
        }
        bargeCtrl = global.WebxVoiceBargeIn.createController({
          onBargeInStart: () => stopPlayback(),
          onStatus: (st) => {
            if (st) bargeBtn.textContent = st;
          },
          onTranscript: (txt) => {
            if (handlers.onFollowUp) handlers.onFollowUp(txt, spec);
          },
        });
        const ok = await bargeCtrl.start();
        bargeBtn.setAttribute("aria-pressed", String(Boolean(ok)));
      });
      controlsRow.appendChild(bargeBtn);
    }
    if (handlers.onExportPocket) {
      const pocketBtn = el("button", "wx-explainer-nav-btn", "Export to Phone / Offline WAV");
      pocketBtn.type = "button";
      pocketBtn.addEventListener("click", () => handlers.onExportPocket(spec, audioBar));
      controlsRow.appendChild(pocketBtn);
    }
    audioBar.appendChild(controlsRow);

    const subtitleLine = el("p", "wx-explainer-live-line", turns[0] ? turns[0].text : "");
    if (spec.follow_up) {
      const askedBadge = el("p", "wx-explainer-asked-pill", `You asked: “${spec.follow_up}”`);
      askedBadge.setAttribute("data-testid", "explainer-asked-pill");
      audioBar.appendChild(askedBadge);
    }
    audioBar.appendChild(subtitleLine);

    const attr = el("div", "wx-explainer-attr", "Voice by Underdog Woof");
    if (spec.image_attribution_url) {
      const link = el("a", "wx-explainer-source-link", "Image source");
      link.href = spec.image_attribution_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      attr.appendChild(document.createTextNode(" · "));
      attr.appendChild(link);
    }
    audioBar.appendChild(attr);
    root.appendChild(audioBar);

    // Follow-up input
    if (handlers.onFollowUp) {
      const followForm = el("form", "wx-explainer-followup");
      const followInput = document.createElement("input");
      followInput.type = "text";
      followInput.className = "wx-explainer-followup-input";
      followInput.placeholder = "Ask Juno & Mira a follow-up…";
      followInput.setAttribute("aria-label", "Ask Juno and Mira a follow-up");
      const followBtn = el("button", "wx-explainer-followup-btn", "Ask");
      followBtn.type = "submit";
      followForm.appendChild(followInput);
      followForm.appendChild(followBtn);
      const followStatus = el("p", "wx-explainer-followup-status", "");
      followStatus.hidden = true;
      followForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const q = String(followInput.value || "").trim();
        if (!q) return;
        followBtn.disabled = true;
        followBtn.textContent = "Thinking…";
        followStatus.hidden = false;
        followStatus.textContent = `Asking Juno & Mira: “${q}”…`;
        stopPlayback();
        try {
          const ok = await handlers.onFollowUp(q, spec);
          if (ok === false) {
            followStatus.textContent = "Could not answer follow-up — try again.";
          } else {
            followInput.value = "";
            followStatus.hidden = true;
          }
        } catch (err) {
          followStatus.textContent = (err && err.message) || "Follow-up failed — try again.";
        } finally {
          followBtn.disabled = false;
          followBtn.textContent = "Ask";
        }
      });
      root.appendChild(followForm);
      root.appendChild(followStatus);
    }

    let currentIdx = 0;
    let isPlaying = false;
    let currentAudio = null;

    function highlightHotspot(hid) {
      for (const [id, entry] of pinMap.entries()) {
        const active = Number(id) === Number(hid);
        entry.pin.classList.toggle("is-active", active);
        if (active) {
          calloutTitle.textContent = `${entry.hotspot.id}. ${entry.hotspot.label}`;
          calloutFact.textContent = entry.hotspot.fact;
          callout.hidden = false;
        }
      }
    }

    function updateTurnUi(idx) {
      const turn = turns[idx];
      if (!turn) return;
      currentIdx = idx;
      turnCounter.textContent = `${idx + 1} / ${turns.length}`;
      subtitleLine.textContent = turn.text;
      const isMira = String(turn.speaker || "").toLowerCase() === "mira";
      speakerBadge.textContent = isMira ? "Mira" : "Juno";
      speakerDot.className = `wx-explainer-speaker-dot ${isMira ? "is-mira" : "is-juno"}`;
      speakerBadge.prepend(speakerDot);
      if (turn.hotspot_id !== undefined && turn.hotspot_id !== null) {
        highlightHotspot(turn.hotspot_id);
      }
    }

    let playSeq = 0;
    const inflightControllers = new Set();
    const ttsPromises = new WeakMap();

    function arrayBufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }

    function fetchTurnTts(turn) {
      if (!turn || !turn.text) return Promise.resolve(null);
      if (turn.audio_b64) return Promise.resolve(turn.audio_b64);
      if (ttsPromises.has(turn)) return ttsPromises.get(turn);

      const ctrl = new AbortController();
      inflightControllers.add(ctrl);
      const timer = setTimeout(() => ctrl.abort(), 35000);
      const ttsMode = typeof handlers.getTtsMode === "function" ? handlers.getTtsMode() : "auto";
      const ttsLang = typeof handlers.getTtsLang === "function" ? handlers.getTtsLang() : "en";
      const p = fetch("http://127.0.0.1:8766/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: turn.text, voice: turn.speaker || "Juno", tts_mode: ttsMode, language: ttsLang }),
        signal: ctrl.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null;
          const ct = String(res.headers.get("Content-Type") || "audio/wav").toLowerCase();
          const provHdr = String(res.headers.get("X-Webx-TTS-Provider") || "");
          const buf = await res.arrayBuffer();
          if (!buf || !buf.byteLength) return null;
          const b64 = arrayBufferToBase64(buf);
          turn.audio_b64 = b64;
          turn.mime_type = ct.includes("mpeg") ? "audio/mpeg" : "audio/wav";
          if (provHdr === "elevenlabs") {
            attr.textContent = "Voice by ElevenLabs (eleven_flash_v2_5)";
          } else {
            attr.textContent = "Voice by Underdog Woof";
          }
          return b64;
        })
        .catch(() => null)
        .finally(() => {
          clearTimeout(timer);
          inflightControllers.delete(ctrl);
          ttsPromises.delete(turn);
        });
      ttsPromises.set(turn, p);
      return p;
    }

    function stopPlayback() {
      playSeq += 1;
      isPlaying = false;
      playBtn.textContent = "▶";
      eq.classList.remove("is-active");
      speakerBadge.classList.remove("is-synthesizing");
      for (const ctrl of inflightControllers) {
        try { ctrl.abort(); } catch (_e) { }
      }
      inflightControllers.clear();
      if (currentAudio) {
        try { currentAudio.pause(); } catch (_e) { }
        currentAudio = null;
      }
      if (typeof speechSynthesis !== "undefined") {
        try { speechSynthesis.cancel(); } catch (_e) { }
      }
    }

    async function playTurnAt(idx) {
      if (!turns.length || idx >= turns.length) {
        stopPlayback();
        return;
      }
      const seq = ++playSeq;
      updateTurnUi(idx);
      const turn = turns[idx];
      isPlaying = true;
      playBtn.textContent = "❚❚";
      eq.classList.add("is-active");

      const advance = () => {
        if (!isPlaying || seq !== playSeq) return;
        if (idx + 1 < turns.length) {
          playTurnAt(idx + 1);
        } else {
          stopPlayback();
        }
      };

      if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
        const ttsLang = typeof handlers.getTtsLang === "function"
          ? handlers.getTtsLang()
          : (typeof window !== "undefined" && window.__webxI18n ? window.__webxI18n.getLang() : "en");
        const offRes = await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage(
              { __webx: true, type: "voice:speak", payload: { text: turn.text, voice: turn.speaker || "Juno", lang: ttsLang } },
              (r) => resolve(r || null)
            );
          } catch (_e) {
            resolve(null);
          }
        });
        if (!isPlaying || seq !== playSeq) return;
        if (offRes && offRes.playedOffscreen) {
          attr.textContent = ttsLang && ttsLang !== "en" ? "Voice by ElevenLabs (v4_turbo)" : "Voice by ElevenLabs / Woof";
          const estMs = Math.max(2500, String(turn.text || "").length * 65);
          let done = false;
          const finishTurn = () => {
            if (done) return;
            done = true;
            try { chrome.runtime.onMessage.removeListener(onMsg); } catch (_e) { }
            advance();
          };
          const onMsg = (msg) => {
            if (msg && msg.__webx && msg.type === "webx:offscreen_ended") {
              finishTurn();
            }
          };
          try { chrome.runtime.onMessage.addListener(onMsg); } catch (_e) { }
          setTimeout(finishTurn, estMs + 2000);
          return;
        }
      }

      if (!turn.audio_b64) {
        const spk = String(turn.speaker || "Juno");
        turnCounter.textContent = `Synthesizing ${spk}…`;
        speakerBadge.classList.add("is-synthesizing");
        await fetchTurnTts(turn);
        speakerBadge.classList.remove("is-synthesizing");
        if (!isPlaying || seq !== playSeq) return;
        turnCounter.textContent = `${idx + 1} / ${turns.length}`;
      }

      if (idx + 1 < turns.length && !turns[idx + 1].audio_b64) {
        fetchTurnTts(turns[idx + 1]).catch(() => { });
      }

      if (turn.audio_b64 && typeof Audio !== "undefined") {
        const mime = turn.mime_type || "audio/wav";
        const audio = new Audio(`data:${mime};base64,${turn.audio_b64}`);
        currentAudio = audio;
        audio.addEventListener("ended", advance);
        audio.addEventListener("error", () => speakBrowserFallback(turn, advance));
        audio.play().catch(() => speakBrowserFallback(turn, advance));
      } else {
        speakBrowserFallback(turn, advance);
      }
    }

    function jumpToTurn(idx, autoplay) {
      const clamped = Math.max(0, Math.min(turns.length - 1, idx));
      if (autoplay) {
        if (currentAudio) {
          try { currentAudio.pause(); } catch (_e) { }
          currentAudio = null;
        }
        playTurnAt(clamped);
      } else {
        stopPlayback();
        updateTurnUi(clamped);
      }
    }

    playBtn.addEventListener("click", () => {
      if (isPlaying) {
        stopPlayback();
      } else {
        playTurnAt(currentIdx);
      }
    });

    prevBtn.addEventListener("click", () => {
      jumpToTurn(currentIdx - 1, isPlaying);
    });

    nextBtn.addEventListener("click", () => {
      jumpToTurn(currentIdx + 1, isPlaying);
    });

    if (turns.length) {
      updateTurnUi(0);
    }

    container.appendChild(root);
    return {
      stop: stopPlayback,
      play: () => playTurnAt(currentIdx),
      jumpToTurn,
    };
  }

  global.WebxExplainerStage = { render, buildDiagramSvg };
})(typeof window !== "undefined" ? window : globalThis);

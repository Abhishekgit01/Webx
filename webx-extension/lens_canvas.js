/* Webx Shared Closed Shadow DOM Lens Canvas (dom_untouched: true, zero innerHTML/outerHTML/eval). */
(function (root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const COLOR_MAP = {
    green: { stroke: "#10b981", glow: "rgba(16, 185, 129, 0.35)", bg: "rgba(16, 185, 129, 0.12)", text: "#ecfdf5", badgeBg: "#059669" },
    emerald: { stroke: "#10b981", glow: "rgba(16, 185, 129, 0.35)", bg: "rgba(16, 185, 129, 0.12)", text: "#ecfdf5", badgeBg: "#059669" },
    yellow: { stroke: "#f59e0b", glow: "rgba(245, 158, 11, 0.38)", bg: "rgba(245, 158, 11, 0.12)", text: "#fffbeb", badgeBg: "#d97706" },
    amber: { stroke: "#f59e0b", glow: "rgba(245, 158, 11, 0.38)", bg: "rgba(245, 158, 11, 0.12)", text: "#fffbeb", badgeBg: "#d97706" },
    red: { stroke: "#ef4444", glow: "rgba(239, 68, 68, 0.45)", bg: "rgba(239, 68, 68, 0.14)", text: "#fef2f2", badgeBg: "#dc2626" },
    purple: { stroke: "#a855f7", glow: "rgba(168, 85, 247, 0.4)", bg: "rgba(168, 85, 247, 0.14)", text: "#faf5ff", badgeBg: "#9333ea" },
    blue: { stroke: "#3b82f6", glow: "rgba(59, 130, 246, 0.35)", bg: "rgba(59, 130, 246, 0.12)", text: "#eff6ff", badgeBg: "#2563eb" }
  };

  let host = null;
  let shadow = null;
  let svgEl = null;
  let halosLayer = null;
  let cardsLayer = null;
  let haloCount = 0;
  let connectorCount = 0;
  let pinCount = 0;
  let listenersBound = false;
  let placedPins = [];
  let spotlightEl = null;
  let spotlightTimer = 0;
  const mountedCards = new Map();

  function buildStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483645;
        pointer-events: none;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .lens-root {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }
      .lens-svg {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        pointer-events: none;
        overflow: visible;
      }
      .lens-halos {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }
      .lens-halo {
        position: fixed;
        border-radius: 10px;
        border: 2.5px solid #10b981;
        box-sizing: border-box;
        pointer-events: none;
        transition: opacity 0.16s ease, transform 0.16s ease;
      }
      .lens-halo-badge {
        position: absolute;
        top: -12px;
        left: -10px;
        min-width: 22px;
        height: 22px;
        padding: 0 6px;
        border-radius: 999px;
        color: #ffffff;
        font-size: 11px;
        font-weight: 800;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.35);
        letter-spacing: 0.02em;
      }
      .lens-halo-tag {
        position: absolute;
        top: -12px;
        right: -6px;
        padding: 2px 7px;
        border-radius: 999px;
        color: #ffffff;
        font-size: 10px;
        font-weight: 700;
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.35);
        white-space: nowrap;
      }
      .lens-cards {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }
      .lens-cards > * {
        pointer-events: auto;
      }
      @keyframes webx-spotlight-pulse {
        0%, 100% { transform: scale(1); opacity: 1; }
        50% { transform: scale(1.015); opacity: 0.88; }
      }
      .lens-spotlight {
        position: fixed;
        border-radius: 12px;
        border: 3px solid #f59e0b;
        box-sizing: border-box;
        pointer-events: none;
        animation: webx-spotlight-pulse 1.35s ease-in-out infinite;
        z-index: 2147483646;
      }
      .lens-spotlight-label {
        position: absolute;
        top: -24px;
        left: 0;
        padding: 3px 9px;
        border-radius: 999px;
        color: #ffffff;
        font-size: 11px;
        font-weight: 800;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
      }
      .lens-pin {
        position: fixed;
        pointer-events: auto;
        max-width: 260px;
        padding: 6px 10px;
        border-radius: 10px;
        background: rgba(15, 23, 42, 0.94);
        border: 1.5px solid #ef4444;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
        color: #f8fafc;
        font-size: 12px;
        line-height: 1.35;
        cursor: pointer;
      }
      .lens-pin-head {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 700;
        font-size: 11px;
      }
      .lens-pin-badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 800;
        color: #ffffff;
        flex-shrink: 0;
      }
      .lens-pin-detail {
        margin-top: 3px;
        font-size: 11px;
        color: #cbd5e1;
        word-break: break-word;
      }
      .lens-summary-banner {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        max-width: calc(100vw - 32px);
        padding: 8px 14px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.94);
        border: 1.5px solid #10b981;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
        color: #f8fafc;
        font-size: 12px;
        font-weight: 600;
      }
      .lens-summary-btn {
        border: 1px solid rgba(148, 163, 184, 0.35);
        background: rgba(30, 41, 59, 0.9);
        color: #f8fafc;
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .lens-summary-btn.primary {
        background: #059669;
        border-color: #10b981;
        color: #ffffff;
      }
      .lens-panel {
        position: fixed;
        top: 16px;
        right: 16px;
        pointer-events: auto;
        width: min(360px, calc(100vw - 32px));
        max-height: calc(100vh - 32px);
        overflow-y: auto;
        border-radius: 14px;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(52, 211, 153, 0.35);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
        padding: 12px 14px;
        color: #f8fafc;
        font-size: 13px;
      }
      .lens-spotlight {
        position: fixed;
        pointer-events: none;
        border-radius: 12px;
        border: 2.5px solid #34d399;
        box-shadow: 0 0 0 9999px rgba(2, 6, 23, 0.36), 0 0 26px rgba(16, 185, 129, 0.52);
        transition: left 180ms ease, top 180ms ease, width 180ms ease, height 180ms ease;
        box-sizing: border-box;
      }
      .lens-spotlight-pill {
        position: absolute;
        top: -26px;
        left: 0;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 999px;
        background: linear-gradient(135deg, #059669, #0891b2);
        color: #ffffff;
        font-size: 11px;
        font-weight: 700;
        white-space: nowrap;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
      }
    `;
    return style;
  }

  function ensureSvgDefs(svg) {
    const defs = document.createElementNS(SVG_NS, "defs");
    for (const [name, palette] of Object.entries(COLOR_MAP)) {
      const marker = document.createElementNS(SVG_NS, "marker");
      marker.setAttribute("id", `webx-arrow-${name}`);
      marker.setAttribute("viewBox", "0 0 10 10");
      marker.setAttribute("refX", "8");
      marker.setAttribute("refY", "5");
      marker.setAttribute("markerWidth", "6");
      marker.setAttribute("markerHeight", "6");
      marker.setAttribute("orient", "auto-start-reverse");
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", "M 0 1 L 10 5 L 0 9 z");
      path.setAttribute("fill", palette.stroke);
      marker.appendChild(path);
      defs.appendChild(marker);
    }
    svg.appendChild(defs);
  }

  function ensureMounted() {
    if (host && shadow && host.isConnected) return shadow;
    host = document.createElement("div");
    host.setAttribute("data-webx-lens-host", "true");
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483645";
    host.style.pointerEvents = "none";

    shadow = host.attachShadow({ mode: "closed" });
    shadow.appendChild(buildStyles());

    const wrap = document.createElement("div");
    wrap.className = "lens-root";

    svgEl = document.createElementNS(SVG_NS, "svg");
    svgEl.setAttribute("class", "lens-svg");
    ensureSvgDefs(svgEl);

    halosLayer = document.createElement("div");
    halosLayer.className = "lens-halos";

    cardsLayer = document.createElement("div");
    cardsLayer.className = "lens-cards";

    wrap.appendChild(svgEl);
    wrap.appendChild(halosLayer);
    wrap.appendChild(cardsLayer);
    shadow.appendChild(wrap);

    const targetParent = document.documentElement || document.body;
    if (targetParent) targetParent.appendChild(host);
    if (!listenersBound) {
      listenersBound = true;
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") clear();
      }, true);
      const resyncSpotlight = () => {
        const sp = mountedCards.get("spotlight");
        if (!sp || !sp._targetEl || !sp._targetEl.isConnected) return;
        const r = sp._targetEl.getBoundingClientRect();
        sp.style.left = `${Math.round(r.left - 6)}px`;
        sp.style.top = `${Math.round(r.top - 6)}px`;
        sp.style.width = `${Math.max(24, Math.round(r.width + 12))}px`;
        sp.style.height = `${Math.max(24, Math.round(r.height + 12))}px`;
      };
      window.addEventListener("scroll", resyncSpotlight, { passive: true, capture: true });
      window.addEventListener("resize", resyncSpotlight, { passive: true });
    }
    return shadow;
  }

  function resolvePalette(color) {
    const key = String(color || "green").toLowerCase();
    return COLOR_MAP[key] || COLOR_MAP.green;
  }

  function drawHalo(rect, opts = {}) {
    ensureMounted();
    if (!rect) return null;
    const colorKey = String(opts.color || "green").toLowerCase();
    const palette = resolvePalette(colorKey);
    const pad = Number.isFinite(opts.padding) ? opts.padding : 4;

    const halo = document.createElement("div");
    halo.className = "lens-halo";
    halo.dataset.lensColor = colorKey;
    if (opts.stepIndex !== undefined) halo.dataset.stepIndex = String(opts.stepIndex);

    const left = Math.max(0, Number(rect.left || 0) - pad);
    const top = Math.max(0, Number(rect.top || 0) - pad);
    const width = Math.max(12, Number(rect.width || 0) + pad * 2);
    const height = Math.max(12, Number(rect.height || 0) + pad * 2);

    halo.style.left = `${left}px`;
    halo.style.top = `${top}px`;
    halo.style.width = `${width}px`;
    halo.style.height = `${height}px`;
    halo.style.borderColor = palette.stroke;
    halo.style.background = palette.bg;
    halo.style.boxShadow = `0 0 0 2px ${palette.glow}, 0 0 18px ${palette.glow}`;

    if (opts.stepIndex !== undefined && opts.stepIndex !== null) {
      const badge = document.createElement("span");
      badge.className = "lens-halo-badge";
      badge.style.background = palette.badgeBg;
      badge.textContent = String(opts.stepIndex);
      halo.appendChild(badge);
    }

    if (opts.label) {
      const tag = document.createElement("span");
      tag.className = "lens-halo-tag";
      tag.style.background = palette.badgeBg;
      tag.textContent = String(opts.label);
      halo.appendChild(tag);
    }

    halosLayer.appendChild(halo);
    haloCount += 1;
    return halo;
  }

  function drawConnector(fromRect, toRect, opts = {}) {
    ensureMounted();
    if (!fromRect || !toRect || !svgEl) return null;
    const colorKey = String(opts.color || "green").toLowerCase();
    const palette = resolvePalette(COLOR_MAP[colorKey] ? colorKey : "green");
    const markerKey = COLOR_MAP[colorKey] ? colorKey : "green";

    const x1 = Number(fromRect.left || 0) + Number(fromRect.width || 0) / 2;
    const y1 = Number(fromRect.top || 0) + Number(fromRect.height || 0) / 2;
    const x2 = Number(toRect.left || 0) + Number(toRect.width || 0) / 2;
    const y2 = Number(toRect.top || 0) + Number(toRect.height || 0) / 2;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const cx = x1 + dx * 0.5;
    const cy = y1 + dy * 0.5 - Math.min(48, Math.max(18, Math.abs(dx) * 0.16));

    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", palette.stroke);
    path.setAttribute("stroke-width", "2.25");
    path.setAttribute("stroke-dasharray", opts.dashed === false ? "" : "6 4");
    path.setAttribute("marker-end", `url(#webx-arrow-${markerKey})`);
    path.setAttribute("opacity", "0.9");

    svgEl.appendChild(path);
    connectorCount += 1;
    return path;
  }

  function mountCard(id, node) {
    ensureMounted();
    const key = String(id || "default");
    unmountCard(key);
    if (node) {
      mountedCards.set(key, node);
      cardsLayer.appendChild(node);
    }
    return node;
  }

  function unmountCard(id) {
    const key = String(id || "default");
    const prev = mountedCards.get(key);
    if (prev && prev.parentNode) {
      prev.parentNode.removeChild(prev);
    }
    mountedCards.delete(key);
  }

  function clearAnnotations() {
    if (halosLayer) halosLayer.textContent = "";
    if (svgEl) {
      const paths = Array.from(svgEl.querySelectorAll("path"));
      for (const p of paths) {
        if (!p.closest("defs")) p.remove();
      }
    }
    haloCount = 0;
    connectorCount = 0;
  }

  function clear() {
    clearAnnotations();
    if (cardsLayer) cardsLayer.textContent = "";
    mountedCards.clear();
    pinCount = 0;
    placedPins = [];
    if (spotlightTimer) {
      clearTimeout(spotlightTimer);
      spotlightTimer = 0;
    }
    spotlightEl = null;
  }

  function destroy() {
    clear();
    if (host && host.parentNode) {
      host.parentNode.removeChild(host);
    }
    host = null;
    shadow = null;
    svgEl = null;
    halosLayer = null;
    cardsLayer = null;
  }

  function resolveRect(target) {
    if (!target) return null;
    if (typeof target.getBoundingClientRect === "function") return target.getBoundingClientRect();
    return {
      left: Number(target.left || 0),
      top: Number(target.top || 0),
      width: Number(target.width || 0),
      height: Number(target.height || 0),
    };
  }

  function resolveVisibleTarget(targetEl) {
    if (!targetEl) return null;
    if (typeof targetEl.getBoundingClientRect !== "function") {
      const r = resolveRect(targetEl);
      return r && r.width > 10 && r.height > 10 ? { el: null, rect: r, collapsed: false } : null;
    }
    const r = targetEl.getBoundingClientRect();
    if (r && r.width > 10 && r.height > 10) {
      return { el: targetEl, rect: r, collapsed: false };
    }
    let cur = targetEl.parentElement;
    for (let i = 0; i < 8 && cur; i += 1) {
      const cr = cur.getBoundingClientRect();
      if (cr && cr.width > 10 && cr.height > 10) {
        return { el: cur, rect: cr, collapsed: true };
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function spotlightElement(targetEl, opts = {}) {
    ensureMounted();
    if (spotlightTimer) {
      clearTimeout(spotlightTimer);
      spotlightTimer = 0;
    }
    if (spotlightEl && spotlightEl.parentNode) {
      spotlightEl.parentNode.removeChild(spotlightEl);
      spotlightEl = null;
    }

    const resolved = resolveVisibleTarget(targetEl);
    if (!resolved) return null;
    if (resolved.el && typeof resolved.el.scrollIntoView === "function") {
      try {
        resolved.el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (_e) {
        resolved.el.scrollIntoView();
      }
    }

    const drawBox = () => {
      const latest = resolveVisibleTarget(targetEl);
      if (!latest || !halosLayer) return null;
      const r = latest.rect;
      const palette = resolvePalette(opts.color || "amber");
      if (spotlightEl && spotlightEl.parentNode) {
        spotlightEl.parentNode.removeChild(spotlightEl);
      }
      const box = document.createElement("div");
      box.className = "lens-spotlight";
      const pad = 6;
      box.style.left = `${Math.max(4, r.left - pad)}px`;
      box.style.top = `${Math.max(4, r.top - pad)}px`;
      box.style.width = `${Math.max(24, r.width + pad * 2)}px`;
      box.style.height = `${Math.max(24, r.height + pad * 2)}px`;
      box.style.borderColor = palette.stroke;
      box.style.background = palette.bg;
      box.style.boxShadow = `0 0 0 4px ${palette.glow}, 0 0 28px ${palette.glow}`;

      const lbl = document.createElement("span");
      lbl.className = "lens-spotlight-label";
      lbl.style.background = palette.badgeBg;
      lbl.textContent = latest.collapsed
        ? `Collapsed Section · ${String(opts.title || "Finding")}`
        : `Spotlight · ${String(opts.title || "Finding")}`;
      box.appendChild(lbl);
      halosLayer.appendChild(box);
      spotlightEl = box;
      return box;
    };

    const box = drawBox();
    spotlightTimer = setTimeout(drawBox, 320);
    return box;
  }

  function pinToElement(rectOrEl, opts = {}) {
    ensureMounted();
    const palette = resolvePalette(opts.color || "red");
    const r = resolveRect(rectOrEl);
    if (!r || r.width <= 10 || r.height <= 10 || r.top < 0) {
      return null;
    }
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const x = Math.max(8, Math.min(vw - 368, r.left));
    let y = Math.max(56, Math.min(vh - 76, r.top > 56 ? r.top - 8 : r.top + r.height + 6));

    // Collision avoidance: stagger vertically if within 48px of an existing pin
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const collides = placedPins.some(
        (p) => Math.abs(p.y - y) < 48 && Math.abs(p.x - x) < 250
      );
      if (!collides) break;
      y += 52;
    }
    if (y > vh - 72) {
      return null;
    }
    placedPins.push({ x, y, width: 260, height: 48 });

    const pin = document.createElement("div");
    pin.className = "lens-pin";
    pin.style.left = `${Math.round(x)}px`;
    pin.style.top = `${Math.round(y)}px`;
    pin.style.borderColor = palette.stroke;
    pin.setAttribute("role", "button");
    pin.setAttribute("tabindex", "0");

    const head = document.createElement("div");
    head.className = "lens-pin-head";
    if (opts.badge) {
      const b = document.createElement("span");
      b.className = "lens-pin-badge";
      b.style.background = palette.badgeBg;
      b.textContent = String(opts.badge);
      head.appendChild(b);
    }
    const t = document.createElement("span");
    t.textContent = String(opts.title || "Finding");
    head.appendChild(t);
    pin.appendChild(head);

    if (opts.detail) {
      const d = document.createElement("div");
      d.className = "lens-pin-detail";
      d.textContent = String(opts.detail);
      pin.appendChild(d);
    }
    if (typeof opts.onClick === "function") {
      pin.addEventListener("click", (ev) => { ev.stopPropagation(); opts.onClick(ev); });
    }
    cardsLayer.appendChild(pin);
    pinCount += 1;
    return pin;
  }

  function openPanel(title, builderFn) {
    ensureMounted();
    const panel = document.createElement("section");
    panel.className = "lens-panel";
    const h = document.createElement("h3");
    h.style.margin = "0 0 8px";
    h.textContent = String(title || "Webx Lens");
    panel.appendChild(h);
    const body = document.createElement("div");
    if (typeof builderFn === "function") builderFn(body, panel);
    panel.appendChild(body);
    return mountCard("panel", panel);
  }

  function showSummaryBanner(opts = {}) {
    ensureMounted();
    const palette = resolvePalette(opts.tone || "emerald");
    const banner = document.createElement("div");
    banner.className = "lens-summary-banner";
    banner.style.borderColor = palette.stroke;
    const i18n = root.__webxI18n;
    const textEl = document.createElement("span");
    textEl.textContent = String(opts.text || (i18n ? i18n.t("xray_clear") : "X-Ray Clear"));
    banner.appendChild(textEl);
    if (typeof opts.onSpeak === "function") {
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "lens-summary-btn primary";
      speakBtn.textContent = i18n ? i18n.t("speak_summary") : "Speak Summary";
      speakBtn.addEventListener("click", () => opts.onSpeak());
      banner.appendChild(speakBtn);
    }
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "lens-summary-btn";
    dismissBtn.textContent = i18n ? i18n.t("dismiss_esc") : "Dismiss (Esc)";
    dismissBtn.addEventListener("click", () => clear());
    banner.appendChild(dismissBtn);
    return mountCard("summary-banner", banner);
  }

  function drawSpotlight(rectOrEl, opts = {}) {
    ensureMounted();
    const isEl = Boolean(rectOrEl && typeof rectOrEl.getBoundingClientRect === "function");
    const r = resolveRect(rectOrEl);
    const sp = document.createElement("div");
    sp.className = "lens-spotlight";
    sp.style.left = `${Math.round(r.left - 6)}px`;
    sp.style.top = `${Math.round(r.top - 6)}px`;
    sp.style.width = `${Math.max(24, Math.round(r.width + 12))}px`;
    sp.style.height = `${Math.max(24, Math.round(r.height + 12))}px`;
    if (isEl) sp._targetEl = rectOrEl;

    const pill = document.createElement("span");
    pill.className = "lens-spotlight-pill";
    const stepStr = opts.step && opts.total ? `Beat ${opts.step}/${opts.total}` : "Spotlight";
    pill.textContent = opts.label ? `${stepStr} · ${opts.label}` : stepStr;
    sp.appendChild(pill);
    return mountCard("spotlight", sp);
  }

  function getState() {
    return {
      mounted: Boolean(host && host.isConnected),
      closedShadow: host ? host.shadowRoot === null : false,
      haloCount,
      connectorCount,
      pinCount,
      cardCount: mountedCards.size,
      dom_untouched: !document.querySelector("[data-wxh-injected]") && !(document.body && document.body.className.includes("webx"))
    };
  }

  root.__webxLensCanvas = {
    mount: ensureMounted,
    ensureMounted,
    drawHalo,
    drawSpotlight,
    drawConnector,
    pinToElement,
    spotlightElement,
    openPanel,
    showSummaryBanner,
    mountCard,
    unmountCard,
    clearAnnotations,
    clear,
    destroy,
    getState,
    _debugCount: () => haloCount + pinCount + mountedCards.size,
  };
})(typeof window !== "undefined" ? window : globalThis);

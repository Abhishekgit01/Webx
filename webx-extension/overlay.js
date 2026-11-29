/* Webx On-Screen Overlay (Step 1C):
 * - Closed Shadow DOM host in the top layer (Popover API) with fixed fallback
 * - Never modifies or tags the host page DOM
 * - Anchors Surface A (per-card badges + highlight boxes) & Surface B (docked tray + #N of M pill)
 * - Full cleanup on Esc, hotkey (Alt+Shift+W), payment/login focus, or removal/navigation
 */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxOverlay) return;

  const STYLES = `
    :host { all: initial; pointer-events: none; }
    .webx-root {
      font-family: "Webx Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #111113;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
    }
    @media (prefers-color-scheme: dark) {
      .webx-root { color: #f4f4f6; }
    }
    .sr-only {
      position: absolute; width: 1px; height: 1px; overflow: hidden;
      clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
    }
    .hl-box {
      position: fixed;
      border: 2.5px solid #f59e0b;
      border-radius: 6px;
      background: rgba(245, 158, 11, 0.08);
      pointer-events: none;
      transition: transform 120ms ease;
    }
    .focus-scrim {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      z-index: 0;
    }
    .evidence-box {
      position: fixed;
      border: 2.5px solid #38bdf8;
      border-radius: 10px;
      background: rgba(56, 189, 248, 0.12);
      box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.18);
      pointer-events: none;
      z-index: 2;
    }
    .filled-box {
      position: fixed;
      border: 2px solid #0D9462;
      border-radius: 10px;
      background: rgba(13, 148, 98, 0.08);
      pointer-events: none;
      z-index: 2;
    }
    .healed-target-lock {
      position: fixed;
      border: 2.5px solid #0D9462;
      border-radius: 12px;
      box-shadow: 0 0 0 4px rgba(13, 148, 98, 0.20), inset 0 0 0 1px rgba(255, 255, 255, 0.65);
      background: rgba(13, 148, 98, 0.10);
      pointer-events: none;
      z-index: 3;
      animation: targetLock 420ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    .webx-scan-bar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 3px;
      background: linear-gradient(90deg, transparent 0%, #0D9462 45%, #34D399 55%, transparent 100%);
      background-size: 200% 100%;
      pointer-events: none;
      z-index: 9;
      animation: scanSweepTop 1.25s linear infinite;
    }
    @keyframes targetLock {
      0% { transform: scale(1.08); opacity: 0.4; }
      65% { transform: scale(0.99); opacity: 1; }
      100% { transform: scale(1); opacity: 1; }
    }
    @keyframes scanSweepTop {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .healed-target-lock, .webx-scan-bar { animation: none !important; }
    }
    .trap-box {
      position: fixed;
      border: 2px dashed #f59e0b;
      border-radius: 6px;
      background: rgba(245, 158, 11, 0.09);
      pointer-events: none;
      z-index: 2;
    }
    .trap-box-danger {
      border-color: #ef4444;
      background: rgba(239, 68, 68, 0.10);
    }
    .card-badge-wrap {
      position: fixed;
      display: inline-flex;
      gap: 6px;
      align-items: center;
      pointer-events: auto;
      z-index: 2;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 44px;
      padding: 0 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid rgba(15, 23, 42, 0.12);
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: #0F172A;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.92);
      cursor: pointer;
    }
    .pill-dismiss {
      position: fixed;
      top: 14px;
      right: 14px;
      width: 32px;
      min-width: 32px;
      height: 32px;
      min-height: 32px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      line-height: 1;
      font-weight: 700;
      z-index: 10;
      cursor: pointer;
    }
    .pill-best { background: #09744D; color: #ffffff; border-color: #09744D; }
    .pill-low { background: #0F172A; color: #ffffff; border-color: #0F172A; }
    .evidence-pill { background: #0D9462; color: #ffffff; border-color: #0D9462; }
    .pill-warn { background: #B45309; color: #ffffff; border-color: #B45309; }
    .pill-danger { background: #DC2626; color: #ffffff; border-color: #DC2626; }
    .pill-rank {
      position: fixed;
      top: 14px;
      right: 14px;
      pointer-events: auto;
    }
    .why-pop {
      position: fixed;
      max-width: 280px;
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 12px;
      line-height: 1.4;
      background: rgba(255, 255, 255, 0.96);
      color: #0F172A;
      border: 1px solid #DBE4DF;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
      pointer-events: auto;
      z-index: 4;
    }
    .explain-card {
      position: fixed;
      max-width: min(340px, calc(100vw - 16px));
      padding: 12px 14px;
      border-radius: 16px;
      font-size: 12px;
      line-height: 1.4;
      background: rgba(255, 255, 255, 0.90);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      color: #0F172A;
      border: 1.5px solid #DBE4DF;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.9);
      pointer-events: auto;
      z-index: 6;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .explain-card-caution { border-color: #B45309; }
    .explain-card-danger { border-color: #DC2626; }
    .explain-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .explain-badge {
      display: inline-flex; align-items: center; padding: 2px 8px;
      border-radius: 999px; font-size: 11px; font-weight: 700;
      background: #E2F4EB; color: #09744D;
    }
    .explain-badge-caution { background: #B45309; color: #ffffff; }
    .explain-badge-danger { background: #DC2626; color: #ffffff; }
    .explain-line { margin: 0; font-size: 12px; line-height: 1.35; word-break: break-word; }
    .explain-line1 { font-weight: 600; }
    .explain-line2 { color: #566574; }
    .explain-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .explain-btn {
      min-height: 32px; padding: 0 10px; border-radius: 999px;
      border: 1px solid #DBE4DF; background: #FFFFFF;
      color: #0F172A; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .tray {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: min(460px, calc(100vw - 28px));
      max-height: min(62vh, 460px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid #DBE4DF;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.16);
      pointer-events: auto;
      overflow: hidden;
    }
    @media (prefers-color-scheme: dark) {
      .pill { background: rgba(15, 23, 42, 0.88); color: #F1F5F9; border-color: rgba(255, 255, 255, 0.12); }
      .tray, .why-pop, .explain-card { background: rgba(11, 17, 23, 0.92); color: #F1F5F9; border-color: rgba(255, 255, 255, 0.12); }
      .explain-line2 { color: #94A3B8; }
      .explain-btn { background: #161F2C; border-color: rgba(255, 255, 255, 0.14); color: #F1F5F9; }
      .explain-card-caution { border-color: #f59e0b; }
      .explain-card-danger { border-color: #ef4444; }
      .explain-badge { background: rgba(244, 244, 246, 0.12); }
      .explain-btn { border-color: rgba(244, 244, 246, 0.22); }
    }
    .tray-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(17, 17, 19, 0.11);
      font-size: 13px;
      font-weight: 700;
    }
    .tray-controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      padding: 8px 12px;
      font-size: 12px;
      border-bottom: 1px solid rgba(17, 17, 19, 0.08);
    }
    .btn {
      min-height: 44px;
      min-width: 44px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid rgba(17, 17, 19, 0.18);
      background: transparent;
      color: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:focus-visible, .pill:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    .tray-body { overflow: auto; padding: 6px 12px 12px; }
    .table-viewer-tray {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: min(640px, calc(100vw - 28px));
      max-height: min(75vh, 520px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.92);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid #DBE4DF;
      box-shadow: 0 16px 40px rgba(15, 23, 42, 0.18);
      pointer-events: auto;
      overflow: hidden;
      z-index: 8;
    }
    .cell-min {
      color: #09744D !important;
      background: #E2F4EB !important;
      font-weight: 700 !important;
      border-radius: 4px;
      padding: 2px 4px;
    }
    .table-filter-input {
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid #DBE4DF;
      background: #FFFFFF;
      color: inherit;
      font-size: 12px;
      min-width: 140px;
    }
    .toast-overlay {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      padding: 8px 16px;
      border-radius: 999px;
      background: #0F172A;
      color: #FFFFFF;
      font-size: 12px;
      font-weight: 600;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
      z-index: 9999;
      pointer-events: none;
      animation: fadeInOut 2.5s forwards;
    }
    @keyframes fadeInOut {
      0% { opacity: 0; transform: translate(-50%, 10px); }
      15% { opacity: 1; transform: translate(-50%, 0); }
      85% { opacity: 1; transform: translate(-50%, 0); }
      100% { opacity: 0; transform: translate(-50%, -8px); }
    }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 4px; border-bottom: 1px solid rgba(128,128,128,0.16); }
    th { cursor: pointer; user-select: none; }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
    @media (prefers-contrast: more), (forced-colors: active) {
      .tray, .pill, .why-pop { background: Canvas !important; color: CanvasText !important; border: 2px solid ButtonText !important; backdrop-filter: none !important; }
      .hl-box { border: 3px solid Highlight !important; }
    }
  `;

  let host = null;
  let shadow = null;
  let rootEl = null;
  let liveEl = null;
  let currentData = null;
  let lastRenderedData = null;
  let hiddenByUser = false;
  let sortState = { key: "priceValue", asc: true };
  let filterInStock = false;
  let filterStructured = false;
  let priceWeight = 50;
  let rafId = 0;
  let mutTimer = null;
  let mutObs = null;
  let resizeObs = null;
  const HOST_ATTR = `data-wxh-${Math.random().toString(36).slice(2, 10)}`;

  function isSensitiveField(el) {
    if (!el || !(el instanceof Element)) return false;
    if (
      el.matches(
        'input[type="password"], input[autocomplete*="cc-number"], input[autocomplete*="cc-csc"], input[autocomplete*="current-password"], input[autocomplete*="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="password" i]'
      )
    ) {
      return true;
    }
    if (el.tagName && el.tagName.toLowerCase() === "iframe") {
      const meta = [
        el.getAttribute("src"),
        el.getAttribute("name"),
        el.getAttribute("id"),
        el.getAttribute("title"),
        el.getAttribute("allow"),
      ]
        .filter(Boolean)
        .join(" ");
      if (/stripe|paypal|braintree|adyen|checkout|square|razorpay|payment|card/i.test(meta)) {
        return true;
      }
    }
    return false;
  }

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "1");
    // Top-layer Popover API with fixed-layer fallback
    try {
      host.setAttribute("popover", "manual");
    } catch (_e) {
      // Fallback handled by fixed positioning in shadow CSS.
    }
    shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLES;
    rootEl = document.createElement("div");
    rootEl.className = "webx-root";
    liveEl = document.createElement("div");
    liveEl.className = "sr-only";
    liveEl.setAttribute("aria-live", "polite");
    shadow.appendChild(style);
    shadow.appendChild(liveEl);
    shadow.appendChild(rootEl);
    (document.body || document.documentElement).appendChild(host);
    try {
      if (typeof host.showPopover === "function") host.showPopover();
    } catch (_e) {
      // Top-layer fallback: .webx-root already uses position:fixed; z-index:2147483647.
    }
  }

  function announce(msg) {
    if (liveEl && msg) liveEl.textContent = msg;
  }

  function scheduleGeometrySync() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (currentData && !hiddenByUser) renderContent();
    });
  }

  function restore() {
    if (host && host.isConnected) {
      hiddenByUser = false;
      if (rootEl) rootEl.style.display = "block";
      announce("Webx overlay restored");
      return true;
    }
    if (lastRenderedData) {
      render(lastRenderedData);
      return Boolean(host && host.isConnected);
    }
    return false;
  }

  function toggle() {
    if (!host || !host.isConnected) {
      return !restore();
    }
    hiddenByUser = !hiddenByUser;
    if (rootEl) rootEl.style.display = hiddenByUser ? "none" : "block";
    announce(hiddenByUser ? "Webx overlay hidden" : "Webx overlay shown");
    return hiddenByUser;
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && host) {
      destroy();
    }
  }

  function onFocusIn(e) {
    if (isSensitiveField(e.target) || isSensitiveField(document.activeElement)) {
      hiddenByUser = true;
      if (rootEl) rootEl.style.display = "none";
      announce("Webx overlay auto-hidden on sensitive input");
    }
  }

  function onWindowBlur() {
    // Cross-origin iframe focus triggers window blur with activeElement === iframe
    setTimeout(() => {
      if (isSensitiveField(document.activeElement)) {
        hiddenByUser = true;
        if (rootEl) rootEl.style.display = "none";
        announce("Webx overlay auto-hidden on payment/login frame");
      }
    }, 0);
  }

  function attachObservers() {
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("blur", onWindowBlur, true);
    window.addEventListener("scroll", scheduleGeometrySync, { passive: true, capture: true });
    window.addEventListener("resize", scheduleGeometrySync, { passive: true });
    window.addEventListener("pagehide", destroy, { once: true });

    if (typeof ResizeObserver === "function") {
      resizeObs = new ResizeObserver(scheduleGeometrySync);
      resizeObs.observe(document.documentElement);
    }
    if (typeof MutationObserver === "function") {
      mutObs = new MutationObserver(() => {
        if (mutTimer) clearTimeout(mutTimer);
        mutTimer = setTimeout(scheduleGeometrySync, 140);
      });
      if (document.body) {
        mutObs.observe(document.body, { childList: true, subtree: true, attributes: false });
      }
    }
  }

  function showOverlayToast(text) {
    if (!rootEl) return;
    const existing = rootEl.querySelector(".toast-overlay");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.className = "toast-overlay";
    toast.textContent = text;
    rootEl.appendChild(toast);
    setTimeout(() => { if (toast.isConnected) toast.remove(); }, 2500);
  }

  function renderContent() {
    if (!rootEl || !currentData) return;
    rootEl.innerHTML = "";
    rootEl.style.display = hiddenByUser ? "none" : "block";

    // 0. Focus Mode SVG scrim (dims viewport except main content & evidence highlights)
    if (currentData.focusMode) {
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "focus-scrim");
      svg.setAttribute("viewBox", `0 0 ${window.innerWidth} ${window.innerHeight}`);
      svg.setAttribute("preserveAspectRatio", "none");
      const defs = document.createElementNS(svgNS, "defs");
      const mask = document.createElementNS(svgNS, "mask");
      const maskId = "webx-focus-mask";
      mask.setAttribute("id", maskId);
      const fullRect = document.createElementNS(svgNS, "rect");
      fullRect.setAttribute("x", "0");
      fullRect.setAttribute("y", "0");
      fullRect.setAttribute("width", String(window.innerWidth));
      fullRect.setAttribute("height", String(window.innerHeight));
      fullRect.setAttribute("fill", "white");
      mask.appendChild(fullRect);

      const punchHole = (el, pad = 8) => {
        if (!el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        const hole = document.createElementNS(svgNS, "rect");
        hole.setAttribute("x", String(Math.max(0, r.left - pad)));
        hole.setAttribute("y", String(Math.max(0, r.top - pad)));
        hole.setAttribute("width", String(r.width + pad * 2));
        hole.setAttribute("height", String(r.height + pad * 2));
        hole.setAttribute("rx", "10");
        hole.setAttribute("fill", "black");
        mask.appendChild(hole);
      };

      if (currentData.focusMainElement) {
        punchHole(currentData.focusMainElement, 10);
      }
      for (const ev of currentData.evidenceHighlights || []) {
        if (ev && ev.element) punchHole(ev.element, 8);
      }

      defs.appendChild(mask);
      svg.appendChild(defs);
      const scrimRect = document.createElement("rect");
      scrimRect.setAttribute("x", "0");
      scrimRect.setAttribute("y", "0");
      scrimRect.setAttribute("width", String(window.innerWidth));
      scrimRect.setAttribute("height", String(window.innerHeight));
      scrimRect.setAttribute("fill", "rgba(9, 12, 18, 0.72)");
      scrimRect.setAttribute("mask", `url(#${maskId})`);
      svg.appendChild(scrimRect);
      rootEl.appendChild(svg);
    }

    // 1. Source element highlight boxes (drawn in shadow DOM, never touching page DOM)
    for (const target of currentData.highlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "hl-box";
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);
    }

    // 1b. Form Autopilot filled input highlights (and amber badge for drafted textareas)
    for (const target of currentData.filledHighlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "filled-box";
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);
      if (target.drafted) {
        const wrap = document.createElement("div");
        wrap.className = "card-badge-wrap draft-badge-wrap";
        wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 240, rect.left))}px`;
        wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
        const pill = document.createElement("span");
        pill.className = "pill pill-warn";
        pill.textContent = target.label || "Drafted from Vault — review";
        wrap.appendChild(pill);
        rootEl.appendChild(wrap);
      }
    }

    // 1b-2. Self-Healed Skill element highlights
    for (const target of currentData.healedHighlights || []) {
      const el = target && target.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "healed-target-lock";
      box.style.left = `${Math.max(0, rect.left - 4)}px`;
      box.style.top = `${Math.max(0, rect.top - 4)}px`;
      box.style.width = `${rect.width + 8}px`;
      box.style.height = `${rect.height + 8}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap healed-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 260, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = "pill pill-best";
      pill.textContent = target.label || "✓ Healed via semantic fingerprint";
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 1c. Task Mode evidence highlights
    for (let idx = 0; idx < (currentData.evidenceHighlights || []).length; idx++) {
      const ev = currentData.evidenceHighlights[idx];
      const el = ev && ev.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const box = document.createElement("div");
      box.className = "evidence-box";
      box.style.left = `${Math.max(0, rect.left - 4)}px`;
      box.style.top = `${Math.max(0, rect.top - 4)}px`;
      box.style.width = `${rect.width + 8}px`;
      box.style.height = `${rect.height + 8}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 220, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = "pill evidence-pill";
      pill.textContent = ev.label || `Cited Answer · #${idx + 1}`;
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 1d. Trap & Cookie Shield warning badges (separate from cardBadges tier gating)
    for (const trap of currentData.trapBadges || []) {
      const el = trap && trap.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const isDanger = trap.severity === "danger" || trap.category === "confirmshaming";
      const box = document.createElement("div");
      box.className = `trap-box${isDanger ? " trap-box-danger" : ""}`;
      box.style.left = `${Math.max(0, rect.left - 3)}px`;
      box.style.top = `${Math.max(0, rect.top - 3)}px`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
      rootEl.appendChild(box);

      const wrap = document.createElement("div");
      wrap.className = "card-badge-wrap trap-badge-wrap";
      wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 240, rect.left))}px`;
      wrap.style.top = `${Math.max(4, rect.top - 38)}px`;
      const pill = document.createElement("span");
      pill.className = `pill ${isDanger ? "pill-danger" : "pill-warn"}`;
      pill.textContent = trap.label || "Warning";
      wrap.appendChild(pill);
      rootEl.appendChild(wrap);
    }

    // 2. Surface A: Per-card badges on listing pages (only for Tier 1-2 at medium+ confidence, never when trayOnly)
    if (!currentData.trayOnly) {
      for (const card of currentData.cardBadges || []) {
        const tier = card && (card.tier || "structured");
        const conf = card && (card.confidence || "high");
        if (!["structured", "listing"].includes(tier) || !["high", "medium"].includes(conf)) continue;
        const el = card && card.element;
        if (!el || !el.isConnected) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width < 20) continue;
        const wrap = document.createElement("div");
        wrap.className = "card-badge-wrap";
        wrap.style.left = `${Math.max(4, Math.min(window.innerWidth - 220, rect.left + 6))}px`;
        wrap.style.top = `${Math.max(4, rect.top + 6)}px`;

        if (card.badge) {
          const pill = document.createElement("span");
          pill.className = `pill ${card.badge === "Best Value" ? "pill-best" : "pill-low"}`;
          pill.textContent = card.badge;
          wrap.appendChild(pill);
        }
        if (card.ratingText) {
          const rpill = document.createElement("span");
          rpill.className = "pill";
          rpill.textContent = card.ratingText;
          wrap.appendChild(rpill);
        }
        if (card.why) {
          const whyBtn = document.createElement("button");
          whyBtn.type = "button";
          whyBtn.className = "pill";
          whyBtn.textContent = "Why?";
          whyBtn.addEventListener("click", () => {
            const pop = document.createElement("div");
            pop.className = "why-pop";
            pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 290, rect.left + 6))}px`;
            pop.style.top = `${Math.min(window.innerHeight - 120, rect.top + 54)}px`;
            pop.textContent = card.why;
            rootEl.appendChild(pop);
          });
          wrap.appendChild(whyBtn);
        }
        rootEl.appendChild(wrap);
      }
    }

    // 3. Surface B: "#N of M" pill on product tab
    if (currentData.rankLabel) {
      const rankPill = document.createElement("div");
      rankPill.className = "pill pill-rank";
      rankPill.textContent = currentData.rankLabel;
      rootEl.appendChild(rankPill);
    }

    // 3b. Subtle floating "×" dismiss pill on on-page overlay
    const hasAnyContent = Boolean(
      (Array.isArray(currentData.cards) && currentData.cards.length) ||
      (Array.isArray(currentData.trapBadges) && currentData.trapBadges.length) ||
      (Array.isArray(currentData.evidenceBoxes) && currentData.evidenceBoxes.length) ||
      (Array.isArray(currentData.healedTargets) && currentData.healedTargets.length) ||
      (Array.isArray(currentData.draftedTargets) && currentData.draftedTargets.length) ||
      currentData.rankLabel ||
      currentData.tableViewer
    );
    if (hasAnyContent) {
      const dismissPill = document.createElement("button");
      dismissPill.type = "button";
      dismissPill.className = "pill pill-dismiss";
      dismissPill.setAttribute("aria-label", "Dismiss overlay");
      dismissPill.setAttribute("title", "Dismiss overlay (Esc)");
      dismissPill.textContent = "×";
      dismissPill.addEventListener("click", destroy);
      if (currentData.rankLabel) {
        const rEl = rootEl.querySelector(".pill-rank");
        if (rEl) rEl.style.right = "56px";
      }
      rootEl.appendChild(dismissPill);
    }

    // 4. Surface B: Docked comparison tray
    if (Array.isArray(currentData.items) && currentData.items.length) {
      const tray = document.createElement("section");
      tray.className = "tray";
      tray.setAttribute("aria-label", "Webx comparison tray");

      const head = document.createElement("div");
      head.className = "tray-head";
      const title = document.createElement("span");
      const queryPrefix = currentData.queryLabel ? `${currentData.queryLabel} · ` : "";
      const baseTitle = queryPrefix + (currentData.reason || `Webx Compare (${currentData.items.length})`);
      title.textContent = currentData.trayOnly
        ? `${baseTitle} · ${currentData.anchorState || "can't anchor badges on this page"}`
        : baseTitle;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn";
      closeBtn.setAttribute("aria-label", "Dismiss overlay");
      closeBtn.textContent = "Close";
      closeBtn.addEventListener("click", destroy);
      head.appendChild(title);
      head.appendChild(closeBtn);
      tray.appendChild(head);

      const controls = document.createElement("div");
      controls.className = "tray-controls";

      const stockBtn = document.createElement("button");
      stockBtn.type = "button";
      stockBtn.className = "btn";
      stockBtn.textContent = filterInStock ? "In-stock: ON" : "In-stock only";
      stockBtn.addEventListener("click", () => { filterInStock = !filterInStock; renderContent(); });

      const structBtn = document.createElement("button");
      structBtn.type = "button";
      structBtn.className = "btn";
      structBtn.textContent = filterStructured ? "Structured: ON" : "Structured only";
      structBtn.addEventListener("click", () => { filterStructured = !filterStructured; renderContent(); });

      const sliderLabel = document.createElement("label");
      sliderLabel.textContent = `Price priority ${priceWeight}% `;
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "100";
      slider.value = String(priceWeight);
      slider.style.minHeight = "44px";
      slider.addEventListener("input", () => { priceWeight = Number(slider.value); renderContent(); });
      sliderLabel.appendChild(slider);

      controls.appendChild(stockBtn);
      controls.appendChild(structBtn);
      controls.appendChild(sliderLabel);
      tray.appendChild(controls);

      const body = document.createElement("div");
      body.className = "tray-body";
      const table = document.createElement("table");
      table.innerHTML = `<thead><tr>
        <th data-k="host">Retailer</th>
        <th data-k="priceValue">Price</th>
        <th data-k="availability">Avail.</th>
        <th data-k="confidence">Conf.</th>
        <th>Tab</th>
      </tr></thead><tbody></tbody>`;
      table.querySelectorAll("th[data-k]").forEach((th) => {
        th.addEventListener("click", () => {
          const k = th.getAttribute("data-k");
          sortState = { key: k, asc: sortState.key === k ? !sortState.asc : true };
          renderContent();
        });
      });

      const tbody = table.querySelector("tbody");
      let rows = currentData.items.filter((item) => {
        if (filterInStock && item.availability === "OutOfStock") return false;
        if (filterStructured && item.confidence !== "high") return false;
        return true;
      });
      rows.sort((a, b) => {
        if (sortState.key === "priceValue") {
          const na = typeof a.priceValue === "number" ? a.priceValue : Infinity;
          const nb = typeof b.priceValue === "number" ? b.priceValue : Infinity;
          return sortState.asc ? na - nb : nb - na;
        }
        return sortState.asc
          ? String(a[sortState.key] || "").localeCompare(String(b[sortState.key] || ""))
          : String(b[sortState.key] || "").localeCompare(String(a[sortState.key] || ""));
      });

      for (const item of rows) {
        const tr = document.createElement("tr");
        for (const val of [item.host || item.title || "—", item.price || "couldn't read", item.availability || "Unknown", item.confidence || "none"]) {
          const td = document.createElement("td");
          td.textContent = val;
          tr.appendChild(td);
        }
        const tdBtn = document.createElement("td");
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn";
        openBtn.textContent = item.isCurrentTab && item.cardIdx !== undefined
          ? "Jump to card"
          : (item.tabId && item.cardIdx !== undefined ? "Switch to tab & highlight" : "Open");
        openBtn.addEventListener("click", () => {
          if (item.isCurrentTab && typeof item.onJump === "function") {
            item.onJump();
          } else if (item.tabId) {
            try {
              const msgType = item.cardIdx !== undefined ? "tab:focusAndHighlight" : "tab:focus";
              chrome.runtime.sendMessage({ __webx: true, type: msgType, payload: { tabId: item.tabId, cardIdx: item.cardIdx } });
            } catch (_e) { }
          }
        });
        tdBtn.appendChild(openBtn);
        tr.appendChild(tdBtn);
        tbody.appendChild(tr);
      }

      body.appendChild(table);
      tray.appendChild(body);
      tray.appendChild(document.createTextNode(""));
      rootEl.appendChild(tray);
    }

    // 5. Cursor Explain glass tooltip (viewport-clamped, <= 2 lines)
    if (currentData.explainTooltip) {
      const tip = currentData.explainTooltip;
      const anchorEl = tip.element;
      let anchorRect = tip.rect || null;
      if (anchorEl && anchorEl.isConnected) {
        anchorRect = anchorEl.getBoundingClientRect();
      }
      if (anchorRect) {
        const card = document.createElement("aside");
        card.className = "explain-card";
        if (tip.mismatchWarning) card.classList.add("explain-card-danger");
        else if (tip.risk === "caution") card.classList.add("explain-card-caution");
        card.setAttribute("role", "status");
        card.setAttribute("aria-label", "Webx Cursor Explain");

        const cardW = 320;
        const cardH = 112;
        const left = Math.max(8, Math.min(window.innerWidth - cardW - 8, anchorRect.left));
        const belowTop = anchorRect.bottom + 8;
        const top = belowTop + cardH <= window.innerHeight - 8
          ? belowTop
          : Math.max(8, anchorRect.top - cardH - 8);
        card.style.left = `${left}px`;
        card.style.top = `${top}px`;

        const head = document.createElement("div");
        head.className = "explain-head";
        const typeBadge = document.createElement("span");
        typeBadge.className = "explain-badge";
        typeBadge.textContent = tip.typeLabel || "Explain";
        head.appendChild(typeBadge);

        if (tip.mismatchWarning) {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-danger";
          warnBadge.textContent = "Domain mismatch";
          head.appendChild(warnBadge);
        } else if (tip.irreversible) {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-caution";
          warnBadge.textContent = "Irreversible action";
          head.appendChild(warnBadge);
        } else if (tip.risk === "caution") {
          const warnBadge = document.createElement("span");
          warnBadge.className = "explain-badge explain-badge-caution";
          warnBadge.textContent = "Caution";
          head.appendChild(warnBadge);
        }
        card.appendChild(head);

        const p1 = document.createElement("p");
        p1.className = "explain-line explain-line1";
        p1.textContent = tip.line1 || "";
        card.appendChild(p1);

        if (tip.line2) {
          const p2 = document.createElement("p");
          p2.className = "explain-line explain-line2";
          p2.textContent = tip.line2;
          card.appendChild(p2);
        }

        const actions = document.createElement("div");
        actions.className = "explain-actions";
        const speakBtn = document.createElement("button");
        speakBtn.type = "button";
        speakBtn.className = "explain-btn explain-speak-btn";
        speakBtn.setAttribute("aria-label", "Read explanation aloud");
        speakBtn.textContent = "🔊 Read aloud";
        speakBtn.addEventListener("click", () => {
          const spoken = [tip.line1, tip.line2].filter(Boolean).join(". ");
          if (typeof tip.onSpeak === "function") {
            tip.onSpeak(spoken);
          } else {
            try {
              chrome.runtime.sendMessage({ __webx: true, type: "explain:speak", payload: { text: spoken } }, (reply) => {
                if (reply && reply.bridgeOffline && !reply.dataUrl && typeof window.speechSynthesis !== "undefined") {
                  try {
                    window.speechSynthesis.cancel();
                    window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
                  } catch (_e) { }
                }
              });
            } catch (_e) { }
          }
        });
        actions.appendChild(speakBtn);

        if (tip.cleanUrl) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "explain-btn explain-copy-btn";
          copyBtn.textContent = "Copy clean link";
          copyBtn.addEventListener("click", () => {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              navigator.clipboard.writeText(tip.cleanUrl).catch(() => { });
            }
            copyBtn.textContent = "Copied clean link";
          });
          actions.appendChild(copyBtn);
        }

        card.appendChild(actions);
        card.addEventListener("mouseenter", () => {
          if (typeof tip.onCardEnter === "function") tip.onCardEnter();
        });
        card.addEventListener("mouseleave", () => {
          if (typeof tip.onCardLeave === "function") tip.onCardLeave();
        });
        rootEl.appendChild(card);
      }
    }

    // 6. Interactive Table Ripper Viewer
    if (currentData.tableViewer) {
      const tvData = currentData.tableViewer;
      const tray = document.createElement("section");
      tray.className = "table-viewer-tray";
      tray.setAttribute("aria-label", "Webx Table Ripper");

      const head = document.createElement("div");
      head.className = "tray-head";
      const title = document.createElement("span");
      const rCount = tvData.rowCount || (tvData.rows ? tvData.rows.length : 0);
      const cCount = tvData.colCount || (tvData.headers ? tvData.headers.length : 0);
      title.textContent = `Table Ripper (${rCount} rows, ${cCount} cols)`;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn";
      closeBtn.textContent = "✕ Close";
      closeBtn.addEventListener("click", destroy);
      head.appendChild(title);
      head.appendChild(closeBtn);
      tray.appendChild(head);

      const controls = document.createElement("div");
      controls.className = "tray-controls";

      const filterInput = document.createElement("input");
      filterInput.type = "text";
      filterInput.className = "table-filter-input";
      filterInput.placeholder = "Filter rows…";
      controls.appendChild(filterInput);

      const sheetsBtn = document.createElement("button");
      sheetsBtn.type = "button";
      sheetsBtn.className = "btn";
      sheetsBtn.style.color = "#09744D";
      sheetsBtn.style.borderColor = "#0D9462";
      sheetsBtn.textContent = "Open in Google Sheets";
      sheetsBtn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(tvData.tsv || "");
          }
        } catch (_e) {}
        try {
          chrome.runtime.sendMessage({ __webx: true, type: "table:openSheets", tsv: tvData.tsv });
        } catch (_e) {}
        showOverlayToast("Table copied — press Ctrl+V in Google Sheets");
      });
      controls.appendChild(sheetsBtn);

      const mdBtn = document.createElement("button");
      mdBtn.type = "button";
      mdBtn.className = "btn";
      mdBtn.textContent = "Copy Markdown";
      mdBtn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(tvData.markdown || "");
          }
        } catch (_e) {}
        showOverlayToast("Markdown table copied to clipboard");
      });
      controls.appendChild(mdBtn);
      tray.appendChild(controls);

      const body = document.createElement("div");
      body.className = "tray-body";
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const trHead = document.createElement("tr");

      let currentSortCol = -1;
      let sortAsc = true;
      let filterText = "";

      const thEls = (tvData.headers || []).map((h, cIdx) => {
        const th = document.createElement("th");
        th.style.cursor = "pointer";
        th.style.userSelect = "none";
        th.textContent = h;
        th.addEventListener("click", () => {
          if (currentSortCol === cIdx) {
            sortAsc = !sortAsc;
          } else {
            currentSortCol = cIdx;
            sortAsc = true;
          }
          updateTable();
        });
        trHead.appendChild(th);
        return th;
      });
      thead.appendChild(trHead);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      table.appendChild(tbody);
      body.appendChild(table);
      tray.appendChild(body);

      function updateTable() {
        tbody.innerHTML = "";
        thEls.forEach((th, cIdx) => {
          const baseName = tvData.headers[cIdx];
          th.textContent = cIdx === currentSortCol ? `${baseName} ${sortAsc ? "▲" : "▼"}` : baseName;
        });

        let rows = [...(tvData.rows || [])];
        if (filterText) {
          const q = filterText.toLowerCase();
          rows = rows.filter((r) => r.some((cell) => String(cell || "").toLowerCase().includes(q)));
        }

        if (currentSortCol >= 0) {
          const isNum = (tvData.numericCols || []).includes(currentSortCol);
          rows.sort((a, b) => {
            const va = a[currentSortCol] || "";
            const vb = b[currentSortCol] || "";
            if (isNum) {
              const na = parseFloat(va.replace(/[^0-9.-]/g, "")) || 0;
              const nb = parseFloat(vb.replace(/[^0-9.-]/g, "")) || 0;
              return sortAsc ? na - nb : nb - na;
            }
            return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
          });
        }

        const minSet = new Set((tvData.minCells || []).map((m) => `${m.value}::${m.col}`));

        for (const row of rows) {
          const tr = document.createElement("tr");
          row.forEach((cell, cIdx) => {
            const td = document.createElement("td");
            td.textContent = cell;
            if (minSet.has(`${cell}::${cIdx}`)) {
              td.className = "cell-min";
              td.title = "Lowest numeric value in column";
            }
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
      }

      filterInput.addEventListener("input", (e) => {
        filterText = e.target.value.trim();
        updateTable();
      });

      updateTable();
      rootEl.appendChild(tray);
    }
  }

  function render(data) {
    const isSuperpower = Boolean(data && (data.trapBadges || data.filledHighlights || data.healedHighlights || data.evidenceHighlights || data.explainTooltip));
    if (isSensitiveField(document.activeElement) || (!isSuperpower && /login|signin|checkout|payment/i.test(location.href))) {
      return;
    }
    hiddenByUser = false;
    currentData = data || {};
    lastRenderedData = currentData;
    const firstTime = !host || !host.isConnected;
    ensureHost();
    if (rootEl) rootEl.style.display = "block";
    if (firstTime) attachObservers();
    renderContent();
    announce(currentData.reason || currentData.rankLabel || "Webx comparison overlay ready");
  }

  function destroy() {
    if (rafId) cancelAnimationFrame(rafId);
    if (mutTimer) clearTimeout(mutTimer);
    if (mutObs) { mutObs.disconnect(); mutObs = null; }
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("focusin", onFocusIn, true);
    window.removeEventListener("blur", onWindowBlur, true);
    window.removeEventListener("scroll", scheduleGeometrySync, true);
    window.removeEventListener("resize", scheduleGeometrySync);
    if (host) {
      try { if (typeof host.hidePopover === "function") host.hidePopover(); } catch (_e) { }
      host.remove();
      host = null;
      shadow = null;
      rootEl = null;
      liveEl = null;
    }
    currentData = null;
  }

  window.__webxOverlay = {
    render,
    restore,
    toggle,
    destroy,
    getHostAttr: () => HOST_ATTR,
    isMounted: () => Boolean(host && host.isConnected),
    isHidden: () => hiddenByUser,
    getLastAnnouncement: () => (liveEl ? liveEl.textContent || "" : ""),
    getBadgeBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".card-badge-wrap")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    getFocusableCount: () => (rootEl ? rootEl.querySelectorAll("button, input, [tabindex]").length : 0),
    setFocusMode: (enabled, mainEl) => {
      const nextData = Object.assign({}, currentData || {}, {
        focusMode: Boolean(enabled),
        focusMainElement: mainEl || (currentData && currentData.focusMainElement) || null,
      });
      if (enabled && (!host || !host.isConnected)) {
        render(nextData);
      } else {
        currentData = nextData;
        lastRenderedData = currentData;
        if (host && host.isConnected) renderContent();
      }
      return Boolean(enabled);
    },
    isFocusModeActive: () => Boolean(host && host.isConnected && !hiddenByUser && currentData && currentData.focusMode),
    getEvidenceBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".evidence-box")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    getTrapBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".trap-badge-wrap")).map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent || "", left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        })
        : [],
    getFilledBoxes: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".filled-box")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        })
        : [],
    setExplainTooltip: (tip) => {
      const nextData = Object.assign({}, currentData || {}, { explainTooltip: tip || null });
      if (tip && (!host || !host.isConnected)) {
        render(nextData);
      } else {
        currentData = nextData;
        lastRenderedData = currentData;
        if (host && host.isConnected) renderContent();
      }
      if (tip) {
        announce([tip.typeLabel, tip.line1, tip.line2].filter(Boolean).join(". "));
      }
      return Boolean(tip);
    },
    clearExplainTooltip: () => {
      if (!currentData || !currentData.explainTooltip) return false;
      currentData = Object.assign({}, currentData, { explainTooltip: null });
      lastRenderedData = currentData;
      if (host && host.isConnected) renderContent();
      return true;
    },
    getExplainTooltip: () => {
      if (!rootEl) return null;
      const card = rootEl.querySelector(".explain-card");
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return {
        text: card.textContent || "",
        line1: (card.querySelector(".explain-line1") || {}).textContent || "",
        line2: (card.querySelector(".explain-line2") || {}).textContent || "",
        badges: Array.from(card.querySelectorAll(".explain-badge")).map((b) => b.textContent || ""),
        hasCleanLinkButton: Boolean(card.querySelector(".explain-copy-btn")),
        hasSpeakButton: Boolean(card.querySelector(".explain-speak-btn")),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    },
    clickExplainSpeak: () => {
      if (!rootEl) return false;
      const btn = rootEl.querySelector(".explain-speak-btn");
      if (!btn) return false;
      btn.click();
      return true;
    },
    getDraftBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".draft-badge-wrap")).map((el) => el.textContent || "")
        : [],
    getHealedBadges: () =>
      rootEl
        ? Array.from(rootEl.querySelectorAll(".healed-badge-wrap")).map((el) => el.textContent || "")
        : [],
    renderTableViewer: (tableData) => {
      if (!tableData) return false;
      render({ tableViewer: tableData, reason: `Table Ripper (${tableData.rowCount || (tableData.rows ? tableData.rows.length : 0)} rows)` });
      return true;
    },
    getTableViewer: () => {
      if (!rootEl) return null;
      const tv = rootEl.querySelector(".table-viewer-tray");
      if (!tv) return null;
      return {
        title: (tv.querySelector(".tray-head span") || {}).textContent || "",
        headers: Array.from(tv.querySelectorAll("thead th")).map((th) => th.textContent || ""),
        rowCount: tv.querySelectorAll("tbody tr").length,
      };
    },
  };

  const isLocalTestHost = typeof location !== "undefined" && (location.hostname === "127.0.0.1" || location.hostname === "localhost");
  if (isLocalTestHost) {
    document.addEventListener("__webx_overlay_req", () => {
      const method = document.documentElement.getAttribute("data-webx-method");
      const argsRaw = document.documentElement.getAttribute("data-webx-args");
      let args;
      if (argsRaw) {
        try { args = JSON.parse(argsRaw); } catch (_e) { args = argsRaw; }
      }
      const api = window.__webxOverlay;
      if (api && typeof api[method] === "function") {
        const res = args !== undefined ? api[method](args) : api[method]();
        document.documentElement.setAttribute("data-webx-res", JSON.stringify(res !== undefined ? res : null));
      }
    });
  }
})();

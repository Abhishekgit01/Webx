/* Webx Everyday Superpowers Closed-Shadow-DOM UI Host.
 * Zero host DOM mutation, zero dynamic code, createElement + textContent only.
 * All interactive buttons >= 44x44px. White + Precision Emerald + Deep Slate tokens.
 */
(function (global) {
  "use strict";

  if (global.__webxSuperpowersUI) return;

  let hostEl = null;
  let shadowRoot = null;
  let layerEl = null;

  const CSS_TEXT = `
    :host { all: initial; }
    .wx-sp-layer {
      position: fixed; inset: 0; pointer-events: none; z-index: 2147483645;
      font-family: "Noto Sans", system-ui, -apple-system, sans-serif; color: #0F172A;
    }
    .wx-sp-card {
      pointer-events: auto; position: fixed; width: 320px; max-width: calc(100vw - 24px);
      background: rgba(255, 255, 255, 0.96); backdrop-filter: blur(14px);
      border: 1px solid #CBD5E1; border-radius: 14px; padding: 14px;
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.22);
      display: flex; flex-direction: column; gap: 8px;
    }
    .wx-sp-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .wx-sp-title { margin: 0; font-size: 14px; font-weight: 700; color: #0F172A; }
    .wx-sp-badge {
      display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px;
      border-radius: 999px; background: #ECFDF5; color: #059669; border: 1px solid #A7F3D0;
    }
    .wx-sp-list { margin: 0; padding-left: 16px; font-size: 12px; line-height: 1.45; color: #334155; }
    .wx-sp-meta { font-size: 11px; color: #64748B; }
    .wx-sp-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .wx-sp-btn {
      min-height: 44px; min-width: 44px; padding: 8px 14px; border-radius: 10px;
      border: 1px solid #CBD5E1; background: #FFFFFF; color: #0F172A;
      font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .wx-sp-btn-primary { background: #059669; color: #FFFFFF; border-color: #059669; }
    .wx-sp-btn-dark { background: #0F172A; color: #FFFFFF; border-color: #0F172A; }
    .wx-sp-num-badge {
      pointer-events: none; position: fixed; z-index: 2147483646;
      min-width: 22px; height: 20px; padding: 0 5px; border-radius: 6px;
      background: #059669; color: #FFFFFF; border: 1.5px solid #FFFFFF;
      font-size: 11px; font-weight: 800; display: inline-flex; align-items: center;
      justify-content: center; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.35);
    }
    .wx-sp-num-hud {
      pointer-events: auto; position: fixed; top: 14px; left: 50%; transform: translateX(-50%);
      background: #0F172A; color: #FFFFFF; padding: 8px 14px; border-radius: 999px;
      font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 10px;
      box-shadow: 0 10px 26px rgba(15, 23, 42, 0.35);
    }
    .wx-sp-notice {
      pointer-events: none; position: fixed; top: 64px; left: 50%; transform: translateX(-50%);
      max-width: min(420px, calc(100vw - 32px)); padding: 10px 16px; border-radius: 12px;
      background: #0F172A; color: #FFFFFF; border: 1px solid #334155;
      font-size: 12px; font-weight: 600; line-height: 1.4; text-align: center;
      box-shadow: 0 12px 30px rgba(15, 23, 42, 0.38);
    }
    .wx-sp-unit-pill {
      pointer-events: none; position: fixed; z-index: 2147483644;
      padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700;
      background: #ECFDF5; color: #065F46; border: 1px solid #34D399;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.14);
    }
    .wx-sp-hopper {
      pointer-events: auto; position: fixed; right: 16px; bottom: 16px; width: 320px;
      max-height: 70vh; overflow: auto;
      background: rgba(255, 255, 255, 0.97); backdrop-filter: blur(14px);
      border: 1px solid #CBD5E1; border-radius: 14px; padding: 12px;
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.22);
      display: flex; flex-direction: column; gap: 8px;
    }
    .wx-sp-hop-item {
      border: 1px solid #E2E8F0; border-radius: 10px; padding: 8px;
      display: flex; flex-direction: column; gap: 4px; background: #F8FAFC;
    }
    .wx-sp-hop-text { font-size: 12px; color: #0F172A; word-break: break-word; }
    .wx-sp-chips { display: flex; flex-wrap: wrap; gap: 4px; }
    .wx-sp-chip {
      font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 999px;
      background: #E2E8F0; color: #0F172A;
    }
    .wx-sp-comfort {
      pointer-events: auto; position: fixed; inset: 16px; overflow: auto;
      border-radius: 16px; padding: 24px; border: 1px solid #CBD5E1;
      box-shadow: 0 24px 60px rgba(15, 23, 42, 0.35);
      display: flex; flex-direction: column; gap: 14px;
    }
    .wx-sp-comfort[data-theme="light"] { background: #FFFFFF; color: #0F172A; }
    .wx-sp-comfort[data-theme="dark"] { background: #0F172A; color: #F8FAFC; border-color: #334155; }
    .wx-sp-comfort[data-theme="sepia"] { background: #FBF5E9; color: #2D2418; border-color: #E5D5B8; }
    .wx-sp-comfort-body { max-width: 72ch; margin: 0 auto; line-height: 1.65; }
    .wx-sp-comfort-body.is-dyslexia { letter-spacing: 0.06em; word-spacing: 0.14em; line-height: 1.9; }
    .wx-sp-comfort-toolbar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      padding-bottom: 12px; border-bottom: 1px solid rgba(148, 163, 184, 0.35);
    }
    .wx-sp-slider { min-height: 44px; accent-color: #059669; }
  `;

  function ensureLayer() {
    if (layerEl && hostEl && hostEl.isConnected) return layerEl;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-wx-sp", "1");
    shadowRoot = hostEl.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS_TEXT;
    layerEl = document.createElement("div");
    layerEl.className = "wx-sp-layer";
    shadowRoot.appendChild(style);
    shadowRoot.appendChild(layerEl);
    (document.documentElement || document.body).appendChild(hostEl);
    return layerEl;
  }

  function makeBtn(label, cls, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `wx-sp-btn ${cls || ""}`.trim();
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  let peekBox = null;
  function clearLinkPeek() {
    if (peekBox) {
      peekBox.remove();
      peekBox = null;
    }
  }

  function showLinkPeek(data, pos, handlers = {}) {
    const layer = ensureLayer();
    clearLinkPeek();
    const card = document.createElement("section");
    card.className = "wx-sp-card";
    card.setAttribute("data-testid", "wx-link-peek");
    const left = Math.max(12, Math.min(window.innerWidth - 336, (pos && pos.x) || 24));
    const top = Math.max(12, Math.min(window.innerHeight - 260, ((pos && pos.y) || 80) + 14));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;

    const head = document.createElement("div");
    head.className = "wx-sp-head";
    const h3 = document.createElement("h3");
    h3.className = "wx-sp-title";
    h3.textContent = (data && data.title) || "Link Preview";
    const badge = document.createElement("span");
    badge.className = "wx-sp-badge";
    badge.textContent = (data && data.safety) || "Preview";
    head.appendChild(h3);
    head.appendChild(badge);
    card.appendChild(head);

    const meta = document.createElement("div");
    meta.className = "wx-sp-meta";
    meta.textContent = `${(data && data.hostname) || ""} · ~${(data && data.read_time_min) || 1} min read`;
    card.appendChild(meta);

    const ul = document.createElement("ul");
    ul.className = "wx-sp-list";
    const bullets = Array.isArray(data && data.bullets) ? data.bullets.slice(0, 3) : ["Loading preview…"];
    for (const b of bullets) {
      const li = document.createElement("li");
      li.textContent = String(b || "");
      ul.appendChild(li);
    }
    card.appendChild(ul);

    const actions = document.createElement("div");
    actions.className = "wx-sp-actions";
    actions.appendChild(makeBtn("Open tab", "wx-sp-btn-primary", () => {
      clearLinkPeek();
      if (handlers.onOpen && data && data.url) handlers.onOpen(data.url);
    }));
    actions.appendChild(makeBtn("Close", "", clearLinkPeek));
    card.appendChild(actions);

    layer.appendChild(card);
    peekBox = card;
  }

  let noticeEl = null;
  let noticeTimer = 0;
  function showNotice(text, ms = 3200) {
    const msg = String(text || "").trim();
    if (!msg) return false;
    ensureLayer();
    if (noticeEl) noticeEl.remove();
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeEl = document.createElement("div");
    noticeEl.className = "wx-sp-notice";
    noticeEl.setAttribute("role", "status");
    noticeEl.textContent = msg;
    layerEl.appendChild(noticeEl);
    noticeTimer = setTimeout(() => {
      if (noticeEl) noticeEl.remove();
      noticeEl = null;
      noticeTimer = 0;
    }, Math.max(1200, Number(ms) || 3200));
    return true;
  }

  let numbersContainer = null;
  function clearClickNumbers() {
    if (numbersContainer) {
      numbersContainer.remove();
      numbersContainer = null;
    }
  }

  function showClickNumbers(targets, bufferText, onExit) {
    const layer = ensureLayer();
    clearClickNumbers();
    const wrap = document.createElement("div");
    wrap.setAttribute("data-testid", "wx-click-numbers");

    const hud = document.createElement("div");
    hud.className = "wx-sp-num-hud";
    const hudLabel = document.createElement("span");
    hudLabel.textContent = bufferText
      ? `Click #${bufferText} (Enter to click · Esc to exit)`
      : `Numbered Click Mode (${targets.length} targets) · Type digits + Enter`;
    hud.appendChild(hudLabel);
    hud.appendChild(makeBtn("Exit", "wx-sp-btn-primary", () => {
      clearClickNumbers();
      if (onExit) onExit();
    }));
    wrap.appendChild(hud);

    targets.forEach((t, idx) => {
      const rect = t.getBoundingClientRect();
      const b = document.createElement("span");
      b.className = "wx-sp-num-badge";
      b.textContent = String(idx + 1);
      b.style.left = `${Math.max(2, Math.min(window.innerWidth - 28, rect.left))}px`;
      b.style.top = `${Math.max(2, Math.min(window.innerHeight - 24, rect.top))}px`;
      wrap.appendChild(b);
    });

    layer.appendChild(wrap);
    numbersContainer = wrap;
  }

  let unitContainer = null;
  function clearUnitPrices() {
    if (unitContainer) {
      unitContainer.remove();
      unitContainer = null;
    }
  }

  function showUnitPrices(entries) {
    const layer = ensureLayer();
    clearUnitPrices();
    if (!entries || !entries.length) return;
    const wrap = document.createElement("div");
    wrap.setAttribute("data-testid", "wx-unit-prices");
    for (const item of entries) {
      const r = item.el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const pill = document.createElement("span");
      pill.className = "wx-sp-unit-pill";
      pill.textContent = item.label;
      pill.style.left = `${Math.max(4, Math.min(window.innerWidth - 110, r.right - 90))}px`;
      pill.style.top = `${Math.max(4, Math.min(window.innerHeight - 24, r.top - 10))}px`;
      wrap.appendChild(pill);
    }
    layer.appendChild(wrap);
    unitContainer = wrap;
  }

  let hopperBox = null;
  function clearHopper() {
    if (hopperBox) {
      hopperBox.remove();
      hopperBox = null;
    }
  }

  function showHopper(items, handlers = {}) {
    const layer = ensureLayer();
    clearHopper();
    const box = document.createElement("section");
    box.className = "wx-sp-hopper";
    box.setAttribute("data-testid", "wx-clip-hopper");

    const head = document.createElement("div");
    head.className = "wx-sp-head";
    const h3 = document.createElement("h3");
    h3.className = "wx-sp-title";
    h3.textContent = `Clip Hopper (${items.length}/12)`;
    head.appendChild(h3);
    const btnRow = document.createElement("div");
    btnRow.className = "wx-sp-actions";
    btnRow.appendChild(makeBtn("Stack", "wx-sp-btn-primary", () => handlers.onStack && handlers.onStack()));
    btnRow.appendChild(makeBtn("Close", "", clearHopper));
    head.appendChild(btnRow);
    box.appendChild(head);

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "wx-sp-meta";
      empty.textContent = "Select text and click Stack (or Alt+Shift+C) to queue up to 12 clips.";
      box.appendChild(empty);
    } else {
      items.forEach((it, idx) => {
        const row = document.createElement("div");
        row.className = "wx-sp-hop-item";
        const txt = document.createElement("div");
        txt.className = "wx-sp-hop-text";
        txt.textContent = String(it.text || "").slice(0, 140);
        row.appendChild(txt);
        if (Array.isArray(it.chips) && it.chips.length) {
          const chips = document.createElement("div");
          chips.className = "wx-sp-chips";
          for (const c of it.chips.slice(0, 4)) {
            const sp = document.createElement("span");
            sp.className = "wx-sp-chip";
            sp.textContent = `${c.type}: ${c.value}`;
            chips.appendChild(sp);
          }
          row.appendChild(chips);
        }
        const acts = document.createElement("div");
        acts.className = "wx-sp-actions";
        acts.appendChild(makeBtn("Paste into input", "wx-sp-btn-dark", () => handlers.onPaste && handlers.onPaste(idx)));
        acts.appendChild(makeBtn("Drop", "", () => handlers.onRemove && handlers.onRemove(idx)));
        row.appendChild(acts);
        box.appendChild(row);
      });
    }

    layer.appendChild(box);
    hopperBox = box;
  }

  let comfortBox = null;
  function clearComfortLens() {
    if (comfortBox) {
      comfortBox.remove();
      comfortBox = null;
    }
  }

  function showComfortLens(article, onClose) {
    const layer = ensureLayer();
    clearComfortLens();
    const box = document.createElement("section");
    box.className = "wx-sp-comfort";
    box.setAttribute("data-theme", "light");
    box.setAttribute("data-testid", "wx-comfort-lens");

    let fontSize = 18;
    let dyslexia = false;

    const toolbar = document.createElement("div");
    toolbar.className = "wx-sp-comfort-toolbar";
    const titleSpan = document.createElement("strong");
    titleSpan.textContent = "Comfort Lens";
    toolbar.appendChild(titleSpan);

    for (const theme of ["light", "dark", "sepia"]) {
      toolbar.appendChild(makeBtn(theme.charAt(0).toUpperCase() + theme.slice(1), "", () => {
        box.setAttribute("data-theme", theme);
      }));
    }

    const sizeSlider = document.createElement("input");
    sizeSlider.type = "range";
    sizeSlider.min = "14";
    sizeSlider.max = "26";
    sizeSlider.value = String(fontSize);
    sizeSlider.className = "wx-sp-slider";
    sizeSlider.setAttribute("aria-label", "Font size");
    toolbar.appendChild(sizeSlider);

    const dysBtn = makeBtn("Dyslexia Spacing", "", () => {
      dyslexia = !dyslexia;
      body.classList.toggle("is-dyslexia", dyslexia);
    });
    toolbar.appendChild(dysBtn);

    toolbar.appendChild(makeBtn("Restore Page", "wx-sp-btn-primary", () => {
      clearComfortLens();
      if (onClose) onClose();
    }));
    box.appendChild(toolbar);

    const body = document.createElement("article");
    body.className = "wx-sp-comfort-body";
    body.style.fontSize = `${fontSize}px`;
    sizeSlider.addEventListener("input", () => {
      fontSize = Number(sizeSlider.value || 18);
      body.style.fontSize = `${fontSize}px`;
    });

    const h1 = document.createElement("h1");
    h1.textContent = (article && article.title) || document.title || "Article";
    body.appendChild(h1);

    const paras = Array.isArray(article && article.paragraphs) ? article.paragraphs : [];
    for (const pText of paras) {
      const p = document.createElement("p");
      p.textContent = pText;
      body.appendChild(p);
    }

    box.appendChild(body);
    layer.appendChild(box);
    comfortBox = box;
  }

  function destroyAll() {
    clearLinkPeek();
    clearClickNumbers();
    clearUnitPrices();
    clearHopper();
    clearComfortLens();
  }

  global.__webxSuperpowersUI = {
    showNotice,
    showLinkPeek,
    clearLinkPeek,
    showClickNumbers,
    clearClickNumbers,
    showUnitPrices,
    clearUnitPrices,
    showHopper,
    clearHopper,
    showComfortLens,
    clearComfortLens,
    isComfortOpen: () => Boolean(comfortBox && comfortBox.isConnected),
    isHopperOpen: () => Boolean(hopperBox && hopperBox.isConnected),
    destroyAll,
  };
})(typeof window !== "undefined" ? window : globalThis);

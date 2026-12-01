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
    [hidden] { display: none !important; }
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
    .wx-sp-prereq-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
      padding: 8px 12px; border-radius: 12px;
      background: rgba(5, 150, 105, 0.08); border: 1px solid rgba(5, 150, 105, 0.25);
    }
    .wx-sp-prereq-label { font-size: 11px; font-weight: 700; color: #059669; margin-right: 4px; }
    .wx-sp-prereq-chip {
      min-height: 32px; padding: 4px 10px; border-radius: 999px;
      border: 1px solid rgba(5, 150, 105, 0.4); background: rgba(255, 255, 255, 0.92);
      color: #0F172A; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .wx-sp-prereq-chip.is-learned {
      opacity: 0.55; border-style: dashed; text-decoration: line-through;
    }
    .webx-prereq-term {
      display: inline; padding: 0 4px; margin: 0 1px; border: none; border-radius: 4px;
      border-bottom: 2px solid #059669; background: rgba(16, 185, 129, 0.14);
      color: inherit; font: inherit; font-weight: 600; cursor: pointer;
    }
    .webx-prereq-term.is-learned {
      border-bottom-color: rgba(148, 163, 184, 0.6); background: rgba(148, 163, 184, 0.12);
      font-weight: inherit;
    }
    .wx-sp-prereq-card {
      position: fixed; right: 28px; bottom: 28px; width: min(360px, calc(100vw - 56px));
      max-height: 70vh; overflow: auto; z-index: 2147483647;
      background: #FFFFFF; color: #0F172A; border: 1px solid #CBD5E1; border-radius: 14px;
      padding: 14px; box-shadow: 0 20px 44px rgba(15, 23, 42, 0.28);
      display: flex; flex-direction: column; gap: 10px;
    }
    .wx-sp-comfort[data-theme="dark"] .wx-sp-prereq-card {
      background: #1E293B; color: #F8FAFC; border-color: #334155;
    }
    .wx-sp-comfort[data-theme="sepia"] .wx-sp-prereq-card {
      background: #FFFDF7; color: #2D2418; border-color: #D6C3A3;
    }
    .wx-sp-prereq-crumbs {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 11px;
    }
    .wx-sp-prereq-crumb {
      border: none; background: transparent; padding: 2px 4px; border-radius: 4px;
      color: #059669; font-size: 11px; font-weight: 700; cursor: pointer;
    }
    .wx-sp-prereq-crumb[aria-current="step"] { color: inherit; cursor: default; }
    .wx-sp-prereq-analogy {
      font-size: 12px; line-height: 1.45; padding: 8px 10px; border-radius: 8px;
      background: rgba(5, 150, 105, 0.08); border-left: 3px solid #059669;
    }
    .wx-sp-prereq-deeper { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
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
    let learnFirstOn = false;
    const learnedTerms = new Set();
    const explainCache = new Map();
    let prereqConcepts = [];
    let conceptStack = [];

    const articleTitle = (article && article.title) || document.title || "Article";
    const paras = Array.isArray(article && article.paragraphs) ? article.paragraphs : [];
    const articleFullText = paras.join(" ");

    function sendBgMessage(type, payload) {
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

    const i18nSp = typeof window !== "undefined" ? window.__webxI18n : null;
    const tSp = (k, fb) => (i18nSp && typeof i18nSp.t === "function" ? i18nSp.t(k) : fb);

    const toolbar = document.createElement("div");
    toolbar.className = "wx-sp-comfort-toolbar";
    const titleSpan = document.createElement("strong");
    titleSpan.textContent = tSp("comfort_lens", "Comfort Lens");
    toolbar.appendChild(titleSpan);

    for (const theme of ["light", "dark", "sepia"]) {
      toolbar.appendChild(makeBtn(tSp(theme, theme.charAt(0).toUpperCase() + theme.slice(1)), "", () => {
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

    const dysBtn = makeBtn(tSp("dyslexia_spacing", "Dyslexia Spacing"), "", () => {
      dyslexia = !dyslexia;
      body.classList.toggle("is-dyslexia", dyslexia);
    });
    toolbar.appendChild(dysBtn);

    const learnBtn = makeBtn(tSp("learn_first", "Learn First"), "", () => {
      toggleLearnFirst();
    });
    learnBtn.setAttribute("aria-pressed", "false");
    toolbar.appendChild(learnBtn);

    toolbar.appendChild(makeBtn(tSp("restore_page", "Restore Page"), "wx-sp-btn-primary", () => {
      clearComfortLens();
      if (onClose) onClose();
    }));
    box.appendChild(toolbar);

    const chipBar = document.createElement("div");
    chipBar.className = "wx-sp-prereq-bar";
    chipBar.hidden = true;
    box.appendChild(chipBar);

    const graphMount = document.createElement("div");
    graphMount.hidden = true;
    box.appendChild(graphMount);

    const body = document.createElement("article");
    body.className = "wx-sp-comfort-body";
    body.style.fontSize = `${fontSize}px`;
    sizeSlider.addEventListener("input", () => {
      fontSize = Number(sizeSlider.value || 18);
      body.style.fontSize = `${fontSize}px`;
    });

    const h1 = document.createElement("h1");
    h1.textContent = articleTitle;
    body.appendChild(h1);

    for (const pText of paras) {
      const p = document.createElement("p");
      p.textContent = pText;
      body.appendChild(p);
    }

    const conceptCard = document.createElement("aside");
    conceptCard.className = "wx-sp-prereq-card";
    conceptCard.setAttribute("data-testid", "wx-prereq-card");
    conceptCard.hidden = true;

    function unwrapHighlights() {
      const buttons = body.querySelectorAll("button.webx-prereq-term");
      for (const btn of buttons) {
        const txt = document.createTextNode(btn.textContent || "");
        if (btn.parentNode) btn.parentNode.replaceChild(txt, btn);
      }
      body.normalize();
    }

    function escapeRegex(str) {
      return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function highlightFirstTerms(concepts) {
      unwrapHighlights();
      for (const c of concepts) {
        const term = String((c && c.term) || "").trim();
        if (!term) continue;
        const re = new RegExp(`\\b${escapeRegex(term)}\\b`, "i");
        const pNodes = body.querySelectorAll("p");
        let matched = false;
        for (const p of pNodes) {
          if (matched) break;
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            if (node.parentElement && node.parentElement.classList.contains("webx-prereq-term")) {
              node = walker.nextNode();
              continue;
            }
            const m = re.exec(node.nodeValue || "");
            if (m && typeof m.index === "number") {
              const range = document.createRange();
              range.setStart(node, m.index);
              range.setEnd(node, m.index + m[0].length);
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "webx-prereq-term";
              btn.dataset.term = term;
              if (learnedTerms.has(term.toLowerCase())) btn.classList.add("is-learned");
              btn.textContent = m[0];
              const snippet = (p.textContent || "").slice(0, 320);
              btn.addEventListener("click", () => {
                openTermRoot(term, snippet);
              });
              range.deleteContents();
              range.insertNode(btn);
              matched = true;
              break;
            }
            node = walker.nextNode();
          }
        }
      }
    }

    function renderChipBar() {
      chipBar.textContent = "";
      if (!learnFirstOn) {
        chipBar.hidden = true;
        return;
      }
      chipBar.hidden = false;
      const lbl = document.createElement("span");
      lbl.className = "wx-sp-prereq-label";
      lbl.textContent = "Learn First:";
      chipBar.appendChild(lbl);

      if (!prereqConcepts.length) {
        const note = document.createElement("span");
        note.className = "wx-sp-meta";
        note.textContent = "No prerequisite terms detected.";
        chipBar.appendChild(note);
        return;
      }
      for (const c of prereqConcepts) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "wx-sp-prereq-chip";
        if (learnedTerms.has(String(c.term || "").toLowerCase())) chip.classList.add("is-learned");
        chip.textContent = c.term;
        chip.title = c.one_liner || c.term;
        chip.addEventListener("click", () => openTermRoot(c.term, c.one_liner || articleFullText.slice(0, 320)));
        chipBar.appendChild(chip);
      }
    }

    function syncLearnedState() {
      for (const btn of body.querySelectorAll("button.webx-prereq-term")) {
        const t = String(btn.dataset.term || "").toLowerCase();
        btn.classList.toggle("is-learned", learnedTerms.has(t));
      }
      for (const chip of chipBar.querySelectorAll("button.wx-sp-prereq-chip")) {
        const t = String(chip.textContent || "").toLowerCase();
        chip.classList.toggle("is-learned", learnedTerms.has(t));
      }
    }

    async function loadAndRenderCurrentCrumb() {
      if (!conceptStack.length) {
        conceptCard.hidden = true;
        return;
      }
      const current = conceptStack[conceptStack.length - 1];
      conceptCard.hidden = false;
      conceptCard.textContent = "";

      const head = document.createElement("div");
      head.className = "wx-sp-head";
      const crumbs = document.createElement("nav");
      crumbs.className = "wx-sp-prereq-crumbs";
      crumbs.setAttribute("aria-label", "Concept breadcrumb");

      const rootBtn = document.createElement("button");
      rootBtn.type = "button";
      rootBtn.className = "wx-sp-prereq-crumb";
      rootBtn.textContent = "Article";
      rootBtn.addEventListener("click", () => {
        conceptStack = [];
        conceptCard.hidden = true;
      });
      crumbs.appendChild(rootBtn);

      conceptStack.forEach((item, idx) => {
        const sep = document.createElement("span");
        sep.textContent = " → ";
        crumbs.appendChild(sep);
        const cb = document.createElement("button");
        cb.type = "button";
        cb.className = "wx-sp-prereq-crumb";
        cb.textContent = item.term;
        if (idx === conceptStack.length - 1) {
          cb.setAttribute("aria-current", "step");
        } else {
          cb.addEventListener("click", () => {
            conceptStack = conceptStack.slice(0, idx + 1);
            loadAndRenderCurrentCrumb();
          });
        }
        crumbs.appendChild(cb);
      });
      head.appendChild(crumbs);

      const closeBtn = makeBtn("✕", "", () => {
        conceptStack = [];
        conceptCard.hidden = true;
      });
      closeBtn.setAttribute("aria-label", "Close concept card");
      head.appendChild(closeBtn);
      conceptCard.appendChild(head);

      const h3 = document.createElement("h3");
      h3.className = "wx-sp-title";
      h3.textContent = current.term;
      conceptCard.appendChild(h3);

      const cacheKey = `${current.term.toLowerCase()}::${(current.parentTopic || "").toLowerCase()}`;
      let detail = explainCache.get(cacheKey);
      if (!detail) {
        const loading = document.createElement("div");
        loading.className = "wx-sp-meta";
        loading.textContent = `Explaining "${current.term}"…`;
        conceptCard.appendChild(loading);

        const res = await sendBgMessage("prereq:explain", {
          term: current.term,
          parent_topic: current.parentTopic || articleTitle,
          context_snippet: current.snippet || articleFullText.slice(0, 320),
        });
        if (!conceptStack.length || conceptStack[conceptStack.length - 1] !== current) return;
        loading.remove();
        detail = (res && res.ok) ? res : {
          ok: true,
          term: current.term,
          explanation: `${current.term} is a key prerequisite concept for understanding ${current.parentTopic || articleTitle}.`,
          analogy: `Think of ${current.term} as a foundational building block you learn before the advanced topic.`,
          deeper_prereqs: [],
        };
        explainCache.set(cacheKey, detail);
      }

      const expP = document.createElement("div");
      expP.style.fontSize = "13px";
      expP.style.lineHeight = "1.5";
      expP.textContent = detail.explanation || "";
      conceptCard.appendChild(expP);

      if (detail.analogy) {
        const ana = document.createElement("div");
        ana.className = "wx-sp-prereq-analogy";
        ana.textContent = `Analogy: ${detail.analogy}`;
        conceptCard.appendChild(ana);
      }

      const actions = document.createElement("div");
      actions.className = "wx-sp-actions";
      actions.appendChild(makeBtn("🔊 Listen", "", async () => {
        const spoken = `${current.term}. ${detail.explanation || ""} ${detail.analogy || ""}`.trim();
        const ttsRes = await sendBgMessage("voice:speak", { text: spoken, voice: "Juno" });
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
            u.rate = 1.18;
            speechSynthesis.speak(u);
          } catch (_e) { }
        }
      }));
      actions.appendChild(makeBtn("Got it ✓", "wx-sp-btn-primary", () => {
        learnedTerms.add(current.term.toLowerCase());
        syncLearnedState();
        conceptStack.pop();
        if (conceptStack.length) loadAndRenderCurrentCrumb();
        else conceptCard.hidden = true;
      }));
      conceptCard.appendChild(actions);

      const deeper = Array.isArray(detail.deeper_prereqs) ? detail.deeper_prereqs.filter(Boolean) : [];
      if (deeper.length && conceptStack.length < 4) {
        const deeperRow = document.createElement("div");
        deeperRow.className = "wx-sp-prereq-deeper";
        const dLbl = document.createElement("span");
        dLbl.className = "wx-sp-meta";
        dLbl.textContent = "Deeper prereqs:";
        deeperRow.appendChild(dLbl);
        for (const dt of deeper) {
          const dChip = document.createElement("button");
          dChip.type = "button";
          dChip.className = "wx-sp-prereq-chip";
          dChip.textContent = dt;
          dChip.addEventListener("click", () => {
            if (conceptStack.length >= 4) return;
            conceptStack.push({
              term: dt,
              parentTopic: current.term,
              snippet: detail.explanation || "",
            });
            loadAndRenderCurrentCrumb();
          });
          deeperRow.appendChild(dChip);
        }
        conceptCard.appendChild(deeperRow);
      }
    }

    function openTermRoot(term, snippet) {
      conceptStack = [{
        term,
        parentTopic: articleTitle,
        snippet: snippet || articleFullText.slice(0, 320),
      }];
      loadAndRenderCurrentCrumb();
    }

    async function toggleLearnFirst() {
      learnFirstOn = !learnFirstOn;
      learnBtn.setAttribute("aria-pressed", String(learnFirstOn));
      learnBtn.classList.toggle("wx-sp-btn-primary", learnFirstOn);
      if (!learnFirstOn) {
        chipBar.hidden = true;
        graphMount.hidden = true;
        conceptCard.hidden = true;
        conceptStack = [];
        unwrapHighlights();
        return;
      }
      if (global.__webxPrereqGraph && typeof global.__webxPrereqGraph.renderInContainer === "function") {
        graphMount.hidden = false;
        if (!graphMount.firstChild) {
          global.__webxPrereqGraph.renderInContainer({
            container: graphMount,
            title: articleTitle,
            url: typeof location !== "undefined" ? location.href : "",
            text: articleFullText.slice(0, 4500),
            onClose: () => {
              graphMount.hidden = true;
            },
          });
        }
      }
      chipBar.hidden = false;
      chipBar.textContent = "";
      const loading = document.createElement("span");
      loading.className = "wx-sp-meta";
      loading.textContent = "Extracting prerequisite concepts…";
      chipBar.appendChild(loading);

      if (!prereqConcepts.length) {
        const res = await sendBgMessage("prereq:extract", {
          title: articleTitle,
          text: articleFullText.slice(0, 4500),
        });
        if (!learnFirstOn) return;
        if (res && res.ok && Array.isArray(res.concepts) && res.concepts.length) {
          prereqConcepts = res.concepts;
        } else {
          // Deterministic client-side fallback if bridge is offline
          const matches = articleFullText.match(/\b[A-Z][a-zA-Z0-9-]{3,}(?:\s+[A-Z][a-zA-Z0-9-]{2,})?\b/g) || [];
          const seen = new Set();
          prereqConcepts = [];
          for (const m of matches) {
            const lm = m.toLowerCase();
            if (!seen.has(lm) && !articleTitle.toLowerCase().includes(lm)) {
              seen.add(lm);
              prereqConcepts.push({ term: m, level: 1, one_liner: `Key term: ${m}` });
              if (prereqConcepts.length >= 6) break;
            }
          }
        }
      }
      renderChipBar();
      highlightFirstTerms(prereqConcepts);
    }

    box.appendChild(body);
    box.appendChild(conceptCard);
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

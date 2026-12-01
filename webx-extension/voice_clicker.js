/* Webx Universal Hands-Free Voice Clicker & Set-of-Mark Overlay.
 * Strictly renders inside Closed Shadow DOM (window.__webxLensCanvas), ZERO innerHTML/outerHTML/eval.
 * Every click & non-GET submit passes through WebxPolicy.PolicyGate.
 */
(function (root) {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (root.__webxVoiceClicker && root.__webxVoiceClicker._initialized) return;

  const INTERACTIVE_SELECTOR = [
    "a[href]",
    "button",
    "input:not([type='hidden'])",
    "textarea",
    "select",
    "summary",
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
    "ytd-thumbnail a",
    "ytd-video-renderer a#video-title",
  ].join(", ");

  const ORDINAL_MAP = {
    first: 0, "1st": 0, one: 0,
    second: 1, "2nd": 1, two: 1,
    third: 2, "3rd": 2, three: 2,
    fourth: 3, "4th": 3, four: 3,
    fifth: 4, "5th": 4, five: 4,
    sixth: 5, "6th": 5, six: 5,
    last: -1,
  };

  let numbersVisible = false;
  let lastCatalog = [];
  let escBound = false;

  function norm(s) {
    return String(s === undefined || s === null ? "" : s).replace(/\s+/g, " ").trim();
  }

  function querySelectorAllDeep(selector, rootNode = document) {
    const results = [];
    const visited = new Set();
    function walk(node) {
      if (!node || visited.has(node)) return;
      visited.add(node);
      if (node.nodeType === 1 && node.matches && node.matches("[data-webx-lens-host],[data-webx-host],[data-webx-cinema-host],[data-webx-compare-host]")) {
        return;
      }
      if (typeof node.querySelectorAll === "function") {
        try {
          const matched = node.querySelectorAll(selector);
          for (const m of matched) results.push(m);
        } catch (_e) {}
        try {
          const all = node.querySelectorAll("*");
          for (const el of all) {
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        } catch (_e) {}
      }
    }
    walk(rootNode);
    return results;
  }

  function computeZone(r, vw, vh) {
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const h = cx < vw * 0.33 ? "left" : (cx > vw * 0.67 ? "right" : "center");
    const v = cy < vh * 0.33 ? "top" : (cy > vh * 0.67 ? "bottom" : "middle");
    return v === "middle" ? "center" : `${v}-${h}`;
  }

  function extractLabel(el) {
    if (!el || el.nodeType !== 1) return "";
    const aria = norm(el.getAttribute && el.getAttribute("aria-label"));
    const title = norm(el.getAttribute && el.getAttribute("title"));
    const tooltip = norm(el.getAttribute && el.getAttribute("data-tooltip"));
    const placeholder = norm(el.getAttribute && el.getAttribute("placeholder"));
    const alt = norm(el.getAttribute && el.getAttribute("alt"));
    const nameAttr = norm(el.getAttribute && el.getAttribute("name"));
    const text = norm(el.innerText || el.textContent || "");
    let labelFor = "";
    if (el.id && document.querySelector) {
      try {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) labelFor = norm(lbl.innerText || lbl.textContent || "");
      } catch (_e) {}
    }
    if (!labelFor && el.closest) {
      const parentLbl = el.closest("label");
      if (parentLbl) labelFor = norm(parentLbl.innerText || parentLbl.textContent || "");
    }
    let childAria = "";
    if (el.querySelector) {
      try {
        const imgEl = el.querySelector("img[alt]");
        if (imgEl) childAria = norm(imgEl.getAttribute("alt"));
        if (!childAria) {
          const svgEl = el.querySelector("svg[aria-label], [aria-label], svg title");
          if (svgEl) {
            childAria = norm(
              (svgEl.getAttribute && svgEl.getAttribute("aria-label")) ||
              svgEl.textContent ||
              ""
            );
          }
        }
      } catch (_e) {}
    }
    const parts = [];
    const seen = new Set();
    for (const candidate of [aria, text, labelFor, title, tooltip, placeholder, alt, childAria, nameAttr, norm(el.value || "")]) {
      if (!candidate) continue;
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(candidate);
      if (parts.join(" ").length >= 90) break;
    }
    return parts.join(" · ").slice(0, 120);
  }

  function isEditableElement(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "textarea") return true;
    if (tag === "input") {
      const t = String(el.getAttribute && el.getAttribute("type") || "text").toLowerCase();
      return !["hidden", "submit", "button", "checkbox", "radio", "reset", "file", "image"].includes(t);
    }
    return Boolean(el.isContentEditable || (el.getAttribute && el.getAttribute("contenteditable") === "true"));
  }

  function indexInteractiveElements(limit = 60) {
    const vw = root.innerWidth || 1280;
    const vh = root.innerHeight || 800;
    const nodes = querySelectorAllDeep(INTERACTIVE_SELECTOR, document);
    const seenEls = new Set();
    const items = [];

    for (const el of nodes) {
      if (!el || seenEls.has(el)) continue;
      if (el.closest && el.closest("[data-webx-lens-host],[data-webx-host],[data-webx-cinema-host],[data-webx-compare-host]")) continue;
      const cs = root.getComputedStyle ? root.getComputedStyle(el) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity || 1) <= 0.05)) continue;
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r || r.width < 8 || r.height < 8) continue;
      if (r.bottom < -40 || r.top > vh + 40 || r.right < -40 || r.left > vw + 40) continue;

      seenEls.add(el);
      const tag = String(el.tagName || "").toLowerCase();
      const role = String((el.getAttribute && el.getAttribute("role")) || (tag === "a" ? "link" : tag === "input" || tag === "textarea" ? "textbox" : tag)).toLowerCase();
      const label = extractLabel(el);
      const placeholder = norm(el.getAttribute && el.getAttribute("placeholder"));
      const aria = norm(el.getAttribute && el.getAttribute("aria-label"));
      const editable = isEditableElement(el);
      const zone = computeZone(r, vw, vh);
      items.push({
        tag,
        role,
        editable,
        label,
        placeholder,
        aria,
        zone,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom },
        el,
      });
    }

    items.sort((a, b) => {
      const rowA = Math.round(a.rect.top / 24);
      const rowB = Math.round(b.rect.top / 24);
      if (rowA !== rowB) return rowA - rowB;
      return a.rect.left - b.rect.left;
    });

    const capped = items.slice(0, limit).map((item, idx) => ({
      id: idx + 1,
      ...item,
    }));
    lastCatalog = capped;
    return capped;
  }

  function getCompactScreenMap(maxItems = 50) {
    const catalog = indexInteractiveElements(maxItems);
    return catalog.map((item) => ({
      id: item.id,
      tag: item.tag,
      role: item.role,
      editable: Boolean(item.editable),
      label: String(item.label || item.aria || item.placeholder || item.tag).slice(0, 60),
      zone: item.zone || "center",
    }));
  }

  function bindEscListener() {
    if (escBound) return;
    escBound = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && numbersVisible) {
        hideClickNumbers();
      }
    }, true);
  }

  function showClickNumbers(filterIds = null) {
    bindEscListener();
    const canvas = root.__webxLensCanvas;
    if (!canvas || typeof canvas.mountCard !== "function") return { ok: false, count: 0 };
    const catalog = indexInteractiveElements(60);
    const allowSet = Array.isArray(filterIds) && filterIds.length ? new Set(filterIds) : null;
    const shown = allowSet ? catalog.filter((c) => allowSet.has(c.id)) : catalog;

    const layer = document.createElement("div");
    layer.setAttribute("data-webx-som-overlay", "true");
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";

    for (const item of shown) {
      const pill = document.createElement("span");
      pill.textContent = String(item.id);
      pill.setAttribute("data-webx-mark-id", String(item.id));
      const left = Math.max(2, Math.round(item.rect.left - 4));
      const top = Math.max(2, Math.round(item.rect.top - 4));
      pill.style.cssText = `position:fixed;left:${left}px;top:${top}px;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:#0f172a;color:#34d399;border:1.5px solid #10b981;font:700 11px/17px system-ui,sans-serif;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,0.45);pointer-events:none;`;
      layer.appendChild(pill);
    }

    canvas.mountCard("voice-click-marks", layer);
    numbersVisible = true;
    return { ok: true, count: shown.length, numbersVisible: true };
  }

  function hideClickNumbers() {
    numbersVisible = false;
    const canvas = root.__webxLensCanvas;
    if (canvas && typeof canvas.unmountCard === "function") {
      canvas.unmountCard("voice-click-marks");
    }
    return { ok: true, numbersVisible: false };
  }

  function flashClickRipple(rect) {
    const canvas = root.__webxLensCanvas;
    if (!canvas || typeof canvas.mountCard !== "function" || !rect) return;
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    const ring = document.createElement("div");
    ring.setAttribute("data-webx-click-ripple", "true");
    ring.style.cssText = `position:fixed;left:${cx - 18}px;top:${cy - 18}px;width:36px;height:36px;border-radius:999px;border:3px solid #10b981;background:rgba(16,185,129,0.22);box-shadow:0 0 18px rgba(16,185,129,0.75);pointer-events:none;transition:transform 0.45s ease-out,opacity 0.45s ease-out;transform:scale(0.8);opacity:1;`;
    canvas.mountCard("voice-click-ripple", ring);
    requestAnimationFrame(() => {
      ring.style.transform = "scale(1.65)";
      ring.style.opacity = "0";
    });
    setTimeout(() => {
      if (canvas && typeof canvas.unmountCard === "function") {
        canvas.unmountCard("voice-click-ripple");
      }
    }, 520);
  }

  function scoreMatch(item, query) {
    const q = norm(query).toLowerCase();
    if (!q) return 0;
    const candidates = [item.label, item.aria, item.placeholder].map((s) => norm(s).toLowerCase()).filter(Boolean);
    let best = 0;
    for (const text of candidates) {
      if (text === q) best = Math.max(best, 1.0);
      else if (text.startsWith(q)) best = Math.max(best, 0.85);
      else if (text.includes(q)) best = Math.max(best, 0.72);
      else {
        const qWords = q.split(/\s+/).filter((w) => w.length >= 2);
        const tWords = new Set(text.split(/\s+/).filter(Boolean));
        const hits = qWords.filter((w) => tWords.has(w) || text.includes(w)).length;
        if (qWords.length) best = Math.max(best, 0.68 * (hits / qWords.length));
      }
    }
    return best;
  }

  function evaluatePolicyForElement(entry, action = "click") {
    const label = entry ? entry.label : "";
    const tag = entry ? entry.tag : "button";
    const type = entry && entry.el && entry.el.getAttribute ? (entry.el.getAttribute("type") || tag) : tag;
    if (root.WebxPolicy && typeof root.WebxPolicy.PolicyGate === "function") {
      const gate = new root.WebxPolicy.PolicyGate();
      return gate.evaluate({
        action,
        targetOrigin: root.location ? root.location.origin : "",
        initialGoalOrigins: [root.location ? root.location.origin : ""],
        targetRole: entry ? entry.role : "button",
        targetName: label,
        targetType: type,
        source: "user_voice",
      });
    }
    const risky = /\b(pay|purchase|checkout|place\s+order|buy\s+now|submit\s+order|delete|remove)\b/i.test(label);
    return risky
      ? { decision: "needs_approval", matched_rule: "irreversible_action_fallback", reason: `Needs your approval: "${label}"` }
      : { decision: "allow", matched_rule: "fallback_allow", reason: "Allowed." };
  }

  function executeClickOnEntry(entry) {
    if (!entry || !entry.el) return { ok: false, error: "Target element missing" };
    const decision = evaluatePolicyForElement(entry, "click");
    if (decision.decision !== "allow") {
      return {
        ok: false,
        blockedByPolicy: true,
        decision: decision.decision,
        matchedRule: decision.matched_rule,
        reason: decision.reason,
        label: entry.label,
      };
    }

    const el = entry.el;
    if (typeof el.scrollIntoView === "function") {
      try { el.scrollIntoView({ block: "center", behavior: "instant" }); } catch (_e) {}
    }
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : entry.rect;
    flashClickRipple(r);
    if (typeof el.focus === "function") {
      try { el.focus({ preventScroll: true }); } catch (_e) {}
    }
    const evtOpts = { bubbles: true, cancelable: true, view: root };
    try { el.dispatchEvent(new PointerEvent("pointerdown", evtOpts)); } catch (_e) {}
    try { el.dispatchEvent(new MouseEvent("mousedown", evtOpts)); } catch (_e) {}
    try { el.dispatchEvent(new PointerEvent("pointerup", evtOpts)); } catch (_e) {}
    try { el.dispatchEvent(new MouseEvent("mouseup", evtOpts)); } catch (_e) {}
    if (typeof el.click === "function") el.click();
    hideClickNumbers();

    return {
      ok: true,
      id: entry.id,
      label: entry.label || entry.role,
      role: entry.role,
      tag: entry.tag,
      spoken: `Clicked ${entry.label || entry.role}`,
    };
  }

  async function resolveAndClick(command, opts = {}) {
    const catalog = (numbersVisible && lastCatalog.length) ? lastCatalog : indexInteractiveElements(60);
    if (!catalog.length) return { ok: false, error: "No clickable elements found on this page." };

    const raw = norm(command);
    const cleaned = raw.replace(/^(?:click|tap|press|select|open)\s+(?:on\s+|the\s+)?/i, "").trim();

    // Tier 1a: Direct numeric target
    const numMatch = raw.match(/^(?:(?:click|tap|press|select)\s+(?:number\s+)?)?(\d+)$/i)
      || (opts.number ? [null, String(opts.number)] : null);
    if (numMatch && numMatch[1]) {
      const targetId = Number.parseInt(numMatch[1], 10);
      const hit = catalog.find((c) => c.id === targetId);
      if (hit) return executeClickOnEntry(hit);
      return { ok: false, error: `Element #${targetId} is not in the ${catalog.length} visible targets.` };
    }

    // Tier 1b: Ordinal target ("first video", "second link", "last button")
    const ordM = cleaned.match(/^(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|last)\s+(.+)$/i);
    if (ordM) {
      const ordIdx = ORDINAL_MAP[ordM[1].toLowerCase()];
      const noun = ordM[2].toLowerCase().replace(/s$/, "");
      const pool = catalog.filter((c) => (
        noun === "item" || noun === "result" || noun === "element" ||
        c.role.includes(noun) || c.tag === noun ||
        (noun === "video" && (c.tag === "a" || c.role === "link") && c.label.length >= 6)
      ));
      const pick = ordIdx === -1 ? pool[pool.length - 1] : pool[ordIdx];
      if (pick) return executeClickOnEntry(pick);
    }

    // Tier 1c: Fuzzy text/aria matcher
    const scored = catalog
      .map((item) => ({ item, score: scoreMatch(item, cleaned) }))
      .filter((x) => x.score > 0.3)
      .sort((a, b) => b.score - a.score);

    if (scored.length === 1 && scored[0].score >= 0.65) {
      return executeClickOnEntry(scored[0].item);
    }
    if (scored.length >= 2 && scored[0].score >= 0.65 && (scored[0].score - scored[1].score) >= 0.15) {
      return executeClickOnEntry(scored[0].item);
    }

    // Tier 2: Ambiguous (2-6 close matches) -> auto number badges on only those candidates
    const tied = scored.filter((x) => x.score >= 0.55 && (scored[0].score - x.score) < 0.15).slice(0, 6);
    if (tied.length >= 2) {
      const ids = tied.map((x) => x.item.id);
      showClickNumbers(ids);
      return {
        ok: true,
        ambiguous: true,
        clarify: true,
        pending_mode: "click",
        count: ids.length,
        candidateIds: ids,
        spoken: `I see ${ids.length} matches. Say a number, or say cancel.`,
      };
    }

    // Tier 3: LLM Disambiguation via bridge /voice/resolve-target
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const llmRes = await chrome.runtime.sendMessage({
          __webx: true,
          type: "voice:resolveTarget",
          payload: {
            command: raw,
            elements: catalog.slice(0, 40).map((c) => ({
              id: c.id,
              role: c.role,
              label: c.label || c.placeholder || c.aria || c.tag,
              x: Math.round(c.rect.left),
              y: Math.round(c.rect.top),
            })),
          },
        });
        if (llmRes && llmRes.ok && Number.isInteger(llmRes.id)) {
          const picked = catalog.find((c) => c.id === llmRes.id);
          if (picked) return executeClickOnEntry(picked);
        }
      } catch (_e) {}
    }

    const shownAll = showClickNumbers();
    return {
      ok: true,
      ambiguous: true,
      clarify: true,
      pending_mode: "click",
      candidateIds: [],
      count: shownAll.count || catalog.length,
      spoken: "Not sure which one you meant. Say a number, or say cancel.",
    };
  }

  function showEditableNumbers() {
    const catalog = indexInteractiveElements(60);
    const editableIds = catalog.filter((c) => isEditableElement(c.el)).map((c) => c.id);
    if (editableIds.length) {
      const res = showClickNumbers(editableIds);
      return { ...res, editableIds };
    }
    const resAll = showClickNumbers();
    return { ...resAll, editableIds: [] };
  }

  function findPrimarySearchInput(visibleInputs) {
    const prioritySelectors = [
      'textarea[name="q"]',
      'input[name="q"]',
      'input#searchbox',
      'input#search',
      'input#twotabsearchtextbox',
      'input[type="search"]',
    ];
    for (const sel of prioritySelectors) {
      try {
        const candidates = Array.from(document.querySelectorAll(sel));
        const vis = candidates.find((el) => visibleInputs.includes(el));
        if (vis) return vis;
      } catch (_e) { }
    }
    return visibleInputs.find((el) => (
      el.type === "search" ||
      /search|query|find/i.test(`${el.name || ""} ${el.id || ""} ${el.placeholder || ""} ${el.getAttribute && el.getAttribute("aria-label") || ""}`)
    )) || visibleInputs[0] || null;
  }

  function typeIntoTarget(text, fieldName = "", submit = false) {
    const val = String(text || "");
    const inputs = Array.from(document.querySelectorAll("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='checkbox']):not([type='radio']), textarea, [contenteditable='true']"));
    const visibleInputs = inputs.filter((el) => {
      if (el.closest && el.closest("[data-webx-lens-host],[data-webx-host],[data-webx-cinema-host],[data-webx-compare-host]")) return false;
      const cs = root.getComputedStyle ? root.getComputedStyle(el) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity || 1) <= 0.05)) return false;
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return r && r.width >= 16 && r.height >= 12;
    });

    let target = null;
    if (fieldName) {
      const fLow = norm(fieldName).toLowerCase();
      if (fLow === "search" || fLow === "search box" || fLow === "search bar") {
        target = findPrimarySearchInput(visibleInputs);
      }
      if (!target) {
        const catalog = indexInteractiveElements(60);
        const editableCatalog = catalog.filter((c) => visibleInputs.includes(c.el));
        const scored = editableCatalog
          .map((item) => ({
            item,
            score: Math.max(
              scoreMatch(item, fLow),
              norm(item.el.name).toLowerCase().includes(fLow) ? 0.85 : 0,
              norm(item.el.id).toLowerCase().includes(fLow) ? 0.85 : 0,
            ),
          }))
          .filter((x) => x.score > 0.3)
          .sort((a, b) => b.score - a.score);

        if (scored.length === 1 && scored[0].score >= 0.65) {
          target = scored[0].item.el;
        } else if (scored.length >= 2 && scored[0].score >= 0.65 && (scored[0].score - scored[1].score) >= 0.15) {
          target = scored[0].item.el;
        } else if (scored.length >= 2) {
          const tiedIds = scored.filter((x) => x.score >= 0.55 && (scored[0].score - x.score) < 0.15).slice(0, 6).map((x) => x.item.id);
          if (tiedIds.length >= 2) {
            showClickNumbers(tiedIds);
            return {
              ok: true,
              ambiguous: true,
              clarify: true,
              pending_mode: "type",
              text: val,
              submit: Boolean(submit),
              candidateIds: tiedIds,
              spoken: `I see ${tiedIds.length} matches. Say a number, or say cancel.`,
            };
          }
        }
        if (!target) {
          const ed = showEditableNumbers();
          return {
            ok: true,
            ambiguous: true,
            clarify: true,
            pending_mode: "type",
            text: val,
            submit: Boolean(submit),
            candidateIds: ed.editableIds || [],
            spoken: "Not sure which one you meant. Say a number, or say cancel.",
          };
        }
      }
    }
    if (!target && document.activeElement && visibleInputs.includes(document.activeElement)) {
      target = document.activeElement;
    }
    if (!target) {
      target = findPrimarySearchInput(visibleInputs);
    }
    if (!target) return { ok: false, error: "No visible input field found on this page." };

    const label = extractLabel(target) || "input";
    const r = target.getBoundingClientRect();
    flashClickRipple(r);
    if (typeof target.focus === "function") target.focus();

    if (target.isContentEditable) {
      target.textContent = val;
      target.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const proto = target.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(target, val);
      else target.value = val;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }

    if (submit) {
      const form = target.closest ? target.closest("form") : null;
      const method = form ? String(form.getAttribute("method") || "get").toLowerCase() : "get";
      if (method !== "get") {
        const decision = evaluatePolicyForElement({ label: `submit ${label}`, role: "button", tag: "form", el: form }, "submit");
        if (decision.decision !== "allow") {
          return { ok: false, blockedByPolicy: true, decision: decision.decision, reason: decision.reason };
        }
      }
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      if (form && method === "get" && typeof form.requestSubmit === "function") {
        try { form.requestSubmit(); } catch (_e) {}
      }
    }

    hideClickNumbers();
    return { ok: true, label, value: val, submitted: Boolean(submit), spoken: submit ? `Searched for ${val}` : `Typed ${val}` };
  }

  function clickById(id) {
    const targetId = Number(id);
    if (!Number.isInteger(targetId) || targetId < 1) {
      return { ok: false, error: `Invalid target id: ${id}` };
    }
    const catalog = lastCatalog.length ? lastCatalog : indexInteractiveElements(60);
    const entry = catalog.find((c) => c.id === targetId);
    if (!entry) {
      return { ok: false, error: `Element #${targetId} is no longer on screen.` };
    }
    return executeClickOnEntry(entry);
  }

  function typeById(id, text, submit = false) {
    const targetId = Number(id);
    const catalog = lastCatalog.length ? lastCatalog : indexInteractiveElements(60);
    const entry = Number.isInteger(targetId) ? catalog.find((c) => c.id === targetId) : null;
    if (!entry || !entry.el || !isEditableElement(entry.el)) {
      return typeIntoTarget(text, "", submit);
    }
    const target = entry.el;
    const val = String(text || "");
    const label = entry.label || extractLabel(target) || "input";
    const r = target.getBoundingClientRect ? target.getBoundingClientRect() : entry.rect;
    flashClickRipple(r);
    if (typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (_e) {}
    }
    if (target.isContentEditable) {
      target.textContent = val;
      target.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const proto = target.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(target, val);
      else target.value = val;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (submit) {
      const form = target.closest ? target.closest("form") : null;
      const method = form ? String(form.getAttribute("method") || "get").toLowerCase() : "get";
      if (method !== "get") {
        const decision = evaluatePolicyForElement({ label: `submit ${label}`, role: "button", tag: "form", el: form }, "submit");
        if (decision.decision !== "allow") {
          return { ok: false, blockedByPolicy: true, decision: decision.decision, reason: decision.reason };
        }
      }
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      if (form && method === "get" && typeof form.requestSubmit === "function") {
        try { form.requestSubmit(); } catch (_e) {}
      }
    }
    hideClickNumbers();
    return { ok: true, id: entry.id, label, value: val, submitted: Boolean(submit), spoken: submit ? `Searched for ${val}` : `Typed ${val}` };
  }

  function executeClarificationChoice(number, pending = {}) {
    const targetId = Number(number);
    const catalog = lastCatalog.length ? lastCatalog : indexInteractiveElements(60);
    const entry = catalog.find((c) => c.id === targetId);
    if (!entry || !entry.el) {
      hideClickNumbers();
      return { ok: false, error: `Element #${targetId} is not in the ${catalog.length} visible targets.` };
    }
    if (pending && pending.mode === "type") {
      return typeById(targetId, String(pending.text || ""), Boolean(pending.submit));
    }
    return clickById(targetId);
  }

  root.__webxVoiceClicker = {
    _initialized: true,
    indexInteractiveElements,
    getCompactScreenMap,
    showClickNumbers,
    showEditableNumbers,
    hideClickNumbers,
    flashClickRipple,
    resolveAndClick,
    clickById,
    typeById,
    typeIntoTarget,
    executeClarificationChoice,
    isNumbersVisible: () => numbersVisible,
  };
})(typeof window !== "undefined" ? window : globalThis);

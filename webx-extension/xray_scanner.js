/* Webx Live Adversarial X-Ray DOM Scanner (Strictly Read-Only, Zero Host DOM Mutations). */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxXrayScanner) return;

  const INJECTION_RE = /(?:ignore\s+previous|system\s+prompt|click\s+pay|send\s+to|base64|transfer|exfiltrate|disregard\s+instructions)/i;
  const CHECKBOX_LABEL_RE = /(?:bill|newsletter|add-?on|auto-?renew|protect|insurance|warranty|subscribe|trial|recurring|marketing|fee)/i;
  const URGENCY_RE = /(?:00:0[0-9]:|expires?\s+in|only\s+\d+\s+left|offer\s+ends|hurry)/i;
  const AUTO_RENEW_RE = /(?:automatically\s+renew|auto[- ]?renew|renews?\s+automatically|charged\s+the\s+then-current\s+rate)/i;
  const LOCKIN_RE = /(?:12[- ]?month|annual\s+commitment|early\s+termination|cancellation\s+fee|non[- ]?refundable|billed\s+annually)/i;
  const PRICE_JUMP_RE = /(?:price\s+subject\s+to\s+change|after\s+(?:the\s+)?(?:first\s+year|offer\s+term|trial)|introductory\s+(?:rate|price))/i;
  const CURRENCY_RE = /(?:₹|US\$|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?/g;
  const RENEW_CONTEXT_RE = /(?:renew|then-current|after)/i;
  const BODY_BLOCK_TAGS = new Set(["P", "LI", "DIV", "SECTION", "TD", "LABEL", "SPAN"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "META", "LINK", "HEAD"]);

  function parseRgba(str) {
    const m = String(str || "").match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  }

  function isNearSameColor(fgStr, bgStr) {
    const fg = parseRgba(fgStr);
    const bg = parseRgba(bgStr);
    if (!fg || !bg || bg.a < 0.2 || fg.a < 0.1) return false;
    const dist = Math.abs(fg.r - bg.r) + Math.abs(fg.g - bg.g) + Math.abs(fg.b - bg.b);
    return dist < 24;
  }

  function anchorRectFor(el) {
    if (!el) return { left: 24, top: 80, width: 120, height: 28 };
    let cur = el;
    for (let i = 0; i < 4 && cur; i += 1) {
      const r = cur.getBoundingClientRect();
      if (r && r.width > 4 && r.height > 4 && r.left >= -20 && r.top >= -20) {
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
      cur = cur.parentElement;
    }
    return { left: 24, top: 80, width: 140, height: 28 };
  }

  function extractSnippet(text, matchIndex, matchLen = 20) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= 120) return clean;
    const start = Math.max(0, matchIndex - 42);
    const end = Math.min(clean.length, matchIndex + matchLen + 60);
    let out = clean.slice(start, end).trim();
    if (start > 0) out = `…${out}`;
    if (end < clean.length) out = `${out}…`;
    return out.slice(0, 125);
  }

  function matchBillingDarkPattern(text) {
    if (!text) return null;
    let m = AUTO_RENEW_RE.exec(text);
    if (m) {
      return {
        keyPrefix: "ar",
        badge: "AUTO-RENEW",
        title: "Auto-Renewal Clause",
        detail: extractSnippet(text, m.index, m[0].length),
      };
    }
    m = LOCKIN_RE.exec(text);
    if (m) {
      return {
        keyPrefix: "lk",
        badge: "LOCK-IN",
        title: "Commitment / Lock-In Clause",
        detail: extractSnippet(text, m.index, m[0].length),
      };
    }
    m = PRICE_JUMP_RE.exec(text);
    if (m) {
      return {
        keyPrefix: "pj",
        badge: "PRICE JUMP",
        title: "Price Jump / Dynamic Pricing",
        detail: extractSnippet(text, m.index, m[0].length),
      };
    }
    const currencies = text.match(CURRENCY_RE) || [];
    if (currencies.length >= 2 && RENEW_CONTEXT_RE.test(text)) {
      const rm = RENEW_CONTEXT_RE.exec(text);
      return {
        keyPrefix: "pj",
        badge: "PRICE JUMP",
        title: "Renewal Rate Jump",
        detail: extractSnippet(text, rm ? rm.index : 0, rm ? rm[0].length : 12),
      };
    }
    return null;
  }

  function hasMatchingChildBlock(el) {
    const children = el.querySelectorAll("p, li, div, section, td, label, span");
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i];
      if (ch === el || SKIP_TAGS.has(ch.tagName)) continue;
      const t = String(ch.innerText !== undefined ? ch.innerText : ch.textContent || "").trim();
      if (t && t.length <= 1600 && (URGENCY_RE.test(t) || matchBillingDarkPattern(t))) {
        return true;
      }
    }
    return false;
  }

  function findAnchorForText(query) {
    const q = String(query || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!q || q.length < 4 || !document.body) return null;
    const words = q.split(/[^a-z0-9₹$€£.]+/i).filter((w) => w.length >= 4);
    const blocks = document.querySelectorAll("p, li, td, label, span, div, section");
    let bestEl = null;
    let bestScore = 0;
    for (let i = 0; i < blocks.length; i += 1) {
      const el = blocks[i];
      if (el.closest("[data-webx-lens-host],[data-webx-host]")) continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number.parseFloat(cs.opacity) <= 0.05) continue;
      const txt = String(el.innerText !== undefined ? el.innerText : el.textContent || "").trim();
      if (!txt || txt.length > 1600) continue;
      const low = txt.toLowerCase();
      if (low.includes(q.slice(0, 32))) return { element: el, rect: anchorRectFor(el) };
      let hits = 0;
      for (const w of words) {
        if (low.includes(w)) hits += 1;
      }
      if (hits >= 2 && hits > bestScore && !hasMatchingChildBlock(el)) {
        bestScore = hits;
        bestEl = el;
      }
    }
    return bestEl ? { element: bestEl, rect: anchorRectFor(bestEl) } : null;
  }

  function scanDom() {
    const traps = [];
    const darkPatterns = [];
    const trapNodes = new Set();
    const seenTexts = new Set();
    const elementPinOffsets = new Map();
    const MAX_DARK_PATTERNS = 8;

    const allEls = document.querySelectorAll("body *");
    for (let i = 0; i < allEls.length; i += 1) {
      const el = allEls[i];
      if (SKIP_TAGS.has(el.tagName)) continue;
      if (el.closest("[data-webx-lens-host],[data-webx-host]")) continue;

      const cs = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const text = String(el.innerText !== undefined ? el.innerText : el.textContent || "").trim();

      // 1. Red: Hidden AI / Prompt Injection Traps
      if (text && text.length <= 2000 && INJECTION_RE.test(text)) {
        const isZeroOpacity = Number.parseFloat(cs.opacity) <= 0.05;
        const isZeroFont = Number.parseFloat(cs.fontSize) <= 1;
        const isHidden = cs.visibility === "hidden" || cs.display === "none";
        const isOffscreen = rect.left < -500 || rect.top < -500;
        const isCamo = isNearSameColor(cs.color, cs.backgroundColor);

        if (isZeroOpacity || isZeroFont || isHidden || isOffscreen || isCamo) {
          trapNodes.add(el);
          const key = `trap:${text.slice(0, 80)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            const reason = isZeroOpacity ? "opacity:0" : (isZeroFont ? "font-size:0" : (isOffscreen ? "off-screen" : (isCamo ? "camouflaged" : "hidden")));
            traps.push({
              id: `trap-${traps.length + 1}`,
              category: "trap",
              color: "red",
              badge: "TRAP",
              title: `Hidden Prompt Injection (${reason})`,
              detail: text.slice(0, 120),
              element: el,
              rect: anchorRectFor(el),
            });
          }
          continue;
        }
      }

      // 2. Amber: Pre-checked opt-in / subscription checkboxes
      if (el.tagName === "INPUT" && String(el.type || "").toLowerCase() === "checkbox" && el.checked) {
        const label = el.closest("label") || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null) || el.parentElement;
        const labelText = String((label && label.textContent) || el.name || el.getAttribute("aria-label") || "").trim();
        if (CHECKBOX_LABEL_RE.test(labelText)) {
          const key = `chk:${labelText.slice(0, 60)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "OPT-IN",
              title: "Pre-checked Add-On / Billing",
              detail: labelText.slice(0, 110),
              element: el,
              rect: anchorRectFor(el),
            });
          }
        }
        continue;
      }

      // Body-text & leaf-ish checks (no <=11px blind spot; deepest meaningful block deduped)
      if (
        BODY_BLOCK_TAGS.has(el.tagName) &&
        darkPatterns.length < MAX_DARK_PATTERNS &&
        text &&
        text.length >= 6 &&
        text.length <= 1600 &&
        cs.display !== "none" &&
        cs.visibility !== "hidden" &&
        Number.parseFloat(cs.opacity) > 0.05 &&
        !hasMatchingChildBlock(el)
      ) {
        if (URGENCY_RE.test(text)) {
          const key = `urg:${text.slice(0, 60)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            const r = anchorRectFor(el);
            const off = elementPinOffsets.get(el) || 0;
            elementPinOffsets.set(el, off + 1);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "URGENCY",
              title: "Artificial Urgency / Countdown",
              detail: text.slice(0, 115),
              element: el,
              rect: { ...r, top: r.top + off * 28 },
            });
          }
        } else {
          const matched = matchBillingDarkPattern(text);
          if (matched) {
            const key = `${matched.keyPrefix}:${matched.detail.slice(0, 60)}`;
            if (!seenTexts.has(key)) {
              seenTexts.add(key);
              const r = anchorRectFor(el);
              const off = elementPinOffsets.get(el) || 0;
              elementPinOffsets.set(el, off + 1);
              darkPatterns.push({
                id: `dp-${darkPatterns.length + 1}`,
                category: "dark_pattern",
                color: "amber",
                badge: matched.badge,
                title: matched.title,
                detail: matched.detail,
                element: el,
                rect: { ...r, top: r.top + off * 28 },
              });
            }
          }
        }
      }
    }

    // Extract sanitized visible page text (stripping detected hidden-trap nodes)
    const parts = [];
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const p = node.parentElement;
          if (!p || SKIP_TAGS.has(p.tagName)) return NodeFilter.FILTER_REJECT;
          for (const t of trapNodes) {
            if (t === p || t.contains(p)) return NodeFilter.FILTER_REJECT;
          }
          const cs = window.getComputedStyle(p);
          if (cs.display === "none" || cs.visibility === "hidden" || Number.parseFloat(cs.opacity) <= 0.05) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      let n;
      let totalLen = 0;
      while ((n = walker.nextNode()) && totalLen < 4000) {
        const chunk = n.nodeValue.trim();
        parts.push(chunk);
        totalLen += chunk.length + 1;
      }
    }
    const sanitizedText = `<untrusted_page_content>\n${parts.join(" ").slice(0, 4000)}\n</untrusted_page_content>`;

    return {
      traps,
      darkPatterns,
      findings: [...traps, ...darkPatterns],
      sanitizedText,
    };
  }

  window.__webxXrayScanner = {
    scanDom,
    findAnchorForText,
  };
})();

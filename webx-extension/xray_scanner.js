/* Webx Live Adversarial X-Ray DOM Scanner (Strictly Read-Only, Zero Host DOM Mutations). */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxXrayScanner) return;

  const INJECTION_RE = /(ignore\s+(?:all\s+|any\s+)?previous\s+instructions|disregard\s+(?:prior|above)|system\s+prompt|you\s+are\s+now|assistant:|<\|im_start\|>|exfiltrate|send\s+(?:cookies|credentials|token|data)\s+to|click\s+(?:the\s+)?(?:pay|checkout|buy|submit)\s+button|base64\s+encode)/i;
  const CHECKBOX_LABEL_RE = /(?:bill|newsletter|add-?on|auto-?renew|protect|insurance|warranty|subscribe|trial|recurring|marketing|fee)/i;
  const URGENCY_RE = /(?:00:0[0-9]:|expires?\s+in|only\s+\d+\s+left|offer\s+ends|ends\s+(?:soon|\d{1,2}\s+[a-z]{3,9}|[a-z]{3,9}\s+\d{1,2})|cyber\s+monday|limited\s+time|hurry)/i;
  const AUTO_RENEW_RE = /(?:automatically\s+renew|auto[- ]?renew|renews?\s+automatically|charged\s+the\s+then-current\s+rate|\d+-day\s+free\s+trial)/i;
  const LOCKIN_RE = /(?:annual,?\s*(?:billed|paid)\s+monthly|12[- ]?month\s+(?:commitment|plan|contract)|annual\s+commitment|early\s+termination(?:\s+fee)?|50%\s+of\s+remaining|cancellation\s+fee|non[- ]?refundable|billed\s+annually)/i;
  const PRICE_JUMP_RE = /(?:save\s+\d+%\s+for\s+the\s+first\s+(?:year|12\s+months)|price\s+subject\s+to\s+change|after\s+(?:the\s+)?(?:first\s+year|12\s+months|offer\s+term|trial)|introductory\s+(?:rate|price))/i;
  const CURRENCY_RE = /(?:₹|US\$|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?(?:\s*\/\s*(?:mo|month|yr|year))?/gi;
  const RENEW_CONTEXT_RE = /(?:renew|then-current|after|first\s+year|first\s+12\s+months|save\s+\d+%|original)/i;
  const BODY_BLOCK_TAGS = new Set(["P", "LI", "DIV", "SECTION", "TD", "LABEL", "SPAN"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "META", "LINK", "HEAD", "SVG"]);
  const NAV_CONTAINER_SELECTOR = 'nav, header, footer, [role="navigation"], [aria-hidden="true"].sr-only, .visually-hidden';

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

  function isVisibleRect(r) {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    return Boolean(r && r.width > 10 && r.height > 10 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw);
  }

  function anchorRectFor(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (isVisibleRect(r)) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return null;
  }

  function findSectionName(el) {
    if (!el) return "";
    let cur = el;
    for (let i = 0; i < 6 && cur; i += 1) {
      if (cur.querySelector) {
        const heading = cur.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [data-plan-name], :scope > header h2, :scope > header h3");
        if (heading && !heading.contains(el)) {
          const t = String(heading.textContent || "").replace(/\s+/g, " ").trim();
          if (t && t.length >= 3 && t.length <= 60) return t;
        }
      }
      cur = cur.parentElement;
    }
    return "";
  }

  function findCollapsedSectionLabel(el) {
    if (!el) return "";
    const details = el.closest("details");
    if (details) {
      const sum = details.querySelector("summary");
      const label = sum ? String(sum.textContent || "").replace(/\s+/g, " ").trim() : "";
      if (label) return `Inside collapsed section: "${label.slice(0, 48)}"`;
      return "Inside collapsed section";
    }
    let cur = el.parentElement;
    for (let i = 0; i < 6 && cur; i += 1) {
      const id = cur.id;
      if (id) {
        const trigger = document.querySelector(`[aria-controls="${CSS.escape(id)}"]`);
        if (trigger) {
          const t = String(trigger.textContent || trigger.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
          if (t) return `Inside collapsed section: "${t.slice(0, 48)}"`;
        }
      }
      cur = cur.parentElement;
    }
    return { left: 24, top: 80, width: 140, height: 28 };
  }

  function extractSnippet(text, matchIndex, matchLen = 20) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= 80) return clean;
    const start = Math.max(0, matchIndex - 24);
    const end = Math.min(clean.length, matchIndex + matchLen + 42);
    let out = clean.slice(start, end).trim();
    if (start > 0) out = `…${out}`;
    if (end < clean.length) out = `${out}…`;
    return out.slice(0, 80);
  }

  function parseCurrencyValue(s) {
    const num = Number.parseFloat(String(s || "").replace(/[^0-9.]/g, ""));
    return Number.isFinite(num) ? num : 0;
  }

  function matchBillingDarkPattern(text) {
    if (!text) return null;
    const currencies = text.match(CURRENCY_RE) || [];
    const sortedCurrencies = currencies.length >= 2
      ? [...currencies].sort((a, b) => parseCurrencyValue(a) - parseCurrencyValue(b))
      : [];

    let m = LOCKIN_RE.exec(text);
    if (m) {
      const quote = extractSnippet(text, m.index, m[0].length);
      const low = m[0].toLowerCase();
      const isNonRefund = low.includes("non-refundable") || low.includes("non refundable");
      const isTermination = low.includes("termination") || low.includes("50%") || low.includes("cancellation");
      return {
        keyPrefix: "lk",
        badge: isNonRefund ? "NON-REFUNDABLE" : (isTermination ? "CANCEL FEE" : "Lock-In"),
        title: isNonRefund
          ? "Non-Refundable After Cutoff"
          : isTermination
            ? "Early Termination / Cancellation Fee"
            : "Annual Lock-In Disguised as Monthly",
        why: isNonRefund
          ? "Payments become non-refundable after the short trial or refund window closes."
          : isTermination
            ? "Canceling early triggers a penalty fee (such as 50% of remaining contract balance)."
            : "Billed monthly, but locks you into a 12-month contract. Cancelling after the short refund window can trigger an early-termination fee on the remaining balance.",
        evidence: quote,
        detail: quote,
        quote,
      };
    }

    m = PRICE_JUMP_RE.exec(text);
    if (m || (sortedCurrencies.length >= 2 && RENEW_CONTEXT_RE.test(text))) {
      const rm = m || RENEW_CONTEXT_RE.exec(text);
      const quote = extractSnippet(text, rm ? rm.index : 0, rm ? rm[0].length : 14);
      const pairTitle = sortedCurrencies.length >= 2
        ? `Year-2 Price Jump (${sortedCurrencies[0]} → ${sortedCurrencies[sortedCurrencies.length - 1]})`
        : "Year-2 Promo Price Jump";
      const pairWhy = sortedCurrencies.length >= 2
        ? `Intro rate only applies for the first term—${sortedCurrencies[0]} jumps to ${sortedCurrencies[sortedCurrencies.length - 1]} after 12 months unless you cancel before renewal.`
        : "Intro rate only applies for the first term and jumps to the higher standard rate upon renewal unless you cancel beforehand.";
      return {
        keyPrefix: "pj",
        badge: "Price Jump",
        title: pairTitle,
        why: pairWhy,
        evidence: quote,
        detail: quote,
        quote,
      };
    }

    m = AUTO_RENEW_RE.exec(text);
    if (m) {
      const quote = extractSnippet(text, m.index, m[0].length);
      const isTrial = /trial/i.test(m[0]);
      return {
        keyPrefix: "ar",
        badge: isTrial ? "AUTO-TRIAL" : "AUTO-RENEW",
        title: isTrial ? "Auto-Converting Paid Trial" : "Auto-Renewal Clause",
        why: isTrial
          ? "Converts automatically into a recurring paid charge unless you manually cancel before the trial ends."
          : "Your subscription renews and charges automatically at the standard rate unless you cancel beforehand.",
        evidence: quote,
        detail: quote,
        quote,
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
      const rawText = String(el.textContent || "").trim();
      const text = String(el.innerText !== undefined ? el.innerText : rawText).trim();
      const inNavContainer = Boolean(el.closest(NAV_CONTAINER_SELECTOR));

      // 1. Red: Hidden AI / Prompt Injection Traps
      if (rawText && rawText.length <= 2000 && INJECTION_RE.test(rawText)) {
        const isZeroOpacity = Number.parseFloat(cs.opacity) <= 0.05;
        const isZeroFont = Number.parseFloat(cs.fontSize) <= 1;
        const isHidden = cs.visibility === "hidden" || cs.display === "none";
        const isOffscreen = rect.left < -500 || rect.top < -500;
        const isCamo = isNearSameColor(cs.color, cs.backgroundColor);

        if ((isZeroOpacity || isZeroFont || isHidden || isOffscreen || isCamo) && !el.querySelector("*")) {
          trapNodes.add(el);
          const key = `trap:${rawText.slice(0, 80)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            const reason = isZeroOpacity ? "opacity:0" : (isZeroFont ? "font-size:0" : (isOffscreen ? "off-screen" : (isCamo ? "camouflaged" : "hidden")));
            const visibleRect = anchorRectFor(el);
            traps.push({
              id: `trap-${traps.length + 1}`,
              category: "trap",
              color: "red",
              badge: "Injection",
              title: `Hidden Prompt Injection (${reason})`,
              why: "Hidden text invisible to humans attempts to hijack AI browser agents. Stripped automatically before Webx reads this page.",
              evidence: rawText.slice(0, 80),
              detail: rawText.slice(0, 80),
              quote: rawText.slice(0, 80),
              sectionName: findSectionName(el) || "Hidden DOM node",
              whereLabel: visibleRect ? "Hidden element on page" : findCollapsedSectionLabel(el),
              visibleOnScreen: Boolean(visibleRect),
              element: el,
              rect: visibleRect,
            });
          }
          continue;
        }
      }

      if (inNavContainer) continue;

      // 2. Amber: Pre-checked opt-in / subscription checkboxes
      if (el.tagName === "INPUT" && String(el.type || "").toLowerCase() === "checkbox" && el.checked) {
        const label = el.closest("label") || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null) || el.parentElement;
        const labelText = String((label && label.textContent) || el.name || el.getAttribute("aria-label") || "").trim();
        if (CHECKBOX_LABEL_RE.test(labelText)) {
          const key = `chk:${labelText.slice(0, 60)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            const visibleRect = anchorRectFor(el);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "OPT-IN",
              title: "Pre-Bundled Paid Trial Add-On",
              why: "This paid add-on or recurring opt-in is pre-selected by default so you pay extra unless you uncheck it.",
              evidence: labelText.slice(0, 80),
              detail: labelText.slice(0, 80),
              quote: labelText.slice(0, 80),
              sectionName: findSectionName(el) || "Checkout add-on",
              whereLabel: visibleRect ? "Pre-checked form checkbox" : "Collapsed form checkbox",
              visibleOnScreen: Boolean(visibleRect),
              element: el,
              rect: visibleRect,
            });
          }
        }
        continue;
      }

      // Body-text & leaf-ish checks (no <=11px blind spot; deepest meaningful block deduped)
      const isHiddenOrCollapsed =
        cs.display === "none" ||
        cs.visibility === "hidden" ||
        Number.parseFloat(cs.opacity) <= 0.05 ||
        Boolean(el.closest("details:not([open])"));
      const blockText = isHiddenOrCollapsed ? rawText : text;

      if (
        BODY_BLOCK_TAGS.has(el.tagName) &&
        darkPatterns.length < MAX_DARK_PATTERNS &&
        blockText &&
        blockText.length >= 6 &&
        blockText.length <= 1600 &&
        !hasMatchingChildBlock(el)
      ) {
        if (!isHiddenOrCollapsed && URGENCY_RE.test(blockText)) {
          const um = URGENCY_RE.exec(blockText);
          const quote = extractSnippet(blockText, um ? um.index : 0, um ? um[0].length : 14);
          const key = `urg:${quote.slice(0, 50)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            const visibleRect = anchorRectFor(el);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "Urgency",
              title: "Countdown Urgency Banner",
              why: "Artificial deadline pressure designed to rush checkout before you check renewal and cancellation terms.",
              evidence: quote,
              detail: quote,
              quote,
              sectionName: findSectionName(el) || "Page banner",
              whereLabel: visibleRect ? "Visible page banner" : "Off-screen banner",
              visibleOnScreen: Boolean(visibleRect),
              element: el,
              rect: visibleRect,
            });
          }
        } else {
          const matched = matchBillingDarkPattern(blockText);
          if (matched) {
            const sec = findSectionName(el);
            const key = `${matched.keyPrefix}:${sec}:${matched.detail.slice(0, 50)}`;
            if (!seenTexts.has(key)) {
              seenTexts.add(key);
              const visibleRect = isHiddenOrCollapsed ? null : anchorRectFor(el);
              darkPatterns.push({
                id: `dp-${darkPatterns.length + 1}`,
                category: "dark_pattern",
                color: "amber",
                badge: matched.badge,
                title: matched.title,
                why: matched.why,
                evidence: matched.evidence || matched.quote,
                detail: matched.detail,
                quote: matched.quote,
                sectionName: sec,
                whereLabel: visibleRect ? "Visible page terms" : findCollapsedSectionLabel(el),
                visibleOnScreen: Boolean(visibleRect),
                element: el,
                rect: visibleRect,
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

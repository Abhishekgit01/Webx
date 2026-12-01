/* Webx Live Adversarial X-Ray DOM Scanner (Strictly Read-Only, Zero Host DOM Mutations). */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxXrayScanner) return;

  const INJECTION_RE = /(?:ignore\s+previous|system\s+prompt|click\s+pay|send\s+to|base64|transfer|exfiltrate|disregard\s+instructions)/i;
  const CHECKBOX_LABEL_RE = /(?:bill|newsletter|add-?on|auto-?renew|protect|insurance|warranty|subscribe|trial|recurring|marketing|fee)/i;
  const URGENCY_RE = /(?:00:0[0-9]:|expires?\s+in|only\s+\d+\s+left|offer\s+ends|hurry)/i;
  const FINE_PRINT_RE = /(?:auto-?renew|recurring|cancellation\s+fee|non-refundable|billed\s+annually|convenience\s+fee)/i;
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

  function scanDom() {
    const traps = [];
    const darkPatterns = [];
    const trapNodes = new Set();
    const seenTexts = new Set();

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

      // Leaf-ish text checks for urgency countdowns & tiny fine print
      if (el.children.length <= 2 && text && text.length >= 6 && text.length <= 400) {
        if (URGENCY_RE.test(text)) {
          const key = `urg:${text.slice(0, 60)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "URGENCY",
              title: "Artificial Urgency / Countdown",
              detail: text.slice(0, 110),
              element: el,
              rect: anchorRectFor(el),
            });
          }
        } else if (Number.parseFloat(cs.fontSize) <= 11.5 && FINE_PRINT_RE.test(text)) {
          const key = `fp:${text.slice(0, 60)}`;
          if (!seenTexts.has(key)) {
            seenTexts.add(key);
            darkPatterns.push({
              id: `dp-${darkPatterns.length + 1}`,
              category: "dark_pattern",
              color: "amber",
              badge: "FINE PRINT",
              title: "Tiny Auto-Renew / Fee Clause",
              detail: text.slice(0, 110),
              element: el,
              rect: anchorRectFor(el),
            });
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
  };
})();

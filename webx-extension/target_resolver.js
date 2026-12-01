/* Webx Stable Target Index & Label Resolver (0-based + role/name/nearbyText).
 * Eliminates falsy index-0 bugs, stale-map failures, and bare "not found" errors.
 */
(function (root) {
  "use strict";

  const INTERACTIVE_SELECTOR =
    'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="textbox"], [role="combobox"]';

  function normText(s) {
    return String(s === undefined || s === null ? "" : s).replace(/\s+/g, " ").trim();
  }

  function extractNearbyText(el) {
    if (!el || typeof el.closest !== "function") return "";
    const container = el.closest(".inventory_item, .cart_item, [data-component-type='s-search-result'], tr, li, form, section, article");
    if (container && container !== el) {
      return normText(container.innerText || container.textContent || "").slice(0, 160);
    }
    const prev = el.previousElementSibling ? normText(el.previousElementSibling.innerText || el.previousElementSibling.textContent || "") : "";
    const parent = el.parentElement ? normText(el.parentElement.innerText || el.parentElement.textContent || "") : "";
    return (prev || parent).slice(0, 160);
  }

  function buildElementMap(doc, isVisibleFn, limit = 80) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    if (!d) return [];
    const nodes = Array.from(d.querySelectorAll(INTERACTIVE_SELECTOR));
    const map = [];
    for (const el of nodes) {
      if (map.length >= limit) break;
      if (typeof isVisibleFn === "function" && !isVisibleFn(el)) continue;
      const tag = String(el.tagName || "").toLowerCase();
      const role = String(el.getAttribute("role") || (tag === "a" ? "link" : tag === "input" ? "textbox" : tag)).toLowerCase();
      const name = normText(
        el.getAttribute("aria-label") ||
        el.innerText ||
        el.textContent ||
        el.getAttribute("placeholder") ||
        el.getAttribute("name") ||
        el.getAttribute("title") ||
        el.value ||
        ""
      ).slice(0, 100);
      const nearbyText = extractNearbyText(el);
      const index = map.length;
      const ref = `e${index + 1}`;
      if (typeof el.setAttribute === "function") {
        try { el.setAttribute("data-webx-ref", ref); } catch (_e) {}
      }
      map.push({
        index,
        ref,
        role,
        name,
        nearbyText,
        stableKey: `${role}::${name.toLowerCase()}::${nearbyText.slice(0, 60).toLowerCase()}`,
        el,
      });
    }
    return map;
  }

  function scoreCandidate(entry, { targetRole = "", targetName = "", nearbyText = "", instruction = "" } = {}) {
    const rWant = normText(targetRole).toLowerCase();
    const nWant = normText(targetName).toLowerCase();
    const nbWant = normText(nearbyText).toLowerCase();
    const instr = normText(instruction || nWant).toLowerCase();
    const eRole = normText(entry.role).toLowerCase();
    const eName = normText(entry.name).toLowerCase();
    const eNear = normText(entry.nearbyText).toLowerCase();
    const tag = entry.el && entry.el.tagName ? String(entry.el.tagName).toLowerCase() : "";
    const inputType = entry.el && typeof entry.el.getAttribute === "function"
      ? String(entry.el.getAttribute("type") || "").toLowerCase()
      : "";

    let score = 0;
    if (rWant && eRole === rWant) score += 0.2;
    if (nWant && eName) {
      if (eName === nWant) score += 0.65;
      else if (eName.includes(nWant) || nWant.includes(eName)) score += 0.45;
      else {
        const words = nWant.split(/\s+/).filter((w) => w.length >= 3);
        const hits = words.filter((w) => eName.includes(w)).length;
        if (words.length && hits > 0) score += 0.35 * (hits / words.length);
      }
    }
    if (nbWant && eNear) {
      if (eNear.includes(nbWant) || nbWant.includes(eNear)) score += 0.4;
      else {
        const words = nbWant.split(/\s+/).filter((w) => w.length >= 3);
        const hits = words.filter((w) => eNear.includes(w)).length;
        if (words.length && hits > 0) score += 0.3 * (hits / words.length);
      }
    }
    // Prefer actionable buttons/submits over product-page links when instruction implies an action
    if (/\b(?:add|checkout|check out|buy|submit|continue|login|log in|remove|finish)\b/i.test(instr)) {
      const isNativeBtn = tag === "button" || (tag === "input" && (inputType === "submit" || inputType === "button"));
      if (tag === "a") {
        score -= 0.45;
      } else if (isNativeBtn || eRole === "button") {
        score += 0.35;
        if (/\badd\b/i.test(instr) && /\badd\b/i.test(eName)) score += 0.35;
      }
    }
    return score;
  }

  function resolveElementFromMap(map, query = {}, pageUrl = "") {
    const entries = Array.isArray(map) ? map : [];
    const url = pageUrl || (typeof location !== "undefined" ? location.href : "");
    const first5 = entries.slice(0, 5).map((e) => e.name || `(${e.role})`).filter(Boolean);

    let idx = query.index;
    if (idx === undefined || idx === null || idx === "") {
      if (typeof query.ref === "string" && /^\d+$/.test(query.ref.trim())) {
        idx = Number.parseInt(query.ref.trim(), 10);
      }
    } else if (typeof idx === "string" && /^-?\d+$/.test(idx.trim())) {
      idx = Number.parseInt(idx.trim(), 10);
    }

    const wantName = normText(query.targetName || query.label || "");
    const wantRole = normText(query.targetRole || "");
    const wantNear = normText(query.nearbyText || "");
    const wantInstr = normText(query.instruction || "");

    // 1. Explicit 0-based index check (never falsy!)
    if (Number.isInteger(idx) && idx >= 0 && idx < entries.length) {
      const candidate = entries[idx];
      const nameOk = !wantName || scoreCandidate(candidate, { targetRole: wantRole, targetName: wantName, instruction: wantInstr }) >= 0.4;
      const nearOk = !wantNear || normText(candidate.nearbyText).toLowerCase().includes(wantNear.toLowerCase());
      if (nameOk && nearOk) {
        return { ok: true, el: candidate.el, entry: candidate, healed: false, method: "index" };
      }
    }

    // 2. Ref lookup (e.g. "e1")
    if (query.ref && typeof query.ref === "string" && !/^\d+$/.test(query.ref.trim())) {
      const byRef = entries.find((e) => e.ref === query.ref);
      const nameOk = byRef && (!wantName || scoreCandidate(byRef, { targetRole: wantRole, targetName: wantName, instruction: wantInstr }) >= 0.4);
      const nearOk = byRef && (!wantNear || normText(byRef.nearbyText).toLowerCase().includes(wantNear.toLowerCase()));
      if (byRef && nameOk && nearOk) {
        return { ok: true, el: byRef.el, entry: byRef, healed: false, method: "ref" };
      }
    }

    // 3. Closest label + role + nearbyText fallback (handles out-of-range index, stale index, or label-only)
    if (wantName || wantNear) {
      let best = null;
      let bestScore = 0;
      for (const entry of entries) {
        const sc = scoreCandidate(entry, { targetRole: wantRole, targetName: wantName, nearbyText: wantNear, instruction: wantInstr });
        if (sc > bestScore) {
          bestScore = sc;
          best = entry;
        }
      }
      if (best && bestScore >= 0.35) {
        try {
          console.info("[Webx Target] Resolved by closest label/nearbyText:", {
            requestedIndex: idx,
            resolvedIndex: best.index,
            name: best.name,
            score: Number(bestScore.toFixed(2)),
          });
        } catch (_e) {}
        return { ok: true, el: best.el, entry: best, healed: true, method: "label" };
      }
    }

    const idxDesc = Number.isInteger(idx) ? idx : (query.ref || wantName || "none");
    return {
      ok: false,
      error: `Target '${idxDesc}' not found (snapshot_size=${entries.length}, url=${url}, first_5_labels=[${first5.join(" | ")}])`,
      index: idx,
      snapshot_size: entries.length,
      url,
      first_5_labels: first5,
    };
  }

  function summarizeStepResults(steps, opts = {}) {
    const list = Array.isArray(steps) ? steps : [];
    const did = [];
    const couldNot = [];
    for (const s of list) {
      const label = normText(s.target_name || s.description || s.action || "step");
      const st = String(s.status || "pending").toLowerCase();
      if (st === "verified") {
        did.push(`${s.action || "step"} ${label} (verified)`);
      } else if (st === "failed" || st === "blocked" || st === "skipped") {
        const reason = normText(s.error || s.verification || st);
        couldNot.push(`${s.action || "step"} ${label} (${st}: ${reason})`);
      }
    }

    const goal = normText(opts.goal || "");
    const url = String(opts.url || "");
    const cartCount = Number(opts.cartCount || 0);
    const isCommerce = /\b(?:add\b.*\b(?:cart|bag|backpack)|check\s*out|checkout)\b/i.test(goal);
    let commerceFailed = false;
    let commerceReason = "";
    if (isCommerce) {
      const hasCartOrCheckoutUrl = /\/(?:cart|checkout)/i.test(url);
      if (cartCount < 1 && !hasCartOrCheckoutUrl) {
        commerceFailed = true;
        commerceReason = `cartCount=${cartCount}, url=${url || "unknown"}`;
      }
    }

    const allVerified = couldNot.length === 0 && !commerceFailed && did.length > 0;
    const parts = [];
    if (commerceFailed) {
      const lastFail = couldNot.length ? couldNot[couldNot.length - 1] : "expected cart/checkout state not reached";
      parts.push(`Not completed: ${lastFail}; page showed ${commerceReason}.`);
    }
    if (did.length) parts.push(`Did: ${did.join("; ")}.`);
    if (couldNot.length) parts.push(`Could not: ${couldNot.join("; ")}.`);
    if (!parts.length) parts.push("Could not: no verified steps executed.");

    return {
      ok: allVerified,
      status: allVerified ? "completed" : (commerceFailed ? "not_completed" : "failed"),
      summary: parts.join(" "),
      did,
      couldNot,
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { buildElementMap, resolveElementFromMap, scoreCandidate, extractNearbyText, summarizeStepResults };
  }
  root.__webxTargetResolver = { buildElementMap, resolveElementFromMap, scoreCandidate, extractNearbyText, summarizeStepResults };
})(typeof window !== "undefined" ? window : globalThis);

/* PolySkill Demonstration Recorder — capture-phase listeners + rich semantic target + DOM diff effects. */
(function (root) {
  "use strict";

  if (root.__polySkillRecorder) return;

  let recording = false;
  let events = [];
  let narration = "";
  let mo = null;
  let pendingMutations = 0;
  let onEventCb = null;
  let lastSubmitTrigger = { ts: 0, form: null };

  function norm(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function isUserTrusted(ev) {
    return Boolean(ev && (ev.isTrusted || root.__POLYSKILL_ALLOW_UNTRUSTED_TEST__ === true));
  }

  function isHiddenOrInvisible(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "hidden") return true;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
    try {
      const cs = root.getComputedStyle ? root.getComputedStyle(el) : null;
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") === 0)) return true;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (rect && (rect.width <= 0 || rect.height <= 0)) return true;
    } catch (_e) {}
    return false;
  }

  function isWebxOwnElement(el, ev) {
    const checkNode = (n) => {
      if (!n || n.nodeType !== 1) return false;
      const tag = (n.tagName || "").toLowerCase();
      const id = String(n.id || "").toLowerCase();
      if (tag === "webx-hud" || id.startsWith("webx-") || id.startsWith("polyskill-")) return true;
      if (n.hasAttribute && (n.hasAttribute("data-polyskill-overlay") || n.hasAttribute("data-webx-ui"))) return true;
      return false;
    };
    if (checkNode(el)) return true;
    if (el && el.closest && el.closest("[data-polyskill-overlay], [data-webx-ui], webx-hud, [id^='webx-']")) return true;
    const rn = el && el.getRootNode ? el.getRootNode() : null;
    if (rn && rn.host && checkNode(rn.host)) return true;
    if (ev && typeof ev.composedPath === "function") {
      for (const n of ev.composedPath()) {
        if (checkNode(n)) return true;
      }
    }
    return false;
  }

  function cleanHrefPath(href) {
    if (!href) return "";
    try {
      const u = new URL(href, root.location ? root.location.href : undefined);
      const noisy = new Set(["ref", "ref_", "crid", "sprefix", "dib", "dib_tag", "qid", "sr", "th", "psc", "linkCode", "tag", "ascsubtag"]);
      const kept = [];
      u.searchParams.forEach((v, k) => {
        if (noisy.has(k) || /^(?:utm_|pd_rd_|pf_rd_)/i.test(k)) return;
        kept.push(`${k}=${v}`);
      });
      return u.pathname + (kept.length ? `?${kept.join("&")}` : "");
    } catch (_e) {
      return String(href).slice(0, 120);
    }
  }

  function compactCssSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    const tag = (el.tagName || "").toLowerCase();
    if (el.id && /^[a-zA-Z_][\w-]*$/.test(el.id)) return `#${el.id}`;
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
    if (testId) return `${tag}[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    const nameAttr = el.getAttribute("name");
    if (nameAttr) return `${tag}[name="${nameAttr.replace(/"/g, '\\"')}"]`;
    const aria = el.getAttribute("aria-label");
    if (aria) return `${tag}[aria-label="${aria.slice(0, 50).replace(/"/g, '\\"')}"]`;
    const cls = typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter((c) => c && /^[a-zA-Z_][\w-]*$/.test(c) && !/^(?:active|hover|focus|selected)$/i.test(c)).slice(0, 2)
      : [];
    return cls.length ? `${tag}.${cls.join(".")}` : tag;
  }

  function nearbyHeadingOf(el) {
    if (!el || !el.closest) return "";
    const sec = el.closest("section, article, nav, header, main, aside, form, div");
    if (!sec || !sec.querySelector) return "";
    const h = sec.querySelector("h1, h2, h3, h4, [role='heading']");
    return h ? norm(h.textContent).slice(0, 80) : "";
  }

  function nearbyTextOf(el) {
    if (!el || !el.closest) return "";
    const box = el.closest("label,li,article,tr");
    return box ? norm(box.textContent).slice(0, 80) : "";
  }

  function conciseTextOf(el, tag) {
    if (!el || tag === "select" || tag === "form" || tag === "input" || tag === "textarea") return "";
    try {
      if (el.querySelector && el.querySelector("select, form")) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll("select, form, script, style, [hidden]").forEach((n) => n.remove());
        return norm(clone.textContent).slice(0, 60);
      }
    } catch (_e) {}
    return norm(el.innerText || el.textContent).slice(0, 60);
  }

  function semanticTarget(el) {
    if (!el || el.nodeType !== 1) return { role: "unknown", name: "" };
    const tag = (el.tagName || "").toLowerCase();
    let role = el.getAttribute("role");
    if (!role) {
      if (tag === "a" && el.hasAttribute("href")) role = "link";
      else if (tag === "button") role = "button";
      else if (tag === "select") role = "combobox";
      else if (tag === "textarea") role = "textbox";
      else if (tag === "input") {
        const ty = (el.getAttribute("type") || "text").toLowerCase();
        role = ty === "search" ? "searchbox" : (["button", "submit", "reset"].includes(ty) ? "button" : "textbox");
      } else {
        role = "button";
      }
    }
    const ariaLabel = norm(el.getAttribute("aria-label"));
    const title = norm(el.getAttribute("title"));
    const placeholder = norm(el.getAttribute("placeholder"));
    const nameAttr = norm(el.getAttribute("name"));
    const id = norm(el.id);
    const lbl = id && document.querySelector ? norm((document.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`) || {}).textContent) : "";
    const wrapLbl = el.closest && el.closest("label") ? norm(el.closest("label").textContent) : "";
    const text = conciseTextOf(el, tag);
    const name = ariaLabel || title || lbl || placeholder || text || (tag === "select" ? wrapLbl : "") || id || nameAttr;
    const hrefPath = tag === "a" && el.getAttribute("href") ? cleanHrefPath(el.getAttribute("href")) : "";
    const testId = norm(el.getAttribute("data-testid") || el.getAttribute("data-test-id"));
    const clsStr = typeof el.className === "string" ? el.className : "";
    const descBlob = `${id} ${nameAttr} ${ariaLabel} ${title} ${text} ${clsStr}`;
    const form = el.closest ? el.closest("form") : null;
    const isSearchForm = Boolean(
      form && (
        String(form.getAttribute("role") || "").toLowerCase() === "search" ||
        (String(form.getAttribute("method") || "get").toLowerCase() === "get" &&
          form.querySelector && form.querySelector('input[type="search"], input[name="k"], input[name="q"], input[name="search_query"], input[name*="search" i]'))
      )
    );
    const trueConseq = /\b(?:buy|pay|checkout|purchase|order|delete|remove|destroy|transfer|withdraw|publish|send|post|confirm|apply|register|sign\s*up|subscribe|unsubscribe|login|log\s*in|sign\s*in|password)\b/i;
    const isSearchSubmit = !trueConseq.test(descBlob) && (/search/i.test(descBlob) || isSearchForm);
    const out = {
      tag,
      role,
      name,
      text,
      ariaLabel,
      title,
      placeholder,
      nameAttr,
      id,
      hrefPath,
      testId,
      ...(isSearchSubmit ? { isSearchSubmit: true } : {}),
      cssSelector: compactCssSelector(el),
      nearHeading: nearbyHeadingOf(el),
      nearby: nearbyTextOf(el),
    };
    if (tag === "select" && el.selectedIndex >= 0 && el.options[el.selectedIndex]) {
      out.option = norm(el.options[el.selectedIndex].textContent);
      out.optionValue = String(el.value || "");
    }
    return out;
  }

  function sameInputTarget(a, b) {
    if (!a || !b) return false;
    if (a.id && b.id && a.id === b.id) return true;
    if (a.nameAttr && b.nameAttr && a.nameAttr === b.nameAttr && a.tag === b.tag) return true;
    if (a.placeholder && b.placeholder && a.placeholder === b.placeholder) return true;
    if (a.cssSelector && b.cssSelector && a.cssSelector === b.cssSelector) return true;
    return a.role === b.role && a.name === b.name;
  }

  function snapshotSummary() {
    const ps = root.PolySkill;
    const results = ps && typeof ps.extractResults === "function" ? ps.extractResults(document) : [];
    return {
      url: root.location.href,
      resultCount: results.length,
      prices: results.slice(0, 12).map((r) => r.price),
    };
  }

  function recordEvent(kind, el, extra = {}, ev = null) {
    if (!recording || !el) return;
    if (isWebxOwnElement(el, ev) || isHiddenOrInvisible(el)) return;
    const before = snapshotSummary();
    const target = semanticTarget(el);
    const mutBefore = pendingMutations;
    const action = extra.action || (kind === "input" ? "type" : kind);
    const url = root.location ? root.location.href : "";
    const last = events[events.length - 1];
    if (kind === "input" && last && last.kind === "input" && sameInputTarget(last.target, target)) {
      last.ts = Date.now();
      last.value = extra.value;
      last.url = url;
      if (typeof onEventCb === "function") {
        try { onEventCb({ ...last, replaceLastInput: true }); } catch (_e) {}
      }
      return;
    }
    const entry = {
      kind,
      action,
      ts: Date.now(),
      url,
      target,
      before,
      ...extra,
    };
    events.push(entry);
    if (typeof onEventCb === "function") {
      try { onEventCb(entry); } catch (_e) {}
    }
    setTimeout(() => {
      entry.after = snapshotSummary();
      entry.domChanged = pendingMutations > mutBefore || entry.after.url !== before.url || entry.after.resultCount !== before.resultCount;
    }, 60);
  }

  function resolveClickTarget(ev) {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
    const raw = (path.length && path[0] && path[0].nodeType === 1 ? path[0] : ev.target);
    if (raw && raw.closest) {
      const hit = raw.closest('a, button, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="option"]');
      if (hit) return hit;
    }
    for (const node of path) {
      if (node && node.nodeType === 1 && node.matches && node.matches('a, button, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="option"]')) {
        return node;
      }
    }
    return raw;
  }

  function flushPendingInput(el, ev) {
    if (!el || el.nodeType !== 1) return;
    const tag = (el.tagName || "").toLowerCase();
    const ty = (el.getAttribute("type") || "text").toLowerCase();
    if (tag === "textarea" || (tag === "input" && !["checkbox", "radio", "submit", "button", "reset", "file"].includes(ty))) {
      recordEvent("input", el, { action: "type", value: String(el.value || "") }, ev);
    }
  }

  function onClick(ev) {
    if (!isUserTrusted(ev)) return;
    const target = resolveClickTarget(ev);
    if (!target || isWebxOwnElement(target, ev) || isHiddenOrInvisible(target)) return;
    const tag = (target.tagName || "").toLowerCase();
    if (tag === "form") return;
    const ty = tag === "input" ? (target.getAttribute("type") || "text").toLowerCase() : "";
    if (tag === "textarea" || tag === "select" || (tag === "input" && !["submit", "button", "reset", "checkbox", "radio"].includes(ty))) {
      return; // Focusing a text input or select shouldn't emit a spurious click before typing/selecting
    }
    const form = target.form || (target.closest && target.closest("form")) || null;
    if (form && (ty === "submit" || tag === "button" || target.getAttribute("type") === "submit")) {
      lastSubmitTrigger = { ts: Date.now(), form };
    }
    recordEvent("click", target, { action: "click" }, ev);
  }

  function onInput(ev) {
    if (!isUserTrusted(ev)) return;
    const el = ev.target;
    if (!el || el.nodeType !== 1 || isHiddenOrInvisible(el)) return;
    const tag = (el.tagName || "").toLowerCase();
    const ty = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : "";
    if (tag === "select" || ["checkbox", "radio", "hidden"].includes(ty)) return;
    recordEvent("input", el, { action: "type", value: el.value !== undefined ? String(el.value) : "" }, ev);
  }

  function onChange(ev) {
    if (!isUserTrusted(ev)) return;
    const el = ev.target;
    if (!el || el.nodeType !== 1 || isHiddenOrInvisible(el)) return;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "select") {
      const optText = el.selectedIndex >= 0 && el.options[el.selectedIndex] ? norm(el.options[el.selectedIndex].textContent) : "";
      recordEvent("change", el, { action: "select", value: String(el.value || optText || ""), optionText: optText }, ev);
      return;
    }
    const ty = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : "";
    if (tag === "textarea" || (tag === "input" && !["checkbox", "radio", "submit", "button", "reset", "hidden"].includes(ty))) {
      recordEvent("input", el, { action: "type", value: el.value !== undefined ? String(el.value) : "" }, ev);
    }
  }

  function onSubmit(ev) {
    if (!isUserTrusted(ev)) return;
    const form = ev.target && ev.target.closest ? ev.target.closest("form") : ev.target;
    if (form && lastSubmitTrigger.form === form && (Date.now() - lastSubmitTrigger.ts) < 800) {
      return; // Suppress redundant form submit (and duplicate input flush) right after search/submit button click or Enter key
    }
    if (form && form.querySelectorAll) {
      form.querySelectorAll("input:not([type='hidden']), textarea").forEach((inp) => {
        if (inp.value && !isHiddenOrInvisible(inp)) flushPendingInput(inp, ev);
      });
    }
    if (form && form.tagName === "FORM") {
      const submitBtn = form.querySelector && form.querySelector('button[type="submit"], input[type="submit"], button:not([type="button"])');
      if (submitBtn && !isHiddenOrInvisible(submitBtn)) {
        recordEvent("submit", submitBtn, { action: "submit" }, ev);
      }
      return;
    }
    recordEvent("submit", ev.target, { action: "submit" }, ev);
  }

  function onKeydown(ev) {
    if (!isUserTrusted(ev)) return;
    if (ev.key === "Enter") {
      const el = ev.target;
      if (isHiddenOrInvisible(el)) return;
      flushPendingInput(el, ev);
      const form = (el && el.form) || (el && el.closest && el.closest("form")) || null;
      if (form) lastSubmitTrigger = { ts: Date.now(), form };
      recordEvent("key", el, { action: "submit", key: "Enter" }, ev);
    }
  }

  function start(initialNarration = "", opts = {}) {
    if (typeof opts.onEvent === "function") onEventCb = opts.onEvent;
    if (opts.resume && Array.isArray(opts.events) && !events.length) {
      events = opts.events.slice();
    }
    if (recording) return { ok: true, recording: true };
    recording = true;
    if (!opts.resume) {
      events = [];
    }
    narration = String(initialNarration || narration || "");
    pendingMutations = 0;
    mo = new MutationObserver((list) => { pendingMutations += list.length; });
    if (document.documentElement) {
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("keydown", onKeydown, true);
    return { ok: true, recording: true };
  }

  function stop() {
    if (!recording) return { ok: true, events: events.slice(), narration };
    recording = false;
    if (mo) { mo.disconnect(); mo = null; }
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("submit", onSubmit, true);
    document.removeEventListener("keydown", onKeydown, true);
    return { ok: true, events: events.slice(), narration };
  }

  function attachNarration(text) {
    narration = String(text || "");
    return { ok: true, narration };
  }

  root.__polySkillRecorder = {
    start,
    stop,
    attachNarration,
    getEvents: () => events.slice(),
    isRecording: () => recording,
  };
})(typeof window !== "undefined" ? window : globalThis);

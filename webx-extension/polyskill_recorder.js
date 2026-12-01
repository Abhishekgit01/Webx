/* PolySkill Demonstration Recorder — capture-phase listeners + semantic target + DOM diff effects. */
(function (root) {
  "use strict";

  if (root.__polySkillRecorder) return;

  let recording = false;
  let events = [];
  let narration = "";
  let mo = null;
  let pendingMutations = 0;
  let onEventCb = null;

  function norm(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function nearbyTextOf(el) {
    if (!el || !el.closest) return "";
    const box = el.closest("label,li,article,tr,div,form");
    return box ? norm(box.textContent).slice(0, 100) : "";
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
    const aria = norm(el.getAttribute("aria-label"));
    const ph = norm(el.getAttribute("placeholder"));
    const lbl = el.id && document.querySelector ? norm((document.querySelector(`label[for="${el.id}"]`) || {}).textContent) : "";
    const wrapLbl = el.closest && el.closest("label") ? norm(el.closest("label").textContent) : "";
    const name = aria || lbl || ph || (tag === "select" ? wrapLbl : "") || norm(el.textContent).slice(0, 80);
    const out = { role, name, nearby: nearbyTextOf(el) };
    if (tag === "select" && el.selectedIndex >= 0 && el.options[el.selectedIndex]) {
      out.option = norm(el.options[el.selectedIndex].textContent);
    }
    return out;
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

  function recordEvent(kind, el, extra = {}) {
    if (!recording || !el) return;
    if (el.closest && el.closest("[data-polyskill-overlay]")) return;
    const before = snapshotSummary();
    const target = semanticTarget(el);
    const mutBefore = pendingMutations;
    const last = events[events.length - 1];
    if (kind === "input" && last && last.kind === "input" && last.target && last.target.role === target.role && last.target.name === target.name) {
      last.ts = Date.now();
      last.value = extra.value;
      if (typeof onEventCb === "function") {
        try { onEventCb({ ...last, replaceLastInput: true }); } catch (_e) {}
      }
      return;
    }
    const entry = {
      kind,
      ts: Date.now(),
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

  function flushPendingInput(el) {
    if (!el || el.nodeType !== 1) return;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") {
      recordEvent("input", el, { value: String(el.value || "") });
    }
  }

  function onClick(ev) { recordEvent("click", resolveClickTarget(ev)); }
  function onInput(ev) { recordEvent("input", ev.target, { value: ev.target && ev.target.value !== undefined ? String(ev.target.value) : "" }); }
  function onChange(ev) { recordEvent("change", ev.target, { value: ev.target && ev.target.value !== undefined ? String(ev.target.value) : "" }); }
  function onSubmit(ev) {
    const form = ev.target && ev.target.closest ? ev.target.closest("form") : ev.target;
    if (form && form.querySelectorAll) {
      form.querySelectorAll("input, textarea").forEach((inp) => { if (inp.value) flushPendingInput(inp); });
    }
    recordEvent("submit", ev.target);
  }
  function onKeydown(ev) {
    if (ev.key === "Enter") {
      flushPendingInput(ev.target);
      recordEvent("key", ev.target, { key: "Enter" });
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

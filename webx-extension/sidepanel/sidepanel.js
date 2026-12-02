/* Webx side panel: UI, voice capture, and orchestration client. */
"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_TARGET_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSc4DxOKb7AUBpN01aqSON1BdUWjx1Pxo682dH59GVoWgcXj6Q/viewform";
const PHASES = ["consent", "capture", "handoff", "fill", "verify"];
const QUICK_COMMANDS = {
  mission: "Get price and apply to target form",
  privacy: "Reject all cookies",
  capture: "Capture the price",
  compare: "Compare prices",
  fill: "Fill the target form",
  readSummary: "Read page summary",
  healA11y: "Heal accessibility",
  reset: "Reset the session",
};
const PHASE_COPY = {
  consent: {
    idle: "Waiting",
    active: "Rejecting non-essential cookies",
    done: "Rejected",
    skipped: "No banner found",
    error: "Failed",
  },
  capture: {
    idle: "Waiting",
    active: "Reading the product page",
    done: "Captured",
    skipped: "Skipped",
    error: "Failed",
  },
  handoff: {
    idle: "Waiting",
    active: "Moving the capture across tabs",
    done: "Target tab ready",
    skipped: "Skipped",
    error: "Failed",
  },
  fill: {
    idle: "Waiting",
    active: "Writing and verifying fields",
    done: "Fields verified",
    skipped: "Skipped",
    error: "Failed",
  },
  verify: {
    idle: "Waiting",
    active: "Checking the receipt",
    done: "Receipt verified",
    skipped: "Skipped",
    error: "Failed",
  },
};
const EMPTY_STATE = () => ({
  status: "idle",
  error: null,
  startedAt: null,
  phases: { consent: "idle", capture: "idle", handoff: "idle", fill: "idle", verify: "idle" },
  capture: null,
  metrics: { trackersBlocked: 0, tabs: 0, durationMs: 0 },
  aws: { status: "idle", detail: "Local only" },
  events: [],
});

const ui = {
  settings: null,
  lastState: EMPTY_STATE(),
  initialized: false,
  actionPending: false,
  recording: false,
  transcribing: false,
  mediaRecorder: null,
  mediaStream: null,
  chunks: [],
  recordTimer: null,
  autoStopTimer: null,
  recordStartedAt: 0,
  recognition: null,
  recognitionFinal: "",
  audio: null,
  audioUrl: "",
  lastSpokenRunId: null,
  clearedBefore: null,
  liveTimer: null,
  toastTimer: null,
  heroRunSeq: 0,
  heroRunning: false,
  heroCancelled: false,
  heroPct: 0,
  heroStartedAt: 0,
  heroTimer: null,
  heroRetry: null,
  bridgeOffline: false,
  allToolsOpen: false,
  voiceFailoverNotified: false,
};

function log(level, ...args) {
  const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
  console[method]("[Webx :: SidePanel]", ...args);
}

function messageOf(error) {
  const raw = error && error.message ? error.message : String(error || "Something went wrong.");
  return raw.replace(/\s+/g, " ").trim().slice(0, 300);
}

const PII_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PII_PHONE_RE = /(?<![\w.])(?:\+?\d|\(\d)[\d\s().-]{6,}\d(?!\w)/g;
const PII_SECRET_RE = /\b(?:password|passwd|pwd|cvv|csc|pin|secret|token|ssn)\b/i;

function containsSensitivePII(text) {
  const s = String(text || "");
  if (!s) return false;
  if (PII_EMAIL_RE.test(s) || PII_SECRET_RE.test(s)) return true;
  for (const match of s.matchAll(PII_PHONE_RE)) {
    const digits = String(match[0] || "").replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 15) return true;
  }
  return false;
}

function notifyVoiceFailover(message) {
  if (ui.voiceFailoverNotified) return;
  ui.voiceFailoverNotified = true;
  showToast(message);
}

async function send(type, payload = {}) {
  let response;
  try {
    response = await chrome.runtime.sendMessage({ __webx: true, type, payload });
  } catch (error) {
    throw new Error(`The extension background is unavailable. Reload the extension. (${messageOf(error)})`);
  }
  if (!response) throw new Error("The extension background did not respond. Reload the extension.");
  if (response.ok === false) throw new Error(response.error || "The operation failed.");
  return response;
}

function showToast(message, isError = false) {
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle("is-error", Boolean(isError));
  toast.classList.add("is-visible");
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 4200);
}

/* --- Live Stage: determinate progress, preview cards & self-healing errors --- */
const HERO_DEFAULT_STEPS = [
  { pct: 15, label: "Starting…" },
  { pct: 45, label: "Working locally…" },
  { pct: 78, label: "Preparing preview…" },
];

function setHeaderStatus(state, label, glyph = "●") {
  const pill = $("state-pill");
  const lbl = $("state-label");
  const gl = pill && pill.querySelector(".state-glyph");
  if (pill) pill.setAttribute("data-state", state);
  if (lbl) lbl.textContent = label;
  if (gl) gl.textContent = glyph;
  const appEl = document.querySelector(".app");
  if (appEl) appEl.dataset.busy = state === "working" ? "true" : "false";
}

function setHeroProgress(pct, label) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  ui.heroPct = clamped;
  const row = $("proactive-progress-row");
  const fill = $("proactive-progress-fill");
  const labelEl = $("proactive-progress-label");
  const bar = row && row.querySelector(".canvas-progress-track");
  const card = $("proactive-context-card");
  if (card) card.classList.toggle("is-scanning", clamped < 100);
  if (row) row.hidden = false;
  if (fill) fill.style.width = `${clamped}%`;
  if (labelEl) labelEl.textContent = label ? `${label} (${clamped}%)` : `Working… (${clamped}%)`;
  if (bar) bar.setAttribute("aria-valuenow", String(clamped));
  setHeaderStatus("working", `Running · ${clamped}%`, "●");
}

function startHeroClock() {
  stopHeroClock();
  ui.heroStartedAt = performance.now();
}

function stopHeroClock() {
  if (ui.heroTimer) {
    clearInterval(ui.heroTimer);
    ui.heroTimer = null;
  }
}

function hideHeroError() {
  const box = $("hero-error");
  if (box) box.hidden = true;
}

function showHeroError(message) {
  const text = messageOf(message);
  const box = $("hero-error");
  const textEl = $("hero-error-text");
  const retry = $("hero-retry-btn");
  if (textEl) textEl.textContent = text;
  if (box) box.hidden = false;
  if (retry) retry.disabled = typeof ui.heroRetry !== "function";
  const bridgeLike = /bridge|127\.0\.0\.1|fetch|offline|timed out|took too long|did not respond/i.test(text);
  setHeaderStatus("error", bridgeLike ? "Bridge Offline" : "Action failed", "!");
  showToast(text, true);
}

function heroResultCard(title, subtitle) {
  const card = document.createElement("article");
  card.className = "hero-result-card";
  const head = document.createElement("div");
  head.className = "hero-result-head";
  const copy = document.createElement("div");
  const h = document.createElement("h2");
  h.textContent = title;
  copy.appendChild(h);
  if (subtitle) {
    const p = document.createElement("p");
    p.className = "hero-result-sub";
    p.textContent = subtitle;
    copy.appendChild(p);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "hero-result-close";
  close.setAttribute("aria-label", "Dismiss preview");
  close.textContent = "×";
  close.addEventListener("click", () => {
    const wrap = $("hero-result");
    if (wrap) {
      wrap.replaceChildren();
      wrap.hidden = true;
    }
    const idle = $("hero-idle");
    if (idle) idle.hidden = false;
  });
  head.appendChild(copy);
  head.appendChild(close);
  const body = document.createElement("div");
  body.className = "hero-result-body";
  const actions = document.createElement("div");
  actions.className = "hero-result-actions";
  card.appendChild(head);
  card.appendChild(body);
  card.appendChild(actions);
  return { card, body, actions };
}

function heroAddRow(body, label, value) {
  const row = document.createElement("div");
  row.className = "hero-result-row";
  const key = document.createElement("span");
  key.textContent = label;
  const val = document.createElement("strong");
  val.textContent = String(value === undefined || value === null || value === "" ? "—" : value);
  row.appendChild(key);
  row.appendChild(val);
  body.appendChild(row);
}

function heroAddCode(body, value) {
  const code = document.createElement("p");
  code.className = "hero-code";
  code.textContent = String(value || "");
  body.appendChild(code);
}

function heroAddList(body, items) {
  const list = document.createElement("ul");
  list.className = "hero-mini-list";
  for (const item of items || []) {
    if (!item) continue;
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = String(item);
    li.appendChild(span);
    list.appendChild(li);
  }
  if (list.children.length) body.appendChild(list);
}

function heroAddPill(body, text) {
  const pill = document.createElement("span");
  pill.className = "hero-pill";
  pill.textContent = text;
  body.appendChild(pill);
}

function heroAddAction(actions, label, handler, primary = false) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `hero-action-btn${primary ? " is-primary" : ""}`;
  btn.textContent = label;
  btn.addEventListener("click", handler);
  actions.appendChild(btn);
  return btn;
}

function showHeroResult(card) {
  const wrap = $("hero-result");
  if (!wrap) return;
  wrap.replaceChildren(card);
  wrap.hidden = false;
  const idle = $("hero-idle");
  if (idle) idle.hidden = true;
  try {
    wrap.scrollTo({ top: 0, behavior: "smooth" });
  } catch (_error) {
    wrap.scrollTop = 0;
  }
}

function heroCopyCard(res, copied) {
  const { card, body, actions } = heroResultCard("Clean link ready", copied ? "Copied to your clipboard ✓" : "Clipboard blocked — copy manually");
  heroAddRow(body, "Removed", `${res.removedCount || 0} tracker${res.removedCount === 1 ? "" : "s"}`);
  heroAddCode(body, res.cleanUrl);
  heroAddAction(actions, copied ? "Copied ✓" : "Copy again", async () => {
    try {
      await navigator.clipboard.writeText(res.cleanUrl);
      showToast("Copied clean link");
    } catch (_error) {
      showToast("Clipboard is unavailable. Select the URL above.", true);
    }
  }, true);
  return card;
}

function heroOrganizeCard(res) {
  const groups = Array.isArray(res.groups) ? res.groups : [];
  const duplicates = Array.isArray(res.duplicates) ? res.duplicates : [];
  const { card, body, actions } = heroResultCard(
    "Tabs organized",
    res.spokenSummary || `Scanned ${res.totalScanned || 0} open tabs`
  );
  heroAddRow(body, "Groups", groups.length);
  heroAddRow(body, "Tabs grouped", res.tabsGrouped || 0);
  heroAddRow(body, "Duplicates", duplicates.length);
  if (groups.length) {
    heroAddList(body, groups.slice(0, 4).map((g) => `${g.title || "Group"} · ${(g.tabs || []).length} tabs`));
  }
  if (duplicates.length) {
    heroAddAction(actions, `Close ${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"}`, () => {
      runToolWithProgress("Close duplicate tabs", [
        { pct: 20, label: "Checking duplicate tabs…" },
        { pct: 60, label: "Closing duplicate tabs…" },
        { pct: 85, label: "Refreshing organizer…" },
      ], async (ctx) => {
        const tabIds = duplicates.map((d) => d.tabId).filter((id) => typeof id === "number");
        const closed = await send("tabs:closeDuplicates", { tabIds });
        ctx.setStep(85, "Refreshing organizer…");
        const refreshed = await window.__webxOrganizeTabs();
        ctx.renderResult(heroOrganizeCard(refreshed || res));
        showToast(`Closed ${(closed && closed.closedCount) || tabIds.length} duplicate tab(s) ✓`);
        return closed;
      });
    }, true);
  }
  return card;
}

function heroBriefingCard(res) {
  const turns = Array.isArray(res.turns) ? res.turns : [];
  const { card, body, actions } = heroResultCard(res.headline || "Tab briefing ready", `${turns.length} voice turns · Juno & Mira`);
  heroAddRow(body, "Tabs covered", res.tabs_used || turns.length);
  heroAddRow(body, "Source", res.source === "deterministic_fallback" ? "Local fallback" : "Local Gemma 3 + Woof");
  heroAddList(body, turns.slice(0, 3).map((t) => `${t.speaker || "Juno"}: ${String(t.text || "").slice(0, 72)}${String(t.text || "").length > 72 ? "…" : ""}`));
  heroAddAction(actions, "Open briefing", () => {
    const cardEl = $("tab-briefing-card");
    if (cardEl) {
      cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
      cardEl.classList.add("hero-pulse");
      setTimeout(() => cardEl.classList.remove("hero-pulse"), 900);
    }
  }, true);
  return card;
}

function heroExplainerCard(res) {
  const spec = (res && res.spec) || {};
  const { card, body, actions } = heroResultCard(spec.title || "Visual explainer ready", spec.subtitle || "Interactive diagram + Juno & Mira walkthrough");
  heroAddRow(body, "Hotspots", Array.isArray(spec.hotspots) ? spec.hotspots.length : 0);
  heroAddRow(body, "Voice turns", Array.isArray(spec.turns) ? spec.turns.length : 0);
  if (Array.isArray(spec.hotspots) && spec.hotspots.length) {
    heroAddList(body, spec.hotspots.slice(0, 3).map((h) => h.label || h.title || "Hotspot"));
  }
  heroAddAction(actions, "Open explainer", () => {
    const cardEl = $("explainer-stage-card");
    if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, true);
  return card;
}

function heroCanvasCard(res) {
  const spec = (res && res.spec) || {};
  const components = Array.isArray(spec.components) ? spec.components : [];
  const { card, body, actions } = heroResultCard(spec.title || "Mini-app ready", spec.subtitle || "Declarative Webx Canvas");
  heroAddRow(body, "Components", components.length);
  heroAddRow(body, "Source", res.source === "bridge" ? "Local Gemma 3" : "Local fallback");
  heroAddAction(actions, "Open canvas", () => {
    const cardEl = $("canvas-stage-card");
    if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, true);
  return card;
}

function heroMindmapCard(res) {
  const tree = (res && res.tree) || {};
  const children = Array.isArray(tree.children) ? tree.children : [];
  const { card, body, actions } = heroResultCard(tree.root || "Mindmap ready", `${children.length} branches mapped from open tabs`);
  heroAddList(body, children.slice(0, 4).map((c) => c.label || "Branch"));
  heroAddAction(actions, "Open mindmap", () => {
    const cardEl = $("mindmap-stage-card");
    if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, true);
  return card;
}

function heroComfortCard(res) {
  const open = Boolean(res && res.open);
  const { card, body, actions } = heroResultCard(
    open ? "Comfort Lens is active on this page" : "Comfort Lens is off",
    open ? "Distraction-free reading view is on. Press Turn Off to restore the page." : "Tap Turn On to extract a calm reading view."
  );
  if (res && res.paragraphs) heroAddRow(body, "Paragraphs", res.paragraphs);
  heroAddAction(actions, open ? "Turn Off" : "Turn On", () => {
    runToolWithProgress("Comfort Lens", [
      { pct: 20, label: "Connecting to page…" },
      { pct: 55, label: open ? "Restoring page view…" : "Extracting readable view…" },
      { pct: 85, label: "Preparing preview…" },
    ], async (ctx) => {
      ctx.setStep(55, open ? "Restoring page view…" : "Extracting readable view…");
      const next = await send("sp:toggleComfort");
      if (!next || next.ok === false) throw new Error((next && next.error) || "Comfort Lens could not toggle.");
      ctx.renderResult(heroComfortCard(next));
      showToast(next.open ? "Comfort Lens active" : "Comfort Lens off");
      return next;
    });
  }, true);
  return card;
}

function heroUnitPriceCard(res) {
  const fees = Array.isArray(res && res.fees) ? res.fees : [];
  const count = (res && res.count) || 0;
  const { card, body, actions } = heroResultCard(
    `Unit-Price X-Ray found ${count} price${count === 1 ? "" : "s"}`,
    fees.length ? `${fees.length} hidden fee${fees.length === 1 ? "" : "s"} detected` : "Normalized unit prices tagged on the page"
  );
  heroAddRow(body, "Tagged prices", count);
  if (fees.length) {
    heroAddList(body, fees.slice(0, 6).map((f) => `${f.label}: +${f.amount}`));
    heroAddAction(actions, "Preview list", () => {
      showToast(`Fees: ${fees.map((f) => `${f.label} +${f.amount}`).join(", ")}`);
    }, true);
  }
  return card;
}

function heroCursorCard(res) {
  const enabled = Boolean(res && res.enabled);
  const { card, body, actions } = heroResultCard(
    enabled ? "Cursor Explain armed" : "Cursor Explain disarmed",
    enabled ? "Hover or Tab to any element on the page to inspect it." : "Element explanations are off for this page."
  );
  heroAddAction(actions, enabled ? "Turn Off" : "Turn On", () => {
    runToolWithProgress("Cursor Explain", [
      { pct: 25, label: "Connecting to page…" },
      { pct: 60, label: enabled ? "Disarming inspector…" : "Arming inspector…" },
      { pct: 88, label: "Preparing preview…" },
    ], async (ctx) => {
      ctx.setStep(60, enabled ? "Disarming inspector…" : "Arming inspector…");
      const next = await send("explain:toggle", { enabled: !enabled });
      if (!next || next.ok === false) throw new Error((next && next.error) || "Cursor Explain could not toggle.");
      ctx.renderResult(heroCursorCard(next));
      showToast(next.enabled ? "Cursor Explain enabled" : "Cursor Explain disabled");
      return next;
    });
  }, true);
  return card;
}

function heroCircleCard(res) {
  const { card, body, actions } = heroResultCard(
    "Circle-to-Search armed",
    "Drag on the page to circle anything — then release to search or explain it."
  );
  heroAddRow(body, "Shortcut", "Alt+Shift+S");
  heroAddAction(actions, "Disarm overlay", () => {
    runToolWithProgress("Disarm circle overlay", [
      { pct: 30, label: "Connecting to page…" },
      { pct: 75, label: "Clearing overlay…" },
    ], async () => {
      const sent = await send("tab:sendSafe", { messageType: "overlay:destroy", messagePayload: {} });
      showToast("Circle-to-Search disarmed");
      return sent;
    });
  });
  return card;
}

function heroHopperCard(res) {
  const open = Boolean(res && res.open);
  const { card, body, actions } = heroResultCard(
    open ? "Clip Hopper is open" : "Clip Hopper is closed",
    open ? "Select text to stack clips, then paste them into any form." : "Open the hopper to collect and reuse snippets."
  );
  heroAddAction(actions, open ? "Close Hopper" : "Open Hopper", () => {
    runToolWithProgress("Clip Hopper", [
      { pct: 25, label: "Connecting to page…" },
      { pct: 70, label: open ? "Closing hopper…" : "Opening hopper…" },
    ], async (ctx) => {
      const next = await send("sp:toggleHopper");
      if (!next || next.ok === false) throw new Error((next && next.error) || "Clip Hopper could not toggle.");
      ctx.renderResult(heroHopperCard(next));
      showToast(next.open ? "Clip Hopper open" : "Clip Hopper closed");
      return next;
    });
  }, true);
  return card;
}

function heroNumbersCard(res) {
  const count = (res && res.count) || 0;
  const { card, body, actions } = heroResultCard(
    `Numbered Click armed · ${count} target${count === 1 ? "" : "s"}`,
    "Type a number on the page to click that target instantly."
  );
  heroAddAction(actions, "Disarm numbers", () => {
    runToolWithProgress("Disarm numbered click", [
      { pct: 30, label: "Connecting to page…" },
      { pct: 75, label: "Clearing badges…" },
    ], async (ctx) => {
      const next = await send("sp:toggleNumbers");
      ctx.renderResult(heroNumbersCard(next));
      showToast("Numbered Click disarmed");
      return next;
    });
  });
  return card;
}

function heroDevStudioCard(res) {
  const readiness = (res && res.readiness) || {};
  const tools = Array.isArray(res && res.tools) ? res.tools : [];
  const { card, body, actions } = heroResultCard(
    "Site readiness ready",
    res && res.mode === "native" ? "Native WebMCP detected" : `WebMCP polyfilled · ${tools.length} tools`
  );
  heroAddRow(body, "Overall", `${readiness.overall ?? "—"}/100`);
  heroAddRow(body, "Accessibility", readiness.accessibility_score ?? "—");
  heroAddRow(body, "Hygiene", readiness.dark_pattern_score ?? "—");
  heroAddRow(body, "Agent/WebMCP", readiness.agent_readiness_score ?? "—");
  heroAddAction(actions, "Open Dev Studio", () => {
    const cardEl = $("dev-studio-card");
    if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, true);
  return card;
}

function heroTrapsCard(res, verb = "Scanned") {
  const disarmed = Array.isArray(res && res.disarmedCheckboxes) ? res.disarmedCheckboxes : [];
  const traps = Array.isArray(res && res.traps) ? res.traps : [];
  const warnings = Array.isArray(res && res.remainingWarnings) ? res.remainingWarnings : [];
  const { card, body } = heroResultCard(
    `${verb} traps`,
    res && res.consentRejected ? "Consent banner rejected · Sec-GPC active" : "Sec-GPC signal active on this page"
  );
  heroAddRow(body, "Disarmed opt-ins", disarmed.length);
  heroAddRow(body, "Remaining warnings", warnings.length || traps.length);
  if (disarmed.length) heroAddList(body, disarmed.slice(0, 4).map((c) => c.text || "Opt-in unchecked"));
  if (res && res.gpcObservation) heroAddRow(body, "GPC", res.gpcObservation);
  return card;
}

function heroSuccessCard(title, subtitle, rows) {
  const { card, body } = heroResultCard(title, subtitle);
  for (const row of rows || []) heroAddRow(body, row.label, row.value);
  return card;
}

function heroDropzoneCard() {
  const { card, body, actions } = heroResultCard(
    "File Dropzone ready",
    "Drop a PDF, DOCX, image or notes file into the card below — processed locally."
  );
  heroAddAction(actions, "Choose file", () => {
    const input = $("dropzone-file-input");
    if (input) input.click();
  }, true);
  return card;
}

async function runToolWithProgress(toolName, steps, asyncFn, options = {}) {
  const seq = ++ui.heroRunSeq;
  ui.heroRunning = true;
  ui.heroCancelled = false;
  ui.heroRetry = () => runToolWithProgress(toolName, steps, asyncFn, options);
  const list = Array.isArray(steps) && steps.length ? steps : HERO_DEFAULT_STEPS;
  let stepIdx = 0;
  const started = performance.now();

  hideHeroError();
  const resultWrap = $("hero-result");
  if (resultWrap) {
    resultWrap.replaceChildren();
    resultWrap.hidden = true;
  }
  stopHeroClock();
  startHeroClock();
  setHeroProgress(list[0].pct ?? 15, list[0].label || "Starting…");

  const autoTimer = setInterval(() => {
    if (seq !== ui.heroRunSeq) return;
    if (stepIdx < list.length - 1) {
      stepIdx += 1;
      const next = list[stepIdx];
      if ((next.pct || 0) > ui.heroPct) setHeroProgress(next.pct, next.label);
    } else if (ui.heroPct < 90) {
      setHeroProgress(Math.min(90, ui.heroPct + 1), list[list.length - 1].label);
    }
  }, 900);

  const ctx = {
    __rendered: false,
    setStep(pct, label) {
      if (seq !== ui.heroRunSeq || ui.heroCancelled) return;
      if (pct > ui.heroPct) setHeroProgress(pct, label);
    },
    renderResult(node) {
      if (seq !== ui.heroRunSeq || ui.heroCancelled || !node) return;
      ctx.__rendered = true;
      showHeroResult(node);
    },
    isCancelled() {
      return seq !== ui.heroRunSeq || ui.heroCancelled;
    },
    toast: showToast,
  };

  try {
    const timeoutMs = options.timeout || 45000;
    const result = await Promise.race([
      Promise.resolve().then(() => asyncFn(ctx)),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("This tool took too long. The local bridge may be offline.")), timeoutMs);
      }),
    ]);
    if (seq !== ui.heroRunSeq || ui.heroCancelled) return null;
    if (result === false || (result && result.ok === false)) {
      throw new Error((result && result.error) || `${toolName} did not finish.`);
    }
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    setHeroProgress(100, `Done in ${seconds}s`);
    stopHeroClock();
    ui.heroRunning = false;
    setTimeout(() => {
      if (seq === ui.heroRunSeq && !ui.heroRunning) {
        const row = $("proactive-progress-row");
        const fill = $("proactive-progress-fill");
        const card = $("proactive-context-card");
        if (row) row.hidden = true;
        if (fill) fill.style.width = "0%";
        if (card) card.classList.remove("is-scanning");
        setHeaderStatus(ui.bridgeOffline ? "error" : "ready", ui.bridgeOffline ? "Bridge Offline" : "Ready", ui.bridgeOffline ? "○" : "●");
      }
    }, 550);
    return result;
  } catch (error) {
    if (seq !== ui.heroRunSeq || ui.heroCancelled) return null;
    stopHeroClock();
    ui.heroRunning = false;
    const row = $("proactive-progress-row");
    const card = $("proactive-context-card");
    if (row) row.hidden = true;
    if (card) card.classList.remove("is-scanning");
    showHeroError(error);
    return null;
  } finally {
    clearInterval(autoTimer);
  }
}


function formatDuration(ms) {
  const seconds = Math.max(0, Number(ms) || 0) / 1000;
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
}

function formatClock(value) {
  try {
    return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch (_error) {
    return "—";
  }
}

function shortUrl(value) {
  try {
    const parsed = new URL(value);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch (_error) {
    return String(value || "—");
  }
}

function syncControls() {
  const running = ui.actionPending || (ui.lastState && ui.lastState.status === "running");
  const lock = running || ui.recording || ui.transcribing;
  document.querySelectorAll(".quick-actions button").forEach((button) => {
    button.disabled = lock;
  });
  const input = $("command-input");
  const planBtn = $("plan-btn");
  const sendButton = $("command-form") && $("command-form").querySelector("button[type='submit']");
  if (input) input.disabled = lock;
  if (planBtn) planBtn.disabled = lock;
  if (sendButton) sendButton.disabled = lock;
  const cloud = $("cloud-sync");
  const demo = $("open-demo");
  if (cloud) cloud.disabled = lock;
  if (demo) demo.disabled = lock;

  const mic = $("mic-button");
  if (mic) mic.disabled = ui.transcribing || (running && !ui.recording);
  const orb = $("jarvis-orb-btn");
  if (orb) orb.disabled = Boolean(ui.transcribing);
}

function setStatusError(message) {
  const pill = $("state-pill");
  const label = $("state-label");
  const copy = $("status-copy");
  if (pill) pill.className = "state-pill state-error";
  if (label) label.textContent = "Stopped";
  if (copy) copy.textContent = message;
}

function updateEngineBadge() {
  const settings = ui.settings || {};
  const hasKey = Boolean(String(settings.elevenLabsApiKey || "").trim());
  const badge = $("engine-pill");
  if (badge) badge.textContent = hasKey ? "ElevenLabs" : "Local Woof";
  const note = $("voice-note");
  if (note) {
    note.textContent = hasKey
      ? "Tap the mic, speak, then tap again. ElevenLabs STT with browser fallback."
      : "Text commands always work. Add an ElevenLabs key for studio voice; browser speech is the fallback.";
  }
}

function renderPhases(phases) {
  for (const phase of PHASES) {
    const item = document.querySelector(`.step[data-phase="${phase}"]`);
    if (!item) continue;
    const status = (phases && phases[phase]) || "idle";
    item.dataset.state = status;
    const label = $(`phase-${phase}`);
    if (label) label.textContent = (PHASE_COPY[phase] && PHASE_COPY[phase][status]) || status;
  }
}

function renderCapture(capture) {
  const empty = $("capture-empty");
  const body = $("capture-body");
  const method = $("capture-method");
  if (!capture) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    if (method) method.textContent = "No data";
    return;
  }

  if (empty) empty.hidden = true;
  if (body) body.hidden = false;
  if (method) method.textContent = capture.method || "captured";
  const price = $("capture-price");
  const product = $("capture-product");
  const source = $("capture-source");
  const meta = $("capture-meta");
  if (price) price.textContent = capture.price || "—";
  if (product) product.textContent = capture.name || "Featured product";
  if (source) {
    source.textContent = shortUrl(capture.url);
    source.href = capture.url || "#";
    source.title = capture.url || "";
  }
  if (meta) {
    meta.textContent = `${capture.currency || "USD"} · ${capture.method || "capture"} · ${formatClock(capture.capturedAt)}`;
  }
}

function renderCloud(aws) {
  const status = $("cloud-status");
  const button = $("cloud-sync");
  if (!status) return;
  const value = (aws && aws.status) || "idle";
  if (value === "synced") status.textContent = `Synced ${formatClock(aws.syncedAt)} · ${aws.runId || "run"}`;
  else if (value === "syncing") status.textContent = "Sending run summary to AWS…";
  else if (value === "offline") status.textContent = `Cloud offline — local memory kept. ${aws.detail || ""}`.trim();
  else if (value === "disabled") status.textContent = "No endpoint configured";
  else if (value === "skipped") status.textContent = aws.detail || "Cloud sync is off";
  else status.textContent = "Local only";
  if (button) button.textContent = value === "offline" ? "Retry" : "Sync";
}

function renderMetrics(metrics) {
  const value = metrics || {};
  const trackers = $("metric-trackers");
  const tabs = $("metric-tabs");
  const duration = $("metric-duration");
  if (trackers) {
    trackers.textContent = String(value.trackersBlocked || 0);
    trackers.title = value.trackerSummary || "";
    const label = trackers.nextElementSibling;
    if (label) label.textContent = value.trackerSummary || "Trackers blocked";
  }
  if (tabs) tabs.textContent = String(value.tabs || 0);
  if (duration) duration.textContent = value.durationMs ? formatDuration(value.durationMs) : "0.0s";
}

function renderLogs(events) {
  const list = $("log-list");
  const empty = $("log-empty");
  if (!list || !empty) return;
  const visible = (events || []).filter((event) => {
    if (!ui.clearedBefore) return true;
    const timestamp = Date.parse(event.ts || "");
    return Number.isFinite(timestamp) && timestamp > ui.clearedBefore;
  });

  const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
  const previousScroll = list.scrollTop;
  list.textContent = "";
  if (!visible.length) {
    empty.hidden = false;
    empty.textContent = ui.clearedBefore
      ? "View cleared. New events will appear here."
      : "Events appear here as the agent works.";
    return;
  }
  empty.hidden = true;

  for (const event of visible) {
    const item = document.createElement("li");
    item.className = `log-item level-${event.level || "info"}`;

    const time = document.createElement("span");
    time.className = "log-time";
    time.textContent = formatClock(event.ts);

    const entry = document.createElement("div");
    entry.className = "log-entry";
    const tag = document.createElement("span");
    tag.className = "log-tag";
    tag.textContent = event.component || "Agent";
    const message = document.createElement("span");
    message.className = "log-message";
    message.textContent = event.message || "";
    entry.append(tag, message);
    item.append(time, entry);
    list.append(item);
  }

  if (wasNearBottom) list.scrollTop = list.scrollHeight;
  else list.scrollTop = previousScroll;
}

function statusTextFor(state) {
  if (state.status === "running") {
    const latest = (state.events || []).slice(-1)[0];
    return (latest && latest.message) || "Working through the runbook…";
  }
  if (state.status === "error") return state.error || "The mission stopped. Check the activity log.";
  if (state.status === "complete") {
    const price = (state.capture && state.capture.price) || (state.lastRun && state.lastRun.price);
    return price ? `Captured ${price} and verified the target form.` : "Mission complete. The target form was verified.";
  }
  return "Open a product page, then ask Webx to move the price into your target form.";
}

function renderRunTime() {
  const target = $("run-time");
  if (!target) return;
  const state = ui.lastState || {};
  if (state.status === "running" && state.startedAt) {
    const started = Date.parse(state.startedAt);
    if (Number.isFinite(started)) {
      target.textContent = formatDuration(Date.now() - started);
      return;
    }
  }
  if (state.metrics && state.metrics.durationMs) {
    target.textContent = formatDuration(state.metrics.durationMs);
    return;
  }
  target.textContent = "—";
}

function syncLiveTimer() {
  const running = ui.lastState && ui.lastState.status === "running";
  if (running && !ui.liveTimer) {
    ui.liveTimer = setInterval(renderRunTime, 250);
  } else if (!running && ui.liveTimer) {
    clearInterval(ui.liveTimer);
    ui.liveTimer = null;
  }
  renderRunTime();
}

let compareSort = { key: "priceValue", asc: true };

function renderComparison(comparison) {
  const box = $("compare-list");
  const reasonEl = $("compare-reason");
  const tbody = $("compare-tbody");
  if (!box || !tbody) return;
  if (!comparison || !Array.isArray(comparison.items) || !comparison.items.length) {
    box.hidden = true;
    tbody.innerHTML = "";
    if (reasonEl) reasonEl.textContent = "";
    return;
  }
  box.hidden = false;
  if (reasonEl) reasonEl.textContent = comparison.reason || `Compared ${comparison.items.length} tabs`;

  const items = [...comparison.items].sort((a, b) => {
    const av = a[compareSort.key];
    const bv = b[compareSort.key];
    if (compareSort.key === "priceValue") {
      const na = typeof av === "number" ? av : Number.POSITIVE_INFINITY;
      const nb = typeof bv === "number" ? bv : Number.POSITIVE_INFINITY;
      return compareSort.asc ? na - nb : nb - na;
    }
    return compareSort.asc
      ? String(av || "").localeCompare(String(bv || ""))
      : String(bv || "").localeCompare(String(av || ""));
  });

  tbody.innerHTML = "";
  for (const item of items) {
    const tr = document.createElement("tr");
    const isBest = comparison.best && item.url === comparison.best.url && item.status === "ok";
    if (isBest) tr.style.fontWeight = "600";
    const priceLabel = item.status === "ok"
      ? `${isBest ? "★ " : ""}${item.price}${item.priceType === "range" ? " (range)" : item.priceType === "sale" ? " (sale)" : ""}`
      : "couldn't read";
    const cells = [
      item.host || shortUrl(item.url),
      priceLabel,
      item.availability || "Unknown",
      item.shipping || "shipping unknown",
      item.confidence || "none",
    ];
    for (const val of cells) {
      const td = document.createElement("td");
      td.style.padding = "4px 2px";
      td.textContent = val;
      if (item.errorReason && val === "couldn't read") td.title = item.errorReason;
      tr.appendChild(td);
    }
    const actionTd = document.createElement("td");
    actionTd.style.textAlign = "right";
    actionTd.style.padding = "4px 2px";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "text-button";
    openBtn.textContent = "Open";
    openBtn.addEventListener("click", () => {
      if (item.tabId) send("tab:focus", { tabId: item.tabId }).catch(() => { });
    });
    actionTd.appendChild(openBtn);
    if (item.status === "ok") {
      tr.style.cursor = "pointer";
      tr.addEventListener("click", (e) => {
        if (e.target === openBtn) return;
        send("comparison:select", { capture: item }).catch(() => { });
      });
    }
    tr.appendChild(actionTd);
    tbody.appendChild(tr);
  }
}

function buildSpokenReceipt(state) {
  const cookies = state && state.phases && state.phases.consent === "done"
    ? "Rejected the cookie banner"
    : "Checked for cookie banners";
  const trackers = (state && state.metrics && state.metrics.trackersBlocked) || 0;
  const price = (state && state.lastRun && state.lastRun.price) || (state && state.capture && state.capture.price);
  const lowest = state && state.comparison && state.comparison.winner ? "lowest " : "";
  const pricePart = price ? `found the ${lowest}price of ${price}` : "completed the scan";
  const verified = state && state.phases && state.phases.verify === "done"
    ? "form submitted and verified"
    : "ready for handoff";
  return `${cookies}, blocked ${trackers} trackers, ${pricePart}, ${verified}.`;
}

function computeReceiptHash(state) {
  const runId = (state && state.lastRun && state.lastRun.id) || "local";
  const price = (state && state.lastRun && state.lastRun.price) || (state && state.capture && state.capture.price) || "0";
  const trackers = (state && state.metrics && state.metrics.trackersBlocked) || 0;
  const raw = `${runId}|${price}|${trackers}|verified`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
  }
  return `sig:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function renderReceipt(state) {
  const ticket = $("receipt-ticket");
  if (!ticket) return;
  const isVerified = state && (state.status === "complete" || (state.lastRun && state.lastRun.status === "complete"));
  if (!isVerified) {
    ticket.hidden = true;
    ticket.classList.remove("is-just-verified");
    return;
  }

  const wasHidden = ticket.hidden;
  ticket.hidden = false;
  if (wasHidden && ui.initialized) {
    ticket.classList.remove("is-just-verified");
    void ticket.offsetWidth;
    ticket.classList.add("is-just-verified");
  }

  const price = (state.lastRun && state.lastRun.price) || (state.capture && state.capture.price) || "—";
  const duration = state.metrics && state.metrics.durationMs ? formatDuration(state.metrics.durationMs) : "—";
  const trackers = (state.metrics && state.metrics.trackersBlocked) || 0;
  const cookies = state.phases && state.phases.consent === "done" ? "Rejected" : "Checked";
  const hash = (state.lastRun && state.lastRun.receiptHash) || computeReceiptHash(state);

  if ($("receipt-summary-meta")) $("receipt-summary-meta").textContent = `${price} · ${duration}`;
  if ($("receipt-status")) $("receipt-status").textContent = "Done, verified";
  if ($("receipt-cookies")) $("receipt-cookies").textContent = cookies;
  if ($("receipt-trackers")) $("receipt-trackers").textContent = String(trackers);
  if ($("receipt-price")) $("receipt-price").textContent = price;
  if ($("receipt-duration")) $("receipt-duration").textContent = duration;
  if ($("receipt-hash")) $("receipt-hash").textContent = hash;
}

function renderState(raw) {
  const state = raw && typeof raw === "object" ? raw : EMPTY_STATE();
  ui.lastState = state;

  const pill = $("state-pill");
  const label = $("state-label");
  if (pill && label) {
    const status = ["idle", "running", "approval", "complete", "error"].includes(state.status) ? state.status : "idle";
    pill.className = `state-pill state-${status}`;
    label.textContent =
      status === "running" ? "Working"
        : status === "approval" ? "Needs your approval"
          : status === "complete" ? "Done, verified"
            : status === "error" ? "Stopped"
              : "Ready";
  }

  const emptyState = $("empty-state");
  if (emptyState) {
    emptyState.hidden = true;
  }

  const approvalSheet = $("approval-sheet");
  if (approvalSheet) {
    const needsApproval = state.status === "approval";
    approvalSheet.hidden = !needsApproval;
    if (needsApproval && $("approval-message")) {
      $("approval-message").textContent = (state.approval && state.approval.message) || "Review this action before continuing.";
    }
  }

  const copy = $("status-copy");
  if (copy) copy.textContent = statusTextFor(state);

  renderPhases(state.phases || {});
  renderCapture(state.capture || null);
  renderComparison(state.comparison || null);
  renderMetrics(state.metrics || {});
  renderReceipt(state);
  renderCloud(state.aws || {});
  renderLogs(state.events || []);
  syncLiveTimer();
  syncControls();

  const runId = state.lastRun && state.lastRun.id;
  if (!ui.initialized) {
    if (runId) ui.lastSpokenRunId = runId;
    return;
  }
  if (state.status === "complete" && runId && runId !== ui.lastSpokenRunId) {
    ui.lastSpokenRunId = runId;
    speak(buildSpokenReceipt(state), runId);
  }
}

async function loadSettings() {
  try {
    const response = await send("settings:get");
    ui.settings = response.settings || {};
  } catch (error) {
    log("warn", "Could not load settings", error);
    ui.settings = ui.settings || {
      elevenLabsApiKey: "",
      elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM",
      elevenLabsModel: "eleven_turbo_v2_5",
      elevenLabsSttModel: "scribe_v1",
      targetFormUrl: DEFAULT_TARGET_FORM_URL,
      autoConsent: true,
      speak: true,
      syncCloud: false,
    };
    showToast("Settings could not be loaded. Text commands still work.", true);
  }
  updateEngineBadge();
  if (!$("settings-dialog").open) populateSettingsForm();
}

async function loadState() {
  try {
    const stored = await chrome.storage.session.get("webxState");
    renderState((stored && stored.webxState) || EMPTY_STATE());
  } catch (error) {
    log("warn", "Could not read mission state", error);
    renderState(EMPTY_STATE());
  }
}

function populateSettingsForm() {
  const settings = ui.settings || {};
  const values = {
    "settings-key": settings.elevenLabsApiKey || "",
    "settings-voice": settings.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM",
    "settings-tts-model": settings.elevenLabsModel || "eleven_turbo_v2_5",
    "settings-stt-model": settings.elevenLabsSttModel || "scribe_v1",
    "settings-target": settings.targetFormUrl || DEFAULT_TARGET_FORM_URL,
    "settings-cloud": settings.cloudUrl || "",
    "settings-token": settings.cloudToken || "",
  };
  for (const [id, value] of Object.entries(values)) {
    const input = $(id);
    if (input) input.value = value;
  }
  const speak = $("settings-speak");
  const consent = $("settings-auto-consent");
  const sync = $("settings-sync");
  if (speak) speak.checked = settings.speak !== false;
  if (consent) consent.checked = settings.autoConsent !== false;
  if (sync) sync.checked = Boolean(settings.syncCloud);
  if ($("settings-tts-speed")) $("settings-tts-speed").value = String(settings.ttsSpeed || "1.14");
  const ambientEl = $("settings-ambient-hud");
  if (ambientEl && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get("webx_ambient_hud", (res) => {
      ambientEl.checked = res && res.webx_ambient_hud !== undefined ? Boolean(res.webx_ambient_hud) : true;
    });
  }
}

function openSettings() {
  populateSettingsForm();
  const dialog = $("settings-dialog");
  if (!dialog || dialog.open) return;
  try {
    dialog.showModal();
  } catch (error) {
    showToast(`Settings could not open. ${messageOf(error)}`, true);
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const form = $("settings-form");
  const submit = form && form.querySelector("button[type='submit']");
  const patch = {
    elevenLabsApiKey: ($("settings-key") && $("settings-key").value) || "",
    elevenLabsVoiceId: ($("settings-voice") && $("settings-voice").value) || "",
    elevenLabsModel: ($("settings-tts-model") && $("settings-tts-model").value) || "",
    elevenLabsSttModel: ($("settings-stt-model") && $("settings-stt-model").value) || "",
    targetFormUrl: ($("settings-target") && $("settings-target").value) || "",
    cloudUrl: ($("settings-cloud") && $("settings-cloud").value) || "",
    cloudToken: ($("settings-token") && $("settings-token").value) || "",
    speak: Boolean($("settings-speak") && $("settings-speak").checked),
    autoConsent: Boolean($("settings-auto-consent") && $("settings-auto-consent").checked),
    syncCloud: Boolean($("settings-sync") && $("settings-sync").checked),
    ttsSpeed: ($("settings-tts-speed") && $("settings-tts-speed").value) || "1.14",
  };
  if ($("settings-ambient-hud") && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ webx_ambient_hud: Boolean($("settings-ambient-hud").checked) }).catch(() => { });
  }

  if (submit) {
    submit.disabled = true;
    submit.textContent = "Saving…";
  }
  try {
    const response = await send("settings:save", patch);
    ui.settings = response.settings || { ...(ui.settings || {}), ...patch };
    updateEngineBadge();
    const dialog = $("settings-dialog");
    if (dialog && dialog.open) dialog.close();
    showToast("Settings saved.");
  } catch (error) {
    showToast(messageOf(error), true);
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.textContent = "Save settings";
    }
  }
}

function setRecordingUi(active) {
  const mic = $("mic-button");
  const note = $("voice-note");
  if (mic) {
    mic.classList.toggle("is-recording", active);
    mic.setAttribute("aria-pressed", String(active));
    mic.setAttribute("aria-label", active ? "Stop voice command" : "Start voice command");
  }
  if (active) {
    if (note) note.textContent = "Recording 0:00 — tap the mic again to stop.";
  } else {
    updateEngineBadge();
    syncControls();
  }
  syncControls();
}

function startRecordingTicker() {
  clearInterval(ui.recordTimer);
  ui.recordStartedAt = Date.now();
  ui.recordTimer = setInterval(() => {
    if (!ui.recording) return;
    const seconds = Math.floor((Date.now() - ui.recordStartedAt) / 1000);
    const note = $("voice-note");
    if (note) note.textContent = `Recording 0:${String(seconds).padStart(2, "0")} — tap the mic again to stop.`;
  }, 300);
}

function stopRecordingTicker() {
  clearInterval(ui.recordTimer);
  ui.recordTimer = null;
  clearTimeout(ui.autoStopTimer);
  ui.autoStopTimer = null;
  updateEngineBadge();
}

function stopMediaStream() {
  if (ui.mediaStream) {
    for (const track of ui.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch (_error) {
        // Track already ended.
      }
    }
  }
  ui.mediaStream = null;
}

function stopMediaRecording() {
  if (ui.mediaRecorder && ui.mediaRecorder.state !== "inactive") {
    try {
      ui.mediaRecorder.stop();
    } catch (error) {
      log("warn", "Recorder stop failed", error);
    }
  } else {
    ui.recording = false;
    stopRecordingTicker();
    stopMediaStream();
    setRecordingUi(false);
  }
}

async function transcribeAudio(blob) {
  const settings = ui.settings || {};
  const key = String(settings.elevenLabsApiKey || "").trim();
  if (blob.size < 600) {
    showToast("That recording was too short. Try again and speak a full command.", true);
    return;
  }

  ui.transcribing = true;
  syncControls();
  const transcript = $("transcript");
  if (transcript) transcript.textContent = "Transcribing locally with Whisper…";
  try {
    let text = "";
    let bridgeError = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        const sttRes = await fetch("http://127.0.0.1:8766/stt", {
          method: "POST",
          headers: { "Content-Type": blob.type || "audio/webm" },
          body: blob,
          signal: ctrl.signal,
        });
        if (sttRes.ok) {
          const sttData = await sttRes.json();
          text = String((sttData && sttData.text) || "").trim();
        } else {
          try {
            const errData = await sttRes.json();
            bridgeError = errData.error || `Bridge /stt returned ${sttRes.status}`;
          } catch (_) {
            bridgeError = `Bridge /stt returned ${sttRes.status}`;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_bridgeErr) {
      // Bridge unreachable; fall through to optional ElevenLabs fallback
      bridgeError = _bridgeErr && _bridgeErr.name === "AbortError"
        ? "Local Whisper timed out (> 45 s). Start bridge: python3 scripts/start_bridge.py"
        : "Local bridge unreachable — start it with: python3 scripts/start_bridge.py";
    }

    const allowCloudStt = Boolean(settings && settings.webx_allow_cloud_stt === true);
    if (!text && key && allowCloudStt) {
      if (transcript) transcript.textContent = "Transcribing with ElevenLabs…";
      const extension = blob.type.includes("mp4") ? "mp4" : "webm";
      const form = new FormData();
      form.append("file", blob, `webx-command.${extension}`);
      form.append("model_id", settings.elevenLabsSttModel || "scribe_v1");
      const response = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST",
        headers: { "xi-api-key": key },
        body: form,
      });
      if (!response.ok) throw new Error(`ElevenLabs STT returned ${response.status}.`);
      const data = await response.json();
      text = String((data && data.text) || "").trim();
    }

    if (!text) {
      throw new Error(
        bridgeError ||
        "Whisper returned no text — try speaking more clearly, or check that the bridge is running (python3 scripts/start_bridge.py).",
      );
    }
    if ($("command-input")) $("command-input").value = text;
    if (transcript) transcript.textContent = `“${text}”`;
    await submitCommand(text, { source: "voice" });
  } catch (error) {
    log("warn", "Voice transcription failed", error);
    showToast(messageOf(error), true);
  } finally {
    ui.transcribing = false;
    syncControls();
  }
}

async function startMediaRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
    showToast("Microphone recording is unavailable here. Type a command instead.", true);
    return;
  }

  try {
    // Reuse the existing stream if its tracks are still live (avoids re-prompting).
    let stream = ui.mediaStream;
    if (!stream || stream.getTracks().some((t) => t.readyState === "ended")) {
      if (navigator.permissions && typeof navigator.permissions.query === "function") {
        try {
          const perm = await navigator.permissions.query({ name: "microphone" });
          if (perm && perm.state !== "granted" && chrome.tabs && chrome.tabs.create) {
            await chrome.tabs.create({ url: chrome.runtime.getURL("mic_permission.html"), active: true });
            showToast("Approve microphone access in the opened tab, then tap Mic again.", true);
            return;
          }
        } catch (_permErr) {
          // Ignore if permissions.query({name:'microphone'}) is unsupported in this context.
        }
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      ui.mediaStream = stream;
    }
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => {
      try {
        return MediaRecorder.isTypeSupported(type);
      } catch (_error) {
        return false;
      }
    });
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    ui.mediaRecorder = recorder;
    ui.chunks = [];
    ui.recording = true;

    recorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size) ui.chunks.push(event.data);
    });
    recorder.addEventListener("stop", async () => {
      // Keep the stream alive so the next tap doesn't re-prompt for permission.
      ui.recording = false;
      stopRecordingTicker();
      setRecordingUi(false);
      const type = recorder.mimeType || (ui.chunks[0] && ui.chunks[0].type) || "audio/webm";
      const blob = new Blob(ui.chunks, { type });
      ui.chunks = [];
      if (blob.size < 900) {
        showToast("That recording was too short. Try again and speak a full command.", true);
        return;
      }
      await transcribeAudio(blob);
    });
    recorder.addEventListener("error", (event) => {
      log("error", "MediaRecorder error", event.error || event);
      ui.recording = false;
      stopRecordingTicker();
      stopMediaStream();
      setRecordingUi(false);
      showToast("The microphone recording failed. Type a command instead.", true);
    });

    recorder.start(250);
    setRecordingUi(true);
    startRecordingTicker();
    const transcript = $("transcript");
    if (transcript) transcript.textContent = "Listening… tap the mic again when you finish speaking.";
    ui.autoStopTimer = setTimeout(() => {
      if (ui.recording) stopMediaRecording();
    }, 20000);
  } catch (error) {
    stopMediaStream();
    ui.recording = false;
    setRecordingUi(false);
    log("warn", "Microphone access failed", error && error.name, error && error.message);
    const errName = String((error && error.name) || "");
    if (/NotAllowedError|PermissionDeniedError/i.test(errName) && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url: chrome.runtime.getURL("mic_permission.html"), active: true }).catch(() => { });
      showToast("Approve microphone access in the opened tab, then tap Mic again.", true);
    } else {
      showToast("Microphone access was not granted. Type a command instead.", true);
    }
    const input = $("command-input");
    if (input) input.focus();
  }
}

function startBrowserRecognition() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    showToast("Browser speech recognition is unavailable. Type a command instead.", true);
    const input = $("command-input");
    if (input) input.focus();
    return;
  }

  try {
    const recognition = new Recognition();
    ui.recognition = recognition;
    ui.recognitionFinal = "";
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    let finalText = "";
    let hadError = false;

    const transcript = $("transcript");
    recognition.onresult = (event) => {
      let interim = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += `${result[0].transcript} `;
        else interim += result[0].transcript;
      }
      ui.recognitionFinal = `${finalText}${interim}`.trim();
      if (transcript) transcript.textContent = ui.recognitionFinal ? `“${ui.recognitionFinal}”` : "Listening…";
    };
    recognition.onerror = (event) => {
      hadError = true;
      const reason = (event && event.error) || "unknown error";
      log("warn", "Browser speech recognition error", reason);
      if (reason !== "aborted" && reason !== "no-speech") {
        showToast(`Browser voice unavailable (${reason}). Type the command instead.`, true);
      }
    };
    recognition.onend = () => {
      ui.recognition = null;
      ui.recording = false;
      stopRecordingTicker();
      setRecordingUi(false);
      const text = `${finalText}${ui.recognitionFinal && !finalText ? ui.recognitionFinal : ""}`.trim();
      if (text) {
        submitCommand(text, { source: "voice" });
      } else if (!hadError) {
        showToast("No speech detected. Try again or type a command.", true);
      }
    };

    ui.recording = true;
    setRecordingUi(true);
    startRecordingTicker();
    if (transcript) transcript.textContent = "Listening with browser speech…";
    recognition.start();
  } catch (error) {
    ui.recognition = null;
    ui.recording = false;
    setRecordingUi(false);
    log("warn", "Browser speech recognition could not start", error);
    showToast("Browser voice could not start. Type a command instead.", true);
  }
}

function stopBrowserRecognition() {
  if (ui.recognition) {
    try {
      ui.recognition.stop();
    } catch (_error) {
      ui.recognition = null;
      ui.recording = false;
      stopRecordingTicker();
      setRecordingUi(false);
    }
  }
}

async function toggleRecording() {
  if (ui.transcribing) {
    showToast("Wait for the current transcript to finish.", true);
    return;
  }
  if (ui.recording) {
    if (ui.recognition) stopBrowserRecognition();
    else stopMediaRecording();
    return;
  }
  if (ui.actionPending || (ui.lastState && ui.lastState.status === "running")) {
    showToast("A mission is already running. Wait for it to finish.", true);
    return;
  }

  await startMediaRecording();
}

function speakWithBrowser(text) {
  if (!("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.18;
    utterance.pitch = 0.98;
    utterance.volume = 0.95;
    window.speechSynthesis.speak(utterance);
  } catch (error) {
    log("warn", "Browser speech synthesis failed", error);
  }
}

function playAudioBlob(blob, fallbackText) {
  try {
    if (ui.audio) {
      ui.audio.pause();
      if (ui.audioUrl) URL.revokeObjectURL(ui.audioUrl);
    }
    ui.audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(ui.audioUrl);
    ui.audio = audio;
    audio.addEventListener("ended", () => {
      if (ui.audioUrl) URL.revokeObjectURL(ui.audioUrl);
      ui.audioUrl = "";
      ui.audio = null;
    });
    audio.addEventListener("error", () => {
      log("warn", "ElevenLabs audio playback failed; using browser speech");
      speakWithBrowser(fallbackText);
    });
    const playback = audio.play();
    if (playback && typeof playback.catch === "function") {
      playback.catch((error) => {
        log("warn", "Audio playback was blocked; using browser speech", error);
        speakWithBrowser(fallbackText);
      });
    }
  } catch (error) {
    log("warn", "Audio playback failed", error);
    speakWithBrowser(fallbackText);
  }
}

async function speak(text, cacheKey = "") {
  if (!text) return;
  if (ui.settings && ui.settings.speak === false) return;
  if (cacheKey && ui.receiptAudioCache && ui.receiptAudioCache.has(cacheKey)) {
    playAudioBlob(ui.receiptAudioCache.get(cacheKey), text);
    return;
  }
  const settings = ui.settings || {};
  const key = String(settings.elevenLabsApiKey || "").trim();
  const hasPII = containsSensitivePII(text);
  let cloudFailed = false;

  if (key && !hasPII) {
    try {
      const voiceId = encodeURIComponent(settings.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM");
      const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: {
          "xi-api-key": key,
          "content-type": "application/json",
          accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: settings.elevenLabsModel || "eleven_turbo_v2_5",
          voice_settings: { stability: 0.48, similarity_boost: 0.78, style: 0.15, use_speaker_boost: true },
        }),
      });
      if (!response.ok) throw new Error(`ElevenLabs TTS returned ${response.status}.`);
      const blob = await response.blob();
      if (!blob.size) throw new Error("ElevenLabs returned empty audio.");
      ui.voiceFailoverNotified = false;
      if (cacheKey) {
        if (!ui.receiptAudioCache) ui.receiptAudioCache = new Map();
        ui.receiptAudioCache.set(cacheKey, blob);
      }
      playAudioBlob(blob, text);
      return;
    } catch (error) {
      cloudFailed = true;
      log("warn", "ElevenLabs speech failed; trying local Woof", error);
    }
  } else if (key && hasPII) {
    log("warn", "Skipping cloud TTS because the reply contains PII; using local voice");
  }

  if (typeof WebxProviders !== "undefined") {
    try {
      const router = new WebxProviders.ProviderRouter({ settings });
      const res = await router.speak(text, { voice: "Juno", bridgeUrl: "http://127.0.0.1:8766" });
      if (res && res.wavBytes) {
        if (cloudFailed) notifyVoiceFailover("ElevenLabs unavailable — switched to local Woof voice.");
        playAudioBlob(new Blob([res.wavBytes], { type: "audio/wav" }), res.spokenText || text);
        return;
      }
    } catch (_e) { }
  }
  if (cloudFailed) notifyVoiceFailover("Cloud voice unavailable — using browser voice.");
  speakWithBrowser(text);
}

async function submitCommand(text, options = {}) {
  const command = String(text || "").trim();
  if (!command) {
    showToast("Enter a command first.", true);
    return null;
  }
  if (ui.actionPending || (ui.lastState && ui.lastState.status === "running")) {
    showToast("A mission is already running. Wait for it to finish.", true);
    return null;
  }

  const transcript = $("transcript");
  if (transcript) transcript.textContent = `“${command}”`;

  const formTask = /\b(fill|complete|register|registration|apply(?:ing)?|application|book(?:ing)?|appointment|reservation|find|search|flight|passenger|shoes|filter)\b/i.test(command) &&
    /\b(form|register|hackathon|event|internship|job|application|book|appointment|reservation|flight|passenger|shoes|size|filter|contact|service request)\b/i.test(command);
  const legacyPriceMission = (/\b(price|capture|product)\b/i.test(command) && /\b(target|research|price\s+watch|form)\b/i.test(command)) ||
    /^(?:fill the target form|apply stored capture)$/i.test(command);
  if (formTask && !legacyPriceMission && typeof window.__webxRunFormAutopilot === "function") {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxRunFormAutopilot(command);
  }

  if (/^(?:what\s+did\s+i\s+compare|which\s+sites\s+got\s+my\s+phone|find\s+from\s+memory\b)/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return runMemorySearchUi(command);
  }
  if (/^(?:mission\s*:|run\s+full\s+mission\b|mission\s+mode\b)/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    const goal = command.replace(/^mission\s*:\s*/i, "").trim() || "Full Webx Mission";
    return runUnifiedMissionUi(goal);
  }
  if (/^(?:web\s+to\s+mindmap|generate\s+mindmap|mindmap)\b/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return runMindmapUi({ goal: command });
  }
  if (/^(?:show\s+numbers|click\s+numbers)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return send("sp:toggleNumbers");
  }
  const clickNumMatch = command.match(/^click\s+#?(\d+)$/i);
  if (clickNumMatch) {
    const input = $("command-input");
    if (input) input.value = "";
    const res = await send("sp:clickNumber", { index: Number(clickNumMatch[1]) }).catch((err) => ({
      ok: false,
      error: messageOf(err),
    }));
    if (res && res.ok === false) showToast(res.error || "Could not click that number.", true);
    return res;
  }
  if (/^copy\s+clean\s+link$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return runCopyCleanLinkUi();
  }
  if (/^(?:clean\s+page|disarm(?:\s+traps)?|remove\s+traps)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return handleBriefPillAction("disarm_traps");
  }
  if (/^(?:unit\s+price|true\s+cost|x-?ray)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return send("sp:unitPriceScan");
  }
  if (/^(?:circle\s+search|circle\s+to\s+search)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return handleBriefPillAction("circle_search");
  }
  if (/^(?:explain\s+this(?:\s+page)?|summarize\s+this)$/i.test(command) && typeof window.__webxOpenVisualExplainer === "function") {
    const input = $("command-input");
    if (input) input.value = "";
    const title = ($("proactive-subtitle") && $("proactive-subtitle").textContent) || document.title || "Current page";
    return window.__webxOpenVisualExplainer(title);
  }
  if (/^(?:comfort\s+lens|fix\s+this\s+website)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return send("sp:toggleComfort");
  }
  if (/^(?:clip\s+hopper|clipboard\s+hopper)$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return send("sp:toggleHopper");
  }
  if (/^hibernate\s+idle\s+tabs$/i.test(command)) {
    const input = $("command-input");
    if (input) input.value = "";
    return runHibernateIdleTabsUi();
  }

  if (
    /^(?:organize\s+tabs|group\s+(?:my\s+)?tabs|clean\s+up\s+tabs)\b/i.test(command) &&
    typeof window.__webxOrganizeTabs === "function"
  ) {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxOrganizeTabs();
  }

  if (
    /(?:brief\s+(?:my|open)\s+tabs|podcast|summarize\s+open\s+tabs)/i.test(command) &&
    typeof window.__webxBriefTabs === "function"
  ) {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxBriefTabs();
  }

  if (
    /(?:build\s+(?:a\s+|me\s+a\s+)?(?:calculator|checklist|decision\s+board|timeline|mini-?app)|turn\s+this\s+into\s+a\s+(?:checklist|calculator|decision\s+board)|generate\s+mini-?app|create\s+decision\s+board)/i.test(command) &&
    typeof window.__webxComposeCanvas === "function"
  ) {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxComposeCanvas(command);
  }

  if (
    /(?:jump\s+to\s+where\s+they\s+explain|jump\s+to\b|find\s+timestamp|jump\s+in\s+video)/i.test(command) &&
    typeof window.__webxJumpVideo === "function"
  ) {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxJumpVideo(command);
  }

  if (
    /^(?:what\s+is\s+(?:a|an|the)?\s+|explain\s+|show\s+me\s+|visualize\s+|how\s+(?:does|do)\s+)/i.test(command) &&
    !/\b(cancellation|price|deadline|fee|policy|refund|compare|reset|search\s+tabs)\b/i.test(command) &&
    typeof window.__webxOpenVisualExplainer === "function"
  ) {
    const input = $("command-input");
    if (input) input.value = "";
    return window.__webxOpenVisualExplainer(command);
  }

  if (
    (/\?$/.test(command) || /^(?:what|when|how|where|can\s+i|is\s+there)\b/i.test(command)) &&
    !/\b(compare|price|reset|search\s+tabs)\b/i.test(command) &&
    !/^what\s+did\s+i\s+miss\b/i.test(command) &&
    typeof window.__webxAskTaskQuestion === "function"
  ) {
    return window.__webxAskTaskQuestion(command);
  }

  ui.actionPending = true;
  syncControls();

  try {
    const response = await send("command:run", { text: command });
    const intent = response.intent || "mission";
    if (intent === "privacy" && response.consent && !response.consent.rejected) {
      showToast("No blocking consent banner found.");
    } else if (intent === "capture" && response.capture) {
      showToast(`Captured ${response.capture.price}.`);
    } else if (intent === "compare" && response.comparison) {
      const msg = response.comparison.reason || `Compared ${response.comparison.items.length} sites.`;
      showToast(msg, !response.comparison.best);
      speak(msg, `compare-${Date.now()}`);
    } else if (intent === "readSummary" && response.summary) {
      showToast("Reading page summary.");
      speak(response.summary, `summary-${Date.now()}`);
    } else if (intent === "healA11y") {
      showToast(`Healed ${response.fixedCount || 0} accessibility control(s).`);
    } else if (intent === "fill" || intent === "mission") {
      showToast("Mission complete. Receipt verified.");
    } else if (intent === "reset") {
      showToast("Session reset.");
      if (transcript) transcript.textContent = "Session reset. Ready for a new capture.";
    } else if (intent === "openDemo") {
      showToast("Opened the local storefront.");
    } else if (intent === "sync") {
      showToast("Run memory synced.");
    } else if (response && response.spoken_reply) {
      const turnsText = (Array.isArray(response.turns) && response.turns.length)
        ? response.turns.map((t) => `${t.speaker || "Juno"}: ${t.line || ""}`).join(" ")
        : "";
      const reply = turnsText || response.spoken_reply;
      if (transcript) transcript.textContent = reply;
      showToast(reply.slice(0, 140));
      speak(reply, `voice-cmd-${Date.now()}`);
    }
    const input = $("command-input");
    if (input) input.value = "";
    return response;
  } catch (error) {
    log("warn", `Command failed: ${command}`, error);
    setStatusError(messageOf(error));
    showToast(messageOf(error), true);
    return null;
  } finally {
    ui.actionPending = false;
    syncControls();
  }
}

async function syncCloud() {
  if (ui.actionPending) return;
  ui.actionPending = true;
  syncControls();
  try {
    await send("aws:sync");
    showToast("Run memory synced.");
  } catch (error) {
    showToast(`Cloud sync unavailable. ${messageOf(error)}`, true);
  } finally {
    ui.actionPending = false;
    syncControls();
  }
}

async function openDemo() {
  if (ui.actionPending) return;
  ui.actionPending = true;
  syncControls();
  try {
    await send("tab:openTarget");
    showToast("Opened the target form.");
  } catch (error) {
    showToast(messageOf(error), true);
  } finally {
    ui.actionPending = false;
    syncControls();
  }
}

function bindEvents() {
  if ($("mic-button")) $("mic-button").addEventListener("click", toggleRecording);
  $("command-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("command-input");
    const text = input ? input.value : "";
    const trimmed = String(text || "").trim();
    const setTalk = typeof window.__webxSetTalkState === "function" ? window.__webxSetTalkState : null;
    if (trimmed && setTalk) setTalk("thinking", `“${trimmed}”`);
    try {
      await submitCommand(text);
    } finally {
      if (trimmed && setTalk && $("jarvis-orb-btn") && $("jarvis-orb-btn").dataset.state === "thinking") {
        setTalk("idle", "Tap to speak");
      }
    }
  });

  const exampleList = document.querySelector(".example-list");
  if (exampleList) {
    exampleList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-example]");
      if (!button) return;
      const command = button.dataset.example;
      if (command) submitCommand(command, { source: "example" });
    });
  }

  $("settings-button").addEventListener("click", openSettings);
  if ($("engine-pill")) $("engine-pill").addEventListener("click", openSettings);
  $("settings-close").addEventListener("click", () => $("settings-dialog").close());
  $("settings-cancel").addEventListener("click", () => $("settings-dialog").close());
  $("settings-dialog").addEventListener("click", (event) => {
    if (event.target === $("settings-dialog")) $("settings-dialog").close();
  });
  $("settings-form").addEventListener("submit", saveSettings);
  $("settings-clear").addEventListener("click", () => {
    const key = $("settings-key");
    const token = $("settings-token");
    if (key) key.value = "";
    if (token) token.value = "";
    showToast("Keys cleared in the form. Save settings to apply.");
  });

  $("clear-log").addEventListener("click", () => {
    ui.clearedBefore = Date.now();
    renderLogs(ui.lastState.events || []);
  });
  $("cloud-sync").addEventListener("click", syncCloud);
  $("open-demo").addEventListener("click", openDemo);
  if ($("show-overlay")) {
    $("show-overlay").addEventListener("click", () => {
      send("overlay:restore").catch(() => { });
    });
  }
  document.querySelectorAll("#compare-table th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-sort");
      compareSort = { key, asc: compareSort.key === key ? !compareSort.asc : true };
      renderComparison((ui.lastState && ui.lastState.comparison) || null);
    });
  });
  if ($("play-receipt")) {
    $("play-receipt").addEventListener("click", () => {
      const state = ui.lastState || EMPTY_STATE();
      const digest = ($("receipt-digest") && $("receipt-digest").textContent) || "";
      const summary = buildSpokenReceipt(state) + (digest.startsWith("sha256:") && !digest.includes("pending") ? " Ed25519 signature verified." : "");
      narrate(summary);
    });
  }
  if ($("refresh-history")) {
    $("refresh-history").addEventListener("click", async () => {
      const card = $("history-card");
      const list = $("history-list");
      const count = $("history-count");
      try {
        const res = await send("aws:history");
        const runs = (res && res.runs) || [];
        if (card) card.hidden = false;
        if (count) count.textContent = String(runs.length);
        if (list) {
          list.innerHTML = "";
          if (!runs.length) {
            const li = document.createElement("li");
            li.className = "log-item";
            li.textContent = (res && res.reason) || "No cloud runs recorded yet.";
            list.appendChild(li);
          } else {
            for (const run of runs) {
              const li = document.createElement("li");
              li.className = "log-item";
              li.textContent = `${run.price || "—"} · ${run.product || run.task || run.runId} (${run.status || "ok"})`;
              list.appendChild(li);
            }
          }
        }
      } catch (error) {
        showToast(messageOf(error), true);
      }
    });
  }

  let voiceEnabled = true;

  function setStatusPill(state, label, glyph = "●") {
    setHeaderStatus(state, label, glyph);
  }

  function updateReceiptTicket(receipt) {
    if (!receipt) return;
    const digestEl = $("receipt-digest");
    const sigEl = $("receipt-sig-status");
    const provEl = $("receipt-provider-log");
    const exportBtn = $("export-receipt-btn");
    if (digestEl && receipt.final_hash) {
      digestEl.textContent = `sha256:${String(receipt.final_hash).slice(0, 24)}…`;
    }
    if (sigEl) {
      sigEl.textContent = receipt.signature ? "Ed25519 signature valid" : "Unsigned";
    }
    if (provEl) {
      const ttsEvent = (receipt.events || []).find((e) => Array.isArray(e.provider_calls) && e.provider_calls.some((p) => p.capability === "tts"));
      const ttsCall = ttsEvent && ttsEvent.provider_calls.find((p) => p.capability === "tts");
      provEl.textContent = ttsCall
        ? `TTS: ${ttsCall.model || ttsCall.provider} · Local (${ttsCall.latency_ms || 0}ms)`
        : "TTS: Underdog-Woof (Juno) · Local";
    }
    const netEl = $("receipt-network-proof");
    if (netEl) {
      const evs = Array.isArray(receipt.events) ? receipt.events : [];
      const hasElevenLabs = evs.some((e) => {
        const d = e && e.details ? e.details : {};
        if (Array.isArray(d.providers) && d.providers.some((p) => String(p).includes("elevenlabs"))) return true;
        const calls = Array.isArray(e && e.provider_calls) ? e.provider_calls : [];
        return calls.some((c) => c && String(c.provider || "").includes("elevenlabs"));
      });
      const hasExternal = evs.some((e) => {
        const d = e && e.details ? e.details : {};
        if (d.has_photo === true) return true;
        const calls = Array.isArray(e && e.provider_calls) ? e.provider_calls : [];
        return calls.some((c) => c && (c.local === false || (c.scope && c.scope !== "local")));
      });
      if (hasElevenLabs) {
        netEl.textContent = "Network: Local AI + ElevenLabs Voice";
        netEl.classList.remove("receipt-network-local");
      } else {
        netEl.textContent = hasExternal ? "Network: Local + external media" : "Network: Local only · 0 external calls";
        netEl.classList.toggle("receipt-network-local", !hasExternal);
      }
    }
    if (exportBtn) exportBtn.hidden = false;
    const ticket = $("receipt-ticket-card");
    if (ticket) {
      ticket.classList.remove("is-signed");
      void ticket.offsetWidth;
      ticket.classList.add("is-signed");
    }
  }
  window.__webxUpdateReceiptTicket = updateReceiptTicket;

  let activeAudio = null;
  let activeAudioUrl = "";
  let narrateSeq = 0;

  function setBridgeHint(offline) {
    const attrEl = $("woof-attribution");
    if (attrEl) {
      attrEl.textContent = offline
        ? "Voice by Underdog Woof · Local bridge offline"
        : "Voice by Underdog Woof";
    }
  }

  async function narrate(text) {
    if (!voiceEnabled || !text) return null;
    const seq = ++narrateSeq;
    try {
      if (activeAudio) {
        try { activeAudio.pause(); } catch (_e) { }
        activeAudio = null;
      }
      if (activeAudioUrl) {
        try { URL.revokeObjectURL(activeAudioUrl); } catch (_e) { }
        activeAudioUrl = "";
      }
      if (typeof speechSynthesis !== "undefined") {
        try { speechSynthesis.cancel(); } catch (_e) { }
      }
      const router = typeof WebxProviders !== "undefined" ? new WebxProviders.ProviderRouter({ settings: ui.settings || {} }) : null;
      const res = router ? await router.speak(text, { voice: (ui.settings && ui.settings.voiceId) || "Juno", bridgeUrl: "http://127.0.0.1:8766" }) : null;
      if (seq !== narrateSeq) return null;
      const bridgeOffline = Boolean(!res || !res.wavBytes);
      setBridgeHint(bridgeOffline);
      const eq = $("woof-equalizer");
      if (eq) eq.classList.add("is-audio-active");
      if (res && res.wavBytes && typeof Audio !== "undefined") {
        const blob = new Blob([res.wavBytes], { type: "audio/wav" });
        const url = URL.createObjectURL(blob);
        activeAudioUrl = url;
        const audio = new Audio(url);
        activeAudio = audio;
        const cleanupAudio = () => {
          if (eq) eq.classList.remove("is-audio-active");
          if (activeAudioUrl === url) {
            try { URL.revokeObjectURL(url); } catch (_e) { }
            activeAudioUrl = "";
          }
        };
        const fallbackBrowser = () => {
          cleanupAudio();
          if (res.spokenText && typeof speechSynthesis !== "undefined") {
            try { speechSynthesis.speak(new SpeechSynthesisUtterance(res.spokenText)); } catch (_e) { }
          }
        };
        audio.addEventListener("ended", cleanupAudio);
        audio.addEventListener("error", fallbackBrowser);
        audio.play().catch(fallbackBrowser);
      } else if (res && res.spokenText && typeof speechSynthesis !== "undefined") {
        try {
          const utt = new SpeechSynthesisUtterance(res.spokenText);
          utt.onend = () => { if (eq) eq.classList.remove("is-audio-active"); };
          speechSynthesis.speak(utt);
        } catch (_e) {
          if (eq) eq.classList.remove("is-audio-active");
        }
      } else if (eq) {
        eq.classList.remove("is-audio-active");
      }
      if (res && res.entry) {
        const logged = await send("loop:logTts", {
          provider: res.provider || "woof_local",
          model: res.model || "Underdog-Woof-Juno",
          latency_ms: res.entry.latency_ms || 0,
          spokenText: res.spokenText || text,
        }).catch(() => null);
        if (seq !== narrateSeq) return null;
        if (logged && logged.receipt) updateReceiptTicket(logged.receipt);
        return logged;
      }
    } catch (_e) { }
    return null;
  }

  if ($("voice-toggle-btn")) {
    $("voice-toggle-btn").addEventListener("click", () => {
      voiceEnabled = !voiceEnabled;
      const btn = $("voice-toggle-btn");
      btn.setAttribute("aria-pressed", String(voiceEnabled));
      const i18nV = window.__webxI18n;
      btn.textContent = i18nV ? i18nV.t(voiceEnabled ? "voice_on" : "voice_off") : (voiceEnabled ? "Voice on" : "Voice muted");
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      if ($("jarvis-orb-btn")) $("jarvis-orb-btn").click();
      else if ($("mic-button")) $("mic-button").click();
    }
  });

  async function refreshSearchContext() {
    try {
      const res = await send("search:detectQuery");
      if (!res || !res.ok) return;
      const inp = $("search-query-input");
      if (inp && res.query && !inp.value) inp.value = res.query;
      const list = $("search-tabs-list");
      if (list) {
        list.innerHTML = "";
        for (const t of res.otherTabs || []) {
          const lbl = document.createElement("label");
          lbl.className = "check-row";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.value = String(t.tabId);
          cb.checked = Boolean(t.eligible);
          const sp = document.createElement("span");
          sp.textContent = `${t.host} — ${t.title.slice(0, 42)}${t.hasSearchBox ? " (search box)" : ""}`;
          lbl.appendChild(cb);
          lbl.appendChild(sp);
          list.appendChild(lbl);
        }
      }
    } catch (_e) { }
  }

  function renderSearchCompareResults(res) {
    const box = $("search-compare-results");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = "";

    const winners = document.createElement("div");
    winners.style.cssText = "font-size:12px;margin-bottom:8px;";
    const topRanked = Array.isArray(res.rankings) && res.rankings.length ? res.rankings[0] : null;
    if (topRanked) {
      winners.textContent = `#1 Best Overall: ${String(topRanked.title || "").slice(0, 40)} (${topRanked.price}) · Score ${topRanked.score}/100`;
    } else {
      winners.textContent = (res.perTabWinners || [])
        .map((w) => `Best on ${w.site}: ${w.best ? `${w.best.title.slice(0, 32)} (${w.best.price})` : "none"}`)
        .join(" vs ");
    }
    box.appendChild(winners);

    const excludedList = Array.isArray(res.excluded) ? res.excluded : [];
    if (excludedList.length) {
      const det = document.createElement("details");
      det.style.cssText = "font-size:11px;margin-bottom:6px;";
      const sum = document.createElement("summary");
      sum.textContent = `Excluded (${excludedList.length}) — click for reasons`;
      det.appendChild(sum);
      for (const ex of excludedList) {
        const p = document.createElement("div");
        p.className = "field-note";
        p.textContent = `• ${String(ex.title || "").slice(0, 44)} (${ex.price || "—"}): ${ex.reason}`;
        det.appendChild(p);
      }
      box.appendChild(det);
    } else if (res.whyFiltered) {
      const wf = document.createElement("p");
      wf.className = "field-note";
      wf.textContent = res.whyFiltered;
      box.appendChild(wf);
    }

    if (res.crossRetailerWarning) {
      const warn = document.createElement("p");
      warn.className = "field-note";
      warn.textContent = "Note: cross-retailer rating calibration is lower confidence.";
      box.appendChild(warn);
    }

    const rowsToRender = (Array.isArray(res.rankings) && res.rankings.length) ? res.rankings : (res.combined || []);
    for (const row of rowsToRender) {
      const div = document.createElement("div");
      div.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid rgba(128,128,128,0.18);font-size:12px;";
      const info = document.createElement("div");
      const specs = (row.matchedSpecs || []).join(" ");
      const rVal = row.rating || row.adjustedRating;
      const rCnt = row.review_count ?? row.reviewCount ?? 0;
      const adj = rVal ? `★ ${Number(rVal).toFixed(1)} (${rCnt.toLocaleString()})` : "no rating on card";
      const scoreVal = row.score ?? row.valueIndex ?? "—";
      const titleStrong = document.createElement("strong");
      titleStrong.textContent = `${row.rank ? `#${row.rank} ` : ""}${String(row.title || "").slice(0, 48)}`;
      const subSmall = document.createElement("small");
      subSmall.textContent = `[${row.site}] · ${row.price} · ${adj}${specs ? " · " + specs : ""} · Score ${scoreVal}`;
      info.appendChild(titleStrong);
      info.appendChild(document.createElement("br"));
      info.appendChild(subSmall);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = row.isCurrentTab ? "Jump to card" : "Switch to tab & highlight";
      btn.addEventListener("click", () => {
        send("tab:focusAndHighlight", { tabId: row.tabId, cardIdx: row.cardIdx }).catch(() => { });
      });
      div.appendChild(info);
      div.appendChild(btn);
      box.appendChild(div);
    }
  }

  if ($("detect-search-btn")) {
    $("detect-search-btn").addEventListener("click", refreshSearchContext);
  }
  if ($("compare-search-btn")) {
    $("compare-search-btn").addEventListener("click", async () => {
      const query = ($("search-query-input") && $("search-query-input").value || "").trim();
      const selectedTabIds = Array.from(document.querySelectorAll("#search-tabs-list input[type='checkbox']:checked"))
        .map((el) => Number(el.value))
        .filter((n) => !Number.isNaN(n));
      try {
        const res = await send("search:compare", {
          query,
          selectedTabIds: selectedTabIds.length ? selectedTabIds : null,
        });
        if (res && res.ok) {
          if ($("search-query-input") && res.query) $("search-query-input").value = res.query;
          if (res.receipt) updateReceiptTicket(res.receipt);
          renderSearchCompareResults(res);
          const firstWinner = (res.perTabWinners || []).find((w) => w.best);
          if (firstWinner && firstWinner.best) {
            setStatusPill("done", "Done, verified", "✓");
            narrate(`Compared ${(res.combined || []).length} models across ${(res.perTabWinners || []).length} tabs. Best value is ${firstWinner.best.title} at ${firstWinner.best.price}.`);
          }
        } else {
          showToast((res && res.error) || "Search compare failed", true);
        }
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }
  refreshSearchContext();

  let activeLoopPlan = null;
  let loopPausedForApproval = false;
  let approvalMode = "loop";

  function renderLoopPlan(plan, receipt = null) {
    activeLoopPlan = plan;
    const card = $("plan-card");
    const list = $("plan-steps");
    const src = $("plan-source");
    const exportBtn = $("export-receipt-btn");
    if (!card || !list) return;
    card.hidden = !plan;
    if (!plan) return;
    const drawer = card.closest("details") || $("all-tools-drawer");
    if (drawer) drawer.open = true;
    if (src) src.textContent = plan.planner_source || "template";
    if (exportBtn) exportBtn.hidden = !receipt;
    list.innerHTML = "";
    (plan.steps || []).forEach((step, idx) => {
      const li = document.createElement("li");
      li.className = "step";
      const badge = step.status === "verified" ? "✓" : step.status === "failed" || step.status === "needs_approval" || step.status === "blocked" ? "!" : String(idx + 1);
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = step.enabled !== false;
      cb.dataset.stepId = step.id;
      cb.addEventListener("change", () => { step.enabled = cb.checked; });
      const copy = document.createElement("span");
      copy.className = "step-copy";
      const strong = document.createElement("strong");
      strong.textContent = `${badge} ${step.action}${step.target_name ? `: ${step.target_name}` : ""}`;
      const small = document.createElement("small");
      small.textContent = step.error || step.verification || step.description || "";
      copy.appendChild(strong);
      copy.appendChild(small);
      li.appendChild(cb);
      li.appendChild(copy);
      list.appendChild(li);
    });
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (_error) { }
  }

  function handleLoopResponse(res) {
    if (!res) return;
    if (res.plan) renderLoopPlan(res.plan, res.receipt || null);
    if (res.receipt) updateReceiptTicket(res.receipt);
    if (res.status === "needs_approval" && res.pendingApproval) {
      if (typeof window.__webxSetTab === "function") window.__webxSetTab("live");
      loopPausedForApproval = true;
      approvalMode = res.skillPaused ? "skill" : "loop";
      setStatusPill("approval", "Needs your approval", "▲");
      const sheet = $("approval-sheet");
      const msg = $("approval-message");
      if (msg) {
        const p = res.pendingApproval;
        msg.textContent = `${p.reason} | Target: ${p.target_origin || p.url || "current"} | Action: ${p.action} | Fields: ${(p.fields || []).join(", ") || "none"}`;
      }
      if (sheet) sheet.hidden = false;
      send("guardian:get").then((g) => {
        if ($("guardian-pin-wrap")) $("guardian-pin-wrap").hidden = !(g && g.enabled && g.hasPin);
      }).catch(() => { });
      if ($("approval-approve")) $("approval-approve").focus();
      narrate(`Stopped before ${res.pendingApproval.fields && res.pendingApproval.fields[0] || res.pendingApproval.action}. Needs your approval to submit.`);
    } else {
      const wasPaused = loopPausedForApproval;
      loopPausedForApproval = false;
      approvalMode = "loop";
      if ($("approval-sheet")) $("approval-sheet").hidden = true;
      if (wasPaused && $("command-input")) $("command-input").focus();
      if (res.status === "completed") {
        setStatusPill("done", "Done, verified", "✓");
        showToast("Loop completed and receipt signed.");
      }
    }
  }

  if ($("plan-btn")) {
    $("plan-btn").addEventListener("click", () => {
      const goal = ($("command-input") && $("command-input").value || "").trim();
      if (!goal) { showToast("Enter a goal first.", true); return; }
      runToolWithProgress("Generate plan", [
        { pct: 25, label: "Sending goal to the local planner…" },
        { pct: 60, label: "Drafting safe steps…" },
        { pct: 85, label: "Preparing approval card…" },
      ], async (ctx) => {
        const res = await send("loop:plan", { goal });
        if (!res || res.ok === false) throw new Error((res && res.error) || "Planning failed");
        if (res.plan) {
          renderLoopPlan(res.plan, null);
          ctx.renderResult(heroSuccessCard("Plan ready", "Review the steps, then approve the run.", [
            { label: "Goal", value: goal },
            { label: "Steps", value: (res.plan.steps || []).length },
          ]));
        }
        showToast("Plan ready — review the steps.");
        return res;
      });
    });
  }

  if ($("approve-run-btn")) {
    $("approve-run-btn").addEventListener("click", async () => {
      if (!activeLoopPlan) return;
      try {
        const res = await send("loop:run", { steps: activeLoopPlan.steps });
        handleLoopResponse(res);
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  if ($("approval-approve")) {
    $("approval-approve").addEventListener("click", async () => {
      if (!loopPausedForApproval) return;
      try {
        const pin = $("guardian-pin-entry") ? $("guardian-pin-entry").value : "";
        const route = approvalMode === "skill" ? "skill:resumeReplay" : "loop:resume";
        const res = await send(route, { approved: true, guardianPin: pin });
        if (res && res.guardianBlocked) {
          showToast(res.error || "Invalid Family PIN.", true);
          if (res.receipt) updateReceiptTicket(res.receipt);
          return;
        }
        if (route === "skill:resumeReplay" && $("skill-replay-status")) {
          $("skill-replay-status").hidden = false;
          $("skill-replay-status").textContent = res && res.ok
            ? `Skill replay ${res.paused ? "paused for approval" : "completed"} · healed: ${res.healedCount || 0}`
            : ((res && res.error) || "Replay failed");
        }
        handleLoopResponse(res);
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  if ($("approval-cancel")) {
    $("approval-cancel").addEventListener("click", async () => {
      if (!loopPausedForApproval) return;
      try {
        const route = approvalMode === "skill" ? "skill:resumeReplay" : "loop:resume";
        const res = await send(route, { approved: false });
        if (route === "skill:resumeReplay" && $("skill-replay-status")) {
          $("skill-replay-status").hidden = false;
          $("skill-replay-status").textContent = "Skill replay cancelled before irreversible step.";
        }
        handleLoopResponse(res);
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  if ($("export-receipt-btn")) {
    $("export-receipt-btn").addEventListener("click", async () => {
      try {
        const res = await send("loop:exportReceipt");
        if (!res || !res.receipt) { showToast("No receipt available.", true); return; }
        const blob = new Blob([JSON.stringify(res.receipt, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "receipt.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  // --- Step 4 Feature A: Task Mode ---
  let taskFocusMode = false;
  let lastTaskTabId = null;

  async function askTaskQuestion(question, focusMode = taskFocusMode) {
    const q = String(question || "").trim();
    if (!q) {
      showToast("Enter a question first.", true);
      return null;
    }
    try {
      const res = await send("task:ask", { question: q, focusMode });
      if (res && res.topMatch && res.topMatch.tabId) {
        lastTaskTabId = res.topMatch.tabId;
      }
      const scanEl = $("task-scan-status");
      if (scanEl && res && typeof res.totalTabsCount === "number") {
        scanEl.hidden = false;
        scanEl.textContent = `Scanned ${res.scannedTabsCount || 0} of ${res.totalTabsCount} open tabs`;
      }
      const list = $("task-answers-list");
      if (list) {
        list.hidden = false;
        list.innerHTML = "";
        const citations = (res && res.citations) || [];
        if (!citations.length) {
          const empty = document.createElement("p");
          empty.className = "field-note";
          empty.textContent = (res && res.error) || "No matching passage found in open tabs.";
          list.appendChild(empty);
        } else {
          citations.forEach((cit, idx) => {
            const item = document.createElement("div");
            item.className = "answer-item";
            const meta = document.createElement("div");
            meta.className = "field-note";
            meta.textContent = `#${idx + 1} · [${cit.tabTitle || "Tab"}] · ${cit.confidence} (${cit.score})`;
            const quote = document.createElement("p");
            quote.className = "answer-quote";
            quote.textContent = cit.quote;
            const hlBtn = document.createElement("button");
            hlBtn.type = "button";
            hlBtn.className = "btn-secondary";
            hlBtn.textContent = cit.sleeping ? "Wake tab" : "Highlight";
            if (cit.sleeping) {
              const sleepChip = document.createElement("span");
              sleepChip.className = "tag";
              sleepChip.textContent = "Sleeping · RAM freed";
              item.appendChild(sleepChip);
            }
            hlBtn.addEventListener("click", () => {
              if (cit.sleeping && cit.url) {
                send("tabs:wakeHibernated", { url: cit.url }).catch(() => { });
                return;
              }
              send("task:focusCitation", {
                tabId: cit.tabId,
                blockIdx: cit.blockIdx,
                quote: cit.quote,
                label: `Cited Answer · #${idx + 1}`,
                focusMode: taskFocusMode,
              }).catch(() => { });
            });
            item.appendChild(meta);
            item.appendChild(quote);
            item.appendChild(hlBtn);
            list.appendChild(item);
          });
        }
      }
      if (res && res.receipt && typeof window.__webxUpdateReceiptTicket === "function") {
        window.__webxUpdateReceiptTicket(res.receipt);
      }
      if (res && res.ok) {
        setStatusPill("done", "Done, verified", "✓");
        if (res.spokenText) await narrate(res.spokenText);
      }
      return res;
    } catch (err) {
      showToast(messageOf(err), true);
      return null;
    }
  }
  window.__webxAskTaskQuestion = (q) => askTaskQuestion(q, taskFocusMode);

  if ($("task-ask-btn")) {
    $("task-ask-btn").addEventListener("click", () => {
      const q = ($("task-question-input") && $("task-question-input").value) || "";
      askTaskQuestion(q, taskFocusMode);
    });
  }
  if ($("task-question-input")) {
    $("task-question-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        askTaskQuestion(e.target.value, taskFocusMode);
      }
    });
  }
  if ($("focus-mode-toggle")) {
    $("focus-mode-toggle").addEventListener("click", async () => {
      taskFocusMode = !taskFocusMode;
      const btn = $("focus-mode-toggle");
      btn.setAttribute("aria-pressed", String(taskFocusMode));
      btn.textContent = taskFocusMode ? "Focus mode: ON" : "Focus mode";
      await send("task:setFocusMode", { tabId: lastTaskTabId, enabled: taskFocusMode }).catch(() => null);
      showToast(taskFocusMode ? "Focus mode enabled." : "Focus mode disabled.");
    });
  }

  // --- Step 4/6: Zero-Trust Encrypted Vault, Field Firewall & Data Ledger ---
  const PROFILE_FIELDS = [
    "full_name", "first_name", "last_name", "email", "phone",
    "organization", "role", "education", "experience", "skills", "certifications", "city", "postal_code", "country",
    "website", "github", "linkedin", "projects", "highlights", "bio_notes",
  ];
  const DEMO_PROFILE = {
    full_name: "Aarav Mehta",
    first_name: "Aarav",
    last_name: "Mehta",
    email: "aarav.mehta@example.edu",
    phone: "+91-9876543210",
    organization: "National Institute of Technology",
    role: "Research Intern",
    education: "B.Tech in Computer Science",
    experience: "Research Intern at National Institute of Technology",
    skills: "JavaScript, Python, accessibility, browser automation",
    certifications: "",
    city: "Bengaluru",
    postal_code: "560001",
    country: "India",
    website: "https://aaravmehta.example.dev",
    github: "https://github.com/aarav-mehta",
    linkedin: "https://linkedin.com/in/aarav-mehta",
    projects: "Built Webx, a local-first privacy & accessibility browser agent.",
    highlights: "Shipped local AI, voice narration, and Ed25519 receipts.",
    bio_notes: "Building accessible, privacy-first browser tools.",
  };

  const vaultState = {
    unlocked: true,
    passphrase: "",
    data: null,
  };
  window.__webxVaultState = vaultState;
  let activeAutopilotReview = null;
  let lastDropzoneDoc = null;
  let resumeProfileFieldsAvailable = false;
  let currentJobContext = null;

  function normalizeWebUrl(raw) {
    try {
      const parsed = new URL(String(raw || "").trim());
      const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase());
      if (parsed.protocol !== "https:" && !localHttp) return null;
      if (parsed.username || parsed.password) return null;
      return parsed;
    } catch (_error) {
      return null;
    }
  }

  function renderJobContext(context) {
    currentJobContext = context || null;
    const card = $("job-inspection-card");
    const role = $("job-inspection-role");
    const meta = $("job-inspection-meta");
    const badge = $("job-source-badge");
    const explainer = $("job-source-explainer");
    const clear = $("job-clear-context-btn");
    if (!card) return;
    card.hidden = !context;
    if (!context) {
      if (clear) clear.hidden = true;
      return;
    }
    const jobTitle = String(context.jobTitle || context.title || "").trim();
    const company = String(context.company || "").trim();
    if (role) role.textContent = jobTitle ? (company ? `${jobTitle} at ${company}` : jobTitle) : (context.pageTitle || context.host || "Page inspected");
    const detailParts = [];
    if (context.locations && context.locations.length) detailParts.push(context.locations.join(" / "));
    if (context.employmentType) detailParts.push(context.employmentType);
    if (context.datePosted) detailParts.push(`Posted ${context.datePosted}`);
    if (context.validThrough) detailParts.push(`Closes ${context.validThrough}`);
    if (context.hasApplicationForm) detailParts.push("Application form visible");
    if (meta) meta.textContent = detailParts.join(" · ") || `Page: ${context.host || "website"}`;
    const isListing = context.pageType === "job_listing" || Boolean(context.jobUrl && !context.applicationForm);
    if (badge) badge.textContent = context.atsProvider ? `${context.atsProvider} application platform` : isListing ? "Job listing found" : context.pageType === "application_form" ? "Application page" : "Source not checked";
    if (explainer) {
      const clues = [];
      if (context.referrer) clues.push(`Opened from ${context.referrer}.`);
      if (context.companyWebsite) clues.push(`The listing names ${context.companyWebsite} as the company website.`);
      if (context.careerLinks && context.careerLinks.length) clues.push(`Career link found: ${context.careerLinks[0].host}.`);
      const platform = context.atsProvider ? `${context.atsProvider} is a hiring platform` : "This page's host is not a recognized hiring platform";
      explainer.textContent = `${platform}. Webx cannot certify the employer or listing; compare the role and company on the employer's official careers page.${clues.length ? ` ${clues.join(" ")}` : ""}`;
    }
    if (clear) clear.hidden = false;
    const status = $("job-link-status");
    if (status) status.textContent = isListing
      ? "Job details are ready. Check the employer source, then open the application form to review its fields."
      : context.pageType === "application_form"
        ? "An application form is visible. Review its fields below when your profile is ready."
        : "Page checked. Open the employer's application form, then review its fields below.";
  }

  async function saveCurrentJobContext(context) {
    currentJobContext = context || null;
    try {
      if (currentJobContext) await chrome.storage.session.set({ webxCurrentJobContext: currentJobContext });
      else await chrome.storage.session.remove("webxCurrentJobContext");
    } catch (_error) { }
    renderJobContext(currentJobContext);
  }

  function readProfileFromInputs() {
    const profile = {};
    for (const f of PROFILE_FIELDS) {
      const el = $(`pv-${f}`);
      profile[f] = el ? String(el.value || "").trim() : "";
    }
    return profile;
  }

  function writeProfileToInputs(profile = {}) {
    for (const f of PROFILE_FIELDS) {
      const el = $(`pv-${f}`);
      if (el) el.value = String(profile[f] || "");
    }
    updateProfileSummary();
  }

  function renderLegacyLedger(ledger = []) {
    const box = $("data-ledger-list");
    if (!box) return;
    box.innerHTML = "";
    if (!ledger.length) {
      const p = document.createElement("p");
      p.className = "field-note";
      p.textContent = "No form fills recorded in the Data Ledger yet.";
      box.appendChild(p);
      return;
    }
    for (const entry of ledger.slice().reverse()) {
      const row = document.createElement("div");
      row.className = "mapping-item";
      const fieldsStr = (entry.fields_shared || []).join(", ") || "none";
      row.textContent = `${entry.origin} · [${entry.persona}] · shared: ${fieldsStr} · receipt: ${String(entry.receipt_hash || "").slice(0, 12)}`;
      box.appendChild(row);
    }
  }

  function renderLedger(ledger = []) {
    const box = $("data-ledger-list");
    if (!box) return;
    box.replaceChildren();
    const entries = Array.isArray(ledger)
      ? ledger.slice().sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")))
      : [];
    const count = $("form-history-count");
    if (count) count.textContent = String(entries.length);
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "field-note";
      empty.textContent = "No forms filled yet. Forms you fill with Webx will appear here.";
      box.appendChild(empty);
      return;
    }

    const labels = {
      full_name: "Full name", first_name: "First name", last_name: "Last name", email: "Email",
      phone: "Phone", organization: "Organization", role: "Role", city: "City",
      education: "Education", experience: "Experience", skills: "Skills", certifications: "Certifications",
      postal_code: "Postal code", country: "Country", website: "Website", github: "GitHub",
      linkedin: "LinkedIn", projects: "Projects", highlights: "Highlights", bio_notes: "Bio / notes",
    };
    for (const entry of entries) {
      const row = document.createElement("article");
      row.className = "form-history-item";
      const head = document.createElement("div");
      head.className = "form-history-item-head";
      const title = document.createElement("strong");
      let host = String(entry.origin || "Website");
      try { host = new URL(entry.origin).host; } catch (_error) { }
      title.textContent = entry.form_label && entry.form_label !== entry.origin && !/^website form$/i.test(entry.form_label) ? entry.form_label : host;
      const status = document.createElement("span");
      status.className = "tag form-history-status";
      status.textContent = entry.status === "submitted" ? "Submitted"
        : entry.status === "submission_unverified" ? "Check submission"
          : entry.status === "fill_incomplete" ? "Fill incomplete"
            : "Filled";
      head.append(title, status);
      row.appendChild(head);

      const meta = document.createElement("p");
      meta.className = "field-note";
      const date = new Date(entry.timestamp || "");
      meta.textContent = `${host} Â· ${Number.isNaN(date.valueOf()) ? "Date not recorded" : date.toLocaleString()}`;
      row.appendChild(meta);

      const fieldNames = (entry.fields_shared || []).map((field) => labels[field] || String(field)).filter(Boolean);
      const fields = document.createElement("p");
      fields.className = "form-history-fields";
      fields.textContent = fieldNames.length ? `Fields filled: ${fieldNames.join(", ")}` : "Fields filled: values reviewed on the page";
      row.appendChild(fields);
      box.appendChild(row);
    }
  }

  async function readFormHistory(legacyLedger = []) {
    const stored = await chrome.storage.local.get("webxFormHistory");
    const history = Array.isArray(stored && stored.webxFormHistory) ? stored.webxFormHistory : [];
    if (!Array.isArray(legacyLedger) || !legacyLedger.length) return history;
    const migrated = legacyLedger.map((entry, index) => ({
      ...entry,
      id: entry.id || `legacy-${entry.timestamp || index}`,
      form_label: entry.form_label || entry.origin || "Website form",
      status: entry.status || "filled",
    }));
    const seen = new Set(history.map((entry) => `${entry.origin}|${entry.timestamp}|${(entry.fields_shared || []).join(",")}`));
    for (const entry of migrated) {
      const key = `${entry.origin}|${entry.timestamp}|${(entry.fields_shared || []).join(",")}`;
      if (!seen.has(key)) history.push(entry);
    }
    return history;
  }

  async function recordFormHistory(entry) {
    const history = await readFormHistory();
    const normalized = { ...entry, id: String(entry.id || `${entry.origin || "site"}-${entry.timestamp || Date.now()}`) };
    const existing = history.findIndex((item) => item.id === normalized.id);
    if (existing >= 0) history[existing] = { ...history[existing], ...normalized };
    else history.push(normalized);
    await chrome.storage.local.set({ webxFormHistory: history });
    renderLedger(history);
    return history;
  }

  function updateProfileSummary() {
    const summary = $("profile-summary");
    const badge = $("vault-lock-badge");
    const editButton = $("profile-edit-btn");
    const locked = !vaultState.unlocked;
    const count = PROFILE_FIELDS.filter((field) => String(($(`pv-${field}`) || {}).value || "").trim()).length;
    if (summary) summary.textContent = locked
      ? "Your profile is locked. Unlock it below with your passphrase to edit or use its details."
      : count
        ? `${count} detail${count === 1 ? "" : "s"} saved in this browser. Review each form before filling.`
        : "Add your details once. They stay in this browser and are reused when you review forms.";
    if (badge) badge.textContent = vaultState.unlocked && vaultState.passphrase && vaultState.data
      ? "Encrypted and unlocked"
      : vaultState.unlocked ? (count ? "Ready" : "Set up") : "Locked";
    if (editButton) editButton.textContent = locked ? "Unlock to edit" : count ? "Edit profile" : "Add your details";
    if (editButton) editButton.disabled = false;
    for (const field of PROFILE_FIELDS) {
      const input = $(`pv-${field}`);
      if (input) input.disabled = locked;
    }
    const saveButton = $("save-profile-vault-btn");
    const demoProfileButton = $("load-demo-profile-btn");
    if (saveButton) saveButton.disabled = locked;
    if (demoProfileButton) demoProfileButton.disabled = locked;
    const resumeSaveButton = $("dropzone-autofill-btn");
    const resumeReviewButton = $("dropzone-review-form-btn");
    if (resumeSaveButton) resumeSaveButton.disabled = locked || !lastDropzoneDoc || !resumeProfileFieldsAvailable;
    if (resumeReviewButton) resumeReviewButton.disabled = locked || count === 0;
  }

  async function refreshFormHistory(legacyLedger = []) {
    const history = await readFormHistory(legacyLedger);
    if (Array.isArray(legacyLedger) && legacyLedger.length) {
      await chrome.storage.local.set({ webxFormHistory: history });
    }
    renderLedger(history);
  }

  function updateVaultLockUi() {
    const btn = $("vault-unlock-btn");
    if (btn) btn.textContent = vaultState.unlocked && vaultState.passphrase ? "Lock vault" : "Unlock vault";
    updateProfileSummary();
  }
  window.__webxUpdateVaultLockUi = updateVaultLockUi;

  async function persistEncryptedVaultIfActive() {
    if (!vaultState.unlocked || !vaultState.passphrase || !vaultState.data || typeof WebxVault === "undefined") {
      return false;
    }
    const personaName = ($("vault-persona-select") && $("vault-persona-select").value) || vaultState.data.active_persona || "Student / Hackathon";
    vaultState.data.active_persona = personaName;
    vaultState.data.personas = vaultState.data.personas || {};
    vaultState.data.personas[personaName] = readProfileFromInputs();
    const envelope = await WebxVault.encryptVault(vaultState.data, vaultState.passphrase);
    await chrome.storage.local.set({ webxEncryptedVault: envelope });
    await chrome.storage.local.remove("webxProfileVault");
    return true;
  }

  async function saveProfileVault(silent = false) {
    const profile = readProfileFromInputs();
    if (vaultState.passphrase && vaultState.data) {
      await persistEncryptedVaultIfActive();
    } else {
      await chrome.storage.local.set({ webxProfileVault: profile });
    }
    updateProfileSummary();
    if (!silent) showToast("Profile saved locally on this device.");
    return profile;
  }

  function getFirewallAllowedFields() {
    const list = $("firewall-fields-list");
    if (!list || !list.children.length) return null;
    const allowed = [];
    list.querySelectorAll("input[type='checkbox'][data-field]").forEach((cb) => {
      if (cb.checked) allowed.push(cb.dataset.field);
    });
    return allowed;
  }

  async function refreshFieldFirewall() {
    const box = $("field-firewall-box");
    const list = $("firewall-fields-list");
    if (!box || !list) return null;
    const profile = readProfileFromInputs();
    const res = await send("autopilot:inspect", { profile }).catch(() => null);
    if (!res || !res.ok || !Array.isArray(res.allMappings || res.mappings)) return null;
    const items = res.allMappings || res.mappings;
    list.innerHTML = "";
    const seen = new Set();
    for (const m of items) {
      if (!m.profileField || seen.has(m.profileField)) continue;
      seen.add(m.profileField);
      const lbl = document.createElement("label");
      lbl.className = "firewall-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.dataset.field = m.profileField;
      const span = document.createElement("span");
      span.textContent = m.label || m.profileField;
      lbl.appendChild(cb);
      lbl.appendChild(span);
      list.appendChild(lbl);
    }
    box.hidden = seen.size === 0;
    return res;
  }

  function setAutopilotProgress(activeStep, completedSteps = []) {
    document.querySelectorAll("[data-form-step]").forEach((item) => {
      const step = item.dataset.formStep;
      item.dataset.state = completedSteps.includes(step) ? "done" : step === activeStep ? "active" : "idle";
    });
  }

  function addAutopilotWarning(parent, text, isError = false) {
    if (!text) return;
    const item = document.createElement("p");
    item.className = `autopilot-review-warning${isError ? " is-error" : ""}`;
    item.textContent = text;
    parent.appendChild(item);
  }

  function renderAutopilotReview(review, stage = "review", errorText = "") {
    const box = $("autopilot-mapping");
    const fieldsBox = $("autopilot-review-fields");
    const warnings = $("autopilot-review-warnings");
    const actions = $("autopilot-review-actions");
    if (!box || !fieldsBox || !warnings || !actions) return;
    box.hidden = false;
    fieldsBox.replaceChildren();
    warnings.replaceChildren();
    actions.replaceChildren();

    const status = $("autopilot-review-status");
    const title = $("autopilot-review-title");
    const context = $("autopilot-review-context");
    const takeover = $("autopilot-takeover-btn");
    const progressList = box.querySelector(".autopilot-progress");
    if (takeover) takeover.hidden = !review.tabId;
    if (progressList) progressList.hidden = stage === "error";
    const phaseCopy = {
      review: ["Step 1 of 3: Review", "Check the suggested information"],
      filled: ["Fields filled · awaiting your approval", "Review before submitting"],
      submitting: ["Submitting after your approval", "Submitting form"],
      verified: ["Completion verified", "Form submitted"],
      pending: ["Submission not verified", "Check the website"],
      error: ["Open a form page to continue", "No form found on this page"],
    }[stage] || ["Review values before filling", "Review this form"];
    if (status) status.textContent = phaseCopy[0];
    if (title) title.textContent = phaseCopy[1];
    const url = String(review.formFrameUrl || review.url || "");
    let host = url;
    try { host = new URL(url).host; } catch (_error) { }
    if (stage === "error" && context) {
      context.textContent = "Open the website page with the form fields in this tab, then try again. Webx only fills fields it can see.";
    } else if (context && stage === "review") {
      context.textContent = "These suggestions use your saved profile. Webx fills the page only after you choose Fill reviewed fields; submitting needs a separate approval.";
    } else if (context) {
      context.textContent = stage === "filled"
        ? `${review.goal || "Fill the form"} · ${host}. Review the values below. Clicking ${String((review.submitButton && review.submitButton.text) || "Submit")} on ${host} sends them to this website.`
        : `${review.goal || "Fill the form"} · ${host} · ${review.formLabel || "Website form"}. Values are sent only after you choose Fill reviewed fields.`;
    }

    if (stage === "review") setAutopilotProgress("review", []);
    else if (stage === "filled") setAutopilotProgress("submit", ["review", "fill"]);
    else if (stage === "submitting") setAutopilotProgress("submit", ["review", "fill"]);
    else if (stage === "verified") setAutopilotProgress("submit", ["review", "fill", "submit"]);
    else if (stage === "pending") setAutopilotProgress("submit", ["review", "fill"]);
    else setAutopilotProgress("review", []);

    if (errorText) addAutopilotWarning(warnings, errorText, true);
    if (review.humanGate) addAutopilotWarning(warnings, review.humanGate, true);
    let siteTrustCheckbox = null;
    if (stage === "review") {
      const trustRow = document.createElement("label");
      trustRow.className = "autopilot-trust-check";
      siteTrustCheckbox = document.createElement("input");
      siteTrustCheckbox.type = "checkbox";
      siteTrustCheckbox.id = "autopilot-trust-site";
      siteTrustCheckbox.disabled = review.siteSecure === false;
      const trustCopy = document.createElement("span");
      trustCopy.textContent = `I recognize and trust ${host || "this website"}.`;
      trustRow.append(siteTrustCheckbox, trustCopy);
      warnings.appendChild(trustRow);
      const trustNote = document.createElement("p");
      trustNote.className = `autopilot-trust-note${review.siteSecure === false ? " is-error" : ""}`;
      trustNote.textContent = review.siteSecure === false
        ? "Webx only fills HTTPS websites or the local demo. This page is not secure."
        : "Check the website address yourself. HTTPS protects the connection but does not prove the site is legitimate.";
      warnings.appendChild(trustNote);
    }
    for (const item of review.skippedSensitive || []) addAutopilotWarning(warnings, `Sensitive field left untouched: ${item.label}.`);
    for (const item of review.manualFields || []) addAutopilotWarning(warnings, `${item.label}: ${item.reason}.`);
    const fillResultByRef = new Map((review.fillResults || []).map((result) => [result.ref, result]));
    const requiredMissing = (review.fields || []).filter((field) => {
      if (!field.required) return false;
      const result = fillResultByRef.get(field.ref);
      if (result) return !(String(result.observed || "").trim() && result.verified);
      if (field.type === "checkbox") return !field.currentValue;
      const current = stage === "filled" ? field.currentValue : (field.value || field.currentValue);
      return !(String(current || "").trim());
    });
    for (const field of requiredMissing) addAutopilotWarning(warnings, `Required information needed: ${field.label}.`);

    for (const field of review.fields || []) {
      const row = document.createElement("div");
      row.className = "autopilot-review-field";
      const fieldLabel = document.createElement("label");
      fieldLabel.textContent = `${field.label}${field.required ? " · required" : ""}`;
      row.appendChild(fieldLabel);

      const includeLabel = document.createElement("label");
      includeLabel.className = "check-row";
      const include = document.createElement("input");
      include.type = "checkbox";
      include.checked = stage === "review" ? Boolean(field.mapped) : true;
      include.disabled = stage !== "review" || Boolean(field.blockedByFirewall);
      include.dataset.include = "true";
      include.dataset.ref = field.ref;
      const includeText = document.createElement("span");
      includeText.textContent = field.blockedByFirewall ? "Blocked by your site data firewall" : field.mapped ? `Include · ${field.source}` : `Include this value · ${field.source}`;
      includeLabel.append(include, includeText);
      row.appendChild(includeLabel);

      const fillResult = fillResultByRef.get(field.ref);
      let valueControl;
      const isSelect = field.type === "select-one" || field.type === "radio";
      if (field.type === "checkbox") {
        valueControl = document.createElement("select");
        for (const [value, label] of [["", "Leave unchanged"], ["check", "Select this option"], ["uncheck", "Clear this option"]]) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = label;
          valueControl.appendChild(option);
        }
      } else if (isSelect) {
        valueControl = document.createElement("select");
        const blank = document.createElement("option");
        blank.value = "";
        blank.textContent = field.type === "radio" ? "Leave unchanged / choose an option" : "Choose an option";
        valueControl.appendChild(blank);
        for (const optionData of field.options || []) {
          if (optionData.disabled) continue;
          const option = document.createElement("option");
          option.value = String(optionData.value || "");
          option.textContent = String(optionData.label || optionData.value || "Option");
          valueControl.appendChild(option);
        }
      } else if (field.type === "textarea") {
        valueControl = document.createElement("textarea");
      } else {
        valueControl = document.createElement("input");
        const allowedInputTypes = new Set(["date", "datetime-local", "email", "month", "number", "tel", "time", "url", "week"]);
        valueControl.type = allowedInputTypes.has(field.type) ? field.type : "text";
      }
      valueControl.dataset.value = "true";
      valueControl.dataset.ref = field.ref;
      valueControl.disabled = stage !== "review" || Boolean(field.blockedByFirewall);
      if (field.type === "checkbox") {
        valueControl.value = "";
        if (field.currentValue) {
          const current = document.createElement("small");
          current.textContent = "This option is currently selected on the page. Webx will leave it as is unless you choose an action.";
          row.appendChild(current);
        }
      } else if (isSelect) {
        const targetValue = stage === "review" ? String(field.value || "") : String(fillResult && fillResult.observed || field.currentValue || "");
        if (Array.from(valueControl.options).some((option) => option.value === targetValue)) valueControl.value = targetValue;
        else if (field.type === "radio" && targetValue) {
          const current = document.createElement("small");
          current.textContent = `Currently selected on the page: ${targetValue}`;
          row.appendChild(current);
        } else if (field.mapped && targetValue) {
          const suggestion = document.createElement("small");
          suggestion.textContent = `Suggested from ${field.source}: ${targetValue}. Choose a matching website option.`;
          row.appendChild(suggestion);
        }
      } else {
        valueControl.value = stage === "review" ? String(field.value || "") : String(fillResult && fillResult.observed || field.value || "");
      }
      if (stage === "filled" && fillResult && !fillResult.verified) {
        const failed = document.createElement("small");
        failed.textContent = "The website did not confirm this value.";
        row.appendChild(failed);
      }
      if (field.uncertain) {
        const uncertain = document.createElement("small");
        uncertain.textContent = "This label match is uncertain. Check the value before continuing.";
        row.appendChild(uncertain);
      }
      row.appendChild(valueControl);
      if (stage === "review") {
        valueControl.addEventListener("input", () => { if (valueControl.value && !include.checked && !include.disabled) include.checked = true; });
        valueControl.addEventListener("change", () => { if (valueControl.value && !include.checked && !include.disabled) include.checked = true; });
      }
      fieldsBox.appendChild(row);
    }

    function actionButton(text, className, onClick) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.textContent = text;
      button.addEventListener("click", onClick);
      actions.appendChild(button);
      return button;
    }
    if (stage === "review") {
      actionButton("Cancel", "btn-secondary", () => cancelFormAutopilot());
      if ((review.fields || []).length) {
        const fillButton = actionButton("Fill reviewed fields", "btn-primary", () => applyFormReviewValues());
        fillButton.disabled = review.siteSecure === false || !siteTrustCheckbox || !siteTrustCheckbox.checked;
        if (siteTrustCheckbox) siteTrustCheckbox.addEventListener("change", () => {
          fillButton.disabled = review.siteSecure === false || !siteTrustCheckbox.checked;
        });
      } else if ((review.manualFields || []).length) {
        actionButton("Complete these fields in browser", "btn-primary", () => focusFormTab(review.tabId));
      }
    } else if (stage === "filled") {
      actionButton("Cancel", "btn-secondary", () => cancelFormAutopilot());
      if (review.submitButton && !review.humanGate && !(review.skippedSensitive || []).length) {
        actionButton(`${String(review.submitButton.text || "Submit")} on ${host}`, "btn-primary", () => submitReviewedForm());
      } else {
        addAutopilotWarning(warnings, "Review the completed fields and finish this form in the browser.");
      }
    } else if (stage === "error") {
      actionButton("Try again", "btn-primary", () => startFormAutopilot(review.goal || "Fill the form on this page"));
      actionButton("Edit my profile", "btn-secondary", () => openProfileEditor());
    } else if (stage === "pending") {
      actionButton("Take over in browser", "btn-primary", () => focusFormTab(review.tabId));
      actionButton("Close review", "btn-secondary", () => cancelFormAutopilot());
    } else if (stage === "verified") {
      const result = document.createElement("p");
      result.className = "autopilot-review-warning";
      result.textContent = review.submitResult && review.submitResult.confirmation || "The website displayed a submission confirmation.";
      warnings.appendChild(result);
      actionButton("Close", "btn-secondary", () => cancelFormAutopilot());
    }
  }

  async function focusFormTab(tabId) {
    try { await send("tab:focus", { tabId }); } catch (error) { showToast(messageOf(error), true); }
  }

  async function cancelFormAutopilot() {
    if (activeAutopilotReview && activeAutopilotReview.reviewToken) {
      await send("autopilot:cancelReview", { reviewToken: activeAutopilotReview.reviewToken }).catch(() => null);
    }
    activeAutopilotReview = null;
    const box = $("autopilot-mapping");
    if (box) box.hidden = true;
    showToast("Form review closed. Any values already filled remain on the page.");
  }

  async function startFormAutopilot(goal = "Fill the form on this page") {
    if (!vaultState.unlocked) {
      if (typeof window.__webxSetTab === "function") window.__webxSetTab("vault");
      const advanced = $("vault-advanced-details");
      if (advanced) advanced.open = true;
      showToast("Unlock your saved profile to use its details.", true);
      return null;
    }
    const box = $("autopilot-mapping");
    if (box) box.hidden = false;
    const progress = $("autopilot-review-status");
    const title = $("autopilot-review-title");
    const context = $("autopilot-review-context");
    if (progress) progress.textContent = "Looking for visible form fields";
    if (title) title.textContent = "Finding the form";
    if (context) context.textContent = String(goal || "Fill the form on this page");
    if ($("autopilot-review-fields")) $("autopilot-review-fields").replaceChildren();
    if ($("autopilot-review-warnings")) $("autopilot-review-warnings").replaceChildren();
    if ($("autopilot-review-actions")) $("autopilot-review-actions").replaceChildren();
    setAutopilotProgress("review", []);
    if (typeof window.__webxSetTab === "function") window.__webxSetTab("vault");
    ui.actionPending = true;
    syncControls();
    try {
      const profile = await saveProfileVault(true);
      const persona = ($("vault-persona-select") && $("vault-persona-select").value) || "Active profile";
      const review = await send("autopilot:prepare", { profile, persona, goal, allowedFields: getFirewallAllowedFields() });
      if (!review || !review.ok) throw new Error((review && review.error) || "Could not inspect the form.");
      activeAutopilotReview = review;
      renderAutopilotReview(review, "review");
      if (review.humanGate) showToast("Webx paused for a human verification step.", true);
      return review;
    } catch (error) {
      const rawError = messageOf(error);
      const friendlyError = /no visible form with fillable fields|could not inspect form controls/i.test(rawError)
        ? "Webx couldn't find visible form fields. Open the application form itself (or choose Open example form), wait for it to load, then choose Review this page's form."
        : rawError;
      renderAutopilotReview({ url: "", goal, fields: [], skippedSensitive: [], manualFields: [], unmapped: [] }, "error", friendlyError);
      showToast(friendlyError, true);
      return null;
    } finally {
      ui.actionPending = false;
      syncControls();
    }
  }

  async function applyFormReviewValues() {
    if (!activeAutopilotReview) return;
    const trustedSite = $("autopilot-trust-site");
    if (!trustedSite || !trustedSite.checked) {
      showToast("Confirm that you recognize and trust this website before filling.", true);
      return;
    }
    const box = $("autopilot-review-fields");
    const assignments = [];
    box.querySelectorAll("[data-include]").forEach((include) => {
      if (!include.checked || include.disabled) return;
      const ref = include.dataset.ref;
      const valueControl = box.querySelector(`[data-value][data-ref="${CSS.escape(ref)}"]`);
      if (!valueControl) return;
      if ((valueControl.tagName === "SELECT") && !valueControl.value) return;
      assignments.push({ ref, value: valueControl.value });
    });
    ui.actionPending = true;
    syncControls();
    try {
      const res = await send("autopilot:applyReview", { reviewToken: activeAutopilotReview.reviewToken, assignments, trustedSite: trustedSite.checked });
      if (!res.ok) {
        if (res.requiresNewReview) {
          const goal = activeAutopilotReview.goal;
          activeAutopilotReview = null;
          renderAutopilotReview({ url: "", goal, fields: [], skippedSensitive: [], manualFields: [], unmapped: [] }, "error", res.error || "Start a new form review before filling.");
        } else {
          if (Array.isArray(res.fillResults) && res.fillResults.length) {
            activeAutopilotReview = { ...activeAutopilotReview, ...res };
            let origin = "Website";
            try { origin = new URL(res.formFrameUrl || res.url).origin; } catch (_error) { }
            await recordFormHistory({
              id: activeAutopilotReview.reviewToken,
              timestamp: new Date().toISOString(),
              origin,
              form_label: res.formLabel || activeAutopilotReview.formLabel || "Website form",
              persona: res.persona || "Personal profile",
              fields_shared: res.fillResults.map((item) => item.label || item.profileField).filter((field) => field && field !== "user_review"),
              status: "fill_incomplete",
            });
          }
          renderAutopilotReview(activeAutopilotReview, "review", res.error || "Some values were not accepted.");
        }
        return;
      }
      activeAutopilotReview = { ...activeAutopilotReview, ...res };
      let origin = "Website";
      try { origin = new URL(res.formFrameUrl || res.url).origin; } catch (_error) { }
      const historyFields = (res.fillResults || []).map((item) => item.label || item.profileField).filter((field) => field && field !== "user_review");
      await recordFormHistory({
        id: activeAutopilotReview.reviewToken,
        timestamp: new Date().toISOString(),
        origin,
        form_label: res.formLabel || activeAutopilotReview.formLabel || "Website form",
        persona: res.persona || "Personal profile",
        fields_shared: historyFields,
        status: "filled",
      });
      if (res.dynamicReviewRequired) {
        renderAutopilotReview(activeAutopilotReview, "review", res.error || "The form changed; review its new fields.");
        showToast("The form added or changed fields. Review them before continuing.");
        return;
      }
      renderAutopilotReview(activeAutopilotReview, "filled", res.error || "");
      showToast("Reviewed fields filled. Check them on the page before submitting.");
    } catch (error) {
      renderAutopilotReview(activeAutopilotReview, "review", messageOf(error));
      showToast(messageOf(error), true);
    } finally {
      ui.actionPending = false;
      syncControls();
    }
  }

  async function submitReviewedForm() {
    if (!activeAutopilotReview) return;
    renderAutopilotReview(activeAutopilotReview, "submitting");
    ui.actionPending = true;
    syncControls();
    try {
      const res = await send("autopilot:submitReview", { reviewToken: activeAutopilotReview.reviewToken, approved: true });
      if (res.status === "verified") {
        activeAutopilotReview = { ...activeAutopilotReview, submitResult: res.submitResult };
        await recordFormHistory({ id: activeAutopilotReview.reviewToken, status: "submitted", submitted_at: new Date().toISOString() });
        renderAutopilotReview(activeAutopilotReview, "verified");
        showToast("The website displayed a submission confirmation.");
      } else {
        await recordFormHistory({ id: activeAutopilotReview.reviewToken, status: "submission_unverified" });
        const error = res.error || "The website did not confirm the submission.";
        renderAutopilotReview(activeAutopilotReview, "pending", error);
        showToast(error, true);
      }
    } catch (error) {
      const errorText = messageOf(error);
      if (/submit button was activated|did not find a success confirmation|did not return a submission result/i.test(errorText)) {
        await recordFormHistory({ id: activeAutopilotReview.reviewToken, status: "submission_unverified" });
      }
      renderAutopilotReview(activeAutopilotReview, "pending", errorText);
      showToast(errorText, true);
    } finally {
      ui.actionPending = false;
      syncControls();
    }
  }

  window.__webxRunFormAutopilot = startFormAutopilot;
  if ($("autopilot-takeover-btn")) {
    $("autopilot-takeover-btn").addEventListener("click", () => activeAutopilotReview && focusFormTab(activeAutopilotReview.tabId));
  }

  if ($("load-demo-vault-btn")) {
    $("load-demo-vault-btn").addEventListener("click", async () => {
      if (typeof WebxVault === "undefined") return;
      const passInput = $("vault-passphrase-input");
      const pass = (passInput && passInput.value.trim()) || "demo1234";
      if (passInput) passInput.value = pass;
      vaultState.data = WebxVault.createDemoVault();
      vaultState.passphrase = pass;
      vaultState.unlocked = true;
      const sel = $("vault-persona-select");
      if (sel) sel.value = vaultState.data.active_persona;
      writeProfileToInputs(vaultState.data.personas[vaultState.data.active_persona]);
      await refreshFormHistory(vaultState.data.ledger);
      await persistEncryptedVaultIfActive();
      updateVaultLockUi();
      await refreshFieldFirewall();
      showToast("Encrypted Demo Vault loaded (AES-256-GCM).");
    });
  }

  if ($("vault-unlock-btn")) {
    $("vault-unlock-btn").addEventListener("click", async () => {
      if (vaultState.unlocked && vaultState.passphrase) {
        // Lock: clear plaintext from memory and UI
        const legacyLedger = vaultState.data && vaultState.data.ledger || [];
        vaultState.unlocked = false;
        vaultState.data = null;
        writeProfileToInputs({});
        await refreshFormHistory(legacyLedger);
        updateVaultLockUi();
        showToast("Vault locked. Plaintext cleared from memory.");
        return;
      }
      const pass = ($("vault-passphrase-input") && $("vault-passphrase-input").value) || "";
      if (!pass) {
        const storedCheck = await chrome.storage.local.get("webxEncryptedVault").catch(() => ({}));
        if (!storedCheck || !storedCheck.webxEncryptedVault) {
          showToast("No encrypted vault yet — enter a passphrase and click Load Demo Vault (or Save Profile).", true);
        } else {
          showToast("Enter your vault passphrase first.", true);
        }
        if ($("vault-passphrase-input")) $("vault-passphrase-input").focus();
        return;
      }
      try {
        const stored = await chrome.storage.local.get("webxEncryptedVault");
        if (!stored || !stored.webxEncryptedVault) {
          showToast("No encrypted vault found yet. Save a profile or load the encrypted demo first.", true);
          return;
        }
        const decrypted = await WebxVault.decryptVault(stored.webxEncryptedVault, pass);
        vaultState.data = decrypted;
        vaultState.passphrase = pass;
        vaultState.unlocked = true;
        const pName = decrypted.active_persona || "Student / Hackathon";
        if ($("vault-persona-select")) $("vault-persona-select").value = pName;
        writeProfileToInputs((decrypted.personas && decrypted.personas[pName]) || {});
        await refreshFormHistory(decrypted.ledger || []);
        updateVaultLockUi();
        await refreshFieldFirewall();
        showToast("Vault unlocked.");
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  if ($("vault-persona-select")) {
    $("vault-persona-select").addEventListener("change", async (e) => {
      const pName = e.target.value;
      if (vaultState.data && vaultState.data.personas && vaultState.data.personas[pName]) {
        vaultState.data.active_persona = pName;
        writeProfileToInputs(vaultState.data.personas[pName]);
        await persistEncryptedVaultIfActive();
        await refreshFieldFirewall();
        showToast(`Switched Persona to ${pName}.`);
      }
    });
  }

  if ($("firewall-inspect-btn")) {
    $("firewall-inspect-btn").addEventListener("click", async () => {
      const res = await refreshFieldFirewall();
      if (!res || !res.ok) {
        showToast((res && res.error) || "Open an http(s) form page to inspect fields.", true);
      } else if (!(res.allMappings || res.mappings || []).length) {
        showToast("No fillable form fields detected on this page.", true);
      }
    });
  }

  if ($("load-demo-profile-btn")) {
    $("load-demo-profile-btn").addEventListener("click", async () => {
      writeProfileToInputs(DEMO_PROFILE);
      await chrome.storage.local.set({ webxProfileVault: DEMO_PROFILE });
      updateProfileSummary();
      showToast("Demo profile loaded into local vault.");
    });
  }
  if ($("save-profile-vault-btn")) {
    $("save-profile-vault-btn").addEventListener("click", () => saveProfileVault(false));
  }
  for (const f of PROFILE_FIELDS) {
    const el = $(`pv-${f}`);
    if (el) {
      el.addEventListener("input", updateProfileSummary);
      el.addEventListener("change", () => saveProfileVault(true));
    }
  }

  function openProfileEditor() {
    const card = $("profile-card");
    if (!vaultState.unlocked) {
      const advanced = $("vault-advanced-details");
      if (advanced) advanced.open = true;
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      const passphrase = $("vault-passphrase-input");
      if (passphrase) passphrase.focus();
      showToast("Your profile is locked. Enter its passphrase below to edit it.", true);
      return;
    }
    const details = $("profile-vault-details");
    if (details) details.open = true;
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
    const name = $("pv-full_name");
    if (name) name.focus({ preventScroll: true });
  }

  if ($("profile-manual-entry-btn")) {
    $("profile-manual-entry-btn").addEventListener("click", openProfileEditor);
  }

  if ($("job-open-link-btn")) {
    $("job-open-link-btn").addEventListener("click", async () => {
      const input = $("job-url-input");
      const url = normalizeWebUrl(input && input.value);
      const status = $("job-link-status");
      if (!url) {
        if (status) status.textContent = "Enter a valid HTTPS job link. Local demo links are also allowed.";
        showToast("Use a valid HTTPS job link.", true);
        if (input) input.focus();
        return;
      }
      try {
        const context = { jobUrl: url.href, url: url.href, host: url.host, pageType: "uninspected", inspectedAt: "" };
        await saveCurrentJobContext(context);
        await chrome.tabs.create({ url: url.href, active: true });
        if (status) status.textContent = "Job page opened. Choose Check current page to see its details and source clues.";
        showToast("Opened the job link in a browser tab.");
      } catch (error) {
        if (status) status.textContent = messageOf(error);
        showToast(messageOf(error), true);
      }
    });
  }

  if ($("job-check-page-btn")) {
    $("job-check-page-btn").addEventListener("click", async () => {
      const button = $("job-check-page-btn");
      const status = $("job-link-status");
      if (button) button.disabled = true;
      if (status) status.textContent = "Checking the page for job details and source clues...";
      try {
        const result = await send("job:inspect", {});
        const previousJobUrl = currentJobContext && currentJobContext.jobUrl || "";
        const selectedUrl = previousJobUrl || (result.pageType === "job_listing" ? result.url : "");
        await saveCurrentJobContext({ ...result, jobUrl: selectedUrl, inspectedAt: new Date().toISOString() });
        const input = $("job-url-input");
        if (input && selectedUrl) input.value = selectedUrl;
      } catch (error) {
        if (status) status.textContent = /No active http\(s\) tab|Open a job or application page/i.test(messageOf(error))
          ? "Open a job listing or application page in a regular browser tab, then check it here."
          : messageOf(error);
        showToast(messageOf(error), true);
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  if ($("job-clear-context-btn")) {
    $("job-clear-context-btn").addEventListener("click", () => {
      const input = $("job-url-input");
      if (input) input.value = "";
      saveCurrentJobContext(null);
      const status = $("job-link-status");
      if (status) status.textContent = "Selected job cleared. You can check another page or paste a new job link.";
    });
  }

  try {
    chrome.storage.session.get("webxCurrentJobContext").then((stored) => {
      if (stored && stored.webxCurrentJobContext) {
        if ($("job-url-input")) $("job-url-input").value = stored.webxCurrentJobContext.jobUrl || "";
        renderJobContext(stored.webxCurrentJobContext);
      }
    }).catch(() => { });
  } catch (_error) { }

  if ($("fill-form-autopilot-btn")) {
    $("fill-form-autopilot-btn").addEventListener("click", () => startFormAutopilot("Fill the form on this page"));
  }

  if ($("profile-vault-details")) {
    $("profile-vault-details").addEventListener("toggle", (event) => {
      const card = $("profile-card");
      if (event.target.open && card) card.classList.add("profile-editing");
      else if (card) card.classList.remove("profile-editing");
    });
  }
  if ($("profile-edit-btn")) {
    $("profile-edit-btn").addEventListener("click", openProfileEditor);
  }

  // --- Step 6: Teach-It-Once Self-Healing Skills ---
  let skillPollTimer = null;

  function renderDraftSkillSteps(steps = []) {
    const list = $("skill-draft-steps");
    if (!list) return;
    list.hidden = !steps.length;
    list.innerHTML = "";
    steps.forEach((st, idx) => {
      const li = document.createElement("li");
      li.className = "skill-row";
      const copy = document.createElement("span");
      const valNote = st.skippedSensitive
        ? " (sensitive skipped)"
        : (st.value ? ` = ${st.value}` : "");
      copy.textContent = `${idx + 1}. ${st.action.toUpperCase()} "${st.label}"${valNote}`;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "text-button";
      del.textContent = "Delete";
      del.addEventListener("click", async () => {
        const r = await send("skill:deleteDraftStep", { index: idx }).catch(() => null);
        if (r && r.ok) renderDraftSkillSteps(r.steps || []);
      });
      li.appendChild(copy);
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  async function refreshSavedSkills() {
    const box = $("skills-saved-list");
    if (!box) return;
    const res = await send("skill:list").catch(() => null);
    const skills = (res && res.skills) || [];
    box.innerHTML = "";
    for (const sk of skills) {
      const row = document.createElement("div");
      row.className = "skill-row";
      const title = document.createElement("span");
      title.textContent = `${sk.name} (${(sk.steps || []).length} steps)`;
      const btns = document.createElement("div");
      btns.style.display = "flex";
      btns.style.gap = "6px";
      const replayBtn = document.createElement("button");
      replayBtn.type = "button";
      replayBtn.className = "btn-secondary skill-replay-btn";
      replayBtn.dataset.skillName = sk.name;
      replayBtn.textContent = "Replay Skill";
      replayBtn.addEventListener("click", async () => {
        const profile = readProfileFromInputs();
        const allowedFields = getFirewallAllowedFields();
        const r = await send("skill:replay", { skillId: sk.id, profile, allowedFields });
        const statusEl = $("skill-replay-status");
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = r && r.ok
            ? `Replayed "${sk.name}" · healed: ${r.healedCount || 0} · ${r.paused ? "paused for approval" : "completed"}`
            : ((r && r.error) || "Replay failed");
        }
        if (r && r.healedCount > 0) {
          narrate(`Skill replayed with ${r.healedCount} self-healed step.`);
        }
        if (r && r.receipt) updateReceiptTicket(r.receipt);
        if (r && r.paused && r.pendingApproval) {
          handleLoopResponse({ ...r, status: "needs_approval" });
        }
      });
      const guideBtn = document.createElement("button");
      guideBtn.type = "button";
      guideBtn.className = "btn-secondary popout-pill-btn skill-guide-btn";
      guideBtn.dataset.skillName = sk.name;
      guideBtn.textContent = "Guide me";
      guideBtn.addEventListener("click", () => runGuidedSpotlight(sk));

      const exportBtn = document.createElement("button");
      exportBtn.type = "button";
      exportBtn.className = "btn-secondary popout-pill-btn skill-export-btn";
      exportBtn.textContent = "Export signed";
      exportBtn.addEventListener("click", async () => {
        try {
          const r = await fetch("http://127.0.0.1:8766/skills/sign", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(sk),
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok || !data.ok || !data.pack) {
            showToast((data && data.error) || "Could not sign skill pack (PII check failed).", true);
            return;
          }
          const blob = new Blob([JSON.stringify(data.pack, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `${String(sk.name || "skill").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.webxskill.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          showToast(`Exported signed pack: ${sk.name}`);
        } catch (err) {
          showToast(messageOf(err), true);
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "text-button";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        await send("skill:delete", { id: sk.id });
        refreshSavedSkills();
      });
      btns.style.flexWrap = "wrap";
      btns.appendChild(replayBtn);
      btns.appendChild(guideBtn);
      btns.appendChild(exportBtn);
      btns.appendChild(delBtn);
      row.appendChild(title);
      row.appendChild(btns);
      box.appendChild(row);
    }
  }

  async function runGuidedSpotlight(skill) {
    const steps = Array.isArray(skill && skill.steps) ? skill.steps : [];
    const statusEl = $("skill-replay-status");
    if (!steps.length) return;
    let guided = 0;
    let healed = 0;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const lbl = (step.fingerprint && (step.fingerprint.text || step.fingerprint.label)) || step.fieldKey || step.type || "step";
      const spoken = `Step ${i + 1} of ${steps.length}: ${lbl}`;
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = `Guided Spotlight: ${spoken}`;
      }
      fetch("http://127.0.0.1:8766/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: spoken, voice: "Juno" }),
      }).then(async (r) => {
        if (!r.ok) return;
        const buf = await r.arrayBuffer();
        if (buf && buf.byteLength && typeof Audio !== "undefined") {
          const u = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
          const a = new Audio(u);
          a.onended = () => URL.revokeObjectURL(u);
          a.play().catch(() => { });
        }
      }).catch(() => { });

      const res = await send("skill:guideStep", { step, stepIndex: i, totalSteps: steps.length }).catch(() => null);
      if (!res || !res.ok) {
        if (statusEl) statusEl.textContent = (res && res.cancelled) ? "Guided Spotlight cancelled." : ((res && res.error) || "Guided step stopped.");
        return;
      }
      guided += 1;
      if (res.healed) healed += 1;
    }

    const logged = await send("receipt:logAction", {
      action: "guided_spotlight_complete",
      targetRole: "application",
      targetName: skill.name || "Skill",
      details: { steps_guided: guided, healed_count: healed, local: true },
    }).catch(() => null);
    if (logged && logged.receipt) updateReceiptTicket(logged.receipt);
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = `Guided Spotlight complete (${guided} steps · healed: ${healed})`;
    }
    showToast("Guided Spotlight complete ✓");
  }
  window.__webxRunGuidedSpotlight = runGuidedSpotlight;

  if ($("skill-import-btn") && $("skill-import-input")) {
    $("skill-import-btn").addEventListener("click", () => $("skill-import-input").click());
    $("skill-import-input").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const rawText = await file.text();
        const pack = JSON.parse(rawText);
        let verified = null;
        try {
          const r = await fetch("http://127.0.0.1:8766/skills/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: rawText,
          });
          verified = await r.json().catch(() => null);
        } catch (_e) { }

        if (!verified || !verified.ok) {
          showToast(((verified && verified.errors) || ["Invalid skill pack signature or PII detected"]).join("; "), true);
          return;
        }
        const preview = $("skill-import-preview");
        if (!preview) return;
        preview.textContent = "";
        preview.hidden = false;
        const heading = document.createElement("strong");
        heading.textContent = `Verified Ed25519 Pack: ${pack.name} (${(pack.steps || []).length} steps)`;
        const reqs = document.createElement("p");
        reqs.className = "field-note";
        reqs.textContent = `Required Vault fields: ${(verified.required_vault_fields || []).join(", ") || "none"}`;
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "btn-primary popout-pill-btn";
        confirmBtn.id = "skill-import-confirm-btn";
        confirmBtn.textContent = "Confirm Install";
        confirmBtn.addEventListener("click", async () => {
          await send("skill:save", { name: pack.name, steps: pack.steps });
          preview.hidden = true;
          preview.textContent = "";
          refreshSavedSkills();
          showToast(`Installed signed skill: ${pack.name}`);
        });
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary popout-pill-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => { preview.hidden = true; preview.textContent = ""; });
        preview.appendChild(heading);
        preview.appendChild(reqs);
        preview.appendChild(confirmBtn);
        preview.appendChild(cancelBtn);
      } catch (err) {
        showToast(messageOf(err), true);
      } finally {
        e.target.value = "";
      }
    });
  }

  if ($("skill-record-btn")) {
    $("skill-record-btn").addEventListener("click", async () => {
      const profile = readProfileFromInputs();
      const res = await send("skill:startRecord", { profile });
      if (res && res.ok) {
        if ($("skill-record-controls")) $("skill-record-controls").hidden = false;
        if ($("skill-record-btn")) $("skill-record-btn").disabled = true;
        renderDraftSkillSteps([]);
        if (skillPollTimer) clearInterval(skillPollTimer);
        skillPollTimer = setInterval(async () => {
          const d = await send("skill:getDraft").catch(() => null);
          if (d && d.ok) renderDraftSkillSteps(d.steps || []);
        }, 500);
        showToast("Recording skill steps on active tab…");
      } else {
        showToast((res && res.error) || "Could not start recording", true);
      }
    });
  }

  if ($("skill-stop-save-btn")) {
    $("skill-stop-save-btn").addEventListener("click", async () => {
      if (skillPollTimer) { clearInterval(skillPollTimer); skillPollTimer = null; }
      const d = await send("skill:stopRecord").catch(() => null);
      const name = ($("skill-name-input") && $("skill-name-input").value.trim()) || "Quick Apply";
      const steps = (d && d.steps) || [];
      const saved = await send("skill:save", { name, steps }).catch(() => null);
      if ($("skill-record-controls")) $("skill-record-controls").hidden = true;
      if ($("skill-record-btn")) $("skill-record-btn").disabled = false;
      renderDraftSkillSteps([]);
      if (saved && saved.ok) {
        showToast(`Saved skill "${name}".`);
        refreshSavedSkills();
      } else {
        showToast((saved && saved.error) || "Could not save skill", true);
      }
    });
  }

  // --- Step 4 Feature C: Trap & Cookie/GPC Shield ---
  function renderTrapResults(res) {
    if (!res) return;
    if ($("gpc-observation") && res.gpcObservation) {
      $("gpc-observation").textContent = res.gpcObservation;
    }
    if ($("gpc-status-pill")) {
      $("gpc-status-pill").textContent = res.gpcActive ? "Sec-GPC: 1 active" : "Sec-GPC: 1 header";
    }
    const list = $("trap-list");
    if (!list) return;
    list.hidden = false;
    list.innerHTML = "";

    const items = [];
    if (res.cookieBanner && res.cookieBanner.found) {
      items.push(`Cookie banner detected (${res.cookieBanner.rejectText || "banner"})`);
    }
    if (res.consentRejected) {
      items.push(`Rejected cookie banner (${res.consentMethod || "clicked"})`);
    }
    for (const c of res.disarmedCheckboxes || []) {
      items.push(`Unchecked opt-in: ${c.text} ${c.disarmed ? "✓" : "!"}`);
    }
    for (const t of res.traps || res.remainingWarnings || []) {
      items.push(`${t.label}: ${t.text}`);
    }
    if (!items.length) items.push("No active traps or banners found.");
    for (const txt of items) {
      const div = document.createElement("div");
      div.className = "trap-item";
      div.textContent = txt;
      list.appendChild(div);
    }
  }

  if ($("scan-traps-btn")) {
    $("scan-traps-btn").addEventListener("click", async () => {
      try {
        const res = await send("trap:scan");
        if (res && res.ok) renderTrapResults(res);
        else showToast((res && res.error) || "Trap scan failed", true);
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  if ($("disarm-traps-btn")) {
    $("disarm-traps-btn").addEventListener("click", async () => {
      try {
        const res = await send("trap:disarm");
        if (res && res.ok) {
          renderTrapResults(res);
          if (res.receipt) updateReceiptTicket(res.receipt);
          setStatusPill("done", "Done, verified", "✓");
          const count = Array.isArray(res.disarmedCheckboxes) ? res.disarmedCheckboxes.length : 0;
          showToast(res.consentRejected ? `Disarmed ${count} trap(s) & rejected banner ✓` : `Disarmed ${count} trap(s) ✓`);
          if (res.spokenSummary) await narrate(res.spokenSummary);
        } else {
          showToast((res && res.error) || "Trap disarm failed", true);
        }
      } catch (err) {
        showToast(messageOf(err), true);
      }
    });
  }

  // --- Step 5: Cursor Explain toggle & Smart Page Brief ---
  let explainModeEnabled = false;

  async function toggleExplainModeUi(forceState) {
    try {
      const res = await send("explain:toggle", typeof forceState === "boolean" ? { enabled: forceState } : {});
      if (res && res.ok) {
        explainModeEnabled = Boolean(res.enabled);
        const btn = $("explain-mode-toggle");
        if (btn) {
          btn.setAttribute("aria-pressed", String(explainModeEnabled));
          btn.textContent = explainModeEnabled ? "Explain Mode: ON" : "Explain Mode";
        }
        showToast(explainModeEnabled ? "Cursor Explain enabled. Hover or Tab to inspect." : "Cursor Explain disabled.");
      }
      return res;
    } catch (err) {
      showToast(messageOf(err), true);
      return null;
    }
  }

  function handleBriefPillAction(pillId) {
    switch (pillId) {
      case "compare_search": {
        const drawer = $("all-tools-drawer");
        if (drawer) drawer.open = true;
        const card = $("search-compare-card");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if ($("compare-search-btn")) $("compare-search-btn").click();
        break;
      }
      case "autofill_form":
        if ($("fill-form-autopilot-btn")) $("fill-form-autopilot-btn").click();
        break;
      case "disarm_traps":
        if ($("disarm-traps-btn")) $("disarm-traps-btn").click();
        break;
      case "heal_a11y":
        send("a11y:heal").then((r) => {
          if (r && r.ok) showToast(`Healed ${(r.healed || []).length || r.fixedCount || 0} control(s).`);
          else showToast((r && r.error) || "Could not heal accessibility on this page.", true);
        }).catch((err) => showToast(messageOf(err), true));
        break;
      case "inspect_table":
        send("table:inspect").then((r) => {
          if (r && r.ok) showToast(`Inspecting table (${r.count || 1} found).`);
          else showToast((r && r.error) || "No data table found on this page.", true);
        }).catch((err) => showToast(messageOf(err), true));
        break;
      case "price_history":
        send("price:checkHistory").then((r) => {
          if (r && r.ok) showToast(`Opened price history lookup for ${r.store || "product"}.`);
          else showToast((r && r.error) || "Could not check price history.", true);
        }).catch((err) => showToast(messageOf(err), true));
        break;
      case "resume_site":
        toggleCurrentSitePause();
        break;
      case "organize_tabs":
        runTabOrganizerUi();
        break;
      case "brief_tabs":
        runTwoVoiceBriefingUi();
        break;
      case "compose_canvas":
        runCanvasComposeUi("");
        break;
      case "jump_video":
        if (typeof window.__webxJumpVideo === "function") window.__webxJumpVideo("key concept");
        break;
      case "circle_search":
        send("circle:start").then((r) => {
          if (r && r.ok) showToast("Draw a circle on the page to search or explain.");
          else if (r && r.error) showToast(r.error, true);
        }).catch(() => { });
        break;
      case "toggle_explain":
        toggleExplainModeUi();
        break;
    }
  }

  async function toggleCurrentSitePause() {
    const tab = await send("tab:getActive").catch(() => null);
    if (!tab || !tab.url) return;
    try {
      const u = new URL(tab.url);
      const host = u.hostname.toLowerCase();
      const stored = await chrome.storage.local.get("webxPausedSites");
      const pausedMap = stored.webxPausedSites || {};
      const nextMap = { ...pausedMap };
      if (nextMap[host]) {
        delete nextMap[host];
        await chrome.storage.local.set({ webxPausedSites: nextMap });
        showToast(`Webx resumed on ${host}`);
      } else {
        nextMap[host] = true;
        await chrome.storage.local.set({ webxPausedSites: nextMap });
        await send("overlay:destroy").catch(() => { });
        showToast(`Webx paused on ${host}`);
      }
      refreshPageBrief();
    } catch (_e) { }
  }

  async function refreshPageBrief() {
    const briefCard = $("page-brief-card");
    const typeEl = $("page-brief-type");
    const linesEl = $("page-brief-lines");
    const pillsEl = $("page-brief-pills");
    if (!linesEl || !pillsEl) return null;
    if (briefCard) briefCard.classList.add("is-scanning");
    try {
      const brief = await send("brief:get");
      if (!brief || !brief.ok) return null;
      if (typeEl) typeEl.textContent = brief.page_type || "Web Page";
      linesEl.innerHTML = "";
      for (const line of brief.tldr_lines || []) {
        const li = document.createElement("li");
        li.textContent = line;
        linesEl.appendChild(li);
      }
      const allPills = Array.isArray(brief.pills) ? brief.pills : [];
      const suggestedPills = allPills.slice(0, 3);
      const overflowPills = allPills.slice(3);
      pillsEl.innerHTML = "";
      for (const pill of suggestedPills) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "brief-pill";
        btn.dataset.pillId = pill.id;
        btn.textContent = pill.label;
        btn.addEventListener("click", () => handleBriefPillAction(pill.id));
        pillsEl.appendChild(btn);
      }
      const morePillsEl = $("more-tools-pills");
      if (morePillsEl) {
        morePillsEl.innerHTML = "";
        morePillsEl.hidden = overflowPills.length === 0;
        for (const pill of overflowPills) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "brief-pill";
          btn.dataset.pillId = pill.id;
          btn.textContent = pill.label;
          btn.addEventListener("click", () => handleBriefPillAction(pill.id));
          morePillsEl.appendChild(btn);
        }
      }

      // Update pause toggle button
      let currentHost = "";
      try {
        if (brief.url) currentHost = new URL(brief.url).hostname.toLowerCase();
      } catch (_e) { }
      const storedPauses = await chrome.storage.local.get("webxPausedSites").catch(() => ({}));
      const isPaused = Boolean(currentHost && storedPauses.webxPausedSites && storedPauses.webxPausedSites[currentHost]);
      const pauseBtn = $("site-pause-toggle-btn");
      if (pauseBtn) {
        const i18nP = window.__webxI18n;
        pauseBtn.setAttribute("aria-pressed", isPaused ? "true" : "false");
        pauseBtn.textContent = i18nP ? i18nP.t(isPaused ? "paused_site" : "pause_site") : (isPaused ? "Paused" : "Pause site");
        pauseBtn.title = isPaused ? `Webx is paused on ${currentHost}. Tap to resume.` : `Pause Webx on ${currentHost}`;
      }

      // Local price timeline sparkline
      const priceHistoryEl = $("brief-price-history");
      if (priceHistoryEl) {
        priceHistoryEl.textContent = "";
        if (brief.priceHistorySvg) {
          priceHistoryEl.hidden = false;
          try {
            const doc = new DOMParser().parseFromString(String(brief.priceHistorySvg), "image/svg+xml");
            if (doc && doc.documentElement && doc.documentElement.tagName.toLowerCase() === "svg") {
              priceHistoryEl.appendChild(document.importNode(doc.documentElement, true));
            }
          } catch (_e) { }
          const lowSpan = document.createElement("span");
          lowSpan.textContent = ` Lowest seen: ${brief.lowestPrice || ""}`;
          priceHistoryEl.appendChild(lowSpan);
        } else {
          priceHistoryEl.hidden = true;
        }
      }

      if (brief.url && $("empty-state")) {
        $("empty-state").hidden = true;
      }
      const videoCard = $("video-copilot-card");
      if (videoCard) {
        const isVideoPage = Boolean(
          brief.hasVideo || /(?:youtube\.com\/(?:watch|shorts|embed)|youtu\.be\/)/i.test(brief.url || "")
        );
        videoCard.hidden = !isVideoPage;
      }
      return brief;
    } catch (_e) {
      return null;
    } finally {
      if (briefCard) briefCard.classList.remove("is-scanning");
    }
  }
  window.__webxRefreshBrief = refreshPageBrief;

  function setActiveStageCard(activeId) {
    for (const id of ["tab-organizer-card", "tab-briefing-card", "canvas-stage-card", "explainer-stage-card", "mindmap-stage-card"]) {
      const node = $(id);
      if (node) node.hidden = id !== activeId;
    }
  }

  async function runTabOrganizerUi() {
    const card = $("tab-organizer-card");
    const statusEl = $("tab-organizer-status");
    const progressEl = $("tab-organizer-progress");
    const dupsEl = $("tab-organizer-duplicates");
    const groupsEl = $("tab-organizer-groups");
    const footerEl = $("tab-organizer-footer");
    const appEl = document.querySelector(".app");
    if (!card || !groupsEl) return null;

    if ($("empty-state")) $("empty-state").hidden = true;
    setActiveStageCard("tab-organizer-card");
    card.classList.add("is-scanning");
    if (appEl) appEl.dataset.busy = "true";
    if (statusEl) statusEl.textContent = "Scanning…";
    if (progressEl) {
      progressEl.hidden = false;
      progressEl.textContent = "Organizing open tabs…";
    }
    if (dupsEl) {
      dupsEl.hidden = true;
      dupsEl.textContent = "";
      dupsEl.classList.remove("is-closing");
    }
    groupsEl.textContent = "";
    if (footerEl) footerEl.hidden = true;

    try {
      const res = await send("tabs:organize");
      if (!res || !res.ok) {
        if (statusEl) statusEl.textContent = "Error";
        if (progressEl) progressEl.textContent = (res && res.error) || "Could not organize tabs.";
        return res;
      }

      const groups = Array.isArray(res.groups) ? res.groups : [];
      const duplicates = Array.isArray(res.duplicates) ? res.duplicates : [];
      if (statusEl) statusEl.textContent = `${groups.length} group${groups.length === 1 ? "" : "s"}`;
      if (progressEl) {
        progressEl.textContent = res.spokenSummary || `Scanned ${res.totalScanned || 0} open tabs.`;
      }

      if (dupsEl && duplicates.length > 0) {
        dupsEl.hidden = false;
        const msg = document.createElement("span");
        msg.textContent = `${duplicates.length} duplicate tab${duplicates.length === 1 ? "" : "s"} found`;
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.id = "tab-close-dups-btn";
        closeBtn.className = "btn-secondary";
        closeBtn.textContent = `Close ${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"}`;
        closeBtn.addEventListener("click", async () => {
          dupsEl.classList.add("is-closing");
          const tabIds = duplicates.map((d) => d.tabId).filter((id) => typeof id === "number");
          await send("tabs:closeDuplicates", { tabIds }).catch(() => { });
          setTimeout(() => {
            dupsEl.hidden = true;
            dupsEl.textContent = "";
          }, 220);
          showToast(`Closed ${tabIds.length} duplicate tab${tabIds.length === 1 ? "" : "s"}.`);
        });
        dupsEl.appendChild(msg);
        dupsEl.appendChild(closeBtn);
      }

      groups.forEach((group, idx) => {
        const gCard = document.createElement("article");
        gCard.className = "tab-group-card";
        gCard.style.animationDelay = `${idx * 70}ms`;

        const head = document.createElement("div");
        head.className = "tab-group-head";

        const titleWrap = document.createElement("div");
        titleWrap.className = "tab-group-title-wrap";
        const dot = document.createElement("span");
        dot.className = `tab-color-dot tab-color-${group.color || "grey"}`;
        dot.setAttribute("aria-hidden", "true");
        const titleEl = document.createElement("strong");
        titleEl.textContent = group.title || "Group";
        titleWrap.appendChild(dot);
        titleWrap.appendChild(titleEl);

        const countPill = document.createElement("span");
        countPill.className = "tag";
        const tabCount = Array.isArray(group.tabs) ? group.tabs.length : 0;
        countPill.textContent = `${tabCount} tabs`;

        head.appendChild(titleWrap);
        head.appendChild(countPill);
        gCard.appendChild(head);

        const ul = document.createElement("ul");
        ul.className = "tab-group-items";
        for (const t of group.tabs || []) {
          const li = document.createElement("li");
          li.textContent = t.title || t.url || "Tab";
          ul.appendChild(li);
        }
        gCard.appendChild(ul);

        const actions = document.createElement("div");
        actions.className = "tab-group-actions";

        const focusBtn = document.createElement("button");
        focusBtn.type = "button";
        focusBtn.className = "btn-secondary";
        focusBtn.textContent = "Focus";
        focusBtn.addEventListener("click", async () => {
          await send("tabs:focusGroup", { groupId: group.groupId }).catch(() => { });
          showToast(`Focused ${group.title}`);
        });
        actions.appendChild(focusBtn);

        if (group.title === "Shopping") {
          const cmpBtn = document.createElement("button");
          cmpBtn.type = "button";
          cmpBtn.className = "btn-primary";
          cmpBtn.textContent = "Compare";
          cmpBtn.addEventListener("click", () => {
            if ($("compare-search-btn")) $("compare-search-btn").click();
          });
          actions.appendChild(cmpBtn);
        } else if (group.title === "Study & Docs") {
          const askBtn = document.createElement("button");
          askBtn.type = "button";
          askBtn.className = "btn-primary";
          askBtn.textContent = "Ask across tabs";
          askBtn.addEventListener("click", () => {
            const qInput = $("task-question-input");
            if (qInput) {
              qInput.scrollIntoView({ behavior: "smooth", block: "center" });
              qInput.focus();
            }
          });
          actions.appendChild(askBtn);
        }

        gCard.appendChild(actions);
        groupsEl.appendChild(gCard);
      });

      if (footerEl) footerEl.hidden = groups.length === 0;
      if (res.spokenSummary) showToast(res.spokenSummary);
      return res;
    } catch (err) {
      if (statusEl) statusEl.textContent = "Error";
      if (progressEl) progressEl.textContent = messageOf(err);
      return null;
    } finally {
      card.classList.remove("is-scanning");
      if (appEl) appEl.dataset.busy = "false";
    }
  }
  window.__webxOrganizeTabs = runTabOrganizerUi;

  if ($("tab-ungroup-all-btn")) {
    $("tab-ungroup-all-btn").addEventListener("click", async () => {
      await send("tabs:ungroupAll").catch(() => { });
      if ($("tab-organizer-groups")) $("tab-organizer-groups").textContent = "";
      if ($("tab-organizer-footer")) $("tab-organizer-footer").hidden = true;
      if ($("tab-organizer-status")) $("tab-organizer-status").textContent = "Ungrouped";
      if ($("tab-organizer-progress")) $("tab-organizer-progress").textContent = "All tabs ungrouped.";
      showToast("All tabs ungrouped.");
    });
  }

  // --- Two-Voice Local Tab Briefing Player (Juno + Mira) ---
  const briefingState = {
    turns: [],
    currentIdx: 0,
    playing: false,
    audio: null,
    playSeq: 0,
    controllers: new Set(),
    promises: new WeakMap(),
  };

  function _abToB64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function fetchBriefingTurnTts(turn) {
    if (!turn || !turn.text) return Promise.resolve(null);
    if (turn.audio_b64) return Promise.resolve(turn.audio_b64);
    if (briefingState.promises.has(turn)) return briefingState.promises.get(turn);

    const ctrl = new AbortController();
    briefingState.controllers.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(), 35000);
    const p = fetch("http://127.0.0.1:8766/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: turn.text, voice: turn.speaker || "Juno" }),
      signal: ctrl.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        if (!buf || !buf.byteLength) return null;
        const b64 = _abToB64(buf);
        turn.audio_b64 = b64;
        return b64;
      })
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        briefingState.controllers.delete(ctrl);
        briefingState.promises.delete(turn);
      });
    briefingState.promises.set(turn, p);
    return p;
  }

  function stopBriefingPlayback() {
    briefingState.playSeq += 1;
    briefingState.playing = false;
    for (const ctrl of briefingState.controllers) {
      try { ctrl.abort(); } catch (_e) { }
    }
    briefingState.controllers.clear();
    if (briefingState.audio) {
      try {
        briefingState.audio.pause();
        briefingState.audio.onended = null;
      } catch (_e) { }
      briefingState.audio = null;
    }
    if (typeof window.speechSynthesis !== "undefined") {
      try { window.speechSynthesis.cancel(); } catch (_e) { }
    }
    if ($("briefing-play-btn")) $("briefing-play-btn").textContent = "▶";
    if ($("briefing-eq")) $("briefing-eq").classList.remove("is-playing");
  }

  function renderBriefingActiveTurn() {
    const total = briefingState.turns.length;
    if ($("briefing-progress")) {
      $("briefing-progress").textContent = total ? `Turn ${briefingState.currentIdx + 1} of ${total}` : "Turn 0 of 0";
    }
    const items = document.querySelectorAll("#briefing-transcript .briefing-turn");
    items.forEach((el, idx) => {
      el.classList.toggle("is-active", idx === briefingState.currentIdx);
    });
  }

  async function playBriefingTurn(idx) {
    if (!briefingState.turns.length) return;
    const bounded = Math.max(0, Math.min(briefingState.turns.length - 1, idx));
    briefingState.currentIdx = bounded;
    renderBriefingActiveTurn();

    const turn = briefingState.turns[bounded];
    const autoFollow = Boolean($("briefing-autofollow-toggle") && $("briefing-autofollow-toggle").checked);
    if (autoFollow && turn && typeof turn.tabId === "number") {
      send("tab:focus", { tabId: turn.tabId }).catch(() => { });
    }

    if (!briefingState.playing) return;
    const seq = ++briefingState.playSeq;
    if (briefingState.audio) {
      try {
        briefingState.audio.pause();
        briefingState.audio.onended = null;
      } catch (_e) { }
      briefingState.audio = null;
    }
    if ($("briefing-play-btn")) $("briefing-play-btn").textContent = "⏸";
    if ($("briefing-eq")) $("briefing-eq").classList.add("is-playing");

    const advanceNext = () => {
      if (!briefingState.playing || seq !== briefingState.playSeq) return;
      if (briefingState.currentIdx + 1 < briefingState.turns.length) {
        playBriefingTurn(briefingState.currentIdx + 1);
      } else {
        stopBriefingPlayback();
      }
    };

    if (turn && !turn.audio_b64) {
      if ($("briefing-progress")) {
        $("briefing-progress").textContent = `Synthesizing ${turn.speaker || "Juno"}…`;
      }
      await fetchBriefingTurnTts(turn);
      if (!briefingState.playing || seq !== briefingState.playSeq) return;
      renderBriefingActiveTurn();
    }

    if (bounded + 1 < briefingState.turns.length && !briefingState.turns[bounded + 1].audio_b64) {
      fetchBriefingTurnTts(briefingState.turns[bounded + 1]).catch(() => { });
    }

    if (turn && turn.audio_b64) {
      const mime = turn.mime_type || "audio/wav";
      const audio = new Audio(`data:${mime};base64,${turn.audio_b64}`);
      briefingState.audio = audio;
      audio.onended = advanceNext;
      audio.onerror = advanceNext;
      audio.play().catch(advanceNext);
    } else if (typeof window.speechSynthesis !== "undefined" && turn && turn.text) {
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(turn.text);
        utt.pitch = turn.speaker === "Mira" ? 1.12 : 0.96;
        utt.onend = advanceNext;
        utt.onerror = advanceNext;
        window.speechSynthesis.speak(utt);
      } catch (_e) {
        advanceNext();
      }
    } else {
      setTimeout(advanceNext, 1200);
    }
  }

  async function runTwoVoiceBriefingUi() {
    const card = $("tab-briefing-card");
    const headlineEl = $("briefing-headline");
    const statusEl = $("briefing-status");
    const controlsEl = $("briefing-controls");
    const transcriptEl = $("briefing-transcript");
    const appEl = document.querySelector(".app");
    if (!card || !transcriptEl) return null;

    stopBriefingPlayback();
    if ($("empty-state")) $("empty-state").hidden = true;
    setActiveStageCard("tab-briefing-card");
    card.classList.add("is-scanning");
    if (appEl) appEl.dataset.busy = "true";
    if (headlineEl) headlineEl.textContent = "Generating Tab Briefing…";
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = "Reading open tabs & synthesizing Juno + Mira voices…";
    }
    if (controlsEl) controlsEl.hidden = true;
    transcriptEl.textContent = "";

    try {
      const res = await send("tabs:briefing");
      if (!res || !res.ok || !Array.isArray(res.turns) || !res.turns.length) {
        if (headlineEl) headlineEl.textContent = "Briefing Unavailable";
        if (statusEl) statusEl.textContent = (res && res.error) || "Could not generate tab briefing.";
        return res;
      }

      briefingState.turns = res.turns;
      briefingState.currentIdx = 0;
      if (headlineEl) headlineEl.textContent = res.headline || "Tab Briefing";
      if (statusEl) statusEl.hidden = true;
      if (controlsEl) controlsEl.hidden = false;

      res.turns.forEach((turn, idx) => {
        const li = document.createElement("li");
        li.className = "briefing-turn";
        if (idx === 0) li.classList.add("is-active");

        const head = document.createElement("div");
        head.className = "briefing-turn-head";

        const speakerWrap = document.createElement("span");
        speakerWrap.className = "briefing-speaker-wrap";
        const dot = document.createElement("span");
        const isMira = String(turn.speaker || "").toLowerCase() === "mira";
        dot.className = `speaker-dot ${isMira ? "speaker-dot-mira" : "speaker-dot-juno"}`;
        dot.setAttribute("aria-hidden", "true");
        const spName = document.createElement("span");
        spName.textContent = isMira ? "Mira" : "Juno";
        speakerWrap.appendChild(dot);
        speakerWrap.appendChild(spName);
        head.appendChild(speakerWrap);

        if (turn.tabLabel || typeof turn.tabId === "number") {
          const tabPill = document.createElement("button");
          tabPill.type = "button";
          tabPill.className = "briefing-tab-pill";
          tabPill.textContent = turn.tabLabel || "Tab";
          tabPill.addEventListener("click", () => {
            if (typeof turn.tabId === "number") {
              send("tab:focus", { tabId: turn.tabId }).catch(() => { });
            }
          });
          head.appendChild(tabPill);
        }

        const textEl = document.createElement("p");
        textEl.className = "briefing-turn-text";
        textEl.textContent = turn.text || "";

        li.appendChild(head);
        li.appendChild(textEl);
        li.addEventListener("click", (e) => {
          if (e.target && e.target.closest("button")) return;
          briefingState.currentIdx = idx;
          renderBriefingActiveTurn();
          if (briefingState.playing) playBriefingTurn(idx);
        });
        transcriptEl.appendChild(li);
      });

      renderBriefingActiveTurn();
      return res;
    } catch (err) {
      if (headlineEl) headlineEl.textContent = "Briefing Error";
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = messageOf(err);
      }
      return null;
    } finally {
      card.classList.remove("is-scanning");
      if (appEl) appEl.dataset.busy = "false";
    }
  }
  window.__webxBriefTabs = runTwoVoiceBriefingUi;

  if ($("briefing-play-btn")) {
    $("briefing-play-btn").addEventListener("click", () => {
      if (!briefingState.turns.length) return;
      if (briefingState.playing) {
        stopBriefingPlayback();
      } else {
        briefingState.playing = true;
        playBriefingTurn(briefingState.currentIdx);
      }
    });
  }
  if ($("briefing-prev-btn")) {
    $("briefing-prev-btn").addEventListener("click", () => {
      if (!briefingState.turns.length) return;
      const prev = Math.max(0, briefingState.currentIdx - 1);
      briefingState.currentIdx = prev;
      renderBriefingActiveTurn();
      if (briefingState.playing) playBriefingTurn(prev);
    });
  }
  if ($("briefing-next-btn")) {
    $("briefing-next-btn").addEventListener("click", () => {
      if (!briefingState.turns.length) return;
      const next = Math.min(briefingState.turns.length - 1, briefingState.currentIdx + 1);
      briefingState.currentIdx = next;
      renderBriefingActiveTurn();
      if (briefingState.playing) playBriefingTurn(next);
    });
  }

  // --- Webx Canvas: Declarative Generative UI ---
  let activeCanvasSpec = null;

  async function runCanvasComposeUi(goal = "") {
    const card = $("canvas-stage-card");
    const statusEl = $("canvas-stage-status");
    const mount = $("canvas-mount");
    const appEl = document.querySelector(".app");
    if (!card || !mount) return null;

    if ($("empty-state")) $("empty-state").hidden = true;
    setActiveStageCard("canvas-stage-card");
    card.classList.add("is-scanning");
    if (appEl) appEl.dataset.busy = "true";
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = "Composing declarative mini-app from open tabs…";
    }
    mount.textContent = "";

    try {
      const res = await send("canvas:compose", { goal });
      if (!res || !res.ok || !res.spec) {
        if (statusEl) statusEl.textContent = (res && res.error) || "Could not compose mini-app.";
        return res;
      }
      activeCanvasSpec = res.spec;
      if (statusEl) statusEl.hidden = true;

      if (window.WebxCanvasRenderer && typeof window.WebxCanvasRenderer.render === "function") {
        window.WebxCanvasRenderer.render(mount, res.spec, {
          onFocusTab: (tabId) => {
            send("tab:focus", { tabId }).catch(() => { });
          },
          onAction: (act) => {
            if (act && act.intent === "speak_summary") {
              const spoken = `${res.spec.title || "Webx Canvas"}. ${res.spec.subtitle || ""}`;
              speak(spoken, `canvas-${Date.now()}`);
            } else if (act && act.intent === "export_sheets") {
              send("table:openSheets").catch(() => { });
            } else if (act && act.intent === "focus_tab" && act.payload && act.payload.tabId) {
              send("tab:focus", { tabId: act.payload.tabId }).catch(() => { });
            }
          },
        });
      }
      showToast(`Generated ${res.spec.title || "mini-app"}`);
      return res;
    } catch (err) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = messageOf(err);
      }
      return null;
    } finally {
      card.classList.remove("is-scanning");
      if (appEl) appEl.dataset.busy = "false";
    }
  }
  window.__webxComposeCanvas = runCanvasComposeUi;

  let activePipWindow = null;
  async function popOutStageNode(node, mode = "canvas") {
    if (!node) return null;
    if ("documentPictureInPicture" in window && window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === "function") {
      try {
        if (activePipWindow && !activePipWindow.closed) {
          try { activePipWindow.close(); } catch (_e) { }
        }
        const parent = node.parentNode;
        const placeholder = document.createComment("webx-pip-placeholder");
        if (parent) parent.insertBefore(placeholder, node);

        const pipWin = await window.documentPictureInPicture.requestWindow({ width: 420, height: 540 });
        activePipWindow = pipWin;
        const theme = document.documentElement.dataset.theme || "light";
        pipWin.document.documentElement.dataset.theme = theme;
        pipWin.document.body.style.margin = "12px";
        pipWin.document.body.style.background = "var(--bg)";

        for (const href of [chrome.runtime.getURL("tokens.css"), chrome.runtime.getURL("sidepanel/sidepanel.css")]) {
          const link = pipWin.document.createElement("link");
          link.rel = "stylesheet";
          link.href = href;
          pipWin.document.head.appendChild(link);
        }

        pipWin.document.body.appendChild(node);
        pipWin.addEventListener("pagehide", () => {
          if (parent && placeholder.parentNode === parent) {
            parent.insertBefore(node, placeholder);
            placeholder.remove();
          }
          if (activePipWindow === pipWin) activePipWindow = null;
        });

        const logged = await send("receipt:logAction", {
          action: "workspace_popout",
          targetRole: "window",
          targetName: mode,
          details: { mode: "document_pip", local: true },
        }).catch(() => null);
        if (logged && logged.receipt) updateReceiptTicket(logged.receipt);
        return { ok: true, mode: "document_pip" };
      } catch (_err) {
        // Fall through to popup window fallback
      }
    }

    if (chrome.windows && typeof chrome.windows.create === "function") {
      await chrome.windows.create({
        url: chrome.runtime.getURL(`workspace.html?mode=${encodeURIComponent(mode)}`),
        type: "popup",
        width: 440,
        height: 600,
      }).catch(() => { });
    }
    const logged = await send("receipt:logAction", {
      action: "workspace_popout",
      targetRole: "window",
      targetName: mode,
      details: { mode: "popup_window", local: true },
    }).catch(() => null);
    if (logged && logged.receipt) updateReceiptTicket(logged.receipt);
    return { ok: true, mode: "popup_window" };
  }

  if ($("briefing-popout-btn")) {
    $("briefing-popout-btn").addEventListener("click", () => {
      popOutStageNode($("tab-briefing-card"), "briefing");
    });
  }
  if ($("canvas-popout-btn")) {
    $("canvas-popout-btn").addEventListener("click", () => {
      popOutStageNode($("canvas-stage-card"), "canvas");
    });
  }

  let activeExplainerController = null;
  async function runVisualExplainerUi(topic, options = {}) {
    const card = $("explainer-stage-card");
    const statusEl = $("explainer-status");
    const mount = $("explainer-mount");
    const appEl = document.querySelector(".app");
    if (!card || !mount) return null;

    if ($("empty-state")) $("empty-state").hidden = true;
    setActiveStageCard("explainer-stage-card");
    card.classList.add("is-scanning");
    if (appEl) appEl.dataset.busy = "true";
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = "Building interactive visual + Juno & Mira walkthrough…";
    }
    if (activeExplainerController && typeof activeExplainerController.stop === "function") {
      activeExplainerController.stop();
    }
    mount.textContent = "";

    const renderSpec = (spec) => {
      if (!window.WebxExplainerStage) return;
      activeExplainerController = window.WebxExplainerStage.render(mount, spec, {
        onPopOut: () => {
          popOutStageNode(card, "explainer");
        },
        onExpand: () => {
          if (chrome.tabs && chrome.tabs.create) {
            chrome.tabs.create({ url: chrome.runtime.getURL("workspace.html?mode=explainer"), active: true }).catch(() => { });
          }
        },
        onClose: () => {
          card.hidden = true;
        },
        onFollowUp: async (q, prev) => {
          const fu = await send("explainer:followUp", {
            topic: prev.topic || prev.title || topic,
            context: prev.extract || "",
            follow_up: q,
          });
          if (fu && fu.ok && fu.spec) {
            fu.spec.follow_up = fu.spec.follow_up || q;
            renderSpec(fu.spec);
            if (fu.receipt) updateReceiptTicket(fu.receipt);
            if (activeExplainerController) activeExplainerController.play();
            return true;
          }
          showToast((fu && fu.error) || "Could not answer follow-up.", true);
          return false;
        },
      });
    };

    try {
      const res = await send("explainer:open", {
        topic,
        context: options.context || "",
        follow_up: options.followUp || "",
      });
      if (!res || !res.ok || !res.spec) {
        if (statusEl) statusEl.textContent = (res && res.error) || "Could not build visual explainer.";
        return res;
      }
      if (statusEl) statusEl.hidden = true;
      renderSpec(res.spec);
      if (res.receipt) updateReceiptTicket(res.receipt);
      if (activeExplainerController && !options.skipAutoplay) {
        activeExplainerController.play();
      }
      showToast(`Visual Explainer ready: ${res.spec.title}`);
      return res;
    } catch (err) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = messageOf(err);
      }
      return null;
    } finally {
      card.classList.remove("is-scanning");
      if (appEl) appEl.dataset.busy = "false";
    }
  }
  window.__webxOpenVisualExplainer = runVisualExplainerUi;

  async function runVideoToolWithProgress(labelText, taskFn) {
    const row = $("video-progress-row");
    const label = $("video-progress-label");
    const fill = $("video-progress-fill");
    const card = $("video-copilot-card");
    if (card) card.classList.add("is-scanning");
    if (row) row.hidden = false;
    if (label) label.textContent = labelText || "Working…";
    if (fill) fill.style.width = "22%";
    const t1 = setTimeout(() => { if (fill) fill.style.width = "64%"; }, 140);
    const t2 = setTimeout(() => { if (fill) fill.style.width = "88%"; }, 420);
    try {
      const out = await taskFn();
      if (fill) fill.style.width = "100%";
      return out;
    } finally {
      clearTimeout(t1);
      clearTimeout(t2);
      if (card) card.classList.remove("is-scanning");
      setTimeout(() => {
        if (row) row.hidden = true;
        if (fill) fill.style.width = "0%";
      }, 280);
    }
  }

  let lastVideoJumpResult = null;
  async function runVideoJumpUi(query) {
    setStatusPill("working", "Jumping in video…", "●");
    try {
      const res = await runVideoToolWithProgress("Seeking & analyzing paused video frame…", () =>
        send("video:jump", { query })
      );
      if (!res || !res.ok) {
        showToast((res && res.error) || "Could not jump in video.", true);
        return res;
      }
      lastVideoJumpResult = { query, res };
      if (res.receipt) updateReceiptTicket(res.receipt);
      const resultBox = $("video-jump-result");
      if (resultBox) {
        resultBox.hidden = false;
        if ($("video-jump-ts")) $("video-jump-ts").textContent = res.formatted_time || "00:00";
        if ($("video-jump-source")) $("video-jump-source").textContent = `Source: ${res.transcript_source || "cache"}`;
        if ($("video-jump-quote")) $("video-jump-quote").textContent = res.matched_caption || query;
        if ($("video-jump-summary")) $("video-jump-summary").textContent = res.summary || "";
      }
      showToast(`Jumped to ${res.formatted_time || "00:00"}`);
      return res;
    } catch (err) {
      showToast(messageOf(err), true);
      return null;
    } finally {
      setStatusPill("ready", "Ready", "●");
    }
  }
  window.__webxJumpVideo = runVideoJumpUi;

  if ($("video-explain-frame-btn")) {
    $("video-explain-frame-btn").addEventListener("click", () => {
      if (!lastVideoJumpResult) return;
      const { query, res } = lastVideoJumpResult;
      runVisualExplainerUi(query, {
        context: [res.matched_caption, res.summary].filter(Boolean).join(" — "),
      });
    });
  }

  function renderVideoChapterPills(chapters) {
    const listEl = $("video-chapters-list");
    if (!listEl) return;
    listEl.textContent = "";
    const items = Array.isArray(chapters) ? chapters : [];
    listEl.hidden = false;
    if (!items.length) {
      const empty = document.createElement("span");
      empty.className = "field-note";
      empty.textContent = "No captions or chapters found for this video.";
      listEl.appendChild(empty);
      return;
    }
    for (const ch of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "brief-pill";
      btn.setAttribute("data-testid", "video-chapter-pill");
      btn.style.minHeight = "44px";
      btn.textContent = `${ch.formatted_time || "00:00"} · ${ch.title || "Moment"}`;
      btn.addEventListener("click", async () => {
        await send("video:seek", { timestamp_sec: ch.start, formatted_time: ch.formatted_time }).catch(() => null);
        showToast(`Seeked to ${ch.formatted_time || "00:00"}`);
      });
      listEl.appendChild(btn);
    }
  }

  async function runVideoChaptersUi() {
    setStatusPill("working", "Extracting chapters…", "●");
    try {
      const res = await runVideoToolWithProgress("Extracting clickable video chapters…", () =>
        send("video:chapters", {})
      );
      if (!res || !res.ok) {
        showToast((res && res.error) || "Could not extract chapters.", true);
        return res;
      }
      if (res.receipt) updateReceiptTicket(res.receipt);
      renderVideoChapterPills(res.chapters || []);
      // Also show floating chapter strip ON the YouTube page
      if (res.chapters && res.chapters.length > 0) {
        send("tab:sendToActive", { type: "context:showChapters", payload: { chapters: res.chapters } }).catch(() => { });
      }
      const chCount = (res.chapters || []).length;
      showToast(chCount > 0 ? `Loaded ${chCount} clickable chapters` : "No chapter markers found on this video");
      return res;
    } finally {
      setStatusPill("ready", "Ready", "●");
    }
  }

  async function runVideoMindmapUi() {
    setStatusPill("working", "Building video mindmap…", "●");
    try {
      const res = await runVideoToolWithProgress("Generating interactive video mindmap…", () =>
        send("video:mindmap", {})
      );
      if (!res || !res.ok || !res.tree) {
        showToast((res && res.error) || "Could not mindmap video.", true);
        return res;
      }
      if (res.receipt) updateReceiptTicket(res.receipt);
      if ($("empty-state")) $("empty-state").hidden = true;
      setActiveStageCard("mindmap-stage-card");
      if ($("mindmap-status")) $("mindmap-status").hidden = true;
      const mount = $("mindmap-mount");
      if (mount && window.WebxMindmapRenderer) {
        window.WebxMindmapRenderer.render(mount, res.tree, {
          onSeekVideo: (ts, fmt) => send("video:seek", { timestamp_sec: ts, formatted_time: fmt }).catch(() => { }),
          onFocusTab: (tabId) => send("tab:focus", { tabId }).catch(() => { }),
          onExplainNode: (node) => runVisualExplainerUi(node.label, { context: node.detail || "" }),
        });
      }
      showToast("Video Mindmap ready");
      return res;
    } finally {
      setStatusPill("ready", "Ready", "●");
    }
  }

  async function runVideoVoiceSummaryUi() {
    setStatusPill("working", "Summarizing video…", "●");
    try {
      const res = await runVideoToolWithProgress("Building Juno & Mira voice summary…", () =>
        send("video:chapters", {})
      );
      if (!res || !res.ok) {
        showToast((res && res.error) || "Could not summarize video.", true);
        return res;
      }
      if (res.receipt) updateReceiptTicket(res.receipt);
      const topic = res.title || "Video Lecture Summary";
      const ctx = res.summary_text || (res.chapters || []).map((c) => `${c.formatted_time} ${c.summary}`).join(" ");
      return await runVisualExplainerUi(topic, { context: ctx });
    } finally {
      setStatusPill("ready", "Ready", "●");
    }
  }

  if ($("video-jump-btn")) {
    $("video-jump-btn").addEventListener("click", () => {
      const q = ($("video-jump-input") && $("video-jump-input").value.trim()) || "key concept";
      runVideoJumpUi(q);
    });
  }
  if ($("video-jump-input")) {
    $("video-jump-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const q = e.target.value.trim() || "key concept";
        runVideoJumpUi(q);
      }
    });
  }
  if ($("video-chapters-btn")) $("video-chapters-btn").addEventListener("click", () => runVideoChaptersUi());
  if ($("video-mindmap-btn")) $("video-mindmap-btn").addEventListener("click", () => runVideoMindmapUi());
  if ($("video-voice-btn")) $("video-voice-btn").addEventListener("click", () => runVideoVoiceSummaryUi());
  if ($("video-popout-btn")) {
    $("video-popout-btn").addEventListener("click", () => {
      popOutStageNode($("video-copilot-card"), "video");
    });
  }
  if ($("mindmap-popout-btn")) {
    $("mindmap-popout-btn").addEventListener("click", () => {
      popOutStageNode($("mindmap-stage-card"), "mindmap");
    });
  }

  async function runCopyCleanLinkUi() {
    const res = await send("link:copyClean").catch(() => null);
    if (!res || !res.ok || !res.cleanUrl) {
      showToast((res && res.error) || "No active URL to clean.", true);
      return res;
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(res.cleanUrl);
      }
    } catch (_e) { }
    showToast(`Removed ${res.removedCount || 0} trackers ✓`);
    return res;
  }

  async function runHibernateIdleTabsUi() {
    const res = await send("tabs:hibernate").catch(() => null);
    if (!res || !res.ok) {
      showToast((res && res.error) || "Could not hibernate tabs.", true);
      return res;
    }
    if (res.receipt) updateReceiptTicket(res.receipt);
    const listEl = $("hibernated-tabs-list");
    if (listEl) {
      listEl.textContent = "";
      const items = res.items || [];
      listEl.hidden = !items.length;
      for (const rec of items.slice(0, 6)) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;font-size:12px;";
        const lbl = document.createElement("span");
        lbl.textContent = `${rec.title} · Sleeping · RAM freed`;
        const wakeBtn = document.createElement("button");
        wakeBtn.type = "button";
        wakeBtn.className = "btn-secondary";
        wakeBtn.textContent = "Wake";
        wakeBtn.addEventListener("click", () => {
          send("tabs:wakeHibernated", { url: rec.url }).then(() => row.remove()).catch(() => { });
        });
        row.appendChild(lbl);
        row.appendChild(wakeBtn);
        listEl.appendChild(row);
      }
    }
    showToast(`Hibernated ${res.count || 0} tab(s) (~${res.ram_saved_est_mb || 0} MB freed)`);
    return res;
  }

  async function refreshWorkspacesList() {
    const box = $("workspaces-list");
    if (!box) return;
    const res = await send("workspace:list").catch(() => null);
    box.textContent = "";
    const list = (res && res.workspaces) || [];
    for (const ws of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = `Restore: ${ws.name} (${(ws.tabs || []).length})`;
      btn.addEventListener("click", async () => {
        const r = await send("workspace:restore", { id: ws.id }).catch(() => null);
        if (r && r.ok) showToast(`Restored ${r.restoredCount || 0} tab(s) in ${ws.name}`);
      });
      box.appendChild(btn);
    }
  }

  function wireToolButton(id, toolName, steps, task) {
    const button = $(id);
    if (!button) return;
    button.addEventListener("click", () => {
      if (ui.heroRunning) {
        showToast("A tool is already running. Wait for it or press Cancel.", true);
        return;
      }
      runToolWithProgress(toolName, steps, task);
    });
  }

  wireToolButton("sp-clean-link-btn", "Copy Clean Link", [
    { pct: 25, label: "Reading the active URL…" },
    { pct: 60, label: "Stripping trackers…" },
    { pct: 88, label: "Preparing clean link…" },
  ], async (ctx) => {
    const res = await send("link:copyClean");
    if (!res || !res.cleanUrl) throw new Error((res && res.error) || "No active URL to clean.");
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(res.cleanUrl);
        copied = true;
      }
    } catch (_error) { }
    ctx.renderResult(heroCopyCard(res, copied));
    showToast(`Removed ${res.removedCount || 0} trackers ✓`);
    return res;
  });

  wireToolButton("sp-comfort-btn", "Comfort Lens", [
    { pct: 25, label: "Connecting to page…" },
    { pct: 60, label: "Preparing calm reading view…" },
    { pct: 88, label: "Preparing preview…" },
  ], async (ctx) => {
    const res = await send("sp:toggleComfort");
    if (!res || res.ok === false) throw new Error((res && res.error) || "Comfort Lens could not toggle.");
    ctx.renderResult(heroComfortCard(res));
    showToast(res.open ? "Comfort Lens active" : "Comfort Lens off");
    return res;
  });

  wireToolButton("sp-unit-price-btn", "Unit-Price X-Ray", [
    { pct: 25, label: "Scanning prices…" },
    { pct: 58, label: "Normalizing units…" },
    { pct: 85, label: "Detecting hidden fees…" },
  ], async (ctx) => {
    const res = await send("sp:unitPriceScan");
    if (!res || res.ok === false) throw new Error((res && res.error) || "Unit-Price X-Ray could not scan this page.");
    const totalEl = $("brief-true-total");
    if (totalEl && Array.isArray(res.fees) && res.fees.length) {
      const feeSum = res.fees.reduce((acc, f) => acc + (f.amount || 0), 0);
      totalEl.hidden = false;
      totalEl.textContent = `True All-In Fees detected: +${feeSum} (${res.fees.map((f) => f.label).join(", ")})`;
    }
    ctx.renderResult(heroUnitPriceCard(res));
    showToast(`Unit-Price X-Ray: ${res.count || 0} item(s) tagged`);
    return res;
  });

  wireToolButton("sp-hopper-btn", "Clip Hopper", [
    { pct: 25, label: "Connecting to page…" },
    { pct: 68, label: "Toggling clip hopper…" },
    { pct: 88, label: "Preparing preview…" },
  ], async (ctx) => {
    const res = await send("sp:toggleHopper");
    if (!res || res.ok === false) throw new Error((res && res.error) || "Clip Hopper could not toggle.");
    ctx.renderResult(heroHopperCard(res));
    showToast(res.open ? "Clip Hopper open" : "Clip Hopper closed");
    return res;
  });

  wireToolButton("sp-numbers-btn", "Numbered Click", [
    { pct: 25, label: "Connecting to page…" },
    { pct: 68, label: "Marking clickable targets…" },
    { pct: 88, label: "Ready…" },
  ], async (ctx) => {
    const res = await send("sp:toggleNumbers");
    if (!res || res.ok === false) throw new Error((res && res.error) || "Numbered Click could not toggle.");
    if (res.active) ctx.renderResult(heroNumbersCard(res));
    showToast(res.active ? `Numbered Click armed · ${res.count || 0} targets` : "Numbered Click disarmed");
    return res;
  });
  if ($("tab-hibernate-btn")) $("tab-hibernate-btn").addEventListener("click", () => runHibernateIdleTabsUi());
  if ($("workspace-save-btn")) {
    $("workspace-save-btn").addEventListener("click", async () => {
      const name = ($("workspace-name-input") && $("workspace-name-input").value) || "";
      const r = await send("workspace:save", { name, closeTabs: false }).catch(() => null);
      if (r && r.ok) {
        if ($("workspace-name-input")) $("workspace-name-input").value = "";
        await refreshWorkspacesList();
        showToast(`Saved workspace "${r.workspace.name}"`);
      }
    });
  }
  if ($("workspace-save-close-btn")) {
    $("workspace-save-close-btn").addEventListener("click", async () => {
      const name = ($("workspace-name-input") && $("workspace-name-input").value) || "";
      const r = await send("workspace:save", { name, closeTabs: true }).catch(() => null);
      if (r && r.ok) {
        if ($("workspace-name-input")) $("workspace-name-input").value = "";
        await refreshWorkspacesList();
        showToast(`Saved & closed ${r.workspace.tabs.length} tab(s)`);
      }
    });
  }
  refreshWorkspacesList();

  // --- Mega-Pack 2: Mindmap, File Dropzone & Unified Mission Mode ---
  async function runMindmapUi(opts = {}) {
    const card = $("mindmap-stage-card");
    const statusEl = $("mindmap-status");
    const mount = $("mindmap-mount");
    if (!card || !mount) return null;
    if ($("empty-state")) $("empty-state").hidden = true;
    setActiveStageCard("mindmap-stage-card");
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = "Generating hierarchical Mindmap…";
    }
    mount.textContent = "";
    const res = await send("mindmap:generate", opts).catch(() => null);
    if (!res || !res.ok || !res.tree) {
      if (statusEl) statusEl.textContent = "Could not generate mindmap.";
      return res;
    }
    if (statusEl) statusEl.hidden = true;
    if (window.WebxMindmapRenderer) {
      window.WebxMindmapRenderer.render(mount, res.tree, {
        onFocusTab: (tabId) => send("tab:focus", { tabId }).catch(() => { }),
        onExplainNode: (node) => runVisualExplainerUi(node.label, { context: node.detail || "" }),
      });
    }
    return res;
  }
  window.__webxOpenMindmap = runMindmapUi;

  wireToolButton("sp-mindmap-btn", "Web Mindmap", [
    { pct: 22, label: "Reading open tabs…" },
    { pct: 55, label: "Mapping branches…" },
    { pct: 84, label: "Rendering mindmap…" },
  ], async (ctx) => {
    const res = await runMindmapUi();
    if (!res || !res.tree) throw new Error((res && res.error) || "Could not generate the mindmap.");
    ctx.renderResult(heroMindmapCard(res));
    const card = $("mindmap-stage-card");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return res;
  });
  if ($("mindmap-expand-btn")) {
    $("mindmap-expand-btn").addEventListener("click", () => {
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: chrome.runtime.getURL("workspace.html?mode=mindmap"), active: true }).catch(() => { });
      }
    });
  }

  const RESUME_FIELD_MAP = {
    name: "full_name", full_name: "full_name", first_name: "first_name", last_name: "last_name",
    email: "email", phone: "phone", role: "role", organization: "organization", city: "city",
    postal_code: "postal_code", country: "country", website: "website", github: "github", linkedin: "linkedin",
    education: "education", experience: "experience", skills: "skills", certifications: "certifications",
    projects: "projects", highlights: "highlights", bio_notes: "bio_notes", summary: "bio_notes",
  };
  const RESUME_FIELD_LABELS = {
    full_name: "Full name", first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone",
    organization: "Organization", role: "Role / title", education: "Education", experience: "Experience",
    skills: "Skills", certifications: "Certifications", city: "City", postal_code: "Postal code", country: "Country",
    website: "Website", github: "GitHub", linkedin: "LinkedIn", projects: "Projects", highlights: "Highlights",
    bio_notes: "Summary / profile",
  };

  function renderResumeProfilePreview(fields = {}, filename = "resume") {
    const box = $("resume-profile-preview");
    const saveButton = $("dropzone-autofill-btn");
    if (!box) return;
    box.replaceChildren();
    resumeProfileFieldsAvailable = false;
    const imported = new Map();
    for (const [source, value] of Object.entries(fields || {})) {
      const key = RESUME_FIELD_MAP[source.toLowerCase()];
      const cleanValue = String(value || "").trim();
      if (key && PROFILE_FIELDS.includes(key) && cleanValue && !imported.has(key)) imported.set(key, cleanValue);
    }
    const fullName = imported.get("full_name");
    if (fullName) {
      const parts = fullName.split(/\s+/);
      if (!imported.has("first_name") && parts.length) imported.set("first_name", parts.shift());
      if (!imported.has("last_name") && parts.length) imported.set("last_name", parts.join(" "));
    }
    if (!imported.size) {
      const empty = document.createElement("p");
      empty.className = "field-note";
      empty.textContent = "No profile details were confidently found. You can still add or edit details below.";
      box.appendChild(empty);
      box.hidden = false;
      if (saveButton) saveButton.disabled = true;
      return;
    }

    const heading = document.createElement("h3");
    heading.textContent = `Review details from ${filename}`;
    box.appendChild(heading);
    const note = document.createElement("p");
    note.className = "field-note";
    note.textContent = "Select what to save. Existing profile values start unchecked so they are not replaced by accident.";
    box.appendChild(note);
    const existing = readProfileFromInputs();
    for (const [key, value] of imported) {
      const row = document.createElement("div");
      row.className = "resume-profile-field";
      const include = document.createElement("input");
      include.type = "checkbox";
      include.dataset.resumeInclude = key;
      include.setAttribute("aria-label", `Include ${RESUME_FIELD_LABELS[key] || key} in my saved profile`);
      include.checked = !String(existing[key] || "").trim();
      const copy = document.createElement("span");
      copy.className = "resume-profile-field-copy";
      const label = document.createElement("label");
      label.htmlFor = `resume-profile-${key}`;
      label.textContent = RESUME_FIELD_LABELS[key] || key;
      const control = key === "experience" || key === "skills" || key === "certifications" || key === "projects" || key === "highlights" || key === "bio_notes"
        ? document.createElement("textarea")
        : document.createElement("input");
      control.value = value;
      control.id = `resume-profile-${key}`;
      control.dataset.resumeValue = key;
      control.rows = 2;
      copy.append(label, control);
      row.append(include, copy);
      box.appendChild(row);
    }
    resumeProfileFieldsAvailable = imported.size > 0;
    box.hidden = false;
    if (saveButton) saveButton.disabled = !vaultState.unlocked || !resumeProfileFieldsAvailable;
  }

  async function handleDropzoneFile(file) {
    if (!file) return null;
    const statusEl = $("dropzone-status");
    const actsEl = $("dropzone-actions");
    lastDropzoneDoc = null;
    resumeProfileFieldsAvailable = false;
    const preview = $("resume-profile-preview");
    if (preview) {
      preview.replaceChildren();
      preview.hidden = true;
    }
    updateProfileSummary();
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = `Ingesting ${file.name} locally…`;
    }
    let b64;
    try {
      b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("File read failed"));
        reader.readAsDataURL(file);
      });
    } catch (error) {
      if (statusEl) statusEl.textContent = messageOf(error);
      return null;
    }
    const res = await send("dropzone:ingest", { filename: file.name, content_b64: b64, mime_type: file.type || "" }).catch(() => null);
    if (!res || !res.ok) {
      if (statusEl) statusEl.textContent = (res && res.error) || "Ingestion failed.";
      return res;
    }
    lastDropzoneDoc = res;
    if (res.receipt) updateReceiptTicket(res.receipt);
    renderResumeProfilePreview(res.fields || {}, res.filename || file.name);
    if (statusEl) statusEl.textContent = `Ready on this device: ${res.filename} (${res.file_kind}). The document itself is not saved to your profile.`;
    if (actsEl) actsEl.hidden = false;
    updateProfileSummary();
    return res;
  }

  if ($("dropzone-file-input")) {
    $("dropzone-file-input").addEventListener("change", (e) => {
      const f = e.target && e.target.files && e.target.files[0];
      if (f) handleDropzoneFile(f);
    });
  }
  if ($("dropzone-area")) {
    $("dropzone-area").addEventListener("dragover", (e) => { e.preventDefault(); });
    $("dropzone-area").addEventListener("drop", (e) => {
      e.preventDefault();
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleDropzoneFile(f);
    });
  }
  if ($("dropzone-autofill-btn")) {
    $("dropzone-autofill-btn").addEventListener("click", async () => {
      if (!lastDropzoneDoc) return;
      if (!vaultState.unlocked) {
        showToast("Unlock your profile vault before saving resume details.", true);
        return;
      }
      const preview = $("resume-profile-preview");
      const selected = {};
      if (preview) preview.querySelectorAll("[data-resume-include]:checked").forEach((include) => {
        const key = include.dataset.resumeInclude;
        const input = preview.querySelector(`[data-resume-value="${CSS.escape(key)}"]`);
        const value = String(input && input.value || "").trim();
        if (key && value) selected[key] = value;
      });
      if (!Object.keys(selected).length) {
        showToast("Select at least one non-empty resume detail to save.", true);
        return;
      }
      const profile = { ...readProfileFromInputs(), ...selected };
      writeProfileToInputs(profile);
      await saveProfileVault(true);
      if ($("dropzone-status")) $("dropzone-status").textContent = `${Object.keys(selected).length} selected detail(s) saved to your local profile. Review them in Profile below.`;
      showToast("Selected resume details saved locally.");
    });
  }
  if ($("dropzone-review-form-btn")) {
    $("dropzone-review-form-btn").addEventListener("click", () => {
      startFormAutopilot("Use my saved profile details to fill this form on the website I trust");
    });
  }
  if ($("dropzone-mindmap-btn")) {
    $("dropzone-mindmap-btn").addEventListener("click", () => {
      if (!lastDropzoneDoc) return;
      runMindmapUi({ doc_title: lastDropzoneDoc.filename, doc_text: lastDropzoneDoc.text || "" });
    });
  }
  if ($("dropzone-explain-btn")) {
    $("dropzone-explain-btn").addEventListener("click", () => {
      if (!lastDropzoneDoc) return;
      runVisualExplainerUi(lastDropzoneDoc.filename, { context: lastDropzoneDoc.text || "" });
    });
  }

  async function runUnifiedMissionUi(goal = "Full Webx Mission") {
    const card = $("mission-stepper-card");
    const statusEl = $("mission-status");
    const listEl = $("mission-stepper-list");
    if (card) card.hidden = false;
    if (statusEl) statusEl.textContent = "Running…";
    if (listEl) {
      listEl.textContent = "";
      ["Organize Tabs", "Disarm Traps", "Analyze Tabs", "Generate Mindmap", "Juno & Mira Summary"].forEach((lbl, idx) => {
        const li = document.createElement("li");
        li.className = "step";
        li.textContent = `${idx + 1}/5 · ${lbl}…`;
        listEl.appendChild(li);
      });
    }
    const res = await send("mission:unified", { goal }).catch(() => null);
    if (!res || !res.ok) {
      if (statusEl) statusEl.textContent = "Failed";
      return res;
    }
    if (statusEl) statusEl.textContent = "5/5 Complete";
    if (listEl && Array.isArray(res.steps)) {
      listEl.textContent = "";
      res.steps.forEach((st) => {
        const li = document.createElement("li");
        li.className = "step";
        li.textContent = `${st.step}/5 ${st.ok ? "✓" : "•"} ${st.name}`;
        listEl.appendChild(li);
      });
    }
    if (res.receipt) updateReceiptTicket(res.receipt);
    showToast("Unified Mission complete · Receipt signed");
    return res;
  }
  window.__webxRunUnifiedMission = runUnifiedMissionUi;
  wireToolButton("sp-mission-btn", "Mission Mode", [
    { pct: 15, label: "Organizing tabs…" },
    { pct: 38, label: "Disarming traps…" },
    { pct: 60, label: "Analyzing tabs…" },
    { pct: 80, label: "Building mindmap…" },
    { pct: 92, label: "Writing Juno & Mira summary…" },
  ], async (ctx) => {
    const res = await runUnifiedMissionUi("Full Webx Mission");
    if (!res || res.ok === false) throw new Error((res && res.error) || "Unified Mission did not finish.");
    const steps = Array.isArray(res.steps) ? res.steps : [];
    ctx.renderResult(heroSuccessCard("Mission complete", "All five steps finished · receipt signed", [
      { label: "Steps passed", value: `${steps.filter((s) => s.ok).length}/${steps.length || 5}` },
      { label: "Receipt", value: res.receipt ? "Signed" : "Local only" },
    ]));
    const card = $("mission-stepper-card");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return res;
  });

  // --- Mega-Pack 3: WebMCP Dev Studio, Local SQLite Memory, Guardian Mode, Pocket WAV & Community Lists ---
  let lastWebMcpResult = null;
  async function refreshWebMcpBadge() {
    const badge = $("webmcp-badge");
    if (!badge) return;
    const res = await send("webmcp:inspect").catch(() => null);
    if (!res || !res.ok) {
      badge.textContent = "WebMCP: Standby";
      return;
    }
    lastWebMcpResult = res;
    badge.textContent = res.mode === "native" ? "WebMCP: Native" : `WebMCP: Polyfilled (${(res.tools || []).length} tools)`;
  }

  async function openDevStudioUi() {
    const card = $("dev-studio-card");
    const scoresEl = $("dev-studio-scores");
    const jsonEl = $("dev-studio-json");
    if (!card) return null;
    card.hidden = false;
    const res = await send("webmcp:inspect").catch(() => null);
    if (!res || !res.ok) {
      if (scoresEl) scoresEl.textContent = "Open an http(s) tab to inspect WebMCP & Site Readiness.";
      return null;
    }
    lastWebMcpResult = res;
    const r = res.readiness || {};
    if (scoresEl) {
      scoresEl.textContent = `Overall ${r.overall}/100 · Accessibility ${r.accessibility_score} · Hygiene ${r.dark_pattern_score} · Agent/WebMCP ${r.agent_readiness_score}`;
    }
    if (jsonEl) jsonEl.textContent = JSON.stringify(res.tools || [], null, 2);
    return res;
  }
  wireToolButton("sp-dev-studio-btn", "Dev Studio", [
    { pct: 25, label: "Inspecting WebMCP…" },
    { pct: 60, label: "Scoring site readiness…" },
    { pct: 86, label: "Preparing report…" },
  ], async (ctx) => {
    const res = await openDevStudioUi();
    if (!res) throw new Error("Open a normal webpage tab to inspect WebMCP & site readiness.");
    ctx.renderResult(heroDevStudioCard(res));
    const card = $("dev-studio-card");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    showToast("Dev Studio report ready");
    return res;
  });
  if ($("dev-studio-copy-btn")) {
    $("dev-studio-copy-btn").addEventListener("click", async () => {
      if (!lastWebMcpResult) await openDevStudioUi();
      const txt = JSON.stringify((lastWebMcpResult && lastWebMcpResult.tools) || [], null, 2);
      try { if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(txt); } catch (_e) { }
      showToast("Copied WebMCP JSON ✓");
    });
  }

  async function runMemorySearchUi(qOverride) {
    const q = String(qOverride !== undefined ? qOverride : (($("memory-query-input") && $("memory-query-input").value) || "")).trim();
    const box = $("memory-results");
    if (!box) return null;
    const res = await send("memory:search", { query: q }).catch(() => null);
    box.textContent = "";
    const items = (res && res.items) || [];
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "field-note";
      p.textContent = "No matching local memory entries.";
      box.appendChild(p);
      return res;
    }
    items.slice(0, 6).forEach((it) => {
      const row = document.createElement("div");
      row.style.cssText = "padding:6px 0;border-bottom:1px solid var(--line);font-size:12px;";
      const strong = document.createElement("strong");
      strong.textContent = `${it.title} (${it.domain || it.kind})`;
      const sub = document.createElement("div");
      sub.className = "field-note";
      sub.textContent = it.summary || (it.shared_fields || []).join(", ");
      row.appendChild(strong);
      row.appendChild(sub);
      box.appendChild(row);
    });
    return res;
  }
  if ($("memory-search-btn")) $("memory-search-btn").addEventListener("click", () => runMemorySearchUi());
  if ($("memory-query-input")) {
    $("memory-query-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runMemorySearchUi();
      }
    });
  }
  if ($("memory-clear-btn")) {
    $("memory-clear-btn").addEventListener("click", async () => {
      await send("memory:clear").catch(() => null);
      if ($("memory-results")) $("memory-results").textContent = "Local memory wiped.";
      showToast("Cleared local SQLite memory ✓");
    });
  }

  function renderPocketBundleInto(container, res) {
    if (!container || !res || !res.ok) return;
    container.hidden = false;
    container.textContent = "";
    const link = document.createElement("a");
    link.href = `data:audio/wav;base64,${res.wav_b64}`;
    link.download = res.filename || "webx_briefing.wav";
    link.className = "btn-secondary";
    link.textContent = `Download ${res.filename || "WAV"} (${Math.round((res.bytes || 0) / 1024)} KB)`;
    container.appendChild(link);
    if (Array.isArray(res.qr_matrix)) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const n = res.qr_matrix.length;
      svg.setAttribute("viewBox", `0 0 ${n} ${n}`);
      svg.setAttribute("width", "84");
      svg.setAttribute("height", "84");
      svg.style.display = "block";
      svg.style.marginTop = "6px";
      res.qr_matrix.forEach((row, r) => row.forEach((cell, c) => {
        if (!cell) return;
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", String(c));
        rect.setAttribute("y", String(r));
        rect.setAttribute("width", "1");
        rect.setAttribute("height", "1");
        rect.setAttribute("fill", "#0F172A");
        svg.appendChild(rect);
      }));
      container.appendChild(svg);
    }
  }
  if ($("briefing-pocket-btn")) {
    $("briefing-pocket-btn").addEventListener("click", async () => {
      const turns = briefingState && Array.isArray(briefingState.turns) ? briefingState.turns : [];
      const res = await send("pocket:bundle", { topic: "tab_briefing", turns }).catch(() => null);
      if (res && res.ok) renderPocketBundleInto($("briefing-pocket-mount"), res);
      else showToast((res && res.error) || "No synthesized WAV turns to export yet.", true);
    });
  }

  if ($("guardian-save-btn")) {
    $("guardian-save-btn").addEventListener("click", async () => {
      const enabled = Boolean($("guardian-enabled-toggle") && $("guardian-enabled-toggle").checked);
      const pin = ($("guardian-pin-set") && $("guardian-pin-set").value) || "";
      const r = await send("guardian:save", { enabled, pin }).catch(() => null);
      if (r && r.ok) showToast(`Guardian Mode ${r.enabled ? "enabled" : "saved"} ✓`);
      else showToast((r && r.error) || "Enter a 4-digit PIN.", true);
    });
  }
  if ($("guardian-enabled-toggle")) {
    $("guardian-enabled-toggle").addEventListener("change", async (e) => {
      await send("guardian:save", { enabled: Boolean(e.target.checked) }).catch(() => null);
    });
  }
  send("guardian:get").then((g) => {
    if ($("guardian-enabled-toggle") && g) $("guardian-enabled-toggle").checked = Boolean(g.enabled);
  }).catch(() => { });

  if ($("family-alert-test-btn")) {
    $("family-alert-test-btn").addEventListener("click", async () => {
      const enabled = Boolean($("family-alert-toggle") && $("family-alert-toggle").checked);
      const webhookUrl = ($("family-alert-webhook") && $("family-alert-webhook").value) || "";
      const statusEl = $("family-alert-status");
      const res = await send("scamshield:family_alert_test", {
        domain: "sbi-kyc-test.xyz",
        brand: "SBI",
        config: { enabled, webhook_url: webhookUrl },
      }).catch(() => null);
      if (statusEl) {
        statusEl.textContent = res && res.ok ? `Sent: ${res.message}` : (res && res.reason) || "Family alert is off or unconfigured.";
      }
    });
  }

  async function refreshCommunityCount() {
    const r = await send("community:list").catch(() => null);
    if ($("community-trap-count") && r && r.ok) {
      $("community-trap-count").textContent = `${(r.rules || []).length} active community rules (${(r.packs || []).length} packs)`;
    }
  }
  if ($("community-trap-file")) {
    $("community-trap-file").addEventListener("change", async (e) => {
      const f = e.target && e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const r = await send("community:import", { ruleset: parsed });
        if (r && r.ok) {
          await refreshCommunityCount();
          showToast(`Imported ${r.count} community trap rules ✓`);
        } else {
          showToast((r && r.error) || "Invalid community ruleset.", true);
        }
      } catch (_err) {
        showToast("Invalid JSON file.", true);
      }
    });
  }
  refreshCommunityCount();
  refreshWebMcpBadge();

  if ($("settings-tts-mode")) {
    chrome.storage.local.get(["webxTtsMode", "webxTtsLang"]).then((r) => {
      const mode = (r && r.webxTtsMode) || "auto";
      const lang = (r && r.webxTtsLang) || "en";
      $("settings-tts-mode").value = mode;
      if ($("settings-tts-lang")) $("settings-tts-lang").value = lang;
      if ($("engine-pill")) {
        $("engine-pill").textContent = mode === "local_only" ? "Local Only (Underdog Woof)" : "Hybrid (ElevenLabs + Local Fallback)";
      }
    }).catch(() => { });
    $("settings-tts-mode").addEventListener("change", async (e) => {
      const mode = String(e.target.value || "auto");
      await chrome.storage.local.set({ webxTtsMode: mode }).catch(() => { });
      if ($("engine-pill")) {
        $("engine-pill").textContent = mode === "local_only" ? "Local Only (Underdog Woof)" : "Hybrid (ElevenLabs + Local Fallback)";
      }
    });
  }
  if ($("settings-tts-lang")) {
    $("settings-tts-lang").addEventListener("change", async (e) => {
      await chrome.storage.local.set({ webxTtsLang: String(e.target.value || "en") }).catch(() => { });
    });
  }

  if ($("canvas-expand-btn")) {
    $("canvas-expand-btn").addEventListener("click", () => {
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: chrome.runtime.getURL("workspace.html"), active: true }).catch(() => { });
      }
    });
  }
  if ($("canvas-speak-btn")) {
    $("canvas-speak-btn").addEventListener("click", () => {
      if (!activeCanvasSpec) return;
      speak(`${activeCanvasSpec.title || "Webx Canvas"}. ${activeCanvasSpec.subtitle || ""}`, `canvas-${Date.now()}`);
    });
  }

  if ($("close-sidepanel-btn")) {
    $("close-sidepanel-btn").addEventListener("click", async () => {
      stopBriefingPlayback();
      if (activeExplainerController && typeof activeExplainerController.stop === "function") {
        activeExplainerController.stop();
      }
      try {
        await send("overlay:destroy");
      } catch (_e) { }
      try {
        if (chrome.sidePanel && typeof chrome.sidePanel.close === "function") {
          await chrome.sidePanel.close({});
        }
      } catch (_e) { }
      window.close();
    });
  }
  if ($("site-pause-toggle-btn")) {
    $("site-pause-toggle-btn").addEventListener("click", () => toggleCurrentSitePause());
  }

  let activeProactiveCtx = null;

  async function runProactiveWithProgress(labelText, taskFn) {
    const row = $("proactive-progress-row");
    const label = $("proactive-progress-label");
    const fill = $("proactive-progress-fill");
    const card = $("proactive-context-card");
    if (card) card.classList.add("is-scanning");
    if (row) row.hidden = false;
    if (label) label.textContent = labelText || "Working…";
    if (fill) fill.style.width = "24%";
    const t1 = setTimeout(() => { if (fill) fill.style.width = "68%"; }, 120);
    const t2 = setTimeout(() => { if (fill) fill.style.width = "90%"; }, 380);
    try {
      const res = await taskFn();
      if (fill) fill.style.width = "100%";
      return res;
    } finally {
      clearTimeout(t1);
      clearTimeout(t2);
      if (card) card.classList.remove("is-scanning");
      setTimeout(() => {
        if (row) row.hidden = true;
        if (fill) fill.style.width = "0%";
      }, 260);
    }
  }

  function renderProactiveContext(ctx) {
    if (!ctx || !ctx.ok) return;
    activeProactiveCtx = ctx;
    const card = $("proactive-context-card");
    const badge = $("proactive-badge");
    const sub = $("proactive-subtitle");
    const pri = $("proactive-primary-btn");
    const sec = $("proactive-secondary-btn");
    const tabsChip = $("proactive-tabs-chip");
    if (!card || !badge || !sub || !pri || !sec) return;

    const i18nP = window.__webxI18n;
    const t = i18nP ? i18nP.t : (k) => k;
    const normalizedKind = ctx.kind === "checkout_traps"
      ? "checkout_form"
      : (ctx.kind === "shopping_prices" ? "shopping" : (ctx.kind === "dense_article" ? "article" : (ctx.kind || "general")));
    card.dataset.contextKind = normalizedKind;
    if (tabsChip) {
      if (Number(ctx.open_tab_count || 0) >= 6) {
        tabsChip.hidden = false;
        tabsChip.textContent = i18nP ? t("tabs_organize", { n: ctx.open_tab_count }) : `${ctx.open_tab_count} tabs · Organize & Hibernate?`;
        tabsChip.style.cursor = "pointer";
        tabsChip.onclick = () => runProactiveWithProgress("Organizing tabs…", () => runTabOrganizerUi());
      } else {
        tabsChip.hidden = true;
      }
    }

    const trapCount = Number(ctx.trap_count || 0);
    if (ctx.kind === "checkout_form" || ctx.kind === "checkout_traps" || trapCount > 0) {
      badge.textContent = trapCount > 0
        ? `${trapCount} trap${trapCount === 1 ? "" : "s"} · Form ready`
        : `Form ready · ${ctx.form_field_count || 0} fields`;
      sub.textContent = trapCount > 0
        ? `Detected ${trapCount} pre-checked trap(s) on ${ctx.domain || "this page"}.`
        : `Form detected on ${ctx.domain || "this page"}. Ready to fill safely.`;
      pri.textContent = "Disarm & Fill Safely";
      sec.textContent = "Guide me";
      pri.onclick = () => runProactiveWithProgress("Disarming traps & filling form…", async () => {
        await handleBriefPillAction("disarm_traps");
        return handleBriefPillAction("autofill_form");
      });
      sec.onclick = () => runProactiveWithProgress("Starting Cursor Explain…", () => toggleExplainModeUi(true));
    } else if (ctx.kind === "video_lecture" || ctx.has_video) {
      badge.textContent = "Video detected";
      sub.textContent = `${ctx.title || "Video"} — jump to any moment, extract chapters, or mindmap.`;
      pri.textContent = "Jump & Explain";
      sec.textContent = "Chapters";
      pri.onclick = () => runProactiveWithProgress("Jumping & analyzing video…", () => {
        const q = ($("video-jump-input") && $("video-jump-input").value.trim()) || "key concept";
        return runVideoJumpUi(q);
      });
      sec.onclick = () => runProactiveWithProgress("Extracting chapters…", () => runVideoChaptersUi());
      // Also ensure video co-pilot card is visible
      const vc = $("video-copilot-card");
      if (vc) vc.hidden = false;
    } else if (ctx.kind === "shopping" || ctx.kind === "shopping_prices" || Number(ctx.price_count || 0) >= 2) {
      badge.textContent = i18nP ? t("prices_found", { n: ctx.price_count || 2 }) : `${ctx.price_count || 2} prices found`;
      sub.textContent = i18nP ? t("ask_voice_hint", { domain: ctx.domain || "this store" }) : `Compare true unit prices or search across open tabs on ${ctx.domain || "this store"}.`;
      pri.textContent = i18nP ? t("true_cost_xray") : "True-Cost X-Ray";
      sec.textContent = i18nP ? t("compare_tabs") : "Compare Tabs";
      pri.onclick = () => runProactiveWithProgress("Scanning unit prices…", async () => {
        const res = await send("sp:unitPriceScan");
        if (!res || res.ok === false) {
          showToast((res && res.error) || "Unit-Price X-Ray could not scan this page.", true);
          return res;
        }
        showHeroResult(heroUnitPriceCard(res));
        showToast(`Unit-Price X-Ray: ${res.count || 0} item(s) tagged`);
        return res;
      });
      sec.onclick = () => runProactiveWithProgress("Comparing across tabs…", () => handleBriefPillAction("compare_search"));
    } else if (ctx.kind === "article" || ctx.kind === "dense_article" || Number(ctx.word_count || 0) > 350) {
      const mins = Math.max(1, Math.round(Number(ctx.word_count || 400) / 220));
      badge.textContent = i18nP ? t("min_read", { n: mins }) : `~${mins} min read`;
      sub.textContent = `${ctx.title || "Article"} — ${i18nP ? t("explain_juno_mira") : "summarize with Juno & Mira"}`;
      pri.textContent = i18nP ? t("explain_juno_mira") : "Explain with Juno & Mira";
      sec.textContent = i18nP ? t("comfort_lens") : "Comfort Lens";
      pri.onclick = () => runProactiveWithProgress("Building Juno & Mira walkthrough…", () =>
        runVisualExplainerUi(ctx.title || "Article summary")
      );
      sec.onclick = () => runProactiveWithProgress("Toggling Comfort Lens…", async () => {
        const res = await send("sp:toggleComfort");
        if (!res || res.ok === false) {
          showToast((res && res.error) || "Comfort Lens could not toggle.", true);
          return res;
        }
        showHeroResult(heroComfortCard(res));
        showToast(res.open ? "Comfort Lens active" : "Comfort Lens off");
        return res;
      });
    } else {
      badge.textContent = ctx.webmcp_mode === "native" ? "WebMCP Native" : (i18nP ? t("page_ready") : "Page ready");
      sub.textContent = i18nP ? t("ask_voice_hint", { domain: ctx.domain || "this page" }) : `Ask by voice or run an instant action on ${ctx.domain || "this page"}.`;
      pri.textContent = i18nP ? t("explain_juno_mira") : "Explain with Juno & Mira";
      sec.textContent = i18nP ? t("comfort_lens") : "Comfort Lens";
      pri.onclick = () => runProactiveWithProgress("Building Juno & Mira walkthrough…", () =>
        runVisualExplainerUi(ctx.title || "Current page")
      );
      sec.onclick = () => runProactiveWithProgress("Toggling Comfort Lens…", async () => {
        const res = await send("sp:toggleComfort");
        if (!res || res.ok === false) {
          showToast((res && res.error) || "Comfort Lens could not toggle.", true);
          return res;
        }
        showHeroResult(heroComfortCard(res));
        showToast(res.open ? "Comfort Lens active" : "Comfort Lens off");
        return res;
      });
    }
  }

  async function refreshProactiveContext() {
    const ctx = await send("context:detect").catch(() => null);
    if (ctx && ctx.ok) renderProactiveContext(ctx);
    return ctx;
  }
  window.__webxRefreshProactiveContext = refreshProactiveContext;
  window.__webxRefreshPageBrief = refreshPageBrief;
  window.__webxRenderProactiveCtx = () => {
    if (activeProactiveCtx) renderProactiveContext(activeProactiveCtx);
  };

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.__webx && msg.type === "webx:tts_stop_all") {
        if (typeof window.__webxStopSidepanelAudio === "function") window.__webxStopSidepanelAudio();
        else if ("speechSynthesis" in window) try { window.speechSynthesis.cancel(); } catch (_e) { }
      } else if (msg && msg.__webx && msg.type === "context:updated" && msg.context) {
        renderProactiveContext(msg.context);
      }
    });
  }

  if ($("hero-retry-btn")) {
    $("hero-retry-btn").addEventListener("click", () => {
      if (typeof ui.heroRetry === "function") ui.heroRetry();
    });
  }
  if ($("hero-error-dismiss-btn")) {
    $("hero-error-dismiss-btn").addEventListener("click", () => hideHeroError());
  }
  if ($("explain-mode-toggle")) {
    $("explain-mode-toggle").addEventListener("click", () => toggleExplainModeUi());
  }
  if ($("compose-canvas-btn")) {
    $("compose-canvas-btn").addEventListener("click", () => runCanvasComposeUi(""));
  }
  if ($("brief-tabs-btn")) {
    $("brief-tabs-btn").addEventListener("click", () => runTwoVoiceBriefingUi());
  }
  if ($("organize-tabs-btn")) {
    $("organize-tabs-btn").addEventListener("click", () => runTabOrganizerUi());
  }
  document.querySelectorAll(".tools-quick-grid [data-action]").forEach((btn) => {
    const action = btn.dataset.action;
    if (action === "compare") {
      btn.addEventListener("click", () => {
        const card = $("search-compare-card");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if ($("compare-search-btn")) $("compare-search-btn").click();
      });
    } else if (action === "healA11y") {
      btn.addEventListener("click", () => handleBriefPillAction("heal_a11y"));
    }
  });
  if ($("refresh-brief-btn")) {
    $("refresh-brief-btn").addEventListener("click", () => {
      refreshPageBrief();
      refreshProactiveContext();
    });
  }
  if (chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(() => {
      refreshPageBrief();
      refreshProactiveContext();
    });
  }
  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      if (tab && tab.active && changeInfo && changeInfo.status === "complete") {
        refreshPageBrief();
        refreshProactiveContext();
      }
    });
  }

  chrome.storage.local.get(["webxProfileVault", "webxEncryptedVault", "webxFormHistory"]).then(async (stored) => {
    if (stored && stored.webxProfileVault) {
      writeProfileToInputs(stored.webxProfileVault);
    } else if (stored && stored.webxEncryptedVault) {
      vaultState.unlocked = false;
    }
    updateVaultLockUi();
    await refreshFormHistory();
  }).catch(() => { });

  chrome.storage.session.onChanged.addListener((changes, area) => {
    if (area !== "session" || !changes.webxState) return;
    renderState(changes.webxState.newValue || EMPTY_STATE());
  });

  chrome.storage.local.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.webxSettings) return;
    const settings = changes.webxSettings.newValue || {};
    ui.settings = { ...(ui.settings || {}), ...settings };
    updateEngineBadge();
    if (!$("settings-dialog").open) populateSettingsForm();
  });

  window.addEventListener("beforeunload", () => {
    stopMediaStream();
    if (ui.recognition) {
      try {
        ui.recognition.abort();
      } catch (_error) {
        // Already stopped.
      }
    }
    if (ui.audio) ui.audio.pause();
    if (ui.audioUrl) URL.revokeObjectURL(ui.audioUrl);
    clearInterval(ui.recordTimer);
    clearTimeout(ui.autoStopTimer);
    clearInterval(ui.liveTimer);
  });
  if ($("skills-explain-toggle")) {
    $("skills-explain-toggle").addEventListener("click", () => toggleExplainModeUi());
  }
  if ($("circle-search-btn")) {
    $("circle-search-btn").addEventListener("click", () => handleBriefPillAction("circle_search"));
  }

  refreshPageBrief();
  refreshProactiveContext();
  refreshSavedSkills();
}

async function init() {
  bindEvents();
  renderState(EMPTY_STATE());
  await loadSettings();
  await loadState();
  // --- UI Overhaul: 3-Tab Workspace Switcher, Sliding Thumb, Keyboard & Theme Toggle ---
  const TAB_ORDER = ["live", "vault", "skills"];
  function activateWorkspaceTab(tabName) {
    const name = TAB_ORDER.includes(tabName) ? tabName : "live";
    const idx = TAB_ORDER.indexOf(name);
    const thumb = $("seg-thumb");
    if (thumb) thumb.style.transform = `translateX(${idx * 100}%)`;
    for (const t of TAB_ORDER) {
      const btn = $(`tab-${t}`);
      const panel = $(`panel-${t}`);
      const active = t === name;
      if (btn) {
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
        btn.setAttribute("tabindex", active ? "0" : "-1");
      }
      if (panel) panel.hidden = !active;
    }
    const vs = window.__webxVaultState;
    if (name === "vault" && vs && !vs.data && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get("webxEncryptedVault").then((st) => {
        if (st && st.webxEncryptedVault && !vs.data) {
          vs.unlocked = false;
          if (typeof window.__webxUpdateVaultLockUi === "function") window.__webxUpdateVaultLockUi();
        }
      }).catch(() => { });
    }
    return name;
  }
  window.__webxSetTab = activateWorkspaceTab;

  for (const t of TAB_ORDER) {
    const btn = $(`tab-${t}`);
    if (btn) btn.addEventListener("click", () => activateWorkspaceTab(t));
  }

  if ($("workspace-tabs")) {
    $("workspace-tabs").addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const curIdx = TAB_ORDER.findIndex((t) => $(`tab-${t}`) === document.activeElement);
      if (curIdx < 0) return;
      e.preventDefault();
      const nextIdx = e.key === "ArrowRight" ? (curIdx + 1) % TAB_ORDER.length : (curIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      const nextTab = TAB_ORDER[nextIdx];
      activateWorkspaceTab(nextTab);
      if ($(`tab-${nextTab}`)) $(`tab-${nextTab}`).focus();
    });
  }

  document.addEventListener("keydown", (e) => {
    const isPgUp = e.key === "PageUp" || e.key === "Prior" || e.code === "PageUp";
    if (e.shiftKey && isPgUp && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      if ($("jarvis-orb-btn")) $("jarvis-orb-btn").click();
      else if ($("mic-button")) $("mic-button").click();
      return;
    }
    if (e.key === "Escape" && $("approval-sheet") && !$("approval-sheet").hidden) {
      e.preventDefault();
      if ($("approval-cancel")) $("approval-cancel").click();
    }
  }, true);

  function applySidepanelI18n() {
    const i18n = window.__webxI18n;
    if (!i18n) return;
    const t = i18n.t;
    if ($("tab-live")) $("tab-live").textContent = t("tab_live");
    if ($("tab-vault")) $("tab-vault").textContent = t("tab_vault");
    if ($("tab-skills")) $("tab-skills").textContent = t("tab_skills");
    if ($("voice-toggle-btn")) {
      const vOn = $("voice-toggle-btn").getAttribute("aria-pressed") !== "false";
      $("voice-toggle-btn").textContent = t(vOn ? "voice_on" : "voice_off");
    }
    if ($("site-pause-toggle-btn")) {
      const paused = $("site-pause-toggle-btn").getAttribute("aria-pressed") === "true";
      $("site-pause-toggle-btn").textContent = t(paused ? "paused_site" : "pause_site");
    }
    if ($("jarvis-title")) $("jarvis-title").textContent = t("talk_to_webx");
    const isJarvisIdle = !$("jarvis-orb-btn") || $("jarvis-orb-btn").getAttribute("aria-pressed") !== "true";
    if ($("jarvis-state-badge") && isJarvisIdle) $("jarvis-state-badge").textContent = t("idle");
    if ($("jarvis-live-caption") && isJarvisIdle) $("jarvis-live-caption").textContent = t("jarvis_subtitle");
    if ($("jarvis-autolisten-toggle") && $("jarvis-autolisten-toggle").parentElement) {
      const sp = $("jarvis-autolisten-toggle").parentElement.querySelector("span");
      if (sp) sp.textContent = t("auto_listen");
    }
    if ($("jarvis-stop-btn")) $("jarvis-stop-btn").textContent = t("stop_btn");
    const hints = document.querySelectorAll("#jarvis-hints .jarvis-hint-chip");
    const hintKeys = ["hint_yt", "hint_explain3", "hint_org"];
    hints.forEach((btn, idx) => {
      if (hintKeys[idx]) btn.textContent = t(hintKeys[idx]);
    });
    if ($("proactive-title")) $("proactive-title").textContent = t("webx_noticed");
    if ($("proactive-progress-label") && $("proactive-progress-row") && $("proactive-progress-row").hidden) {
      $("proactive-progress-label").textContent = t("working");
    }
    if (typeof window.__webxRenderProactiveCtx === "function") window.__webxRenderProactiveCtx();
    if ($("page-brief-title")) $("page-brief-title").textContent = t("page_brief");
    if ($("refresh-brief-btn")) $("refresh-brief-btn").textContent = t("refresh_brief");
    const moreToolsSpan = document.querySelector("#more-tools-dropdown summary span");
    if (moreToolsSpan) moreToolsSpan.textContent = t("more_tools");
    if ($("memory-title")) $("memory-title").textContent = t("local_web_memory");
    if ($("memory-clear-btn")) $("memory-clear-btn").textContent = t("clear_local_memory");
    if ($("memory-query-input")) $("memory-query-input").placeholder = t("memory_placeholder");
    if ($("memory-search-btn")) $("memory-search-btn").textContent = t("search_btn");
    if ($("dropzone-title")) $("dropzone-title").textContent = t("dropzone_title");
    const dzTag = document.querySelector("#dropzone-card .card-head .tag");
    if (dzTag) dzTag.textContent = t("local_zero_cloud");
    const dzHint = document.querySelector("#dropzone-area .field-note");
    if (dzHint) dzHint.textContent = t("dropzone_hint");
    if ($("dropzone-autofill-btn")) $("dropzone-autofill-btn").textContent = t("autofill_active_form");
    if ($("dropzone-mindmap-btn")) $("dropzone-mindmap-btn").textContent = t("turn_into_mindmap");
    if ($("dropzone-explain-btn")) $("dropzone-explain-btn").textContent = t("explain_juno_mira");
    const allToolsSpan = document.querySelector("#all-tools-dropdown summary span");
    if (allToolsSpan) allToolsSpan.textContent = t("all_tools");
    if ($("state-label") && $("state-pill") && $("state-pill").dataset.state === "idle") {
      $("state-label").textContent = t("status_ready");
    }
    if ($("command-input")) $("command-input").placeholder = t("cmd_placeholder");
    if ($("plan-btn")) $("plan-btn").textContent = t("plan_btn");
    if ($("fill-form-autopilot-btn")) $("fill-form-autopilot-btn").textContent = t("vault_fill");
    if ($("skill-record-btn")) $("skill-record-btn").textContent = t("skill_record");
    if ($("skill-stop-save-btn")) $("skill-stop-save-btn").textContent = t("skill_stop_save");
  }

  if ($("lang-toggle-btn")) {
    const langBtn = $("lang-toggle-btn");
    const i18n = window.__webxI18n;
    const langList = (i18n && Array.isArray(i18n.LANGUAGES)) ? i18n.LANGUAGES : [{ code: "en", name: "English", badge: "EN" }];
    const wrap = document.createElement("div");
    wrap.style.position = "relative";
    wrap.style.display = "inline-flex";
    if (langBtn.parentNode) {
      langBtn.parentNode.insertBefore(wrap, langBtn);
      wrap.appendChild(langBtn);
    }
    const menu = document.createElement("div");
    menu.hidden = true;
    menu.setAttribute("role", "listbox");
    Object.assign(menu.style, {
      position: "absolute",
      top: "calc(100% + 6px)",
      right: "0",
      minWidth: "145px",
      background: "rgba(15, 23, 42, 0.96)",
      border: "1px solid rgba(148, 163, 184, 0.28)",
      borderRadius: "10px",
      padding: "4px",
      display: "none",
      flexDirection: "column",
      gap: "2px",
      zIndex: "999",
      boxShadow: "0 12px 28px rgba(2, 6, 23, 0.45)",
    });
    wrap.appendChild(menu);

    const setMenuOpen = (open) => {
      menu.hidden = !open;
      menu.style.display = open ? "flex" : "none";
      langBtn.setAttribute("aria-expanded", String(open));
    };

    let syncingLang = false;
    const syncLangBtn = (l, shouldRefreshBrief = false) => {
      if (syncingLang) return;
      syncingLang = true;
      try {
        const code = i18n ? i18n.normalizeLang(l) : "en";
        if (i18n && i18n.getLang() !== code && typeof i18n.setLang === "function") {
          i18n.setLang(code);
        }
        const meta = langList.find((x) => x.code === code) || langList[0];
        langBtn.textContent = `${meta.badge} ▾`;
        langBtn.title = `Language: ${meta.name}`;
        if (ui.settings) ui.settings.webx_lang = code;
        applySidepanelI18n();
        if (shouldRefreshBrief && typeof window.__webxRefreshPageBrief === "function") {
          window.__webxRefreshPageBrief().catch(() => { });
        }
      } finally {
        syncingLang = false;
      }
    };

    for (const item of langList) {
      const opt = document.createElement("button");
      opt.type = "button";
      opt.setAttribute("role", "option");
      opt.textContent = item.name;
      Object.assign(opt.style, {
        textAlign: "left",
        background: "transparent",
        color: "#F8FAFC",
        border: "none",
        borderRadius: "7px",
        padding: "7px 10px",
        fontSize: "12px",
        fontWeight: "600",
        cursor: "pointer",
      });
      opt.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setMenuOpen(false);
        if (typeof window.__webxStopSidepanelAudio === "function") window.__webxStopSidepanelAudio();
        send("voice:stopAll").catch(() => { });
        if (i18n && typeof i18n.setLang === "function") i18n.setLang(item.code);
        else if (chrome.storage && chrome.storage.local) chrome.storage.local.set({ webx_lang: item.code }).catch(() => { });
        syncLangBtn(item.code, true);
      });
      menu.appendChild(opt);
    }

    langBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMenuOpen(menu.hidden);
    });
    document.addEventListener("click", () => {
      if (!menu.hidden) setMenuOpen(false);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !menu.hidden) setMenuOpen(false);
    });

    if (i18n && typeof i18n.onChange === "function") {
      i18n.onChange((nextCode) => syncLangBtn(nextCode, true));
    }
    if (chrome.storage && chrome.storage.local) {
      chrome.storage.local.get("webx_lang", (st) => {
        const code = (st && st.webx_lang) || "en";
        syncLangBtn(code, code !== "en");
      });
    }
  }

  if ($("theme-toggle-btn")) {
    $("theme-toggle-btn").addEventListener("click", () => {
      const isDark = document.documentElement.classList.contains("theme-dark") || document.documentElement.dataset.theme === "dark";
      const next = isDark ? "light" : "dark";
      document.documentElement.className = `theme-${next}`;
      document.documentElement.dataset.theme = next;
      const btn = $("theme-toggle-btn");
      btn.setAttribute("aria-pressed", String(next === "dark"));
      btn.textContent = next === "dark" ? "Light" : "Dark";
    });
  }

  // ── Webx Live Voice Co-Pilot (Hard Interrupt + 6-Turn Memory) ────────────────
  const jarvis = {
    active: false,
    state: "idle",
    autoListen: false,
    turnSeq: 0,
    currentAudio: null,
    currentTurnAbortController: null,
    history: [],
    blob: ($("jarvis-orb-canvas") && typeof window.WebxVoiceBlob === "function")
      ? new window.WebxVoiceBlob($("jarvis-orb-canvas"), { size: 76, mode: "idle" })
      : null,
    dockBlob: ($("dock-voice-blob-canvas") && typeof window.WebxVoiceBlob === "function")
      ? new window.WebxVoiceBlob($("dock-voice-blob-canvas"), { size: 54, mode: "idle" })
      : null,
    recognition: null,
    mediaRecorder: null,
    stream: null,
    vadRaf: null,
    abortSpeak: null,
  };

  function setJarvisState(state, caption) {
    jarvis.state = state;
    const stage = $("jarvis-stage-card");
    const orb = $("jarvis-orb-btn");
    const badge = $("jarvis-state-badge");
    const cap = $("jarvis-live-caption");
    const stopBtn = $("jarvis-stop-btn");
    const labels = { idle: "Idle", listening: "Listening", thinking: "Processing", speaking: "Speaking" };
    if (stage) stage.dataset.state = state;
    if (orb) {
      orb.dataset.state = state;
      orb.setAttribute("aria-pressed", String(jarvis.active));
    }
    if (badge) {
      badge.dataset.state = state;
      badge.textContent = labels[state] || "Idle";
    }
    if (cap && caption !== undefined) cap.textContent = caption;
    if (stopBtn) stopBtn.hidden = !jarvis.active;
    if (jarvis.blob) jarvis.blob.setState(state);
    if (jarvis.dockBlob) jarvis.dockBlob.setState(state);
    send("voice:hud_state", { state, transcript: caption || "" }).catch(() => { });
  }
  window.__webxSetTalkState = setJarvisState;

  function stopJarvisAudio() {
    if (jarvis.currentTurnAbortController) {
      try { jarvis.currentTurnAbortController.abort(); } catch (_e) { }
      jarvis.currentTurnAbortController = null;
    }
    if (jarvis.abortSpeak) {
      const fn = jarvis.abortSpeak;
      jarvis.abortSpeak = null;
      fn();
    }
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch (_e) { }
    if (jarvis.currentAudio) {
      try {
        jarvis.currentAudio.pause();
        jarvis.currentAudio.removeAttribute("src");
        jarvis.currentAudio.load();
      } catch (_e) { }
      jarvis.currentAudio = null;
    }
    if (ui.audio) {
      try {
        ui.audio.pause();
        ui.audio.removeAttribute("src");
        ui.audio.load();
      } catch (_e) { }
      ui.audio = null;
    }
    if (ui.audioUrl) {
      try { URL.revokeObjectURL(ui.audioUrl); } catch (_e) { }
      ui.audioUrl = "";
    }
  }
  window.__webxStopSidepanelAudio = () => {
    jarvis.turnSeq += 1;
    stopJarvisAudio();
  };

  function interruptAndListen() {
    jarvis.turnSeq += 1;
    stopJarvisAudio();
    stopJarvisListening();
    jarvis.active = true;
    if (jarvis.blob) jarvis.blob.triggerInterrupt();
    if (jarvis.dockBlob) jarvis.dockBlob.triggerInterrupt();
    startJarvisListening();
  }

  function stopJarvisListening() {
    if (jarvis.vadRaf) {
      cancelAnimationFrame(jarvis.vadRaf);
      jarvis.vadRaf = null;
    }
    if (jarvis.recognition) {
      try { jarvis.recognition.onend = null; jarvis.recognition.stop(); } catch (_e) { }
      jarvis.recognition = null;
    }
    if (jarvis.mediaRecorder && jarvis.mediaRecorder.state !== "inactive") {
      try { jarvis.mediaRecorder.stop(); } catch (_e) { }
    }
    jarvis.mediaRecorder = null;
    if (jarvis.stream) {
      try { jarvis.stream.getTracks().forEach((t) => t.stop()); } catch (_e) { }
      jarvis.stream = null;
    }
  }

  function stopJarvisLoop() {
    jarvis.active = false;
    stopJarvisListening();
    stopJarvisAudio();
    setJarvisState("idle", "Tap to speak");
  }

  function appendJarvisTurn(utterance, actionPill, reply) {
    const feed = $("jarvis-feed");
    if (!feed) return;
    feed.hidden = false;

    const turn = document.createElement("div");
    turn.className = "jarvis-turn";

    const uLine = document.createElement("p");
    uLine.className = "jarvis-user-line";
    uLine.textContent = `You: “${utterance}”`;

    const pill = document.createElement("span");
    pill.className = "jarvis-action-pill";
    pill.textContent = actionPill || "✓ Done";

    const rLine = document.createElement("p");
    rLine.className = "jarvis-reply-line";
    rLine.textContent = reply || "";

    turn.appendChild(uLine);
    turn.appendChild(pill);
    turn.appendChild(rLine);
    feed.appendChild(turn);
    feed.scrollTop = feed.scrollHeight;
  }

  async function speakAndWait(text, mySeq, sentences = null) {
    if (!text) return;
    if (ui.settings && ui.settings.speak === false) return;
    stopJarvisAudio();
    const ctrl = new AbortController();
    jarvis.currentTurnAbortController = ctrl;
    const settings = ui.settings || {};
    const i18nSpeak = window.__webxI18n;
    const rawLang = String(settings.webx_lang || (i18nSpeak ? i18nSpeak.getLang() : "en")).trim().toLowerCase().split("-", 1)[0];
    const effLang = i18nSpeak ? i18nSpeak.normalizeLang(rawLang) : (rawLang || "en");
    const speed = Math.max(0.7, Math.min(1.2, Number(settings.ttsSpeed || 1.15)));
    const ttsMode = String(settings.ttsMode || "auto");
    const hasPII = containsSensitivePII(text);

    // Direct streaming Audio playback via /tts/stream (Sentence-1 pipelining)
    const queue = Array.isArray(sentences) && sentences.length > 0
      ? sentences
      : text.split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean);
    if (!hasPII && queue.length > 0) {
      try {
        const makeStreamUrl = (s) =>
          `http://127.0.0.1:8766/tts/stream?text=${encodeURIComponent(s)}&voice=Juno&speed=${speed}&tts_mode=${encodeURIComponent(ttsMode)}&lang=${encodeURIComponent(effLang)}`;

        let prefetchedUrl = null;
        for (let idx = 0; idx < queue.length; idx += 1) {
          if (mySeq !== jarvis.turnSeq || ctrl.signal.aborted) return;
          const curText = queue[idx];
          const nextText = queue[idx + 1];

          // Pre-fetch Sentence 2 in parallel while Sentence 1 streams
          let nextPromise = null;
          if (nextText) {
            nextPromise = fetch(makeStreamUrl(nextText), { signal: ctrl.signal })
              .then((r) => (r.ok ? r.blob() : null))
              .then((b) => (b && b.size > 0 ? URL.createObjectURL(b) : null))
              .catch(() => null);
          }

          const audioSrc = prefetchedUrl || makeStreamUrl(curText);
          prefetchedUrl = null;

          const played = await new Promise((resolve) => {
            let settled = false;
            const done = (ok) => {
              if (settled) return;
              settled = true;
              jarvis.abortSpeak = null;
              if (audioSrc.startsWith("blob:")) URL.revokeObjectURL(audioSrc);
              resolve(ok);
            };
            jarvis.abortSpeak = () => done(false);
            const audio = new Audio(audioSrc);
            audio.playbackRate = speed >= 1.0 ? 1.12 : 1.0;
            jarvis.currentAudio = audio;
            ui.audio = audio;
            audio.addEventListener("ended", () => {
              if (jarvis.currentAudio === audio) jarvis.currentAudio = null;
              ui.audio = null;
              done(true);
            }, { once: true });
            audio.addEventListener("error", () => done(false), { once: true });
            audio.play().catch(() => done(false));
          });

          if (!played) break;
          if (nextPromise) prefetchedUrl = await nextPromise;
          if (idx === queue.length - 1) {
            if (jarvis.currentTurnAbortController === ctrl) jarvis.currentTurnAbortController = null;
            return;
          }
        }
      } catch (_e) { }
    }

    // Fallback: existing /tts POST or browser speechSynthesis
    let audioBlob = null;
    const key = String(settings.elevenLabsApiKey || "").trim();
    let cloudFailed = false;
    if (key && !hasPII) {
      try {
        const voiceId = encodeURIComponent(settings.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM");
        const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
          method: "POST",
          headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
          body: JSON.stringify({
            text,
            model_id: settings.elevenLabsModel || "eleven_flash_v2_5",
            voice_settings: { stability: 0.48, similarity_boost: 0.78, style: 0.15, use_speaker_boost: true },
          }),
          signal: ctrl.signal,
        });
        if (!resp.ok) throw new Error(`ElevenLabs TTS returned ${resp.status}`);
        audioBlob = await resp.blob();
        if (audioBlob.size > 0) ui.voiceFailoverNotified = false;
      } catch (_e) {
        cloudFailed = true;
      }
    } else if (key && hasPII) {
      log("warn", "Skipping cloud TTS for Jarvis reply containing PII; using local voice");
    }
    if (mySeq !== jarvis.turnSeq || ctrl.signal.aborted) return;
    if (!audioBlob) {
      try {
        const resp = await fetch("http://127.0.0.1:8766/tts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, voice: "Juno" }),
          signal: ctrl.signal,
        });
        if (resp.ok) audioBlob = await resp.blob();
      } catch (_e) { }
    }
    if (mySeq !== jarvis.turnSeq || ctrl.signal.aborted) return;
    if (jarvis.currentTurnAbortController === ctrl) jarvis.currentTurnAbortController = null;

    if (audioBlob && audioBlob.size > 0) {
      if (cloudFailed) notifyVoiceFailover("ElevenLabs unavailable — switched to local Woof voice.");
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          jarvis.abortSpeak = null;
          resolve();
        };
        jarvis.abortSpeak = done;
        ui.audioUrl = URL.createObjectURL(audioBlob);
        const audio = new Audio(ui.audioUrl);
        jarvis.currentAudio = audio;
        ui.audio = audio;
        audio.addEventListener("ended", () => {
          if (ui.audioUrl) URL.revokeObjectURL(ui.audioUrl);
          ui.audioUrl = "";
          if (jarvis.currentAudio === audio) jarvis.currentAudio = null;
          ui.audio = null;
          done();
        }, { once: true });
        audio.addEventListener("error", () => done(), { once: true });
        audio.play().catch(() => done());
      });
      return;
    }

    if (cloudFailed) notifyVoiceFailover("Voice services offline — using browser voice.");
    // Fallback to browser speechSynthesis
    if ("speechSynthesis" in window) {
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          jarvis.abortSpeak = null;
          resolve();
        };
        jarvis.abortSpeak = done;
        try {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(text);
          u.lang = (window.__webxI18n && typeof window.__webxI18n.bcp47For === "function")
            ? window.__webxI18n.bcp47For(effLang)
            : (effLang === "kn" ? "kn-IN" : "en-US");
          u.rate = 1.18;
          u.onend = done;
          u.onerror = done;
          window.speechSynthesis.speak(u);
          setTimeout(done, Math.min(18000, Math.max(3000, text.length * 80)));
        } catch (_e) {
          done();
        }
      });
    }
  }

  async function handleJarvisUtterance(rawText) {
    const text = String(rawText || "").trim();
    if (!text) {
      if (jarvis.active && jarvis.autoListen) startJarvisListening();
      else setJarvisState("idle", "Tap Speak to reply or interrupt");
      return;
    }
    const mySeq = ++jarvis.turnSeq;
    if (/^(?:stop\s+listening|stop\s+jarvis|goodbye|bye\s+webx)$/i.test(text)) {
      appendJarvisTurn(text, "✓ Stopped", "Standing by.");
      jarvis.active = false;
      setJarvisState("speaking", "Standing by.");
      await speakAndWait("Standing by.", mySeq);
      stopJarvisLoop();
      return;
    }

    setJarvisState("thinking", `“${text}”`);
    const res = await send("voice:execute", {
      utterance: text,
      history: jarvis.history.slice(-6),
    }).catch((err) => ({
      ok: false,
      action_pill: "! Error",
      spoken_reply: String((err && err.message) || "Could not run command."),
    }));

    // Discard stale response if user interrupted during fetch
    if (mySeq !== jarvis.turnSeq) return;

    if (res && res.receipt && typeof window.__webxUpdateReceiptTicket === "function") {
      window.__webxUpdateReceiptTicket(res.receipt);
    }
    if (res && Array.isArray(res.chapters) && res.chapters.length) {
      const vc = $("video-copilot-card");
      if (vc) vc.hidden = false;
      renderVideoChapterPills(res.chapters);
    }

    const turnsText = (res && Array.isArray(res.turns) && res.turns.length)
      ? res.turns.map((t) => `${t.speaker || "Juno"}: ${t.line || ""}`).join(" ")
      : "";
    const reply = turnsText || (res && res.spoken_reply) || "Done.";
    const pill = (res && res.action_pill) || "✓ Done";
    appendJarvisTurn(text, pill, reply);

    jarvis.history = [
      ...jarvis.history,
      { role: "user", text },
      {
        role: "assistant",
        text: reply,
        action: res && res.action ? res.action : undefined,
        suggested_action: res && res.suggested_action ? res.suggested_action : undefined,
      },
    ].slice(-6);

    const sentences = (res && Array.isArray(res.spoken_sentences) && res.spoken_sentences.length)
      ? res.spoken_sentences
      : null;
    setJarvisState("speaking", reply);
    await speakAndWait(reply, mySeq, sentences);

    if (mySeq !== jarvis.turnSeq) return;

    if (jarvis.active && jarvis.autoListen) {
      startJarvisListening();
    } else {
      jarvis.active = false;
      setJarvisState("idle", "Tap to speak");
    }
  }

  async function startOfflineVadRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      jarvis.stream = stream;
      const chunks = [];
      const rec = new MediaRecorder(stream);
      jarvis.mediaRecorder = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      let heardSpeech = false;
      rec.onstop = async () => {
        stopJarvisListening();
        if (!jarvis.active || !chunks.length || !heardSpeech) {
          if (jarvis.active) startJarvisListening();
          return;
        }
        setJarvisState("thinking", "Transcribing locally…");
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
          let text = "";
          try {
            const resp = await fetch("http://127.0.0.1:8766/stt", { method: "POST", body: blob });
            const data = await resp.json().catch(() => null);
            text = (data && data.ok && data.text) ? String(data.text).trim() : "";
          } catch (_e) { }
          const settings = ui.settings || {};
          const key = String(settings.elevenLabsApiKey || "").trim();
          if (!text && key) {
            const ext = blob.type.includes("mp4") ? "mp4" : "webm";
            const form = new FormData();
            form.append("file", blob, `webx-command.${ext}`);
            form.append("model_id", settings.elevenLabsSttModel || "scribe_v1");
            const elResp = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
              method: "POST",
              headers: { "xi-api-key": key },
              body: form,
            });
            if (elResp.ok) {
              const elData = await elResp.json().catch(() => null);
              text = String((elData && elData.text) || "").trim();
            }
          }
          await handleJarvisUtterance(text);
        } catch (_e) {
          if (jarvis.active) startJarvisListening();
        }
      };

      rec.start(250);
      setJarvisState("listening", "Listening (local Whisper)…");

      // Simple RMS silence-detection VAD
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      let silenceStart = 0;
      let lastHudPush = 0;
      const startedAt = Date.now();

      const tick = () => {
        if (!jarvis.active || !jarvis.mediaRecorder || jarvis.mediaRecorder.state !== "recording") {
          ctx.close().catch(() => { });
          return;
        }
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const level = Math.min(1, rms * 4.5);
        if (jarvis.blob) jarvis.blob.setLevel(level);
        if (jarvis.dockBlob) jarvis.dockBlob.setLevel(level);
        const now = Date.now();
        if (now - lastHudPush >= 50) {
          lastHudPush = now;
          send("voice:hud_state", { state: "listening", level, transcript: "Listening…" }).catch(() => { });
        }
        if (rms > 0.03) {
          heardSpeech = true;
          silenceStart = 0;
        } else if (heardSpeech) {
          if (!silenceStart) silenceStart = now;
          if (now - silenceStart > 650) {
            ctx.close().catch(() => { });
            if (jarvis.mediaRecorder && jarvis.mediaRecorder.state === "recording") {
              jarvis.mediaRecorder.stop();
            }
            return;
          }
        } else if (now - startedAt > 9000) {
          ctx.close().catch(() => { });
          if (jarvis.mediaRecorder && jarvis.mediaRecorder.state === "recording") {
            jarvis.mediaRecorder.stop();
          }
          return;
        }
        jarvis.vadRaf = requestAnimationFrame(tick);
      };
      jarvis.vadRaf = requestAnimationFrame(tick);
    } catch (err) {
      jarvis.active = false;
      const errName = String((err && err.name) || "");
      if (/NotAllowedError|PermissionDeniedError/i.test(errName) && chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: chrome.runtime.getURL("mic_permission.html"), active: true }).catch(() => { });
        setJarvisState("idle", "Approve microphone access, then tap to speak.");
        showToast("Approve microphone access in the opened tab, then tap the mic again.", true);
      } else {
        setJarvisState("idle", "Microphone unavailable — tap a suggestion or type below.");
        showToast("Microphone access denied or unavailable.", true);
      }
    }
  }

  function startJarvisListening() {
    if (!jarvis.active) return;
    stopJarvisListening();
    // Use MediaRecorder + Local Whisper / Scribe v3 directly (works reliably in Brave without Google STT)
    startOfflineVadRecording();
  }

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.__webx && msg.type === "sidepanel:startVoice" && $("jarvis-orb-btn")) {
        if (!jarvis.active) $("jarvis-orb-btn").click();
      }
    });
  }

  if ($("jarvis-autolisten-toggle")) {
    $("jarvis-autolisten-toggle").addEventListener("change", (e) => {
      jarvis.autoListen = Boolean(e.target && e.target.checked);
    });
  }
  if ($("jarvis-orb-btn")) {
    $("jarvis-orb-btn").addEventListener("click", () => {
      if (jarvis.state === "speaking" || jarvis.state === "thinking") {
        // Hard interrupt: stop audio + abort in-flight fetch + increment turnSeq + listen
        interruptAndListen();
        return;
      }
      if (jarvis.active) {
        stopJarvisLoop();
      } else {
        jarvis.active = true;
        startJarvisListening();
      }
    });
  }
  if ($("jarvis-stop-btn")) {
    $("jarvis-stop-btn").addEventListener("click", () => stopJarvisLoop());
  }
  document.querySelectorAll("[data-voice-hint]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const hint = btn.getAttribute("data-voice-hint") || "";
      if (hint) handleJarvisUtterance(hint);
    });
  });

  send("bridge:health").then((h) => {
    const attrEl = $("woof-attribution");
    if (attrEl && h && h.bridgeOffline) {
      attrEl.textContent = "Voice by Underdog Woof · Local bridge offline";
    }
  }).catch(() => { });
  // --- PolySkill Unified Panel ---
  const POLYSKILL_CATALOG = {
    "shopping-cheapest-under": {
      label: "🛒 Cheapest Under Budget",
      demoUrl: "https://www.amazon.in",
      capStrip: "Domains: * | Actions: search, sort, open_result | PII: None | Ed25519 + PolicyGate",
      fields: [
        { key: "item", id: "polyskill-item-input", type: "text", default: "headphones", placeholder: "Item (e.g. headphones)" },
        { key: "budget", id: "polyskill-budget-input", type: "number", default: 10000, placeholder: "Budget" },
      ],
    },
    "video-search-play": {
      label: "▶ Video Search & Play",
      demoUrl: "https://www.youtube.com",
      capStrip: "Domains: youtube.com | Actions: search, open_video | PII: None | Ed25519 + PolicyGate",
      fields: [
        { key: "query", id: "polyskill-query-input", type: "text", default: "neural networks explained", placeholder: "Video search query" },
      ],
    },
    "docs-research-brief": {
      label: "📚 Docs & Wiki Deep-Dive",
      demoUrl: "https://en.wikipedia.org",
      capStrip: "Domains: wikipedia.org, developer.mozilla.org, docs.python.org | Actions: search, open_article | PII: None | Ed25519 + PolicyGate",
      fields: [
        { key: "topic", id: "polyskill-topic-input", type: "text", default: "Transformer architecture", placeholder: "Topic to research" },
      ],
    },
    "github-top-repo": {
      label: "🐙 GitHub Top Repo",
      demoUrl: "https://github.com/search",
      capStrip: "Domains: github.com | Actions: search, sort, open_repo | PII: None | Ed25519 + PolicyGate",
      fields: [
        { key: "query", id: "polyskill-gh-query-input", type: "text", default: "local llm browser agent", placeholder: "GitHub search query" },
      ],
    },
    "safe-form-guard": {
      label: "🛡 Safe Form Guard (PolicyGate)",
      demoUrl: "https://httpbin.org/forms/post",
      capStrip: "Domains: * | Actions: fill_safe_fields, guard_submit | PII: Blocked | Ed25519 + PolicyGate",
      fields: [
        { key: "name", id: "polyskill-name-input", type: "text", default: "Abhishek", placeholder: "Name" },
        { key: "note", id: "polyskill-note-input", type: "text", default: "Webx Dry-Run Check", placeholder: "Note" },
      ],
    },
  };

  const psState = {
    totalRuns: 0,
    warmRuns: 0,
    lastCompiled: null,
    selectedSkill: "shopping-cheapest-under",
  };

  const customSkillsMap = {};

  async function refreshCustomSkillsInDropdown() {
    const sel = $("polyskill-skill-select");
    if (!sel) return;
    const res = await chrome.runtime.sendMessage({ __webx: true, type: "polyskill:skillsList", payload: {} }).catch(() => null);
    const list = Array.isArray(res && res.skills) ? res.skills : [];
    sel.querySelectorAll("option[data-custom='1']").forEach((o) => o.remove());
    for (const sk of list) {
      if (!sk || !sk.id) continue;
      customSkillsMap[sk.id] = sk;
      const opt = document.createElement("option");
      opt.value = sk.id;
      opt.setAttribute("data-custom", "1");
      opt.textContent = `⭐ ${sk.name || sk.id}`;
      sel.appendChild(opt);
    }
  }

  function renderSelectedSkillInputs() {
    const sel = $("polyskill-skill-select");
    const skillId = (sel && sel.value) || psState.selectedSkill || "shopping-cheapest-under";
    psState.selectedSkill = skillId;
    const customSk = customSkillsMap[skillId];
    const meta = customSk
      ? {
        label: customSk.name || skillId,
        demoUrl: customSk.startUrl || "",
        capStrip: `Domains: ${customSk.site || "*"} | Actions: ${(customSk.manifest && customSk.manifest.allowedActions ? customSk.manifest.allowedActions.join(", ") : "type, click")} | PII: None | Ed25519 + PolicyGate`,
        fields: Object.entries(customSk.params || {}).map(([k, v]) => ({
          key: k,
          id: `polyskill-custom-${k}`,
          type: typeof v === "number" ? "number" : "text",
          default: v,
          placeholder: k,
        })),
      }
      : (POLYSKILL_CATALOG[skillId] || POLYSKILL_CATALOG["shopping-cheapest-under"]);
    if ($("polyskill-cap-strip")) $("polyskill-cap-strip").textContent = meta.capStrip;
    const box = $("polyskill-dynamic-inputs");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    for (const f of meta.fields) {
      const inp = document.createElement("input");
      inp.id = f.id;
      inp.type = f.type || "text";
      inp.value = String(f.default);
      inp.placeholder = f.placeholder || f.key;
      inp.setAttribute("data-ps-param", f.key);
      inp.style.flex = f.type === "number" ? "1" : "2";
      if (f.type === "number") inp.style.maxWidth = "110px";
      box.appendChild(inp);
    }
  }

  function collectSelectedSkillParams() {
    const box = $("polyskill-dynamic-inputs");
    const params = {};
    if (!box) return { item: "headphones", budget: 10000 };
    box.querySelectorAll("input[data-ps-param]").forEach((inp) => {
      const k = inp.getAttribute("data-ps-param");
      if (!k) return;
      params[k] = inp.type === "number" ? Number(inp.value || 0) : String(inp.value || "").trim();
    });
    return params;
  }

  if ($("polyskill-skill-select")) {
    $("polyskill-skill-select").addEventListener("change", renderSelectedSkillInputs);
  }
  if ($("polyskill-open-demo-btn")) {
    $("polyskill-open-demo-btn").addEventListener("click", () => {
      const meta = POLYSKILL_CATALOG[psState.selectedSkill] || POLYSKILL_CATALOG["shopping-cheapest-under"];
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: meta.demoUrl, active: true }).catch(() => { });
      }
    });
  }

  async function getActiveHttpTabId() {
    if (!chrome.tabs || !chrome.tabs.query) return null;
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
    const activeHttp = (activeTabs || []).find((t) => /^https?:/i.test(String(t.url || "")));
    if (activeHttp) return activeHttp.id;
    const allTabs = await chrome.tabs.query({ lastFocusedWindow: true }).catch(() => []);
    const httpTab = (allTabs || []).find((t) => /^https?:/i.test(String(t.url || "")));
    if (httpTab) return httpTab.id;
    return activeTabs && activeTabs[0] ? activeTabs[0].id : null;
  }

  function renderPolySkillLog(logs = []) {
    const list = $("polyskill-step-log");
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    for (const entry of logs) {
      const li = document.createElement("li");
      li.style.fontSize = "12px";
      li.style.marginBottom = "4px";
      const stepName = entry.id || entry.step || entry.phase || "step";
      const outcome = entry.haltedByPolicy ? "halted" : (entry.ok === false ? "failed" : "ok");
      const resTag = entry.haltedByPolicy ? "" : (entry.resolver ? ` (${entry.resolver}, L${entry.level ?? 0})` : "");
      const detail = entry.detail || (entry.price != null ? `₹${entry.price} — ${entry.control || ""}` : "") || entry.reason || entry.control || entry.selector || "";
      li.textContent = entry.haltedByPolicy
        ? `[${stepName}] ${detail}`
        : `[${stepName}] ${outcome}${resTag}${detail ? ` — ${detail}` : ""}`;
      list.appendChild(li);
    }
  }

  async function refreshPolySkillAdapters() {
    const container = $("polyskill-adapters-list");
    if (!container) return;
    while (container.firstChild) container.removeChild(container.firstChild);
    const res = await send("polyskill:adaptersGet", {}).catch(() => null);
    const adapters = (res && res.adapters) || {};
    const hosts = Object.keys(adapters).sort();
    if (!hosts.length) {
      const empty = document.createElement("p");
      empty.className = "field-note";
      empty.style.margin = "0";
      empty.textContent = "No saved site adapters yet (cold run will learn automatically).";
      container.appendChild(empty);
      return;
    }
    for (const host of hosts) {
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.justifyContent = "space-between";
      row.style.gap = "8px";
      row.style.fontSize = "12px";

      const label = document.createElement("span");
      const ops = Object.keys((adapters[host] && adapters[host].ops) || adapters[host] || {}).join(", ");
      label.textContent = ops ? `${host} (${ops})` : host;

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn-secondary";
      clearBtn.style.padding = "2px 8px";
      clearBtn.style.fontSize = "11px";
      clearBtn.textContent = "Clear Adapter";
      clearBtn.addEventListener("click", async () => {
        await send("polyskill:adaptersClear", { host }).catch(() => { });
        if ($("polyskill-run-status")) $("polyskill-run-status").textContent = `Cleared adapter for ${host}`;
        await refreshPolySkillAdapters();
      });

      row.appendChild(label);
      row.appendChild(clearBtn);
      container.appendChild(row);
    }
  }

  if ($("quick-skills-btn")) {
    $("quick-skills-btn").addEventListener("click", () => {
      if (typeof window.__webxSetTab === "function") window.__webxSetTab("skills");
      refreshPolySkillAdapters().catch(() => { });
    });
  }

  if ($("open-observability-btn")) {
    $("open-observability-btn").addEventListener("click", () => {
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: "http://127.0.0.1:8766/observability", active: true }).catch(() => { });
      }
    });
  }

  if ($("tab-skills")) {
    $("tab-skills").addEventListener("click", () => {
      refreshPolySkillAdapters().catch(() => { });
    });
  }

  if ($("polyskill-refresh-adapters-btn")) {
    $("polyskill-refresh-adapters-btn").addEventListener("click", () => {
      refreshPolySkillAdapters().catch(() => { });
    });
  }

  if ($("polyskill-run-btn")) {
    $("polyskill-run-btn").addEventListener("click", async () => {
      const tabId = await getActiveHttpTabId();
      if (!tabId) {
        if ($("polyskill-run-status")) $("polyskill-run-status").textContent = "Open an http/https tab first.";
        return;
      }
      const skillId = ($("polyskill-skill-select") && $("polyskill-skill-select").value) || psState.selectedSkill || "shopping-cheapest-under";
      const customSk = customSkillsMap[skillId];
      const params = collectSelectedSkillParams();
      if ($("polyskill-run-status")) $("polyskill-run-status").textContent = `Running ${customSk ? customSk.name : skillId}…`;
      const res = await chrome.runtime.sendMessage({
        __webx: true,
        type: "polyskill:run",
        payload: customSk
          ? { tabId, skill: customSk.blueprint === "custom_workflow" ? "custom_workflow" : (customSk.skillKey || "cheapest_under"), customSteps: customSk.customSteps || null, manifest: customSk.manifest || null, params }
          : { tabId, skill: skillId, params },
      }).catch((e) => ({ ok: false, error: `${(e && e.name) || "Error"}: ${(e && e.message) || e}` }));

      psState.totalRuns += 1;
      if (res && res.cacheHit) psState.warmRuns += 1;
      if ($("polyskill-model-calls")) $("polyskill-model-calls").textContent = String((res && res.modelCalls) || 0);
      if ($("polyskill-reuse-rate")) {
        const pct = psState.totalRuns ? Math.round((psState.warmRuns / psState.totalRuns) * 100) : 0;
        $("polyskill-reuse-rate").textContent = `${pct}%`;
      }
      if ($("polyskill-trust-badge")) {
        $("polyskill-trust-badge").textContent = res && res.trustVerified === false
          ? "Trust check failed"
          : "PolicyGate + Ed25519 Verified";
      }
      if ($("polyskill-run-status")) {
        if (res && res.haltedByPolicy) {
          $("polyskill-run-status").textContent = "Protected: PolicyGate hard-stop verified";
          $("polyskill-run-status").style.color = "#16a34a";
        } else {
          $("polyskill-run-status").style.color = "";
          $("polyskill-run-status").textContent = res && res.ok
            ? (res.cacheHit ? "Warm run passed (0 model calls)" : "Cold run learned & verified")
            : `Stopped: ${(res && (res.error || res.status)) || "unknown"}`;
        }
      }
      renderPolySkillLog((res && res.logs) || []);
      await refreshPolySkillAdapters();
    });
  }

  function formatRecordSummary(ev) {
    if (!ev) return "";
    const tName = (ev.target && (ev.target.name || ev.target.role)) || "element";
    if (ev.kind === "input") return `type "${String(ev.value || "").slice(0, 24)}" into ${tName}`;
    if (ev.kind === "click") return `click "${tName}"`;
    if (ev.kind === "navigate") return `navigate`;
    return ev.kind || "";
  }

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !psState.recordingTabId) return;
      const recKey = `polyskill_recording_${psState.recordingTabId}`;
      if (!changes[recKey] || !changes[recKey].newValue) return;
      const rec = changes[recKey].newValue;
      if (!rec.active) return;
      const evs = Array.isArray(rec.events) ? rec.events : [];
      const last = evs[evs.length - 1];
      const host = psState.recordingHost || "page";
      const sum = formatRecordSummary(last);
      if ($("polyskill-run-status")) {
        $("polyskill-run-status").textContent = `🔴 Recording on ${host}... (${evs.length} ${evs.length === 1 ? "action" : "actions"} captured)${sum ? ` — ${sum}` : ""}`;
      }
    });
  }

  if ($("polyskill-record-btn")) {
    $("polyskill-record-btn").addEventListener("click", async () => {
      const tabId = await getActiveHttpTabId();
      if (!tabId) return;
      const activeTab = await chrome.tabs.get(tabId).catch(() => null);
      let host = "page";
      try { host = new URL((activeTab && activeTab.url) || "").host || "page"; } catch (_e) { }
      psState.recordingTabId = tabId;
      psState.recordingHost = host;
      const started = await chrome.runtime.sendMessage({
        __webx: true,
        type: "polyskill:startRecord",
        payload: { tabId },
      }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      if ($("polyskill-compile-btn")) $("polyskill-compile-btn").disabled = false;
      if ($("polyskill-run-status")) {
        $("polyskill-run-status").textContent = started && started.ok === false
          ? `Record failed: ${started.error || "content script unavailable"}`
          : `🔴 Recording on ${host}... (0 actions captured)`;
      }
    });
  }

  if ($("polyskill-compile-btn")) {
    $("polyskill-compile-btn").addEventListener("click", async () => {
      const tabId = psState.recordingTabId || (await getActiveHttpTabId());
      psState.recordingTabId = null;
      if (!tabId) return;
      const compiled = await chrome.runtime.sendMessage({
        __webx: true,
        type: "polyskill:stopAndCompile",
        payload: { tabId, name: "custom_demo" },
      }).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
      const ok = Boolean(compiled && compiled.ok && compiled.skill);
      psState.lastCompiled = ok ? compiled : null;
      if ($("polyskill-selftest-btn")) $("polyskill-selftest-btn").disabled = !ok;
      if ($("polyskill-export-btn")) $("polyskill-export-btn").disabled = false;
      if ($("polyskill-run-status")) {
        if (ok) {
          const sk = compiled.skill;
          const cnt = Number(compiled.eventsCount || 0);
          $("polyskill-run-status").textContent = `Compiled: ${sk.blueprint} (${cnt} steps) — "${sk.teachBack || ""}"`;
        } else {
          $("polyskill-run-status").textContent = `Compile failed: ${(compiled && compiled.error) || "0 actions recorded on this tab"}`;
        }
      }
    });
  }

  if ($("polyskill-selftest-btn")) {
    $("polyskill-selftest-btn").addEventListener("click", async () => {
      const tabId = await getActiveHttpTabId();
      if (!tabId || !psState.lastCompiled) return;
      if ($("polyskill-run-status")) $("polyskill-run-status").textContent = "Running multi-page self-test…";
      const itemVal = ($("polyskill-item") && $("polyskill-item").value.trim()) || "";
      const budgetVal = Number(($("polyskill-budget") && $("polyskill-budget").value) || 0) || undefined;
      const res = await chrome.runtime.sendMessage({
        __webx: true,
        type: "polyskill:selfTest",
        payload: {
          tabId,
          skill: psState.lastCompiled.skill,
          params: {
            ...(psState.lastCompiled.skill && psState.lastCompiled.skill.params ? psState.lastCompiled.skill.params : {}),
            ...(itemVal ? { item: itemVal } : {}),
            ...(budgetVal ? { budget: budgetVal } : {}),
          },
        },
      }).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
      const logs = (res && (res.logs || (res.runResult && res.runResult.steps))) || [];
      renderPolySkillLog(logs);
      if (res && res.ok) {
        if ($("polyskill-trust-badge") && res.signedBundle) {
          $("polyskill-trust-badge").textContent = "PolicyGate + Ed25519 Verified";
        }
        await refreshCustomSkillsInDropdown();
        if (psState.lastCompiled.skill && psState.lastCompiled.skill.id && $("polyskill-skill-select")) {
          $("polyskill-skill-select").value = psState.lastCompiled.skill.id;
          renderSelectedSkillInputs();
        }
        if ($("polyskill-run-status")) $("polyskill-run-status").textContent = "Self-test passed & saved!";
      } else if ($("polyskill-run-status")) {
        const failedStep = logs.find((s) => s && s.ok === false);
        const detail = failedStep
          ? `Self-test failed at [${failedStep.id}]: ${failedStep.reason || (res && res.error) || "failed"}`
          : `Self-test failed: ${(res && res.error) || "unknown"}`;
        $("polyskill-run-status").textContent = detail;
      }
    });
  }

  if ($("polyskill-export-btn")) {
    $("polyskill-export-btn").addEventListener("click", () => {
      let md = psState.lastCompiled && psState.lastCompiled.skillMd;
      if (!md) {
        const skillId = ($("polyskill-skill-select") && $("polyskill-skill-select").value) || psState.selectedSkill || "shopping-cheapest-under";
        const meta = POLYSKILL_CATALOG[skillId] || POLYSKILL_CATALOG["shopping-cheapest-under"];
        md = `---\nname: ${skillId}\ndescription: ${meta.capStrip}\n---\n\n# ${meta.label}\n\n- Demo site: ${meta.demoUrl}\n- Capability: ${meta.capStrip}\n`;
      }
      const blob = new Blob([md], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "SKILL.md";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    });
  }

  refreshCustomSkillsInDropdown().then(renderSelectedSkillInputs).catch(renderSelectedSkillInputs);

  refreshPolySkillAdapters().catch(() => { });

  // --- Deep Research & Auto AI Comment Review ---
  let lastResearchMd = "";

  function appendCitedText(parent, text, srcMap) {
    const str = String(text || "");
    const parts = str.split(/(\[\d+\])/g);
    for (const part of parts) {
      const m = part.match(/^\[(\d+)\]$/);
      if (m) {
        const cid = Number(m[1]);
        const src = srcMap.get(cid);
        const a = document.createElement("a");
        a.className = "wx-citation-pill";
        a.textContent = `[${cid}]`;
        if (src && src.url) {
          a.href = src.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        } else {
          a.href = "#";
        }
        parent.appendChild(a);
      } else if (part) {
        parent.appendChild(document.createTextNode(part));
      }
    }
  }

  function renderDeepResearchResult(res) {
    const out = $("deep-research-output");
    const stageEl = $("deep-research-stage");
    const copyBtn = $("deep-research-copy-btn");
    if (!out) return;
    while (out.firstChild) out.removeChild(out.firstChild);
    if (!res || !res.ok) {
      if (stageEl) stageEl.textContent = (res && res.error) || "Research failed";
      if (copyBtn) copyBtn.disabled = true;
      return;
    }
    const sources = Array.isArray(res.sources) ? res.sources : [];
    const srcMap = new Map(sources.map((s) => [s.id, s]));
    if (stageEl) stageEl.textContent = `Done · ${sources.length} sources (${res.generatedBy || "local"})`;

    const execHdr = document.createElement("strong");
    execHdr.style.fontSize = "12px";
    execHdr.textContent = "Executive Summary";
    out.appendChild(execHdr);

    const sumP = document.createElement("p");
    sumP.style.fontSize = "12.5px";
    sumP.style.lineHeight = "1.5";
    sumP.style.margin = "4px 0 8px";
    appendCitedText(sumP, res.executiveSummary || "", srcMap);
    out.appendChild(sumP);

    if (Array.isArray(res.sections) && res.sections.length) {
      for (const sec of res.sections) {
        const secWrap = document.createElement("div");
        secWrap.style.marginBottom = "8px";
        const h = document.createElement("strong");
        h.style.fontSize = "12px";
        h.textContent = String(sec.heading || "Section");
        secWrap.appendChild(h);
        const bodyP = document.createElement("p");
        bodyP.style.fontSize = "12px";
        bodyP.style.lineHeight = "1.45";
        bodyP.style.margin = "3px 0";
        appendCitedText(bodyP, sec.body || "", srcMap);
        secWrap.appendChild(bodyP);
        out.appendChild(secWrap);
      }
    }

    if (Array.isArray(res.keyFindings) && res.keyFindings.length) {
      const fHdr = document.createElement("strong");
      fHdr.style.fontSize = "12px";
      fHdr.textContent = "Key Findings";
      out.appendChild(fHdr);
      const ul = document.createElement("ul");
      ul.style.paddingLeft = "16px";
      ul.style.margin = "4px 0 8px";
      for (const f of res.keyFindings) {
        const li = document.createElement("li");
        li.style.fontSize = "12px";
        li.style.marginBottom = "4px";
        appendCitedText(li, f.point || "", srcMap);
        for (const cid of (f.citations || [])) {
          if (String(f.point || "").includes(`[${cid}]`)) continue;
          const src = srcMap.get(cid);
          const a = document.createElement("a");
          a.className = "wx-citation-pill";
          a.textContent = `[${cid}]`;
          if (src && src.url) {
            a.href = src.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
          } else {
            a.href = "#";
          }
          li.appendChild(a);
        }
        ul.appendChild(li);
      }
      out.appendChild(ul);
    }

    if (Array.isArray(res.contradictionsOrGaps) && res.contradictionsOrGaps.length) {
      const gapP = document.createElement("p");
      gapP.className = "field-note";
      gapP.textContent = `Open Questions / Gaps: ${res.contradictionsOrGaps.join(" · ")}`;
      out.appendChild(gapP);
    }

    if (sources.length) {
      const srcHdr = document.createElement("strong");
      srcHdr.style.fontSize = "11.5px";
      srcHdr.textContent = `Sources (${sources.length})`;
      out.appendChild(srcHdr);
      const ol = document.createElement("ol");
      ol.style.paddingLeft = "16px";
      ol.style.margin = "4px 0";
      for (const s of sources) {
        const li = document.createElement("li");
        li.style.fontSize = "11.5px";
        li.style.marginBottom = "3px";
        const badge = document.createElement("span");
        badge.className = "tag";
        badge.style.fontSize = "10px";
        badge.style.marginRight = "4px";
        badge.textContent = String(s.sourceType || "web").toUpperCase();
        li.appendChild(badge);
        if (s.url) {
          const a = document.createElement("a");
          a.href = s.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = s.title || s.url;
          li.appendChild(a);
        } else {
          li.appendChild(document.createTextNode(s.title || "Source"));
        }
        ol.appendChild(li);
      }
      out.appendChild(ol);
    }

    lastResearchMd = [
      `# Deep Research: ${res.query}`,
      "",
      "## Executive Summary",
      res.executiveSummary || "",
      "",
      ...(res.sections || []).flatMap((sec) => [`## ${sec.heading}`, sec.body, ""]),
      "## Key Findings",
      ...(res.keyFindings || []).map((f) => `- ${f.point} ${(f.citations || []).map((c) => `[${c}]`).join("")}`),
      "",
      ...(res.contradictionsOrGaps && res.contradictionsOrGaps.length
        ? ["## Open Questions & Gaps", ...res.contradictionsOrGaps.map((g) => `- ${g}`), ""]
        : []),
      "## Sources",
      ...sources.map((s) => `${s.id}. [${(s.sourceType || "web").toUpperCase()}] [${s.title}](${s.url || "#"})`),
    ].join("\n");
    if (copyBtn) copyBtn.disabled = false;
  }

  function renderResearchTrace(trace = [], pct = 0, elapsed = 0, stageMsg = "") {
    const wrap = $("deep-research-progress-wrap");
    const fill = $("deep-research-progress-fill");
    const ul = $("deep-research-trace");
    const stageEl = $("deep-research-stage");
    if (wrap) wrap.hidden = false;
    if (fill) fill.style.width = `${Math.min(100, Math.max(5, Number(pct || 0)))}%`;
    if (stageEl) stageEl.textContent = `${stageMsg || "Researching…"} (${Math.round(Number(elapsed || 0))}s)`;
    if (ul) {
      while (ul.firstChild) ul.removeChild(ul.firstChild);
      trace.forEach((step, idx) => {
        const li = document.createElement("li");
        li.textContent = `${idx + 1}. ${step}`;
        ul.appendChild(li);
      });
    }
  }

  async function triggerDeepResearch(overrideQuery = "") {
    const qInput = $("deep-research-query");
    const modeSel = $("deep-research-mode");
    const stageEl = $("deep-research-stage");
    if (overrideQuery && qInput) qInput.value = overrideQuery;
    const query = (qInput && qInput.value.trim()) || "";
    const mode = (modeSel && modeSel.value) || "hybrid";
    renderResearchTrace(["Starting deep research job..."], 5, 0, "Planning");
    const startRes = await send("webx:deepResearchStart", { query, mode }).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
    if (!startRes || !startRes.ok || !startRes.jobId) {
      renderDeepResearchResult(startRes);
      return;
    }
    const jobId = startRes.jobId;
    for (let tick = 0; tick < 150; tick += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await send("webx:deepResearchStatus", { jobId }).catch(() => null);
      if (!st || !st.ok) {
        if (stageEl) stageEl.textContent = (st && st.error) || "Polling error";
        return;
      }
      renderResearchTrace(st.trace || [], st.progressPct || 10, st.elapsedSec || tick, st.currentStage || "Researching...");
      if (st.status === "done" && st.result) {
        renderDeepResearchResult(st.result);
        return;
      }
      if (st.status === "error") {
        renderDeepResearchResult({ ok: false, error: st.error || "Research failed" });
        return;
      }
    }
    if (stageEl) stageEl.textContent = "Deep research timed out";
  }

  function renderCommentReviewResult(res) {
    const out = $("comment-review-output");
    const stEl = $("comment-review-status");
    if (!out) return;
    while (out.firstChild) out.removeChild(out.firstChild);
    if (!res || !res.ok) {
      if (stEl) stEl.textContent = (res && res.error) || "Comment review failed";
      return;
    }
    const sent = res.sentiment || {};
    if (stEl) stEl.textContent = `${res.commentCount || 0} comments · ${sent.label || "Mixed"} (${res.generatedBy || "local"})`;

    const bar = document.createElement("div");
    bar.className = "wx-sentiment-bar";
    const segPos = document.createElement("div");
    segPos.className = "wx-sentiment-pos";
    segPos.style.width = `${Number(sent.positivePct || 0)}%`;
    const segNeu = document.createElement("div");
    segNeu.className = "wx-sentiment-neu";
    segNeu.style.width = `${Number(sent.neutralPct || 0)}%`;
    const segNeg = document.createElement("div");
    segNeg.className = "wx-sentiment-neg";
    segNeg.style.width = `${Number(sent.negativePct || 0)}%`;
    bar.appendChild(segPos);
    bar.appendChild(segNeu);
    bar.appendChild(segNeg);
    out.appendChild(bar);

    const verdictP = document.createElement("p");
    verdictP.style.fontSize = "12.5px";
    verdictP.style.fontWeight = "600";
    verdictP.textContent = String(res.verdict || "");
    out.appendChild(verdictP);

    const appendSection = (title, items) => {
      if (!Array.isArray(items) || !items.length) return;
      const h = document.createElement("strong");
      h.style.fontSize = "11.5px";
      h.textContent = title;
      out.appendChild(h);
      const ul = document.createElement("ul");
      ul.style.paddingLeft = "16px";
      ul.style.margin = "4px 0 6px";
      for (const it of items) {
        const li = document.createElement("li");
        li.style.fontSize = "12px";
        li.textContent = String(it);
        ul.appendChild(li);
      }
      out.appendChild(ul);
    };
    appendSection("Consensus", res.consensus);
    appendSection("Complaints & Red Flags", res.complaintsAndRedFlags);

    const guard = document.createElement("span");
    guard.className = "wx-guard-badge";
    const flagged = Number(res.spamOrInjectionCount || 0);
    guard.textContent = `${flagged} spam / prompt injection${flagged === 1 ? "" : "s"} flagged`;
    out.appendChild(guard);

    if (res.highlightQuote) {
      const qEl = document.createElement("blockquote");
      qEl.style.margin = "8px 0 0";
      qEl.style.paddingLeft = "8px";
      qEl.style.borderLeft = "2px solid rgba(16, 185, 129, 0.5)";
      qEl.style.fontSize = "11.5px";
      qEl.textContent = `"${res.highlightQuote}"`;
      out.appendChild(qEl);
    }
  }

  async function triggerCommentReview() {
    const stEl = $("comment-review-status");
    if (stEl) stEl.textContent = "Scanning & reviewing comments…";
    const res = await send("webx:reviewComments", {}).catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
    renderCommentReviewResult(res);
  }

  if ($("deep-research-run-btn")) {
    $("deep-research-run-btn").addEventListener("click", () => { triggerDeepResearch(); });
  }
  if ($("deep-research-copy-btn")) {
    $("deep-research-copy-btn").addEventListener("click", () => {
      if (lastResearchMd && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(lastResearchMd).catch(() => { });
        if ($("deep-research-stage")) $("deep-research-stage").textContent = "Copied Markdown!";
      }
    });
  }
  if ($("comment-review-run-btn")) {
    $("comment-review-run-btn").addEventListener("click", () => { triggerCommentReview(); });
  }
  if ($("comment-review-auto-toggle") && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get("webx_auto_review_comments", (d) => {
      $("comment-review-auto-toggle").checked = Boolean(d && d.webx_auto_review_comments);
    });
    $("comment-review-auto-toggle").addEventListener("change", () => {
      chrome.storage.local.set({ webx_auto_review_comments: Boolean($("comment-review-auto-toggle").checked) }).catch(() => { });
    });
  }

  function handlePendingSidepanelAction(act) {
    if (!act || !act.action) return;
    if (typeof window.__webxSetTab === "function") window.__webxSetTab("live");
    if (act.action === "deep_research") {
      triggerDeepResearch(act.query || "");
    } else if (act.action === "comment_review") {
      triggerCommentReview();
    }
  }

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.get("webx_pending_sidepanel_action", (d) => {
      const act = d && d.webx_pending_sidepanel_action;
      if (act && (Date.now() - Number(act.ts || 0)) < 15000) {
        chrome.storage.local.remove("webx_pending_sidepanel_action").catch(() => { });
        handlePendingSidepanelAction(act);
      }
    });
  }
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.__webx && msg.type === "webx:sidepanelAction") {
        handlePendingSidepanelAction(msg.payload || {});
      }
    });
  }

  ui.initialized = true;
  log("info", "Side panel ready");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

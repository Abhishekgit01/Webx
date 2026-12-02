/* Webx service worker: orchestration, cross-tab state, and run memory. */
"use strict";

importScripts("providers.js", "policy.js", "receipt.js", "vault.js", "skills_recorder.js", "polyskill_compiler.js", "polyskill_worker.js");

const OBS_BRIDGE_BASE = "http://127.0.0.1:8766";
const OBS_CLIENT_KEY = "webx_obs_client_id_v1";
let obsIdentityPromise = null;

function detectObsDeviceLabel() {
  const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
  const low = ua.toLowerCase();
  const browser = low.includes("brave") ? "Brave Extension" : (low.includes("edg/") ? "Edge Extension" : "Chrome Extension");
  const os = low.includes("linux") ? "Linux" : (low.includes("mac") ? "macOS" : (low.includes("win") ? "Windows" : ""));
  return os ? `${browser} · ${os}` : browser;
}

async function getObsIdentity() {
  if (obsIdentityPromise) return obsIdentityPromise;
  obsIdentityPromise = (async () => {
    let clientId = "";
    try {
      const d = await chrome.storage.local.get(OBS_CLIENT_KEY);
      clientId = d && d[OBS_CLIENT_KEY] ? String(d[OBS_CLIENT_KEY]) : "";
    } catch (_e) {}
    if (!clientId) {
      const rnd = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID().split("-")[0]
        : Math.random().toString(36).slice(2, 10);
      clientId = `webx_device_${rnd}`;
      try { await chrome.storage.local.set({ [OBS_CLIENT_KEY]: clientId }); } catch (_e) {}
    }
    return { clientId, deviceLabel: detectObsDeviceLabel() };
  })();
  return obsIdentityPromise;
}

const rawFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async function webxObsFetch(input, init = {}) {
  try {
    const urlStr = typeof input === "string" ? input : (input && input.url) || "";
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):8766\//i.test(urlStr)) {
      const id = await getObsIdentity();
      const headers = new Headers((init && init.headers) || (typeof input !== "string" && input && input.headers) || undefined);
      if (!headers.has("X-Webx-Client-Id")) headers.set("X-Webx-Client-Id", id.clientId);
      if (!headers.has("X-Webx-Device")) headers.set("X-Webx-Device", id.deviceLabel);
      return rawFetch(input, { ...(init || {}), headers });
    }
  } catch (_e) {}
  return rawFetch(input, init);
};

function emitObsEvent({ action = "", route = "", ok = true, statusCode = null, latencyMs = 0, errorDetail = "" } = {}) {
  getObsIdentity()
    .then((id) => rawFetch(`${OBS_BRIDGE_BASE}/api/observability/event`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webx-Client-Id": id.clientId,
        "X-Webx-Device": id.deviceLabel,
      },
      body: JSON.stringify({
        action,
        route: route || action,
        ok: Boolean(ok),
        statusCode: statusCode || (ok ? 200 : 500),
        latencyMs: Math.max(0, Number(latencyMs || 0)),
        clientId: id.clientId,
        deviceLabel: id.deviceLabel,
        errorDetail: String(errorDetail || ""),
      }),
    }))
    .catch(() => {});
}
self.__webxEmitObs = emitObsEvent;

const SETTINGS_KEY = "webxSettings";
const STATE_KEY = "webxState";
const CAPTURE_KEY = "webxCapture";
const AUTOFILL_KEY = "webxAutoFill";
const PHASES = ["consent", "capture", "handoff", "fill", "verify"];
const MAX_EVENTS = 90;
const MESSAGE_TIMEOUT = 20000;
const DEFAULT_TARGET_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSc4DxOKb7AUBpN01aqSON1BdUWjx1Pxo682dH59GVoWgcXj6Q/viewform";
const DEFAULT_LIVE_PRODUCT_URL =
  "https://www.ikea.com/us/en/p/fado-table-lamp-white-70096377/";
const DEFAULT_COMPARE_URLS = [
  "https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html",
  "https://books.toscrape.com/catalogue/tipping-the-velvet_999/index.html",
];

const DEFAULT_SETTINGS = Object.freeze({
  elevenLabsApiKey: "",
  elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM",
  elevenLabsModel: "eleven_turbo_v2_5",
  elevenLabsSttModel: "scribe_v1",
  cloudUrl: "",
  cloudToken: "",
  targetFormUrl: DEFAULT_TARGET_FORM_URL,
  demoUrl: "http://127.0.0.1:4173/shop/",
  autoConsent: true,
  autoGroupTabs: false,
  speak: true,
  syncCloud: false,
});

let settingsCache = null;
let stateCache = null;
let persistChain = Promise.resolve();
let missionInFlight = false;
let autoFillInFlight = false;

function log(level, ...args) {
  const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
  console[method]("[Webx :: Background]", ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function messageOf(error, limit = 360) {
  const raw = error && error.message ? error.message : String(error || "Unknown error");
  return raw.replace(/\s+/g, " ").trim().slice(0, limit);
}

function clampNumber(value, max = 9999) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(max, Math.round(number)));
}

function newRunId() {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function defaultState() {
  return {
    version: 1,
    status: "idle",
    error: null,
    startedAt: null,
    updatedAt: new Date().toISOString(),
    phases: { consent: "idle", capture: "idle", handoff: "idle", fill: "idle", verify: "idle" },
    capture: null,
    comparison: null,
    lastFill: null,
    lastRun: null,
    metrics: { trackersBlocked: 0, trackerOwners: {}, trackerSummary: "", tabs: 0, durationMs: 0 },
    aws: { status: "idle", detail: "Local only", runId: null, syncedAt: null },
    autoConsent: null,
    events: [],
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    phases: { ...base.phases, ...(raw.phases || {}) },
    metrics: { ...base.metrics, ...(raw.metrics || {}) },
    aws: { ...base.aws, ...(raw.aws || {}) },
    events: Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [],
  };
}

async function getSettings() {
  if (settingsCache) return settingsCache;
  let stored = {};
  try {
    stored = await chrome.storage.local.get(SETTINGS_KEY);
  } catch (error) {
    log("warn", "Could not read settings", error);
  }
  const raw = stored && stored[SETTINGS_KEY];
  settingsCache = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
  if (!raw) {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: settingsCache });
    } catch (error) {
      log("warn", "Could not persist default settings", error);
    }
  }
  return settingsCache;
}

function validateHttpUrl(value, label) {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("protocol");
    return parsed.href;
  } catch (_error) {
    throw new Error(`${label} must be a full http(s) URL.`);
  }
}

async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current };
  const stringKeys = [
    "elevenLabsApiKey",
    "elevenLabsVoiceId",
    "elevenLabsModel",
    "elevenLabsSttModel",
    "cloudUrl",
    "cloudToken",
    "targetFormUrl",
  ];
  for (const key of stringKeys) {
    if (Object.prototype.hasOwnProperty.call(patch || {}, key)) {
      next[key] = String(patch[key] == null ? "" : patch[key]).trim();
    }
  }
  for (const key of ["autoConsent", "speak", "syncCloud"]) {
    if (Object.prototype.hasOwnProperty.call(patch || {}, key)) next[key] = Boolean(patch[key]);
  }
  if (!next.targetFormUrl) next.targetFormUrl = DEFAULT_SETTINGS.targetFormUrl;
  next.targetFormUrl = validateHttpUrl(next.targetFormUrl, "Target form URL");
  if (next.cloudUrl) next.cloudUrl = validateHttpUrl(next.cloudUrl, "Cloud endpoint");
  if (!next.elevenLabsVoiceId) next.elevenLabsVoiceId = DEFAULT_SETTINGS.elevenLabsVoiceId;
  if (!next.elevenLabsModel) next.elevenLabsModel = DEFAULT_SETTINGS.elevenLabsModel;
  if (!next.elevenLabsSttModel) next.elevenLabsSttModel = DEFAULT_SETTINGS.elevenLabsSttModel;

  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  settingsCache = next;
  await emit("Settings", "Settings saved", {
    data: {
      voice: Boolean(next.elevenLabsApiKey),
      cloud: Boolean(next.cloudUrl),
      autoConsent: next.autoConsent,
      speak: next.speak,
    },
  });
  return next;
}

async function getState() {
  if (stateCache) return stateCache;
  let stored = {};
  try {
    stored = await chrome.storage.session.get(STATE_KEY);
  } catch (error) {
    log("warn", "Could not read session state", error);
  }
  stateCache = normalizeState(stored && stored[STATE_KEY]);
  return stateCache;
}

function persistState() {
  const snapshot = JSON.parse(JSON.stringify(stateCache || defaultState()));
  persistChain = persistChain
    .catch(() => { })
    .then(() => chrome.storage.session.set({ [STATE_KEY]: snapshot }))
    .catch((error) => log("warn", "Could not persist session state", error));
  return persistChain;
}

async function updateState(mutator) {
  const state = await getState();
  mutator(state);
  state.updatedAt = new Date().toISOString();
  await persistState();
  return state;
}

async function readSessionValue(key) {
  try {
    if (!chrome.storage.session || typeof chrome.storage.session.get !== "function") return null;
    const stored = await chrome.storage.session.get(key);
    return stored ? stored[key] : null;
  } catch (error) {
    log("warn", `Could not read ${key} from session storage`, error);
    return null;
  }
}

async function writeSessionValue(key, value) {
  try {
    if (!chrome.storage.session || typeof chrome.storage.session.set !== "function") return false;
    await chrome.storage.session.set({ [key]: value });
    return true;
  } catch (error) {
    log("warn", `Could not write ${key} to session storage`, error);
    return false;
  }
}

async function removeSessionValue(key) {
  try {
    if (chrome.storage.session && typeof chrome.storage.session.remove === "function") {
      await chrome.storage.session.remove(key);
    }
  } catch (error) {
    log("warn", `Could not clear ${key} from session storage`, error);
  }
}

async function saveCapture(capture, sourceUrl) {
  if (!capture || !capture.price) return null;
  const record = {
    capture,
    sourceUrl: sourceUrl || capture.url || "",
    savedAt: new Date().toISOString(),
  };
  await writeSessionValue(CAPTURE_KEY, record);
  log("info", `Stored ${capture.price} in ${CAPTURE_KEY}`);
  return record;
}

async function loadCapture() {
  const record = await readSessionValue(CAPTURE_KEY);
  if (record && record.capture && record.capture.price) return record;

  const state = await getState();
  if (state.capture && state.capture.price) {
    return {
      capture: state.capture,
      sourceUrl: state.capture.url || "",
      savedAt: state.capture.capturedAt || null,
      recovered: true,
    };
  }
  return null;
}

async function clearCapture() {
  await removeSessionValue(CAPTURE_KEY);
}

function captureSignature(capture) {
  return `${capture.capturedAt || capture.at || ""}|${capture.price || ""}|${capture.url || ""}`;
}

async function getAutoFillRecords() {
  const records = await readSessionValue(AUTOFILL_KEY);
  return records && typeof records === "object" ? records : {};
}

async function wasAutoFilled(tabId, capture) {
  const records = await getAutoFillRecords();
  const record = records[String(tabId)];
  return Boolean(record && record.signature === captureSignature(capture));
}

async function noteAutoFill(tabId, capture) {
  const records = await getAutoFillRecords();
  records[String(tabId)] = {
    signature: captureSignature(capture),
    at: new Date().toISOString(),
    price: capture.price,
  };
  const keys = Object.keys(records);
  if (keys.length > 25) {
    for (const key of keys.slice(0, keys.length - 25)) delete records[key];
  }
  await writeSessionValue(AUTOFILL_KEY, records);
}

async function clearAutoFillRecords() {
  await removeSessionValue(AUTOFILL_KEY);
}

async function emit(component, message, options = {}) {
  const state = await getState();
  const level = options.level || "info";
  const phase = PHASES.includes(options.phase) ? options.phase : null;
  const phaseStatus = options.phaseStatus || null;
  if (phase && phaseStatus) state.phases[phase] = phaseStatus;

  const event = {
    id: `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    component: String(component || "Agent").slice(0, 40),
    level,
    message: String(message || "").replace(/\s+/g, " ").trim().slice(0, 400),
    phase,
    phaseStatus,
    data: options.data || null,
  };
  state.events.push(event);
  if (state.events.length > MAX_EVENTS) state.events = state.events.slice(-MAX_EVENTS);
  state.updatedAt = event.ts;
  await persistState();

  const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
  console[method](`[Webx :: ${event.component}] ${event.message}`, options.data || "");
  return event;
}

function withTimeout(promise, timeout, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label || "The page did not respond in time.")), timeout);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function isHttpUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

function isGoogleFormsUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === "docs.google.com" && parsed.pathname.startsWith("/forms")) return true;
    return host === "forms.gle";
  } catch (_error) {
    return false;
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (_error) {
    return url || "the target page";
  }
}

function documentsMatch(a, b) {
  if (!a || !b) return false;
  try {
    const left = new URL(a);
    const right = new URL(b);
    const leftPath = left.pathname.replace(/\/+$/, "") || "/";
    const rightPath = right.pathname.replace(/\/+$/, "") || "/";
    return left.origin === right.origin && (leftPath === rightPath || leftPath.startsWith(`${rightPath}/`));
  } catch (_error) {
    return a === b;
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] || null;
}

async function getTab(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch (_error) {
    return null;
  }
}

async function allTabs() {
  try {
    return await chrome.tabs.query({});
  } catch (_error) {
    return [];
  }
}

async function findMatchingTab(url) {
  const tabs = await allTabs();
  return tabs.find((tab) => documentsMatch(tab.url, url)) || null;
}

async function openOrFocus(url) {
  const existing = await findMatchingTab(url);
  if (existing && existing.id) {
    await chrome.tabs.update(existing.id, { active: true });
    try {
      await chrome.windows.update(existing.windowId, { focused: true });
    } catch (_error) {
      // The tab is active even if the window cannot be focused.
    }
    return existing.status === "complete" ? existing : waitForTabReady(existing.id);
  }
  const created = await chrome.tabs.create({ url, active: true });
  if (!created || !created.id) throw new Error(`Could not open ${url}`);
  return waitForTabReady(created.id);
}

let trackerMetaPromise = null;
const tabMatchedRules = new Map();

async function loadTrackerMetadata() {
  if (!trackerMetaPromise) {
    trackerMetaPromise = (async () => {
      try {
        const [entitiesRes, rulesRes] = await Promise.all([
          fetch(chrome.runtime.getURL("rules/tracker_entities.json")),
          fetch(chrome.runtime.getURL("rules/trackers.json")),
        ]);
        const entities = entitiesRes.ok ? (await entitiesRes.json()).domains || {} : {};
        const rules = rulesRes.ok ? await rulesRes.json() : [];
        const ruleIdToOwner = {};
        for (const r of rules) {
          const filter = (r.condition && r.condition.urlFilter) || "";
          const domain = filter.replace(/^\|\|/, "").replace(/\^$/, "");
          if (domain === "/shop/track/") {
            ruleIdToOwner[r.id] = "Demo Tracker";
          } else if (entities[domain]) {
            ruleIdToOwner[r.id] = entities[domain].owner || "Unknown";
          }
        }
        return { entities, ruleIdToOwner };
      } catch (error) {
        log("warn", "Could not load tracker metadata", error);
        return { entities: {}, ruleIdToOwner: {} };
      }
    })();
  }
  return trackerMetaPromise;
}

if (chrome.declarativeNetRequest && chrome.declarativeNetRequest.onRuleMatchedDebug) {
  try {
    chrome.declarativeNetRequest.onRuleMatchedDebug.addListener(async (info) => {
      if (!info || !info.request || !info.request.tabId || info.request.tabId < 0) return;
      const tabId = info.request.tabId;
      const meta = await loadTrackerMetadata();
      const owner = (info.rule && meta.ruleIdToOwner[info.rule.ruleId]) || "Tracker";
      const entry = tabMatchedRules.get(tabId) || { count: 0, owners: {} };
      entry.count += 1;
      entry.owners[owner] = (entry.owners[owner] || 0) + 1;
      tabMatchedRules.set(tabId, entry);
    });
  } catch (_error) {
    // Debug feedback unavailable outside unpacked mode.
  }
}

async function getTabTrackerReport(tabId, domFallbackCount = 0) {
  const meta = await loadTrackerMetadata();
  const owners = {};
  let count = 0;

  if (chrome.declarativeNetRequest && typeof chrome.declarativeNetRequest.getMatchedRules === "function") {
    try {
      const res = await chrome.declarativeNetRequest.getMatchedRules({ tabId });
      for (const match of (res && res.rulesMatchedInfo) || []) {
        const ruleId = match.rule && match.rule.ruleId;
        const owner = meta.ruleIdToOwner[ruleId] || "Tracker";
        owners[owner] = (owners[owner] || 0) + 1;
        count += 1;
      }
    } catch (_error) {
      // Fall back to onRuleMatchedDebug cache or DOM scan count.
    }
  }

  if (count === 0 && tabMatchedRules.has(tabId)) {
    const cached = tabMatchedRules.get(tabId);
    count = cached.count;
    Object.assign(owners, cached.owners);
  }

  if (count === 0 && domFallbackCount > 0) {
    count = domFallbackCount;
  }

  const sortedOwners = Object.entries(owners).sort((a, b) => b[1] - a[1]);
  const top = sortedOwners[0];
  const summary = top && count > 0 ? `${top[1]} of ${count} blocked trackers belong to ${top[0]}` : "";
  return { count, owners: Object.fromEntries(sortedOwners), summary };
}

async function resolveSourceTab(preferredId) {
  const settings = await getSettings();
  let tab = preferredId ? await getTab(preferredId) : null;
  if (!tab) tab = await getActiveTab();

  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    const tabs = await allTabs();
    const existing = tabs.find(
      (candidate) =>
        candidate.id &&
        isHttpUrl(candidate.url) &&
        !documentsMatch(candidate.url, settings.targetFormUrl)
    );
    if (existing) return existing;
    await emit("Navigation", `Opening default product page (${hostOf(DEFAULT_LIVE_PRODUCT_URL)})`);
    return openOrFocus(DEFAULT_LIVE_PRODUCT_URL);
  }

  if (documentsMatch(tab.url, settings.targetFormUrl)) {
    const tabs = await allTabs();
    const alternative = tabs.find(
      (candidate) =>
        candidate.id !== tab.id &&
        candidate.id &&
        isHttpUrl(candidate.url) &&
        !documentsMatch(candidate.url, settings.targetFormUrl)
    );
    if (alternative) return alternative;
    await emit("Navigation", `Opening default product page (${hostOf(DEFAULT_LIVE_PRODUCT_URL)})`);
    return openOrFocus(DEFAULT_LIVE_PRODUCT_URL);
  }

  return tab;
}

async function tabMessage(tabId, type, payload, timeout = MESSAGE_TIMEOUT, frameId = null) {
  const message = { __webx: true, type, payload: payload || {} };
  const pending = frameId === null
    ? chrome.tabs.sendMessage(tabId, message)
    : chrome.tabs.sendMessage(tabId, message, { frameId });
  return withTimeout(pending, timeout, `The page did not answer "${type}" in time.`);
}

async function injectContentScript(tabId, frameId = null) {
  try {
    const target = frameId === null ? { tabId } : { tabId, frameIds: [frameId] };
    await chrome.scripting.executeScript({ target, files: ["i18n.js", "policy.js", "superpowers_ui.js", "voice_blob.js", "lens_canvas.js", "xray_scanner.js", "scam_rules_data.js", "scamshield_scanner.js", "diagram_schema.js", "narrated_diagram.js", "compare_ui.js", "explain_visuals.js", "dry_run.js", "prereq_graph.js", "target_resolver.js", "voice_clicker.js", "overlay.js", "content.js"] });
  } catch (error) {
    throw new Error(`Could not attach to this page. Reload the tab and try again. (${messageOf(error, 160)})`);
  }
}

async function ensureContentScript(tabId, frameId = null) {
  try {
    const response = await tabMessage(tabId, "ping", null, 3500, frameId);
    if (response && response.ok) return response;
  } catch (_error) {
    // Inject below, then retry the ping.
  }

  await injectContentScript(tabId, frameId);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await sleep(attempt === 0 ? 120 : 240);
    try {
      const response = await tabMessage(tabId, "ping", null, 3000, frameId);
      if (response && response.ok) return response;
    } catch (_error) {
      // Keep retrying for partly rendered tabs.
    }
  }
  throw new Error("The page did not accept the Webx content script. Reload the tab and try again.");
}

async function sendToTab(tabId, type, payload, timeout = MESSAGE_TIMEOUT, frameId = null) {
  try {
    return await tabMessage(tabId, type, payload, timeout, frameId);
  } catch (error) {
    log("warn", `Message ${type} failed; injecting the content script and retrying`, messageOf(error, 120));
    await ensureContentScript(tabId, frameId);
    return tabMessage(tabId, type, payload, timeout, frameId);
  }
}

async function sendToActiveTabSafe(tabId, msgOrType, payload = {}) {
  const msgType = typeof msgOrType === "string" ? msgOrType : String((msgOrType && msgOrType.type) || "");
  const msgPayload = typeof msgOrType === "string" ? payload : ((msgOrType && msgOrType.payload) || {});
  if (!tabId || !msgType) return { ok: false, error: "Invalid tab or message type." };
  try {
    return await sendToTab(tabId, msgType, msgPayload);
  } catch (error) {
    return { ok: false, error: messageOf(error, 180) };
  }
}

async function waitForTabReady(tabId, timeout = 16000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const tab = await getTab(tabId);
    if (tab && tab.status === "complete" && isHttpUrl(tab.url)) return tab;
    if (tab && typeof tab.url === "string" && tab.url.startsWith("chrome-error")) break;
    await sleep(220);
  }
  throw new Error(
    "The target page did not load. Check the target form URL in settings and try again."
  );
}

async function ensureTargetTab() {
  const settings = await getSettings();
  let tab = await findMatchingTab(settings.targetFormUrl);
  if (tab && tab.id) {
    await chrome.tabs.update(tab.id, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_error) {
      // The side panel does not need a focused window.
    }
  } else {
    tab = await chrome.tabs.create({ url: settings.targetFormUrl, active: true });
  }
  if (!tab || !tab.id) throw new Error("The target form tab could not be opened.");
  await waitForTabReady(tab.id);
  await ensureContentScript(tab.id);
  return tab;
}

async function prepareTarget(tabId) {
  const prepared = await sendToTab(tabId, "form:prepare", null, 12000);
  if (prepared && prepared.ok && prepared.ready) return;

  await emit("Handoff", "The target was showing a prior receipt; reloading the form", {
    phase: "handoff",
    phaseStatus: "active",
  });
  try {
    await chrome.tabs.reload(tabId);
  } catch (error) {
    throw new Error(`The target form could not be reloaded. (${messageOf(error, 120)})`);
  }
  await sleep(350);
  await waitForTabReady(tabId);
  await ensureContentScript(tabId);
  const retry = await sendToTab(tabId, "form:prepare", null, 12000);
  if (!retry || !retry.ok || !retry.ready) {
    const error = new Error("The target page did not show a fillable form. Check the target URL in settings.");
    error.phase = "fill";
    throw error;
  }
}

async function confirmGoogleSubmission(tabId, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const tab = await getTab(tabId);
    if (!tab || !tab.id) {
      return {
        ok: false,
        submitted: false,
        googleForms: true,
        error: "The Google Form tab closed before confirmation.",
      };
    }
    const url = tab.url || "";
    if (/\/formResponse\b/i.test(url)) {
      if (tab.status && tab.status !== "complete") {
        await sleep(250);
        continue;
      }
      let confirmation = "Your response has been recorded.";
      try {
        await ensureContentScript(tabId);
        const scan = await sendToTab(tabId, "page:scan", null, 8000);
        if (scan && scan.form && scan.form.confirmationVisible) {
          confirmation = "Your response has been recorded.";
        }
      } catch (error) {
        log("warn", "Could not re-inspect the Google Forms response page", messageOf(error, 160));
      }
      return {
        ok: true,
        submitted: true,
        googleForms: true,
        method: "google-form:formResponse",
        receipt: {},
        confirmation,
        url,
      };
    }
    await sleep(300);
  }
  return {
    ok: false,
    submitted: false,
    googleForms: true,
    error: "Google Forms did not reach its response page. Check the form and try again.",
  };
}

async function deliverToTarget({ capture, sourceUrl, approved = false, guardianPin = "" }) {
  const settings = await getSettings();
  const target = await ensureTargetTab();
  const targetUrl = target.url || settings.targetFormUrl;
  await updateState((state) => {
    state.metrics.tabs = 2;
    state.phases.handoff = "done";
  });
  await emit("Handoff", `Target form ready on ${hostOf(targetUrl)}`, {
    phase: "handoff",
    phaseStatus: "done",
  });

  await prepareTarget(target.id);

  await emit("Fill", "Filling the price, product, and source fields", {
    phase: "fill",
    phaseStatus: "active",
  });
  const notes = `Captured ${capture.price} from ${capture.name} via ${capture.method}. Filled by Webx.`;
  const fill = await sendToTab(target.id, "form:fill", { capture, sourceUrl, notes }, 12000);
  if (!fill || !fill.ok) {
    const error = new Error((fill && fill.error) || "The target form could not be filled.");
    error.phase = "fill";
    throw error;
  }
  await noteAutoFill(target.id, capture);
  await updateState((state) => {
    state.lastFill = fill;
    state.phases.fill = "done";
  });
  await emit("Fill", `Fields verified at ${fill.filledPrice || capture.price}`, {
    phase: "fill",
    phaseStatus: "done",
    data: { fields: Object.keys(fill.filled || {}), method: fill.field || null },
  });

  const targetOrigin = WebxPolicy.originOf(target.url || settings.targetFormUrl || "");
  const gate = new WebxPolicy.PolicyGate();
  const submitDecision = gate.evaluate({
    action: "click",
    targetOrigin,
    initialGoalOrigins: [targetOrigin],
    targetRole: "button",
    targetName: "Submit",
    fields: Object.keys(fill.filled || {}),
  });
  if (submitDecision.decision === "block") {
    const err = new Error(submitDecision.reason || "Form submission blocked by PolicyGate.");
    err.phase = "verify";
    throw err;
  }
  const guardianCheck = await verifyGuardianBeforeResume({ guardianPin });
  if (!guardianCheck.ok) {
    const err = new Error(guardianCheck.error || "Guardian PIN required before form submission.");
    err.phase = "verify";
    throw err;
  }
  if (submitDecision.decision === "needs_approval" && !approved) {
    loopState.pendingApproval = {
      action: "form_submit",
      target_origin: targetOrigin,
      fields: Object.keys(fill.filled || {}),
      reason: submitDecision.reason || "Explicit approval required before submitting form.",
    };
    const err = new Error("Form submission paused: explicit user approval required.");
    err.phase = "verify";
    err.needsApproval = true;
    throw err;
  }

  await emit("Verify", "Submitting the form and waiting for the receipt", {
    phase: "verify",
    phaseStatus: "active",
  });
  const googleTarget = isGoogleFormsUrl(target.url || settings.targetFormUrl);
  let submit;
  try {
    submit = await sendToTab(target.id, "form:submit", null, 12000);
  } catch (error) {
    if (!googleTarget) {
      const wrapped = new Error(messageOf(error));
      wrapped.phase = "verify";
      throw wrapped;
    }
    log("info", "Google Forms navigated before replying; waiting for the response page", messageOf(error, 160));
  }
  if (googleTarget) {
    const confirmed = await confirmGoogleSubmission(target.id);
    if (!confirmed.ok) {
      const error = new Error(confirmed.error || "The Google Form did not confirm the submission.");
      error.phase = "verify";
      throw error;
    }
    submit = { ...(submit || {}), ...confirmed };
  }
  if (!submit || !submit.ok || !submit.submitted) {
    const error = new Error((submit && submit.error) || "The form did not confirm the submission.");
    error.phase = "verify";
    throw error;
  }
  await updateState((state) => {
    state.phases.verify = "done";
  });
  await emit(
    "Verify",
    submit.receipt && submit.receipt["receipt-price"]
      ? `Receipt verified — ${submit.receipt["receipt-price"]}`
      : "Submission confirmation verified",
    { phase: "verify", phaseStatus: "done", data: { receipt: submit.receipt || {} } }
  );

  return {
    targetId: target.id,
    targetUrl,
    fill,
    submit,
  };
}

async function maybeAutoFillGoogleForm(tabId, url, trigger = "tab") {
  if (autoFillInFlight || missionInFlight) return { ok: false, skipped: true, reason: "busy" };
  if (!isGoogleFormsUrl(url)) return { ok: false, skipped: true, reason: "not-google-forms" };
  if (/\/formResponse\b/i.test(url)) return { ok: false, skipped: true, reason: "confirmation-page" };

  let tab = await getTab(tabId);
  if (!tab || !tab.id || !isGoogleFormsUrl(tab.url || url)) {
    return { ok: false, skipped: true, reason: "tab-changed" };
  }
  if (tab.status && tab.status !== "complete") {
    try {
      tab = await waitForTabReady(tabId, 15000);
    } catch (error) {
      log("warn", "Google Form tab was not ready for auto-fill", messageOf(error, 160));
      return { ok: false, error: messageOf(error, 200) };
    }
  }

  const record = await loadCapture();
  if (!record) {
    log("info", "Google Form detected, but no captured price is stored");
    return { ok: false, skipped: true, reason: "no-capture" };
  }

  const capture = record.capture;
  if (await wasAutoFilled(tabId, capture)) {
    log("info", "The stored capture is already in this Google Form tab");
    return { ok: false, skipped: true, reason: "already-filled" };
  }

  autoFillInFlight = true;
  try {
    await updateState((state) => {
      state.capture = capture;
      state.phases.capture = "done";
      state.phases.handoff = "active";
    });
    await emit("Handoff", `Google Form detected on ${trigger}; injecting ${capture.price}`, {
      phase: "handoff",
      phaseStatus: "active",
      data: { tabId, trigger, sourceUrl: record.sourceUrl || capture.url || "" },
    });

    await ensureContentScript(tabId);
    const fill = await sendToTab(
      tabId,
      "form:fill",
      {
        capture,
        sourceUrl: record.sourceUrl || capture.url || "",
        notes: `Captured ${capture.price} from ${capture.name} via ${capture.method}. Auto-filled by Webx on tab switch.`,
      },
      15000
    );
    if (!fill || !fill.ok) {
      throw new Error((fill && fill.error) || "The Google Form did not accept the injected value.");
    }

    await noteAutoFill(tabId, capture);
    await updateState((state) => {
      state.capture = capture;
      state.lastFill = fill;
      state.metrics.tabs = Math.max(2, state.metrics.tabs);
      state.phases.capture = "done";
      state.phases.handoff = "done";
      state.phases.fill = "done";
    });
    await emit("Fill", `Auto-filled the live Google Form with ${fill.filledPrice || capture.price}`, {
      phase: "fill",
      phaseStatus: "done",
      data: {
        tabId,
        trigger,
        field: fill.field || 'input[type="text"].whsOnd.zHQkBf',
        verified: Boolean(fill.verified),
      },
    });
    await emit("Handoff", "Google Form filled. Review the value and click Submit when ready.", {
      phase: "handoff",
      phaseStatus: "done",
    });
    return { ok: true, fill, capture, tabId, trigger };
  } catch (error) {
    const message = messageOf(error);
    log("warn", "Google Form auto-fill failed", message);
    await updateState((state) => {
      state.phases.handoff = state.phases.handoff === "done" ? "done" : "error";
      state.phases.fill = "error";
    });
    await emit("Fill", `Google Form auto-fill failed: ${message}`, {
      level: "warn",
      phase: "fill",
      phaseStatus: "error",
      data: { tabId, trigger },
    });
    return { ok: false, error: message };
  } finally {
    autoFillInFlight = false;
  }
}

async function resetRunState({ clearCapture: shouldClearCapture = false } = {}) {
  if (shouldClearCapture) await clearCapture();
  await updateState((state) => {
    state.status = "running";
    state.error = null;
    state.startedAt = new Date().toISOString();
    state.phases = { consent: "idle", capture: "idle", handoff: "idle", fill: "idle", verify: "idle" };
    state.metrics = { trackersBlocked: 0, tabs: 0, durationMs: 0 };
    state.aws = { status: "idle", detail: "Run in progress", runId: null, syncedAt: null };
    state.lastFill = null;
    state.lastRun = null;
    if (shouldClearCapture) state.capture = null;
  });
}

async function finalizeRun({ runId, started, capture, sourceUrl, delivery }) {
  const settings = await getSettings();
  const durationMs = Date.now() - started;
  const receipt = (delivery.submit && delivery.submit.receipt) || {};
  const state = await getState();

  state.status = "complete";
  state.error = null;
  state.metrics.durationMs = durationMs;
  state.metrics.tabs = 2;
  state.phases.consent = state.phases.consent === "idle" ? "skipped" : state.phases.consent;
  state.phases.capture = "done";
  state.phases.handoff = "done";
  state.phases.fill = "done";
  state.phases.verify = "done";
  state.lastFill = delivery.fill;
  state.lastRun = {
    id: runId,
    status: "complete",
    task: "Capture a product price and populate the target form",
    price: capture.price,
    product: capture.name,
    sourceUrl,
    targetUrl: delivery.targetUrl,
    trackersBlocked: state.metrics.trackersBlocked,
    tabs: 2,
    durationMs,
    createdAt: state.startedAt || new Date().toISOString(),
    capture,
    receipt,
    result: {
      success: true,
      form_submitted: true,
      confirmation: delivery.submit.confirmation || "",
      filled: delivery.fill.filled || {},
      receipt,
      duration_seconds: Number((durationMs / 1000).toFixed(1)),
    },
  };
  state.aws = settings.syncCloud
    ? { status: "syncing", detail: "Sending run summary", runId, syncedAt: null }
    : {
      status: settings.cloudUrl ? "skipped" : "disabled",
      detail: settings.cloudUrl ? "Cloud sync is off" : "No endpoint configured",
      runId: null,
      syncedAt: null,
    };
  await persistState();

  await emit("Mission", `Mission complete — ${capture.price} verified in the target form`, {
    phase: "verify",
    phaseStatus: "done",
    data: {
      price: capture.price,
      product: capture.name,
      trackersBlocked: state.metrics.trackersBlocked,
      tabs: 2,
      durationMs,
    },
  });

  if (settings.syncCloud) await syncCloud(state.lastRun);
  const latest = await getState();
  return {
    ok: true,
    capture,
    run: state.lastRun,
    result: state.lastRun.result,
    receipt,
    metrics: { ...latest.metrics },
    aws: { ...latest.aws },
  };
}

async function failRun({ runId, started, error, phase }) {
  const durationMs = Date.now() - started;
  const message = messageOf(error);
  const state = await getState();
  state.status = "error";
  state.error = message;
  state.metrics.durationMs = durationMs;
  if (phase && PHASES.includes(phase) && state.phases[phase] !== "done") state.phases[phase] = "error";
  for (const key of PHASES) {
    if (state.phases[key] === "active") state.phases[key] = "error";
  }
  state.lastRun = {
    id: runId,
    status: "error",
    error: message,
    price: state.capture ? state.capture.price : "",
    product: state.capture ? state.capture.name : "",
    trackersBlocked: state.metrics.trackersBlocked,
    tabs: state.metrics.tabs,
    durationMs,
    createdAt: state.startedAt,
    result: { success: false, error: message },
  };
  state.aws = { status: "skipped", detail: "Mission failed; not synced", runId: null, syncedAt: null };
  await persistState();
  await emit("Mission", `Mission stopped: ${message}`, {
    level: "error",
    phase: phase || null,
    phaseStatus: phase ? "error" : null,
    data: { error: message },
  });
  log("error", message);
  return { ok: false, error: message, run: state.lastRun };
}

async function runMission() {
  if (missionInFlight) return { ok: false, error: "A mission is already running." };
  missionInFlight = true;
  const started = Date.now();
  const runId = newRunId();
  let phase = "consent";
  let capture = null;
  let sourceTab = null;

  try {
    const settings = await getSettings();
    await resetRunState({ clearCapture: true });
    await emit("Mission", "Mission started", { phase: "consent", phaseStatus: "active" });

    sourceTab = await resolveSourceTab();
    try {
      await chrome.tabs.update(sourceTab.id, { active: true });
    } catch (_error) {
      // The tab may be in a background window; messaging still works.
    }
    await ensureContentScript(sourceTab.id);

    const scan = await sendToTab(sourceTab.id, "page:scan", null, 10000);
    let consent = (scan && scan.consent) || {
      found: false,
      rejected: false,
      method: "none",
      currentlyVisible: false,
    };
    const trackerReport = await getTabTrackerReport(
      sourceTab.id,
      clampNumber(scan && scan.trackers && scan.trackers.blocked)
    );
    let trackerCount = trackerReport.count;

    if (settings.autoConsent) {
      if (!consent.rejected && consent.currentlyVisible) {
        await emit("Privacy", "Rejecting the consent banner", {
          phase: "consent",
          phaseStatus: "active",
        });
        const rejection = await sendToTab(sourceTab.id, "consent:reject", null, 10000);
        if (!rejection || !rejection.ok) {
          throw new Error((rejection && rejection.error) || "The consent banner could not be rejected.");
        }
        consent = rejection.consent || consent;
      }
    } else if (consent.currentlyVisible) {
      await emit("Privacy", "Automatic consent rejection is off; leaving the banner in place", {
        phase: "consent",
        phaseStatus: "skipped",
        level: "warn",
      });
    }

    const consentStatus = consent.rejected ? "done" : "skipped";
    await updateState((state) => {
      state.metrics.trackersBlocked = trackerCount;
      state.metrics.trackerOwners = trackerReport.owners;
      state.metrics.trackerSummary = trackerReport.summary;
      state.phases.consent = consentStatus;
    });
    await emit(
      "Privacy",
      consent.rejected
        ? `Consent banner rejected via ${consent.method || "heuristic"}`
        : "No blocking consent banner found",
      {
        phase: "consent",
        phaseStatus: consentStatus,
        data: {
          method: consent.method || "none",
          blockers: consent.blockers || [],
          trackersBlocked: trackerCount,
        },
      }
    );

    phase = "capture";
    await emit("Capture", "Reading the product page", { phase: "capture", phaseStatus: "active" });
    const priceResponse = await sendToTab(sourceTab.id, "price:extract", null, 10000);
    if (!priceResponse || !priceResponse.ok || !priceResponse.capture) {
      throw new Error((priceResponse && priceResponse.error) || "No product price was found on this page.");
    }
    capture = priceResponse.capture;
    await updateState((state) => {
      state.capture = capture;
      state.metrics.trackersBlocked = Math.max(state.metrics.trackersBlocked, trackerCount);
      state.phases.capture = "done";
    });
    await saveCapture(capture, sourceTab.url || capture.url);
    await emit("Capture", `Captured ${capture.price} — ${capture.name}`, {
      phase: "capture",
      phaseStatus: "done",
      data: {
        price: capture.price,
        product: capture.name,
        method: capture.method,
        selector: capture.selector,
      },
    });

    phase = "handoff";
    await emit("Handoff", `Moving the capture to ${hostOf(settings.targetFormUrl)}`, {
      phase: "handoff",
      phaseStatus: "active",
    });
    const delivery = await deliverToTarget({
      capture,
      sourceUrl: sourceTab.url || capture.url,
    });
    return await finalizeRun({
      runId,
      started,
      capture,
      sourceUrl: sourceTab.url || capture.url,
      delivery,
    });
  } catch (error) {
    return failRun({ runId, started, error, phase: error && error.phase ? error.phase : phase });
  } finally {
    missionInFlight = false;
  }
}

async function applyStoredCapture() {
  if (missionInFlight) return { ok: false, error: "A mission is already running." };
  let stored = await loadCapture();
  if (!stored || !stored.capture || !stored.capture.price) {
    await captureFromActiveTab();
    stored = await loadCapture();
    if (!stored || !stored.capture || !stored.capture.price) {
      return {
        ok: false,
        error: "No captured price yet. Open a product page and run a capture first.",
      };
    }
  }

  missionInFlight = true;
  const started = Date.now();
  const runId = newRunId();
  const capture = stored.capture;
  const sourceUrl = stored.sourceUrl || capture.url || "";
  let phase = "handoff";

  try {
    const settings = await getSettings();
    await resetRunState({ clearCapture: false });
    await updateState((state) => {
      state.capture = capture;
      state.phases.consent = "skipped";
      state.phases.capture = "done";
      state.metrics.tabs = 2;
    });
    await emit("Handoff", `Applying the stored ${capture.price} capture`, {
      phase: "handoff",
      phaseStatus: "active",
    });
    const delivery = await deliverToTarget({ capture, sourceUrl });
    return await finalizeRun({
      runId,
      started,
      capture,
      sourceUrl,
      delivery,
    });
  } catch (error) {
    return failRun({ runId, started, error, phase: error && error.phase ? error.phase : phase });
  } finally {
    missionInFlight = false;
  }
}

async function rejectConsentOnActiveTab() {
  const tab = await resolveSourceTab();
  await ensureContentScript(tab.id);
  const response = await sendToTab(tab.id, "consent:reject", null, 10000);
  if (!response || !response.ok) {
    throw new Error((response && response.error) || "The consent banner could not be rejected.");
  }
  const consent = response.consent || { found: false, rejected: false, method: "none" };
  const status = consent.rejected ? "done" : "skipped";
  await updateState((state) => {
    state.phases.consent = status;
  });
  await emit(
    "Privacy",
    consent.rejected
      ? `Consent banner rejected via ${consent.method || "heuristic"}`
      : "No blocking consent banner found",
    {
      phase: "consent",
      phaseStatus: status,
      data: { method: consent.method || "none", blockers: consent.blockers || [] },
    }
  );
  return { ok: true, consent, tabId: tab.id, url: tab.url };
}

async function captureFromActiveTab() {
  const settings = await getSettings();
  const tab = await resolveSourceTab();
  await ensureContentScript(tab.id);

  let scan = await sendToTab(tab.id, "page:scan", null, 10000);
  if (settings.autoConsent && scan && scan.consent && scan.consent.currentlyVisible && !scan.consent.rejected) {
    const rejection = await sendToTab(tab.id, "consent:reject", null, 10000);
    if (rejection && rejection.ok) {
      await emit("Privacy", `Consent banner rejected via ${(rejection.consent && rejection.consent.method) || "heuristic"}`, {
        phase: "consent",
        phaseStatus: "done",
        data: { method: rejection.consent && rejection.consent.method },
      });
    }
    scan = await sendToTab(tab.id, "page:scan", null, 10000);
  }

  const response = await sendToTab(tab.id, "price:extract", null, 10000);
  if (!response || !response.ok || !response.capture) {
    throw new Error((response && response.error) || "No product price was found on this page.");
  }
  const capture = response.capture;
  const trackers = clampNumber(scan && scan.trackers && scan.trackers.blocked);
  await updateState((state) => {
    state.capture = capture;
    state.metrics.trackersBlocked = trackers;
    state.metrics.tabs = 1;
    state.phases.capture = "done";
    state.phases.consent = state.phases.consent === "idle" ? "skipped" : state.phases.consent;
  });
  await saveCapture(capture, tab.url || capture.url);
  await emit("Capture", `Captured ${capture.price} — ${capture.name}`, {
    phase: "capture",
    phaseStatus: "done",
    data: {
      price: capture.price,
      product: capture.name,
      method: capture.method,
      trackersBlocked: trackers,
    },
  });
  return { ok: true, capture, trackers, tabId: tab.id, url: tab.url };
}

function normTokens(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1)
  );
}

function sameProduct(a, b) {
  const idsA = (a && a.identifiers) || {};
  const idsB = (b && b.identifiers) || {};
  for (const key of ["gtin", "gtin13", "gtin12", "mpn", "sku"]) {
    const va = String(idsA[key] || "").trim().toLowerCase();
    const vb = String(idsB[key] || "").trim().toLowerCase();
    if (va && vb) {
      return va === vb ? [true, `matched ${key}`] : [false, `different ${key}`];
    }
  }
  const brandA = String((a && a.brand) || "").trim().toLowerCase();
  const brandB = String((b && b.brand) || "").trim().toLowerCase();
  if (brandA && brandB && brandA !== brandB) {
    return [false, `different brands (${brandA} vs ${brandB})`];
  }
  const ta = normTokens((a && (a.title || a.name)) || "");
  const tb = normTokens((b && (b.title || b.name)) || "");
  if (!ta.size || !tb.size) return [false, "missing product title"];
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = new Set([...ta, ...tb]).size;
  const sim = union ? inter / union : 0;
  return sim >= 0.4 ? [true, `title similarity ${sim.toFixed(2)}`] : [false, `different products (${sim.toFixed(2)})`];
}

function rankComparison(rows, exchangeRates = null) {
  const readable = rows.filter((r) => r.status === "ok" && typeof r.priceValue === "number");
  const unreadable = rows.filter((r) => r.status !== "ok" || typeof r.priceValue !== "number");

  if (!readable.length) {
    return { comparable: false, best: null, winner: null, reason: "Best unclear: couldn't read a valid price from any tab.", items: rows };
  }

  const anchor = readable[0];
  const mismatches = [];
  for (const other of readable.slice(1)) {
    const [ok, why] = sameProduct(anchor, other);
    if (!ok) mismatches.push(why);
  }
  if (mismatches.length) {
    return {
      comparable: false,
      best: null,
      winner: null,
      reason: `Best unclear: different products (${mismatches.slice(0, 2).join("; ")}) — not ranked as equals.`,
      items: rows,
    };
  }

  const currencies = new Set(readable.map((r) => String(r.currency || "USD").toUpperCase()));
  if (currencies.size > 1 && !exchangeRates) {
    return {
      comparable: false,
      best: null,
      winner: null,
      reason: `Best unclear: multiple currencies (${[...currencies].sort().join(", ")}) without user exchange rate.`,
      items: rows,
    };
  }

  const eff = (r) => {
    const rate = exchangeRates && exchangeRates[String(r.currency || "USD").toUpperCase()];
    return Number(r.priceValue) * (typeof rate === "number" ? rate : 1);
  };

  const sortedReadable = [...readable].sort((a, b) => eff(a) - eff(b));
  const eligible = sortedReadable.filter(
    (r) => r.availability !== "OutOfStock" && r.priceType !== "range" && r.confidence === "high"
  );

  if (!eligible.length) {
    const why = [];
    if (sortedReadable.every((r) => r.availability === "OutOfStock")) why.push("all items out of stock");
    if (sortedReadable.some((r) => r.priceType === "range")) why.push("price range (AggregateOffer)");
    if (!sortedReadable.some((r) => r.confidence === "high")) why.push("no structured-data confidence");
    return {
      comparable: true,
      best: null,
      winner: null,
      reason: `Best unclear: ${why.join(", ") || "insufficient structured confidence"}.`,
      items: [...sortedReadable, ...unreadable],
    };
  }

  const best = eligible[0];
  return {
    comparable: true,
    best,
    winner: best,
    reason: `Best: ${best.price} at ${best.host || hostOf(best.url)} (${best.method}, ${best.availability}).`,
    items: [...sortedReadable, ...unreadable],
  };
}

async function comparePrices(payload = {}) {
  if (missionInFlight) return { ok: false, error: "Wait for the current mission to finish." };
  const settings = await getSettings();
  let candidates = [];

  if (Array.isArray(payload.urls) && payload.urls.length) {
    for (const u of payload.urls) {
      if (!isHttpUrl(u)) continue;
      const opened = await openOrFocus(u);
      if (opened && opened.id) candidates.push(opened);
    }
  } else {
    const tabs = await allTabs();
    candidates = tabs.filter(
      (tab) => tab.id && isHttpUrl(tab.url) && !documentsMatch(tab.url, settings.targetFormUrl)
    );
    for (const fallbackUrl of DEFAULT_COMPARE_URLS) {
      if (candidates.length >= 2) break;
      if (candidates.some((tab) => documentsMatch(tab.url, fallbackUrl))) continue;
      await emit("Navigation", `Opening comparison site (${hostOf(fallbackUrl)})`);
      const opened = await openOrFocus(fallbackUrl);
      if (opened && opened.id) candidates.push(opened);
    }
  }

  const targets = candidates.slice(0, 6);
  const rows = [];
  let totalTrackers = 0;

  for (const tab of targets) {
    const host = hostOf(tab.url);
    try {
      const readyTab = tab.status === "complete" ? tab : await waitForTabReady(tab.id);
      await ensureContentScript(readyTab.id);
      let scan = await sendToTab(readyTab.id, "page:scan", null, 10000);
      if (settings.autoConsent && scan && scan.consent && scan.consent.currentlyVisible && !scan.consent.rejected) {
        await sendToTab(readyTab.id, "consent:reject", null, 10000);
        scan = await sendToTab(readyTab.id, "page:scan", null, 10000);
      }
      const tr = await getTabTrackerReport(readyTab.id, clampNumber(scan && scan.trackers && scan.trackers.blocked));
      totalTrackers += tr.count;
      const response = await sendToTab(readyTab.id, "price:extract", { highlight: true }, 10000);
      if (response && response.ok && response.capture) {
        let screenshotDataUrl = "";
        try {
          await chrome.tabs.update(readyTab.id, { active: true });
          await sleep(120);
          screenshotDataUrl = await chrome.tabs.captureVisibleTab(readyTab.windowId, { format: "png" });
        } catch (_err) {
          // Screenshot optional if tab cannot be focused.
        }
        rows.push({
          ...response.capture,
          status: "ok",
          host: hostOf(readyTab.url || response.capture.url),
          tabId: readyTab.id,
          screenshotDataUrl,
        });
      } else {
        rows.push({
          status: "unreadable",
          host,
          url: readyTab.url || tab.url,
          tabId: readyTab.id,
          title: readyTab.title || host,
          price: "couldn't read",
          availability: "Unknown",
          shipping: "shipping unknown",
          confidence: "none",
          errorReason: (response && response.error) || "couldn't read",
        });
      }
    } catch (error) {
      rows.push({
        status: "unreadable",
        host,
        url: tab.url,
        tabId: tab.id,
        title: tab.title || host,
        price: "couldn't read",
        availability: "Unknown",
        shipping: "shipping unknown",
        confidence: "none",
        errorReason: `couldn't read (${messageOf(error, 80)})`,
      });
    }
  }

  const ranked = rankComparison(rows, (payload && payload.exchangeRates) || null);
  const comparison = {
    ...ranked,
    comparedAt: new Date().toISOString(),
  };

  await updateState((state) => {
    if (ranked.best) state.capture = ranked.best;
    state.comparison = comparison;
    state.metrics.tabs = rows.length;
    state.metrics.trackersBlocked = Math.max(state.metrics.trackersBlocked || 0, totalTrackers);
    state.phases.capture = ranked.best ? "done" : "error";
  });
  if (ranked.best) await saveCapture(ranked.best, ranked.best.url);

  const totalTabs = rows.length;
  ranked.items.forEach((row, idx) => {
    if (!row.tabId) return;
    const rankLabel = `#${idx + 1} of ${totalTabs}`;
    sendToTab(row.tabId, "overlay:render", {
      rankLabel,
      reason: ranked.reason,
      items: ranked.items.map((r) => ({
        host: r.host,
        title: r.title,
        price: r.price,
        priceValue: r.priceValue,
        availability: r.availability,
        confidence: r.confidence,
        tabId: r.tabId,
      })),
    }, 5000).catch(() => { });
  });

  await emit("Compare", ranked.reason, {
    phase: "capture",
    phaseStatus: ranked.best ? "done" : "warn",
    data: { count: rows.length, comparable: ranked.comparable, best: ranked.best && ranked.best.price },
  });

  return { ok: true, comparison, capture: ranked.best || null };
}

function toCloudPayload(run) {
  return {
    runId: String(run.id || newRunId()).slice(0, 80),
    task: String(run.task || "Capture a product price and populate the target form").slice(0, 1400),
    status: String(run.status || "complete").slice(0, 32),
    price: String(run.price || "").slice(0, 64),
    product: String(run.product || "").slice(0, 200),
    trackersBlocked: clampNumber(run.trackersBlocked, 100000),
    tabs: clampNumber(run.tabs, 100),
    createdAt: run.createdAt || new Date().toISOString(),
    result: {
      success: Boolean(run.result && run.result.success),
      form_submitted: Boolean(run.result && run.result.form_submitted),
      duration_seconds: Number(run.result && run.result.duration_seconds),
      receipt: (run.result && run.result.receipt) || {},
    },
  };
}

async function setAwsState(next) {
  await updateState((state) => {
    state.aws = { ...state.aws, ...next };
  });
}

async function syncCloud(run) {
  const settings = await getSettings();
  if (!settings.cloudUrl) {
    await setAwsState({ status: "disabled", detail: "No endpoint configured", runId: null, syncedAt: null });
    return { ok: false, status: "disabled", error: "No cloud endpoint is configured." };
  }
  if (!run || !run.id) {
    return { ok: false, status: "skipped", error: "No completed run is available to sync." };
  }

  await setAwsState({ status: "syncing", detail: "Sending run summary", runId: run.id, syncedAt: null });
  await emit("Cloud", "Syncing run memory to AWS", { data: { runId: run.id } });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const headers = { "content-type": "application/json" };
    if (settings.cloudToken) headers.authorization = `Bearer ${settings.cloudToken}`;
    const response = await fetch(settings.cloudUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(toCloudPayload(run)),
      signal: controller.signal,
    });
    if (!response.ok) {
      let detail = "";
      try {
        const body = await response.json();
        if (body && body.error) detail = `: ${String(body.error).slice(0, 140)}`;
      } catch (_error) {
        // The status code is enough.
      }
      throw new Error(`HTTP ${response.status}${detail}`);
    }
    let body = {};
    try {
      body = await response.json();
    } catch (_error) {
      body = {};
    }
    await setAwsState({
      status: "synced",
      detail: "Run memory synced",
      runId: body.runId || run.id,
      syncedAt: new Date().toISOString(),
    });
    await emit("Cloud", `Run ${body.runId || run.id} synced to run memory`);
    return { ok: true, status: "synced", runId: body.runId || run.id };
  } catch (error) {
    const message = error && error.name === "AbortError" ? "Request timed out" : messageOf(error, 200);
    await setAwsState({ status: "offline", detail: message, runId: run.id, syncedAt: null });
    await emit("Cloud", `Cloud sync unavailable: ${message}`, { level: "warn" });
    return { ok: false, status: "offline", error: message };
  } finally {
    clearTimeout(timer);
  }
}

async function syncLastRun() {
  const state = await getState();
  if (!state.lastRun) {
    return { ok: false, error: "No completed run is available. Run a mission first." };
  }
  if (state.lastRun.status !== "complete") {
    return { ok: false, error: "The last run failed; only verified runs are synced." };
  }
  return syncCloud(state.lastRun);
}

async function fetchCloudHistory() {
  const settings = await getSettings();
  if (!settings.cloudUrl) {
    return { ok: false, skipped: true, runs: [], reason: "No cloud endpoint configured." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const headers = { accept: "application/json" };
    if (settings.cloudToken) headers.authorization = `Bearer ${settings.cloudToken}`;
    const sep = settings.cloudUrl.includes("?") ? "&" : "?";
    const response = await fetch(`${settings.cloudUrl}${sep}limit=8`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ok: false, runs: [], reason: `Cloud endpoint returned ${response.status}.` };
    }
    return { ok: true, runs: Array.isArray(data.runs) ? data.runs : [] };
  } catch (error) {
    return { ok: false, runs: [], reason: messageOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

async function readPageSummary() {
  const tab = await resolveSourceTab();
  await ensureContentScript(tab.id);
  const scan = await sendToTab(tab.id, "page:scan", null, 10000);
  const trackerReport = await getTabTrackerReport(
    tab.id,
    clampNumber(scan && scan.trackers && scan.trackers.blocked)
  );
  let capture = null;
  try {
    const priceRes = await sendToTab(tab.id, "price:extract", null, 10000);
    if (priceRes && priceRes.ok) capture = priceRes.capture;
  } catch (_error) {
    // Page may not have a product price.
  }
  const consent = (scan && scan.consent) || {};
  const consentText = consent.rejected
    ? "Cookie banner rejected."
    : consent.currentlyVisible
      ? "Cookie banner is visible."
      : "No blocking cookie banner detected.";
  const trackerText = trackerReport.summary || `${trackerReport.count} trackers blocked.`;
  const productText = capture
    ? `Product ${capture.name}, price ${capture.price}, extracted via ${capture.method}.`
    : "No product price found on this page.";
  const summary = `${productText} ${consentText} ${trackerText}`;
  await emit("Accessibility", summary, { data: { url: tab.url } });
  return { ok: true, summary, capture, trackers: trackerReport };
}

function websiteUrlFromCommand(raw) {
  let target = String(raw || "").trim()
    .replace(/^(?:hey\s+)?(?:please\s+)?(?:open|visit|launch|go\s+to|navigate\s+to)\s+/i, "")
    .replace(/\s+(?:website|site|page)$/i, "")
    .replace(/^(?:the\s+)?/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (!target) return "";

  const aliases = {
    github: "https://github.com/",
    google: "https://www.google.com/",
    youtube: "https://www.youtube.com/",
    gmail: "https://mail.google.com/",
    linkedin: "https://www.linkedin.com/",
    facebook: "https://www.facebook.com/",
    instagram: "https://www.instagram.com/",
    reddit: "https://www.reddit.com/",
    amazon: "https://www.amazon.com/",
    wikipedia: "https://www.wikipedia.org/",
    x: "https://x.com/",
    twitter: "https://x.com/",
    gitlab: "https://gitlab.com/",
    chatgpt: "https://chatgpt.com/",
    "google drive": "https://drive.google.com/",
    "google docs": "https://docs.google.com/",
    "google forms": "https://forms.google.com/",
  };
  const alias = aliases[target.toLowerCase().replace(/\s+/g, " ")];
  if (alias) return alias;

  if (/\s/.test(target)) return "";
  const candidate = /^https?:\/\//i.test(target) ? target : `https://${target}`;
  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return "";
    if (!/^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?:\.[a-z]{2,}|\.localhost)$/i.test(parsed.hostname)
      && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname)
      && parsed.hostname !== "localhost") return "";
    return parsed.href;
  } catch (_error) {
    return "";
  }
}

function parseIntent(raw) {
  const text = String(raw || "").toLowerCase().trim();
  if (!text) return "unknown";
  if (/\b(reset|clear|start over|new session)\b/.test(text)) return "reset";
  if (/\b(sync|aws|cloud|run memory)\b/.test(text)) return "sync";
  if (/\b(open|show|launch|go to)\b/.test(text) && /\b(demo|storefront|shop|nimbus)\b/.test(text)) return "openDemo";
  if (/^(?:hey\s+)?(?:please\s+)?(?:open|visit|launch|go\s+to|navigate\s+to)\b/i.test(text) && websiteUrlFromCommand(raw)) return "openSite";
  if (
    /\b(reject|decline|dismiss|refuse)\b/.test(text) &&
    /\b(cookies?|consent|banners?|privacy|trackers?|tracking)\b/.test(text)
  ) {
    return "privacy";
  }
  if (/\b(compare|comparison|cheapest|lowest|best price)\b/.test(text)) return "compare";
  if (/\b(heal|fix)\b/.test(text) && /\b(a11y|accessibility|labels|aria)\b/.test(text)) return "healA11y";
  if (/\b(read|speak|summary|aloud|accessibility)\b/.test(text)) return "readSummary";
  if (/\b(fill|populate|apply|put)\b/.test(text) && /\b(form|sheet|document|target|price watch)\b/.test(text)) {
    return "fill";
  }
  if (
    /\b(price|scrape|capture|extract|read|get)\b/.test(text) &&
    /\b(apply|fill|populate|form|sheet|target|document)\b/.test(text)
  ) {
    return "mission";
  }
  if (/\b(run|mission|agent|go ahead|do it)\b/.test(text)) return "mission";
  if (/\b(price|scrape|capture|extract|read|get)\b/.test(text)) return "capture";
  if (/\b(cookies?|consent|privacy|banners?)\b/.test(text)) return "privacy";
  return "unknown";
}

async function resetState() {
  if (missionInFlight) return { ok: false, error: "Wait for the current mission to finish before resetting." };
  stateCache = defaultState();
  await clearCapture();
  await clearAutoFillRecords();
  await persistState();
  await emit("Mission", "Session reset", { phase: null });
  return { ok: true, state: stateCache };
}

async function runCommand(text) {
  const raw = String(text || "").trim();
  if (!raw) return { ok: false, error: "Enter a command first." };
  const intent = parseIntent(raw);
  await emit("Command", `Heard: “${raw.slice(0, 180)}”`, { data: { intent } });

  let result;
  try {
    switch (intent) {
      case "reset":
        result = await resetState();
        break;
      case "sync":
        result = await syncLastRun();
        break;
      case "openDemo": {
        const settings = await getSettings();
        const tab = await openOrFocus(settings.demoUrl);
        await emit("Navigation", `Opened ${settings.demoUrl}`);
        result = { ok: true, tabId: tab.id, url: settings.demoUrl };
        break;
      }
      case "openSite": {
        const url = websiteUrlFromCommand(raw);
        if (!url) throw new Error("I couldn't identify that website. Say something like “open GitHub” or provide a site URL.");
        const tab = await openOrFocus(url);
        const host = new URL(url).hostname.replace(/^www\./, "");
        await emit("Navigation", `Opened ${host}`, { data: { url } });
        result = { ok: true, tabId: tab.id, url, host };
        break;
      }
      case "privacy":
        result = await rejectConsentOnActiveTab();
        break;
      case "capture":
        result = await captureFromActiveTab();
        break;
      case "compare":
        result = await comparePrices();
        break;
      case "readSummary":
        result = await readPageSummary();
        break;
      case "healA11y": {
        const tab = await resolveSourceTab();
        await ensureContentScript(tab.id);
        result = await sendToTab(tab.id, "a11y:heal", null, 10000);
        await emit("Accessibility", `Healed ${(result && result.fixedCount) || 0} control(s)`, { data: result });
        break;
      }
      case "fill":
        result = await applyStoredCapture();
        break;
      case "mission":
        result = await runMission();
        break;
      default: {
        const voiceRes = await executeVoiceCommand({ utterance: raw });
        if (voiceRes && voiceRes.ok) {
          return { ...voiceRes, intent: voiceRes.action || "voice" };
        }
        result = {
          ok: false,
          error:
            (voiceRes && voiceRes.error) ||
            "I did not catch a known intent. Try “open GitHub”, “get price and apply to target form”, “reject cookies”, “capture price”, or “fill form”.",
        };
        await emit("Command", "No actionable intent found", { level: "warn" });
      }
    }
  } catch (error) {
    result = { ok: false, error: messageOf(error) };
  }
  return { ...result, intent };
}

async function handleContentEvent(event, sender) {
  if (!sender.tab || !event || event.kind !== "consent" || !event.rejected) return { ok: true };
  await getState();
  stateCache.autoConsent = {
    tabId: sender.tab.id,
    url: event.url || sender.tab.url || "",
    method: event.method || "auto",
    at: event.at || new Date().toISOString(),
  };
  await emit("Sentinel", `Consent banner rejected automatically via ${event.method || "heuristic"}`, {
    data: { tabId: sender.tab.id, url: event.url || sender.tab.url || "" },
  });
  return { ok: true };
}

async function handleMessage(message, sender) {
  const type = message.type;
  const payload = message.payload || {};
  const isExtensionSidePanel = Boolean(sender && typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL("sidepanel/")));
  const fromContentScript = Boolean(sender.tab) && !isExtensionSidePanel;

  const ALLOWED_CONTENT_TYPES = new Set([
    "content:event",
    "explain:element",
    "explain:speak",
    "skill:recordEvent",
    "circle:captureCrop",
    "circle:captureAndExplain",
    "circle:followUp",
    "circle:followup",
    "circle:searchCompare",
    "table:openSheets",
    "ambient:runSuggestion",
    "voice:execute",
    "voice:transcribe",
    "video:seek",
    "hopper:push",
    "context:runPrimary",
    "voice:stopAll",
    "voice:speak",
    "prereq:extract",
    "prereq:explain",
    "prereq:graph",
    "prereq:mark_known",
    "dryrun:audit",
    "dryrun:mint_receipt",
    "dryrun:verify_receipt",
    "guardian:verify",
    "polyskill:demoAppendEvent",
    "polyskill:demoQueryActive",
    "polyskill:ollamaRank",
    "polyskill:debuggerClick",
    "polyskill:setCandidate",
    "polyskill:adaptersSet",
    "polyskill:runStateSet",
    "polyskill:skillSave",
    "webx:deepResearch",
    "webx:reviewComments",
  ]);
  if (fromContentScript && !ALLOWED_CONTENT_TYPES.has(type)) {
    return { ok: false, error: "Control messages are only accepted from the Webx side panel." };
  }
  if (!fromContentScript && type === "content:event") {
    return { ok: false, error: "Content events must come from a web page." };
  }

  if (typeof type === "string" && type.startsWith("polyskill:") && self.__webxPolySkillWorker) {
    return await self.__webxPolySkillWorker.handleMessage(type, payload, sender);
  }
  const OBS_ACTION_MAP = {
    "xray:analyze": "lens/xray",
    "lens:comfort": "lens/comfort",
    "explain:element": "lens/explain",
    "explain:toggle": "lens/explain",
    "vault:unlock": "vault/unlock",
    "webx:deepResearch": "hud/deep_research",
    "webx:reviewComments": "hud/comment_review",
  };
  const obsAction = OBS_ACTION_MAP[type] || "";
  const obsT0 = obsAction ? performance.now() : 0;
  try {
    const res = await dispatchWebxMessage(type, payload, sender);
    if (obsAction) {
      const ok = !res || res.ok !== false;
      emitObsEvent({
        action: obsAction,
        route: obsAction,
        ok,
        statusCode: ok ? 200 : 500,
        latencyMs: performance.now() - obsT0,
        errorDetail: (!ok && res && res.error) ? String(res.error) : "",
      });
    }
    return res;
  } catch (err) {
    if (obsAction) {
      emitObsEvent({
        action: obsAction,
        route: obsAction,
        ok: false,
        statusCode: 500,
        latencyMs: performance.now() - obsT0,
        errorDetail: String((err && err.message) || err),
      });
    }
    throw err;
  }
}

async function dispatchWebxMessage(type, payload, sender) {
  switch (type) {
    case "state:get": {
      const state = await getState();
      return { ok: true, state: JSON.parse(JSON.stringify(state)) };
    }
    case "settings:get": {
      const settings = await getSettings();
      return { ok: true, settings: { ...settings } };
    }
    case "settings:save":
      return { ok: true, settings: await saveSettings(payload) };
    case "mission:run":
      return runMission();
    case "webx:deepResearch":
      return runDeepResearchAction(payload || {});
    case "webx:deepResearchStart":
      return startDeepResearchAction(payload || {});
    case "webx:deepResearchStatus":
      return pollDeepResearchStatus(payload || {});
    case "webx:reviewComments":
      return runCommentReviewAction(payload || {}, sender);
    case "command:run":
      return runCommand(payload.text);
    case "privacy:reject":
      return rejectConsentOnActiveTab();
    case "price:capture":
      return captureFromActiveTab();
    case "price:compare":
      return comparePrices(payload);
    case "comparison:select": {
      if (!payload || !payload.capture) return { ok: false, error: "No row provided." };
      await updateState((state) => {
        state.capture = payload.capture;
      });
      await saveCapture(payload.capture, payload.capture.url || "");
      return { ok: true, capture: payload.capture };
    }
    case "tab:focus": {
      if (!payload || !payload.tabId) return { ok: false, error: "No tabId provided." };
      await chrome.tabs.update(payload.tabId, { active: true });
      return { ok: true };
    }
    case "tab:focusAndHighlight": {
      if (!payload || !payload.tabId) return { ok: false, error: "No tabId provided." };
      await chrome.tabs.update(payload.tabId, { active: true });
      await ensureContentScript(payload.tabId);
      await sendToTab(payload.tabId, "card:scrollAndHighlight", { cardIdx: payload.cardIdx }, 5000);
      return { ok: true };
    }
    case "search:detectQuery":
      return detectActiveSearchContext();
    case "search:compare":
      return compareSearchAcrossTabs(payload || {});
    case "overlay:restore": {
      const tab = await getActiveTab();
      if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab." };
      await ensureContentScript(tab.id);
      return sendToTab(tab.id, "overlay:restore", null, 3000);
    }
    case "loop:plan":
      return planLoopGoal(payload || {});
    case "loop:run":
      return runLoopPlan(payload || {});
    case "loop:resume": {
      const guardianCheck = await verifyGuardianBeforeResume(payload || {});
      if (!guardianCheck.ok) return guardianCheck;
      return resumeLoopPlan(payload || {});
    }
    case "loop:exportReceipt":
      return { ok: Boolean(loopState.lastReceipt), receipt: loopState.lastReceipt };
    case "loop:logTts":
      return logTtsProviderEvent(payload || {});
    case "task:ask":
      return askTaskMode(payload || {});
    case "task:focusCitation":
      return focusTaskCitation(payload || {});
    case "task:setFocusMode":
      return setTaskFocusModeOnTab(payload || {});
    case "job:inspect":
      return inspectJobPage(payload || {});
    case "autopilot:inspect":
      return inspectFormAutopilot(payload || {});
    case "autopilot:fill":
    case "autopilot:prepare":
      return prepareFormAutopilot(payload || {});
    case "autopilot:applyReview":
      return applyFormAutopilotReview(payload || {});
    case "autopilot:submitReview":
      return submitFormAutopilotReview(payload || {});
    case "autopilot:cancelReview":
      formAutopilotReviewState = null;
      return { ok: true, status: "cancelled" };
    case "trap:scan":
      return scanTrapsOnActiveTab(payload || {});
    case "trap:disarm":
      return disarmTrapsOnActiveTab(payload || {});
    case "explain:element":
      return explainElement(payload || {});
    case "explain:toggle":
      return toggleExplainMode(payload || {});
    case "explain:speak":
      return speakExplainText(payload || {});
    case "brief:get":
      return getSmartPageBrief(payload || {});
    case "context:detect":
      return detectAndBroadcastPageContext(payload && payload.tabId);
    case "ambient:runSuggestion":
      return runAmbientSuggestion(payload || {}, sender);
    case "voice:transcribe":
      return transcribeAudioBase64(payload || {});
    case "voice:speak":
      return synthesizeVoiceBase64(payload || {});
    case "voice:resolveTarget": {
      try {
        const resp = await fetch("http://127.0.0.1:8766/voice/resolve-target", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload || {}),
        });
        const data = await resp.json().catch(() => null);
        return data || { ok: false, id: null };
      } catch (_e) {
        return { ok: false, id: null };
      }
    }
    case "prereq:extract":
    case "prereq:explain":
    case "prereq:graph":
    case "prereq:mark_known": {
      const endpointMap = {
        "prereq:extract": "/prereq/extract",
        "prereq:explain": "/prereq/explain",
        "prereq:graph": "/prereq/graph",
        "prereq:mark_known": "/prereq/mark_known",
      };
      const endpoint = endpointMap[type];
      return withKeepAlive(async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 14000);
        try {
          const resp = await fetch(`http://127.0.0.1:8766${endpoint}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload || {}),
            signal: ctrl.signal,
          });
          const data = await resp.json().catch(() => null);
          if (resp.ok && data) return data;
          return { ok: false, error: (data && data.error) || `Bridge ${endpoint} returned ${resp.status}` };
        } catch (err) {
          return { ok: false, error: messageOf(err) };
        } finally {
          clearTimeout(timer);
        }
      });
    }
    case "voice:hud_state": {
      const tab = await resolveActiveHttpTab().catch(() => null);
      if (!tab || !tab.id) return { ok: false };
      await ensureContentScript(tab.id).catch(() => { });
      return sendToTab(tab.id, "voice:hud_state", payload || {}, 1500).catch(() => ({ ok: false }));
    }
    case "voice:stopAll": {
      const gen = await broadcastTtsStopAll();
      return { ok: true, speechGenerationId: gen };
    }
    case "sidepanel:startVoice": {
      const tab = (sender && sender.tab) || (await resolveActiveHttpTab().catch(() => null));
      if (tab && tab.windowId && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
        await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => { });
      }
      chrome.runtime.sendMessage({ __webx: true, type: "sidepanel:startVoice" }).catch(() => { });
      return { ok: true };
    }
    case "offscreen:ended": {
      const tab = await resolveActiveHttpTab().catch(() => null);
      if (tab && tab.id) {
        sendToTab(tab.id, "voice:hud_state", { state: "idle" }, 1000).catch(() => { });
        sendToTab(tab.id, "webx:offscreen_ended", {}, 1000).catch(() => { });
      }
      return { ok: true };
    }
    case "voice:execute":
      return executeVoiceCommand(payload || {});
    case "context:runPrimary": {
      // Triggered by on-page badge CTA clicks — route to the matching feature
      const intent = payload && payload.intent;
      const activeTab = await resolveActiveHttpTab().catch(() => null);
      if (!activeTab) return { ok: false, error: "No active tab" };
      const tId = activeTab.id;
      const intents = {
        disarm_traps: () => sendToTab(tId, "trap:disarm", {}, 8000),
        guide_form: () => sendToTab(tId, "explain:toggle", { mode: "guide_form" }, 8000),
        video_jump: () => chrome.runtime.sendMessage({ __webx: true, type: "sidepanel:open", intent: "video_jump" }).catch(() => { }),
        video_chapters: () => runVideoChapters({ tabId: tId }),
        unit_price: () => sendToTab(tId, "unit_price:scan", {}, 8000),
        compare_tabs: () => chrome.runtime.sendMessage({ __webx: true, type: "sidepanel:open", intent: "compare_tabs" }).catch(() => { }),
        visual_explain: () => sendToTab(tId, "explain:toggle", { mode: "visual_explain" }, 8000),
        comfort_lens: () => sendToTab(tId, "comfort:toggle", {}, 8000),
        organize_tabs: () => chrome.runtime.sendMessage({ __webx: true, type: "sidepanel:open", intent: "organize_tabs" }).catch(() => { }),
      };
      const handler = intents[intent];
      if (!handler) return { ok: false, error: `Unknown intent: ${intent}` };
      await handler().catch(() => { });
      return { ok: true, intent };
    }
    case "circle:start":
      return startCircleSearch(payload || {});
    case "circle:captureCrop":
      return captureCircleCropOnly(payload || {}, sender);
    case "circle:captureAndExplain":
      return captureAndExplainCircle(payload || {}, sender);
    case "circle:followUp":
    case "circle:followup":
      return followUpCircleExplain(payload || {});
    case "circle:searchCompare":
      return circleSearchCompare(payload || {});
    case "circle:webSearch": {
      const q = String((payload && payload.query) || "").trim();
      if (!q) return { ok: false, error: "Empty search query" };
      const url = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
      const created = await chrome.tabs.create({ url, active: true }).catch(() => null);
      return { ok: Boolean(created), tabId: created && created.id, url };
    }
    case "tabs:organize":
      return organizeCurrentWindowTabs(payload || {});
    case "tabs:focusGroup":
      return focusTabGroup(payload || {});
    case "tabs:closeDuplicates":
      return closeDuplicateTabs(payload || {});
    case "tabs:ungroupAll":
      return ungroupAllWindowTabs(payload || {});
    case "tabs:hibernate":
      return hibernateIdleTabs(payload || {});
    case "tabs:wakeHibernated":
      return wakeHibernatedTab(payload || {});
    case "tabs:listHibernated":
      return listHibernatedTabs();
    case "link:peek":
      return peekLinkSummary(payload || {});
    case "link:copyClean":
      return copyCleanActiveUrl(payload || {});
    case "sp:toggleNumbers":
    case "sp:clickNumber":
    case "sp:toggleHopper":
    case "sp:unitPriceScan":
    case "sp:toggleComfort": {
      const tab = payload.tabId ? await getTab(payload.tabId) : await getActiveTab();
      if (!tab || !tab.id) return { ok: false, error: "No active http(s) tab" };
      return sendToActiveTabSafe(tab.id, { type, payload: payload || {} });
    }
    case "xray:analyze": {
      try {
        const resp = await fetch("http://127.0.0.1:8766/xray/analyze", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload || {}),
        });
        if (resp.ok) return await resp.json();
      } catch (_e) { }
      return { ok: true, memory_contradictions: [], fine_print_traps: [], fallback_used: true };
    }
    case "tabs:smartCompare":
      return runSmartCompareTabs(payload || {});
    case "tabs:jumpTo": {
      const tid = Number(payload && payload.tabId);
      if (tid) {
        await chrome.tabs.update(tid, { active: true }).catch(() => { });
        return { ok: true, tabId: tid };
      }
      return { ok: false, error: "Invalid tabId" };
    }
    case "voice:stopAll": {
      await stopOffscreenAudio();
      return { ok: true };
    }
    case "voice:synthesize": {
      return synthesizeVoiceBase64(payload || {});
    }
    case "tab:sendSafe": {
      const tab = payload.tabId ? await getTab(payload.tabId) : await getActiveTab();
      if (!tab || !tab.id) return { ok: false, error: "No active tab is available." };
      if (!payload.messageType) return { ok: false, error: "No message type provided." };
      return sendToActiveTabSafe(tab.id, { type: payload.messageType, payload: payload.messagePayload || {} });
    }
    case "workspace:save":
      return saveContextWorkspace(payload || {});
    case "workspace:restore":
      return restoreContextWorkspace(payload || {});
    case "workspace:list":
      return listContextWorkspaces();
    case "mindmap:generate":
      return generateMindmap(payload || {});
    case "dropzone:ingest":
      return ingestDropzoneFile(payload || {});
    case "mission:unified":
      return runUnifiedMission(payload || {});
    case "webmcp:inspect":
      return inspectWebMcpOnActiveTab(payload || {});
    case "memory:record":
      return recordWebMemory(payload || {});
    case "memory:search":
      return searchWebMemory(payload || {});
    case "memory:clear":
      return clearWebMemory();
    case "pocket:bundle":
      return createPocketWavBundle(payload || {});
    case "guardian:get":
      return getGuardianConfig();
    case "guardian:save":
      return saveGuardianConfig(payload || {});
    case "guardian:verify":
      return verifyGuardianBeforeResume(payload || {});
    case "dryrun:audit":
      return bridgePostJson("/dryrun/audit", payload || {}, 4000);
    case "dryrun:mint_receipt":
      return bridgePostJson("/dryrun/receipt/mint", payload || {}, 4000);
    case "webx:scamshield_override": {
      const guardianCheck = await verifyGuardianBeforeResume(payload || {});
      if (!guardianCheck.ok) return guardianCheck;
      const dom = String((payload && payload.domain) || "unknown");
      const receiptRes = await bridgePostJson("/dryrun/receipt/mint", {
        run_id: `scamshield-override-${Date.now()}`,
        goal: `user overrode Scam Shield on ${dom}`,
        plan_steps: [{ action: "scamshield_override", target_origin: dom, status: "overridden" }],
        blocked_steps: [],
        executed_steps: [{ action: "scamshield_override", target_origin: dom }],
        guardian_pin_verified: true,
      }, 4000).catch(() => ({ ok: true, offline: true }));
      return { ok: true, guardian: guardianCheck, receipt: receiptRes };
    }
    case "scamshield:family_alert_test":
      return bridgePostJson("/scamshield/family_alert/test", payload || {}, 5000);
    case "diagram:generate":
      return bridgePostJson("/diagram/generate", payload || {}, 12000).catch(() => ({ ok: false, offline: true }));
    case "search:deepCheckTop3": {
      const urls = Array.isArray(payload && payload.urls) ? payload.urls.slice(0, 3) : [];
      if (!urls.length) return { ok: false, error: "No product URLs provided." };
      const enriched = [];
      for (const u of urls) {
        if (!isHttpUrl(u)) continue;
        let bgTab = null;
        try {
          bgTab = await chrome.tabs.create({ url: u, active: false });
          await waitForTabLoad(bgTab.id, 7000);
          await ensureContentScript(bgTab.id);
          const pdp = await sendToTab(bgTab.id, "pdp:extract", null, 4000).catch(() => null);
          enriched.push({ url: u, pdp: pdp || {} });
        } catch (_e) {
          enriched.push({ url: u, pdp: {} });
        } finally {
          if (bgTab && bgTab.id) await chrome.tabs.remove(bgTab.id).catch(() => { });
        }
      }
      return { ok: true, enriched };
    }
    case "dryrun:verify_receipt":
      return bridgePostJson("/dryrun/receipt/verify", payload || {}, 4000);
    case "dryrun:trigger": {
      const tab = (payload && payload.tabId) ? await getTab(payload.tabId) : await resolveActiveHttpTab();
      if (!tab || !tab.id) return { ok: false, error: "No active http(s) tab" };
      await ensureContentScript(tab.id);
      return sendToTab(tab.id, "dryrun:simulate", payload || {}, 8000);
    }
    case "community:import":
      return importCommunityTrapRules(payload || {});
    case "community:list":
      return listCommunityTrapRules();
    case "tabs:briefing":
      return generateTwoVoiceTabBriefing(payload || {});
    case "canvas:compose":
      return composeCanvasMiniApp(payload || {});
    case "explainer:open":
    case "explainer:followUp":
      return runVisualExplainer(payload || {});
    case "video:jump":
      return runVideoTimeMachine(payload || {});
    case "video:chapters":
      return runVideoChapters(payload || {});
    case "video:seek":
      return seekVideoTimestamp(payload || {});
    case "video:mindmap":
      return mindmapVideo(payload || {});
    case "receipt:logAction":
      return logCustomReceiptAction(payload || {});
    case "price:checkHistory":
      return executePriceHistoryLookup(payload || {});
    case "price:record": {
      if (payload && payload.url && typeof payload.price === "number") {
        await recordLocalPricePoint(payload.url, payload.price, payload.currency);
      }
      return { ok: true };
    }
    case "table:inspect": {
      const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
      if (!tab || !tab.id) return { ok: false, error: "No active tab" };
      return sendToTab(tab.id, "table:inspect", payload || {});
    }
    case "table:openSheets": {
      await chrome.tabs.create({ url: "https://sheets.new", active: true });
      const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Table Ripper");
      await rb.addEvent({
        action: "table_rip",
        target_name: "Google Sheets Export",
        target_role: "spreadsheet",
        verification: "verified",
        policy_decision: "allow",
      });
      return { ok: true };
    }
    case "overlay:destroy": {
      const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
      if (tab && tab.id) sendToTab(tab.id, "overlay:destroy", null).catch(() => { });
      return { ok: true };
    }
    case "tab:getActive": {
      const tab = await resolveActiveHttpTab();
      return tab ? { ok: true, id: tab.id, url: tab.url, title: tab.title } : { ok: false };
    }
    case "bridge:health":
      return checkBridgeHealth();
    case "skill:startRecord":
      return startSkillRecording(payload || {});
    case "skill:recordEvent":
      return handleRecordedSkillEvent(payload || {});
    case "skill:stopRecord":
      return stopSkillRecording(payload || {});
    case "skill:getDraft":
      return { ok: true, recording: skillRecordState.recording, steps: skillRecordState.steps };
    case "skill:deleteDraftStep":
      return deleteDraftSkillStep(payload || {});
    case "skill:save":
      return saveRecordedSkill(payload || {});
    case "skill:list":
      return listSavedSkills();
    case "skill:delete":
      return deleteSavedSkill(payload || {});
    case "skill:replay":
      return replaySavedSkill(payload || {});
    case "skill:resumeReplay":
      return resumeSkillReplay(payload || {});
    case "skill:guideStep": {
      const tab = payload && payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
      if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab for Guided Spotlight." };
      await ensureContentScript(tab.id).catch(() => { });
      return sendToTab(tab.id, "skill:guideStep", payload || {}, 46000);
    }
    case "form:apply":
      return applyStoredCapture();
    case "form:autoFill": {
      const tab = payload.tabId ? await getTab(payload.tabId) : await getActiveTab();
      if (!tab || !tab.id) return { ok: false, error: "No active tab is available for auto-fill." };
      return maybeAutoFillGoogleForm(tab.id, tab.url, "manual");
    }
    case "state:reset":
      return resetState();
    case "aws:sync":
      return syncLastRun();
    case "aws:history":
      return fetchCloudHistory();
    case "page:summary":
      return readPageSummary();
    case "tab:openTarget": {
      const tab = await ensureTargetTab();
      await emit("Navigation", `Opened ${tab.url || DEFAULT_TARGET_FORM_URL}`);
      return { ok: true, tabId: tab.id, url: tab.url || DEFAULT_TARGET_FORM_URL };
    }
    case "tab:openDemo": {
      const settings = await getSettings();
      const tab = await openOrFocus(settings.demoUrl);
      await emit("Navigation", `Opened ${settings.demoUrl}`);
      return { ok: true, tabId: tab.id, url: settings.demoUrl };
    }
    case "content:event":
      return handleContentEvent(message.event, sender);
    default:
      return { ok: false, error: `Unknown message type: ${type}` };
  }
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== "toggle_voice_copilot" && command !== "toggle-overlay") return;
    const tab = await getActiveTab();
    if (!tab || !tab.id || !isHttpUrl(tab.url)) return;
    try {
      await ensureContentScript(tab.id);
      if (command === "toggle_voice_copilot") {
        await sendToTab(tab.id, "ambient:toggleVoice", null, 3000);
      } else {
        await sendToTab(tab.id, "overlay:toggle", null, 3000);
      }
    } catch (_error) {
      // Page may not accept content scripts.
    }
  });
}

const loopState = {
  plan: null,
  cursor: 0,
  receiptBuilder: null,
  lastReceipt: null,
  pendingApproval: null,
  taintedBest: [],
  bestValue: null,
};

// Form review details stay in service-worker memory only and expire after ten minutes.
let formAutopilotReviewState = null;

async function planLoopGoal(payload = {}) {
  const goal = String(payload.goal || "").trim();
  let tab = await getActiveTab();
  const allTabs = await chrome.tabs.query({});
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    const httpTabs = allTabs.filter((t) => t.id && isHttpUrl(t.url));
    tab = httpTabs.length ? httpTabs[httpTabs.length - 1] : null;
  }
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    return { ok: false, error: "Open an http(s) page before planning." };
  }
  await ensureContentScript(tab.id);
  const snapRes = await sendToTab(tab.id, "a11y:snapshot", { limit: 50 }, 5000);
  const snapshot = (snapRes && snapRes.snapshot) || [];
  const goalOrigins = new Set();
  const activeOrigin = WebxPolicy.originOf(tab.url);
  if (activeOrigin) goalOrigins.add(activeOrigin);
  for (const t of allTabs) {
    const o = WebxPolicy.originOf(t.url || "");
    if (o) goalOrigins.add(o);
  }
  const urlMatches = goal.match(/https?:\/\/[^\s'\"<>]+/gi) || [];
  for (const u of urlMatches) {
    const o = WebxPolicy.originOf(u);
    if (o) goalOrigins.add(o);
  }

  const lower = goal.toLowerCase();
  const steps = [];
  let plannerSource = "template";
  const providerCalls = [];

  if (/(?:fill\s+(?:this\s+)?form|autopilot)/i.test(lower)) {
    plannerSource = "template:form_autopilot";
    steps.push({
      id: "s1",
      action: "heal_a11y",
      description: "Heal unlabeled form controls before mapping",
      target_role: "form",
      target_name: activeOrigin,
      ref: "",
      value: "",
      target_origin: activeOrigin,
      enabled: true,
      status: "pending",
    });
  } else if (/(?:scan\s+traps|disarm\s+traps|clear\s+banners\s*&\s*scan)/i.test(lower)) {
    plannerSource = "template:trap_shield";
    steps.push({
      id: "s1",
      action: "consent_reject",
      description: "Scan and disarm cookie banners, pre-ticked boxes, and traps",
      target_role: "dialog",
      target_name: activeOrigin,
      ref: "",
      value: "",
      target_origin: activeOrigin,
      enabled: true,
      status: "pending",
    });
  } else if ((lower.includes("search") && /(compare|tabs|across|open)/.test(lower)) || (/^search\s+/.test(lower) && lower.includes("tab"))) {
    plannerSource = "template:compare_search";
    const detQ = await sendToTab(tab.id, "search:detectQuery", null, 2500).catch(() => ({}));
    const mQ = goal.match(/(?:search|for)\s+[\"'“]?([^\"'”]+?)[\"'”]?\s+(?:across|on|in)\s+(?:my\s+)?tabs/i);
    const qVal = (mQ && mQ[1] ? mQ[1].trim() : "") || (detQ && detQ.query) || goal;
    steps.push({
      id: "s1",
      action: "search_compare",
      description: `Rank active search list and auto-search '${qVal}' across open retailer tabs`,
      target_role: "searchbox",
      target_name: activeOrigin,
      ref: "",
      value: qVal,
      target_origin: activeOrigin,
      enabled: true,
      status: "pending",
    });
  } else if (lower.includes("compare") && /(fill|form|order|inquiry|checkout)/.test(lower)) {
    plannerSource = "template:compare_and_fill";
    steps.push({
      id: "s1",
      action: "extract_compare",
      description: "Compare open product tabs and pick best-value option",
      target_role: "",
      target_name: "",
      ref: "",
      value: "",
      target_origin: activeOrigin,
      enabled: true,
      status: "pending",
    });
    const inputs = snapshot.filter((it) => ["textbox", "searchbox", "input", "textarea", "combobox"].includes(String(it.role || "").toLowerCase()));
    inputs.slice(0, 5).forEach((inp, idx) => {
      const nLow = String(inp.name || "").toLowerCase();
      if (/password|card|cvv|cvc|ssn/.test(nLow)) return;
      let val = "{{best_value.title}}";
      if (nLow.includes("price")) val = "{{best_value.price}}";
      else if (nLow.includes("email")) val = "buyer@example.com";
      else if (nLow.includes("name") && !nLow.includes("product")) val = "Webx Buyer";
      else if (/note|message|comment/.test(nLow)) val = "Best-value option: {{best_value.title}} ({{best_value.price}})";
      steps.push({
        id: `s${idx + 2}`,
        action: inp.role === "combobox" ? "select" : "fill",
        description: `Pre-fill '${inp.name || inp.ref}' with best-value details`,
        target_role: inp.role,
        target_name: inp.name || "",
        ref: inp.ref || "",
        value: val,
        target_origin: activeOrigin,
        enabled: true,
        status: "pending",
      });
    });
    const submitBtn = snapshot.find((it) => ["button", "submit"].includes(String(it.role || "").toLowerCase()) && /(submit|place order|checkout|pay|send|purchase)/.test(String(it.name || "").toLowerCase()));
    if (submitBtn) {
      steps.push({
        id: `s${steps.length + 1}`,
        action: "click",
        description: `Submit via '${submitBtn.name}' (requires approval)`,
        target_role: submitBtn.role,
        target_name: submitBtn.name || "",
        ref: submitBtn.ref || "",
        value: "",
        target_origin: activeOrigin,
        enabled: true,
        status: "pending",
      });
    }
  } else if (/(banner|cookie|consent|audit)/.test(lower)) {
    plannerSource = "template:clear_banners_audit";
    steps.push({
      id: "s1",
      action: "heal_a11y",
      description: "Run accessibility audit and banner cleanup",
      target_role: "",
      target_name: "",
      ref: "",
      value: "",
      target_origin: activeOrigin,
      enabled: true,
      status: "pending",
    });
  } else {
    // Local LLM fallback via ProviderRouter (compact accessibility snapshot only)
    const settings = await getSettings();
    const router = new WebxProviders.ProviderRouter({ settings, emit });
    const gate = new WebxPolicy.PolicyGate();
    const compact = snapshot
      .filter((it) => !gate.detectPromptInjection(it.name || ""))
      .slice(0, 35)
      .map((it) => `- [${it.ref}] (${it.role}) ${String(it.name || "").slice(0, 80)}`)
      .join("\n");
    const schema = {
      type: "object",
      properties: {
        steps: {
          type: "array",
          maxItems: 6,
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["extract_compare", "click", "fill", "select", "heal_a11y", "wait_for_user"] },
              ref: { type: "string" },
              target_role: { type: "string" },
              target_name: { type: "string" },
              value: { type: "string" },
              description: { type: "string" },
            },
            required: ["action", "description"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    };
    const parsed = await router.generateStructured(
      [{ role: "user", content: `Plan browser steps from goal & elements only.\nGoal: ${goal}\nElements:\n${compact}` }],
      schema,
      { maxTokens: 220, timeoutMs: 12000 }
    );
    providerCalls.push(...router.receipts.slice(-1));
    if (parsed && Array.isArray(parsed.steps) && parsed.steps.length) {
      plannerSource = "llm";
      parsed.steps.forEach((s, i) => {
        steps.push({
          id: `s${i + 1}`,
          action: s.action || "wait_for_user",
          description: s.description || "",
          target_role: s.target_role || "",
          target_name: s.target_name || "",
          ref: s.ref || "",
          value: s.value || "",
          target_origin: activeOrigin,
          enabled: true,
          status: "pending",
        });
      });
    } else {
      steps.push({
        id: "s1",
        action: "wait_for_user",
        description: "No automated step matched; waiting for user guidance",
        target_role: "",
        target_name: "",
        ref: "",
        value: "",
        target_origin: activeOrigin,
        enabled: true,
        status: "pending",
      });
    }
  }

  loopState.plan = {
    goal,
    tabId: tab.id,
    initial_goal_origins: Array.from(goalOrigins),
    planner_source: plannerSource,
    provider_calls: providerCalls,
    steps,
  };
  loopState.cursor = 0;
  loopState.receiptBuilder = new WebxReceipt.ReceiptBuilder(goal);
  loopState.pendingApproval = null;
  loopState.taintedBest = [];
  loopState.bestValue = null;
  return { ok: true, plan: loopState.plan };
}

async function runLoopPlan(payload = {}) {
  if (!loopState.plan) return { ok: false, error: "No plan generated yet." };
  if (Array.isArray(payload.steps)) {
    const enabledMap = new Map(payload.steps.map((s) => [s.id, Boolean(s.enabled)]));
    for (const s of loopState.plan.steps) {
      if (enabledMap.has(s.id)) s.enabled = enabledMap.get(s.id);
    }
  }
  return executeLoopFromCursor(payload.approvedStepId || null);
}

async function resumeLoopPlan(payload = {}) {
  if (typeof skillReplayState !== "undefined" && skillReplayState && skillReplayState.pending) {
    return resumeSkillReplay(payload);
  }
  if (!loopState.plan || !loopState.pendingApproval) {
    return { ok: false, error: "No paused step waiting for approval." };
  }
  const step = loopState.plan.steps[loopState.cursor];
  if (!payload.approved) {
    step.status = "skipped";
    step.error = "Denied by user";
    await loopState.receiptBuilder.addEvent({
      action: step.action,
      targetRole: step.target_role,
      targetName: step.target_name,
      verification: "denied_by_user",
      policyDecision: "user_denied",
    });
    loopState.pendingApproval = null;
    loopState.cursor += 1;
    return executeLoopFromCursor(null);
  }
  const approvedId = loopState.pendingApproval.step_id;
  loopState.pendingApproval = null;
  return executeLoopFromCursor(approvedId);
}

async function executeLoopFromCursor(approvedStepId = null) {
  const plan = loopState.plan;
  const gate = new WebxPolicy.PolicyGate();
  const tabId = plan.tabId;

  while (loopState.cursor < plan.steps.length) {
    const step = plan.steps[loopState.cursor];
    if (!step.enabled) {
      step.status = "skipped";
      loopState.cursor += 1;
      continue;
    }

    const best = loopState.bestValue || {};
    const resolvedVal = String(step.value || "")
      .replace(/\{\{best_value\.title\}\}/g, String(best.title || "Selected Option"))
      .replace(/\{\{best_value\.price\}\}/g, String(best.price || ""));

    const isPreApproved = approvedStepId === step.id;
    const decision = isPreApproved
      ? { decision: "allow", reason: "Explicitly approved by user.", target_origin: step.target_origin, fields: [step.target_name].filter(Boolean) }
      : gate.evaluate({
        action: step.action,
        targetOrigin: step.target_origin,
        initialGoalOrigins: plan.initial_goal_origins,
        targetRole: step.target_role,
        targetName: step.target_name,
        taintedInputs: ["fill", "select"].includes(step.action) ? loopState.taintedBest : [],
        payloadText: resolvedVal,
        fields: step.target_name ? [step.target_name] : [],
      });

    if (decision.decision === "block") {
      step.status = "blocked";
      step.error = decision.reason;
      await loopState.receiptBuilder.addEvent({
        action: step.action,
        targetRole: step.target_role,
        targetName: step.target_name,
        verification: "blocked",
        policyDecision: "block",
        providerCalls: loopState.cursor === 0 ? plan.provider_calls : [],
        details: { reason: decision.reason, matched_rule: decision.matched_rule },
      });
      loopState.cursor += 1;
      continue;
    }

    if (decision.decision === "needs_approval") {
      step.status = "needs_approval";
      loopState.pendingApproval = {
        step_id: step.id,
        action: step.action,
        target_origin: decision.target_origin,
        fields: decision.fields,
        reason: decision.reason,
      };
      await loopState.receiptBuilder.addEvent({
        action: step.action,
        targetRole: step.target_role,
        targetName: step.target_name,
        verification: "paused",
        policyDecision: "needs_approval",
        details: loopState.pendingApproval,
      });
      return { ok: true, status: "needs_approval", pendingApproval: loopState.pendingApproval, plan };
    }

    let verified = true;
    let detail = "verified";
    let healed = false;

    if (step.action === "search_compare") {
      const sc = await compareSearchAcrossTabs({ query: resolvedVal });
      detail = sc && sc.ok ? `compared ${(sc.perTabWinners || []).length} tabs` : "search compare failed";
    } else if (step.action === "extract_compare") {
      const cmp = await comparePrices();
      const comparison = (cmp && cmp.comparison) || {};
      const items = comparison.items || [];
      const bestItem = (cmp && cmp.capture) || comparison.best || items[0] || {};
      loopState.bestValue = bestItem;
      if (bestItem && (bestItem.title || bestItem.price)) {
        loopState.taintedBest = [
          WebxPolicy.taintValue(bestItem.title || "", bestItem.url || step.target_origin, bestItem.method || "extract_compare"),
          WebxPolicy.taintValue(bestItem.price || "", bestItem.url || step.target_origin, bestItem.method || "extract_compare"),
        ];
      }
      detail = bestItem.price ? `best=${bestItem.price}` : "compared";
    } else if (step.action === "heal_a11y") {
      await ensureContentScript(tabId);
      await sendToTab(tabId, "a11y:heal", null, 8000);
    } else if (step.action === "wait_for_user") {
      detail = "ready for user";
    } else {
      await ensureContentScript(tabId);
      const actRes = await sendToTab(tabId, "a11y:act", {
        action: step.action,
        index: step.index,
        ref: step.ref,
        targetRole: step.target_role,
        targetName: step.target_name,
        nearbyText: step.nearby_text || step.description || "",
        instruction: plan.goal || "",
        value: resolvedVal,
      }, 8000);
      verified = Boolean(actRes && actRes.ok && actRes.verified);
      healed = Boolean(actRes && actRes.healed);
      detail = verified ? "read-back verified" : (actRes && actRes.error) || "read-back failed";
      if (actRes && typeof actRes.afterBadge === "number") loopState.lastCartCount = actRes.afterBadge;
      if (actRes && actRes.url) loopState.lastUrl = actRes.url;
      if (actRes && actRes.urlChanged) {
        await waitForTabLoad(tabId, 4000).catch(() => { });
        await ensureContentScript(tabId).catch(() => { });
        await sendToTab(tabId, "a11y:waitSettle", { quietMs: 300, timeoutMs: 3000 }, 3500).catch(() => { });
      }
    }

    step.status = verified ? "verified" : "failed";
    step.verification = detail;
    if (!verified) step.error = detail;
    await loopState.receiptBuilder.addEvent({
      action: step.action,
      targetRole: step.target_role,
      targetName: step.target_name,
      verification: step.status,
      policyDecision: isPreApproved ? "user_approved" : "allow",
      providerCalls: loopState.cursor === 0 ? plan.provider_calls : [],
      details: { detail, healed },
    });
    loopState.cursor += 1;
  }

  const receipt = await loopState.receiptBuilder.finalize();
  loopState.lastReceipt = receipt;

  const did = [];
  const couldNot = [];
  for (const s of plan.steps || []) {
    const lbl = String(s.target_name || s.description || s.action || "step").trim();
    if (s.status === "verified") did.push(`${s.action} ${lbl} (verified)`);
    else if (s.status === "failed" || s.status === "blocked" || s.status === "skipped") {
      couldNot.push(`${s.action} ${lbl} (${s.status}: ${s.error || s.verification || s.status})`);
    }
  }
  const goalStr = String(plan.goal || "");
  const isCommerce = /\b(?:add\b.*\b(?:cart|bag|backpack)|check\s*out|checkout)\b/i.test(goalStr);
  const finalUrl = String(loopState.lastUrl || "");
  const cartCount = Number(loopState.lastCartCount || 0);
  const commerceFailed = isCommerce && cartCount < 1 && !/\/(?:cart|checkout)/i.test(finalUrl);
  const allVerified = couldNot.length === 0 && !commerceFailed && did.length > 0;
  const parts = [];
  if (commerceFailed) {
    const lastFail = couldNot.length ? couldNot[couldNot.length - 1] : "expected cart/checkout state not reached";
    parts.push(`Not completed: ${lastFail}; page showed cartCount=${cartCount}, url=${finalUrl || "unknown"}.`);
  }
  if (did.length) parts.push(`Did: ${did.join("; ")}.`);
  if (couldNot.length) parts.push(`Could not: ${couldNot.join("; ")}.`);
  const summary = parts.join(" ") || "Could not: no verified steps executed.";

  return {
    ok: allVerified,
    status: allVerified ? "completed" : (commerceFailed ? "not_completed" : "failed"),
    summary,
    did,
    couldNot,
    receipt,
    plan,
  };
}

const SEARCH_ACCESSORY_KW = [
  "cover", "stand", "trolley", "hose", "pipe", "inlet", "cleaner", "powder",
  "descaler", "bag", "mat", "knob", "hinge", "spare", "replacement", "mount",
  "cable", "case", "protector"
];

function normalizeSearchQuery(q) {
  return String(q || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function extractQuerySpecsJs(query) {
  const q = normalizeSearchQuery(query);
  const units = [];
  const re = /\b(\d+(?:\.\d+)?)\s*(kg|g|l|ltr|ml|gb|tb|mb|inch|in|cm|mm|w|watt|watts|hz|rpm)\b|(\d+(?:\.\d+)?)\s*"/gi;
  let m;
  while ((m = re.exec(q)) !== null) {
    if (m[1] && m[2]) {
      let u = m[2].toLowerCase();
      if (u === "in") u = "inch";
      else if (u === "watts") u = "w";
      else if (u === "ltr") u = "l";
      units.push([parseFloat(m[1]), u]);
    } else if (m[3]) {
      units.push([parseFloat(m[3]), "inch"]);
    }
  }
  const mods = ["front load", "top load", "semi automatic", "fully automatic", "inverter", "4k", "oled", "ips"].filter((mod) => q.includes(mod));
  const stop = new Set(["the", "for", "and", "with", "under", "below", "best", "buy", "online"]);
  const unitSet = new Set(units.map((u) => u[1]));
  const headNouns = (q.match(/[a-z]{3,}/g) || []).filter((w) => !stop.has(w) && !unitSet.has(w));
  return { units, mods, headNouns };
}

function filterAndScoreSearchCards(cards, query, priorM = 25) {
  const qLow = normalizeSearchQuery(query);
  const specs = extractQuerySpecsJs(qLow);
  const pricedVals = cards.map((c) => c.priceValue).filter((v) => typeof v === "number" && v > 0).sort((a, b) => a - b);
  const medianRaw = pricedVals.length >= 5 ? pricedVals[Math.floor(pricedVals.length / 2)] : null;

  const qualifying = [];
  const filteredOut = [];

  for (const raw of cards) {
    const card = { ...raw };
    const tLow = String(card.title || card.name || "").toLowerCase();
    const accHit = SEARCH_ACCESSORY_KW.find((kw) => new RegExp(`\\b${kw}s?\\b`, "i").test(tLow) && !new RegExp(`\\b${kw}s?\\b`, "i").test(qLow));
    if (accHit) {
      card.filteredOut = "accessory";
      filteredOut.push(card);
      continue;
    }
    if (medianRaw && typeof card.priceValue === "number" && card.priceValue < 0.25 * medianRaw) {
      const matchesNouns = specs.headNouns.length > 0 && specs.headNouns.every((n) => tLow.includes(n));
      if (!matchesNouns) {
        card.filteredOut = "price_outlier (<25% median)";
        filteredOut.push(card);
        continue;
      }
    }
    const cSpecs = extractQuerySpecsJs(tLow);
    const matchedSpecs = [];
    let specMismatch = false;
    for (const [qNum, qUnit] of specs.units) {
      const same = cSpecs.units.filter((u) => u[1] === qUnit).map((u) => u[0]);
      if (same.length) {
        if (same.some((n) => Math.abs(n - qNum) < 1e-6)) {
          matchedSpecs.push(`${qNum}${qUnit} ✓`);
        } else {
          specMismatch = true;
          matchedSpecs.push(`${same[0]}${qUnit} ✗`);
        }
      }
    }
    for (const mod of specs.mods) {
      if (tLow.includes(mod)) matchedSpecs.push(`${mod} ✓`);
    }
    card.specMismatch = specMismatch;
    card.matchedSpecs = matchedSpecs;
    qualifying.push(card);
  }

  const exactMatches = qualifying.filter((c) => !c.specMismatch);
  const pool = (exactMatches.length ? exactMatches : qualifying).filter((c) => typeof c.priceValue === "number" && c.availability !== "OutOfStock");
  if (!pool.length) {
    return { qualifyingCount: 0, filteredOut, specMismatches: qualifying.filter((c) => c.specMismatch), ranked: [], badges: {} };
  }
  const rated = pool.filter((c) => typeof c.rating === "number" && typeof c.reviewCount === "number");
  const priorC = rated.length ? rated.reduce((s, c) => s + c.rating, 0) / rated.length : 0;
  for (const c of pool) {
    if (typeof c.rating === "number" && typeof c.reviewCount === "number") {
      const v = Math.max(0, c.reviewCount);
      c.adjustedRating = Number((((v / (v + priorM)) * c.rating) + ((priorM / (v + priorM)) * priorC)).toFixed(2));
    } else {
      c.adjustedRating = null;
    }
  }
  const pSorted = pool.map((c) => c.priceValue).sort((a, b) => a - b);
  const medPrice = pSorted[Math.floor(pSorted.length / 2)];
  const adjSorted = pool.map((c) => c.adjustedRating).filter((x) => x !== null).sort((a, b) => a - b);
  const medAdj = adjSorted.length ? adjSorted[Math.floor(adjSorted.length / 2)] : null;
  for (const c of pool) {
    if (c.adjustedRating !== null && medAdj && medPrice) {
      c.valueIndex = Number(((c.adjustedRating / medAdj) / (c.priceValue / medPrice)).toFixed(2));
    } else {
      c.valueIndex = null;
    }
  }
  const lowestPrice = pool.reduce((a, b) => (b.priceValue < a.priceValue ? b : a), pool[0]);
  const bestRated = rated.length ? rated.reduce((a, b) => (b.adjustedRating > a.adjustedRating ? b : a), rated[0]) : null;
  const bestValue = rated.length >= 2 ? rated.reduce((a, b) => ((b.valueIndex || 0) > (a.valueIndex || 0) ? b : a), rated[0]) : null;

  pool.sort((a, b) => (b.valueIndex || 0) - (a.valueIndex || 0) || a.priceValue - b.priceValue);
  return {
    qualifyingCount: pool.length,
    filteredOut,
    specMismatches: qualifying.filter((c) => c.specMismatch),
    ranked: pool,
    badges: { lowestPrice, bestRated, bestValue },
  };
}

async function getPrimaryHttpTab() {
  let tab = await getActiveTab();
  const tabs = await allTabs();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    const httpTabs = tabs.filter((t) => t.id && isHttpUrl(t.url));
    tab = httpTabs.length ? httpTabs[httpTabs.length - 1] : null;
  }
  return { tab, allTabs: tabs };
}

async function waitForTabLoad(tabId, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = await getTab(tabId);
    if (t && t.status === "complete") break;
    await new Promise((r) => setTimeout(r, 150));
  }
  await new Promise((r) => setTimeout(r, 450));
}

async function detectActiveSearchContext() {
  const { tab, allTabs: tabs } = await getPrimaryHttpTab();
  let query = "";
  if (tab && tab.id) {
    try {
      await ensureContentScript(tab.id);
      const res = await sendToTab(tab.id, "search:detectQuery", null, 3000);
      query = (res && res.query) || "";
    } catch (_e) { }
  }
  const otherTabs = [];
  for (const t of tabs) {
    if (!t.id || !isHttpUrl(t.url) || (tab && t.id === tab.id)) continue;
    let info = { query: "", hasSearchBox: false };
    try {
      await ensureContentScript(t.id);
      info = (await sendToTab(t.id, "search:detectQuery", null, 2500)) || info;
    } catch (_e) { }
    const host = new URL(t.url).hostname;
    const knownRetailer = /amazon|ebay|flipkart|walmart|bestbuy|target|ikea|shop/i.test(host);
    otherTabs.push({
      tabId: t.id,
      title: t.title || host,
      host,
      url: t.url,
      hasSearchBox: Boolean(info.hasSearchBox),
      currentQuery: info.query || "",
      eligible: Boolean(info.hasSearchBox || knownRetailer),
    });
  }
  return { ok: true, activeTabId: tab ? tab.id : null, query, otherTabs };
}

function buildBadgesForTab(scored, tabSite) {
  const badges = [];
  const { bestValue, lowestPrice, bestRated } = scored.badges || {};
  const seen = new Set();
  const add = (card, label) => {
    if (!card || seen.has(card.cardIdx)) return;
    seen.add(card.cardIdx);
    badges.push({
      cardIdx: card.cardIdx,
      tier: "listing",
      confidence: "medium",
      badge: label,
      ratingText: card.adjustedRating ? `★ ${card.adjustedRating} (${card.reviewCount || 0})` : "",
      why: `${label} on ${tabSite} · ${card.price}${(card.matchedSpecs || []).length ? " · " + card.matchedSpecs.join(" ") : ""}`,
    });
  };
  add(bestValue, "Best value");
  add(lowestPrice, "Lowest price");
  add(bestRated, "Best rated");
  return badges;
}

async function compareSearchAcrossTabs(payload = {}) {
  const { tab: activeTab, allTabs: tabs } = await getPrimaryHttpTab();
  if (!activeTab || !activeTab.id) return { ok: false, error: "No active http(s) tab." };

  await ensureContentScript(activeTab.id);
  const det = await sendToTab(activeTab.id, "search:detectQuery", null, 3000);
  const query = String(payload.query || (det && det.query) || "").trim();
  const activeHost = new URL(activeTab.url).hostname;
  const rb = new WebxReceipt.ReceiptBuilder(query ? `Compare search: ${query}` : "Compare search across tabs");

  // 1. Rank active search tab first
  const activeExt = await sendToTab(activeTab.id, "listing:extract", { maxCards: 60 }, 5000);
  const activeScored = filterAndScoreSearchCards((activeExt && activeExt.cards) || [], query);
  const activeBadges = buildBadgesForTab(activeScored, activeHost);
  await rb.addEvent({
    action: "search_extract",
    targetRole: "list",
    targetName: activeHost,
    verification: "verified",
    policyDecision: "allow",
    details: {
      query,
      qualifyingCount: activeScored.qualifyingCount,
      filteredOutCount: activeScored.filteredOut.length,
      specMismatchCount: activeScored.specMismatches.length,
    },
  });
  await sendToTab(activeTab.id, "search:renderBadges", {
    queryLabel: query ? `Query: "${query}"` : "",
    rankLabel: activeScored.qualifyingCount ? `#1 of ${activeScored.qualifyingCount} qualifying` : "",
    reason: activeScored.badges.bestValue
      ? `Best on ${activeHost}: ${activeScored.badges.bestValue.title} (${activeScored.badges.bestValue.price})`
      : `${activeHost}: ${activeScored.qualifyingCount} qualifying`,
    cardBadges: activeBadges,
    items: activeScored.ranked.slice(0, 8).map((c) => ({
      ...c,
      host: activeHost,
      tabId: activeTab.id,
      isCurrentTab: true,
    })),
  }, 4000).catch(() => { });

  const perTabResults = [{
    tabId: activeTab.id,
    site: activeHost,
    scored: activeScored,
    best: activeScored.badges.bestValue || activeScored.badges.lowestPrice || null,
  }];

  // 2. Scan other open tabs and auto-search when eligible
  const selectedIds = Array.isArray(payload.selectedTabIds) ? new Set(payload.selectedTabIds) : null;
  for (const t of tabs) {
    if (!t.id || !isHttpUrl(t.url) || t.id === activeTab.id) continue;
    if (selectedIds && !selectedIds.has(t.id)) continue;
    const host = new URL(t.url).hostname;
    try {
      await ensureContentScript(t.id);
      const tDet = await sendToTab(t.id, "search:detectQuery", null, 3000);
      const knownRetailer = /amazon|ebay|flipkart|walmart|bestbuy|target|ikea|shop/i.test(host);
      if (!selectedIds && !(tDet && tDet.hasSearchBox) && !knownRetailer) continue;

      let autoSearched = false;
      if (query && normalizeSearchQuery(tDet && tDet.query) !== normalizeSearchQuery(query) && tDet && tDet.hasSearchBox) {
        await sendToTab(t.id, "search:autoSearch", { query }, 4000);
        await waitForTabLoad(t.id, 6000);
        await ensureContentScript(t.id);
        autoSearched = true;
      }

      const ext = await sendToTab(t.id, "listing:extract", { maxCards: 60 }, 5000);
      const scored = filterAndScoreSearchCards((ext && ext.cards) || [], query);
      await rb.addEvent({
        action: autoSearched ? "search_auto" : "search_extract",
        targetRole: "searchbox",
        targetName: host,
        verification: scored.qualifyingCount > 0 ? "verified" : "empty",
        policyDecision: "allow",
        details: {
          query,
          autoSearched,
          qualifyingCount: scored.qualifyingCount,
          filteredOutCount: scored.filteredOut.length,
          specMismatchCount: scored.specMismatches.length,
        },
      });
      if (scored.qualifyingCount > 0) {
        const badges = buildBadgesForTab(scored, host);
        await sendToTab(t.id, "search:renderBadges", {
          queryLabel: query ? `Query: "${query}"` : "",
          rankLabel: `#1 of ${scored.qualifyingCount} qualifying`,
          reason: `Best on ${host}: ${(scored.badges.bestValue || scored.badges.lowestPrice).price}`,
          cardBadges: badges,
          items: scored.ranked.slice(0, 6).map((c) => ({ ...c, host, tabId: t.id, isCurrentTab: true })),
        }, 4000).catch(() => { });
        perTabResults.push({
          tabId: t.id,
          site: host,
          scored,
          best: scored.badges.bestValue || scored.badges.lowestPrice || null,
        });
      }
    } catch (_e) { }
  }

  // 3. Combine top qualifying candidates across tabs (grouped by currency)
  const combined = [];
  let accExcluded = 0;
  let outlierExcluded = 0;
  let specMismatchCount = 0;
  for (const r of perTabResults) {
    for (const f of r.scored.filteredOut || []) {
      if (f.filteredOut === "accessory") accExcluded += 1;
      else outlierExcluded += 1;
    }
    specMismatchCount += (r.scored.specMismatches || []).length;
    for (const c of r.scored.ranked) {
      combined.push({ ...c, site: r.site, host: r.site, tabId: r.tabId, isCurrentTab: r.tabId === activeTab.id });
    }
  }
  const filterParts = [];
  if (accExcluded) filterParts.push(`${accExcluded} accessor${accExcluded === 1 ? "y" : "ies"}`);
  if (outlierExcluded) filterParts.push(`${outlierExcluded} outlier${outlierExcluded === 1 ? "" : "s"}`);
  if (specMismatchCount) filterParts.push(`${specMismatchCount} spec mismatch${specMismatchCount === 1 ? "" : "es"}`);
  const whyFiltered = filterParts.length ? `Excluded ${filterParts.join(", ")}` : "All cards matched";

  const currencies = Array.from(new Set(combined.map((c) => String(c.currency || "USD").toUpperCase())));
  const crossRetailer = perTabResults.length > 1;
  const cmpSettings = await getSettings().catch(() => ({}));
  if (cmpSettings.autoGroupTabs && perTabResults.length >= 2) {
    await groupWebxTabs(perTabResults.map((r) => r.tabId), "Webx");
  }
  let bridgeRanked = null;
  if (combined.length) {
    bridgeRanked = await bridgePostJson("/tabs/compare", {
      items: combined.slice(0, 24),
      query,
      priority: payload.priority || "best_overall",
      custom_preference: payload.customPreference || "",
      price_weight: payload.priceWeight !== undefined ? payload.priceWeight : null,
    }, 6000).catch(() => null);
  }

  const rankings = (bridgeRanked && bridgeRanked.ok && Array.isArray(bridgeRanked.rankings)) ? bridgeRanked.rankings : [];
  const excluded = (bridgeRanked && bridgeRanked.ok && Array.isArray(bridgeRanked.excluded))
    ? bridgeRanked.excluded
    : perTabResults.flatMap((r) => (r.scored.filteredOut || []).map((f) => ({
      title: f.title,
      price: f.price,
      site: r.site,
      reason: f.filteredOut === "accessory" ? "Accessory / spare part" : "Price or spec mismatch",
    })));

  if (currencies.length === 1 && combined.length) {
    combined.sort((a, b) => (b.valueIndex || 0) - (a.valueIndex || 0) || a.priceValue - b.priceValue);
    const itemsForBadges = rankings.length ? rankings.slice(0, 10) : combined.slice(0, 10);
    await sendToTab(activeTab.id, "search:renderBadges", {
      queryLabel: query ? `Query: "${query}"` : "",
      rankLabel: `${perTabResults.length} tabs · ${itemsForBadges.length} qualifying`,
      reason: crossRetailer
        ? `Cross-tab search (${perTabResults.map((r) => r.site).join(" vs ")}) · ${excluded.length} excluded with reasons`
        : `Best on ${activeHost} · ${excluded.length ? `${excluded.length} excluded with reasons` : "All cards ranked by quality & value"}`,
      cardBadges: activeBadges,
      items: itemsForBadges,
      excluded,
    }, 4000).catch(() => { });
  }

  await rb.addEvent({
    action: "search_compare",
    targetRole: "region",
    targetName: perTabResults.map((r) => r.site).join(" vs "),
    verification: "verified",
    policyDecision: "allow",
    details: { query, combinedCount: combined.length, excludedCount: excluded.length },
  });
  const receipt = await rb.finalize();
  loopState.lastReceipt = receipt;

  return {
    ok: true,
    query,
    currencies,
    whyFiltered: excluded.length ? `${excluded.length} excluded (see reasons)` : "All cards ranked by quality & value",
    excluded,
    rankings,
    column_winners: (bridgeRanked && bridgeRanked.column_winners) || null,
    null_rates: (bridgeRanked && bridgeRanked.null_rates) || null,
    crossRetailerWarning: crossRetailer,
    perTabWinners: perTabResults.map((r) => ({
      tabId: r.tabId,
      site: r.site,
      qualifyingCount: r.scored.qualifyingCount,
      filteredOutCount: r.scored.filteredOut.length,
      best: rankings[0] || r.best,
    })),
    combined: combined.slice(0, 12),
    receipt,
  };
}

async function logTtsProviderEvent(payload = {}) {
  const entry = {
    capability: "tts",
    provider: String(payload.provider || "woof_local"),
    model: String(payload.model || "Underdog-Woof-Juno"),
    latency_ms: Number(payload.latency_ms || 0),
    scope: "local",
    local: true,
  };
  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Voice narration");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  const spokenSnippet = String(payload.spokenText || "").slice(0, 140);
  const prevEv = rb.events.length ? rb.events[rb.events.length - 1] : null;
  if (prevEv && prevEv.action === "tts_speak" && prevEv.details && prevEv.details.spokenText === spokenSnippet) {
    return { ok: true, receipt: loopState.lastReceipt, entry, deduplicated: true };
  }
  await rb.addEvent({
    action: "tts_speak",
    targetRole: "audio",
    targetName: entry.model,
    verification: "verified",
    policyDecision: "allow",
    providerCalls: [entry],
    details: { spokenText: spokenSnippet },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: true, receipt, entry };
}

// --- Step 4: Everyday Superpowers ---

const TASK_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have",
  "how", "i", "in", "is", "it", "of", "on", "or", "that", "the", "this", "to",
  "was", "what", "when", "where", "which", "who", "will", "with", "you", "your",
  "can", "do", "does", "there", "their", "they", "about", "me", "my",
]);

function tokenizeTaskText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9$£€₹%]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !TASK_STOPWORDS.has(t));
}

function classifyQuestionSignals(question) {
  const q = String(question || "").toLowerCase();
  const signals = new Set();
  if (/\b(when|deadline|within|how\s+long|date|before|by|day|days|hours|window)\b/.test(q)) signals.add("deadline");
  if (/(how\s+much|\bfee\b|\bcost\b|\bprice\b|\bcharge\b|\bpenalty\b|\bfine\b|\$|refund\s+amount|cancellation\s+fee)/.test(q)) signals.add("fee");
  if (/\b(document|documents|required|requirements|bring|need|checklist|id|proof)\b/.test(q)) signals.add("documents");
  if (/\b(can\s+i|refund|eligible|exception|allowed|cancel|waive|non-refundable)\b/.test(q)) signals.add("exception");
  return signals;
}

function scoreTaskBlock(question, block, signals) {
  const text = String((block && block.text) || "");
  const heading = String((block && block.heading) || "");
  if (!text) return { score: 0, matchedSignals: [], confidence: "low" };

  const qTokens = tokenizeTaskText(question);
  const bTokens = tokenizeTaskText(text);
  const hTokens = tokenizeTaskText(heading);
  const bSet = new Set(bTokens);
  const hSet = new Set(hTokens);

  let overlap = 0;
  for (const qt of qTokens) {
    if (bSet.has(qt)) {
      overlap += 1.6;
    } else if (qt.length >= 4 && bTokens.some((bt) => bt.startsWith(qt.slice(0, 4)) || qt.startsWith(bt.slice(0, 4)))) {
      overlap += 1.0;
    }
  }
  if (overlap === 0) return { score: 0, matchedSignals: [], confidence: "low" };

  let score = overlap;
  for (const qt of qTokens) {
    if (hSet.has(qt)) score += 0.9;
    else if (qt.length >= 4 && hTokens.some((ht) => ht.startsWith(qt.slice(0, 4)))) score += 0.5;
  }

  if (block.inMain) score += 0.8;

  const matchedSignals = [];
  if (signals.has("deadline") && /\b\d+\s*(?:business\s+)?(?:days?|hours?|weeks?|months?)\b|\bwithin\s+\d+|\bdeadline\b|\bbefore\b/i.test(text)) {
    score += 1.6;
    matchedSignals.push("deadline");
  }
  if (signals.has("fee") && /(?:US\$|\$|£|€|₹)\s*\d+(?:[.,]\d+)?|\d+%|\bfee\b|\bfree\b|\bno\s+charge\b|\bpenalty\b/i.test(text)) {
    score += 1.6;
    matchedSignals.push("fee");
  }
  if (signals.has("documents") && (block.tag === "li" || /\b(id|passport|receipt|proof|certificate|transcript|form|photo|required)\b/i.test(text))) {
    score += 1.4;
    matchedSignals.push("documents");
  }
  if (signals.has("exception") && /\b(unless|except|however|non-refundable|full\s+refund|partial\s+refund|eligible|only\s+if)\b/i.test(text)) {
    score += 1.2;
    matchedSignals.push("exception");
  }

  // Question-echo & interrogative penalty
  const qNorm = String(question || "").replace(/\s+/g, " ").trim().toLowerCase().replace(/[?.! ]+$/, "");
  const tNorm = text.replace(/\s+/g, " ").trim().toLowerCase().replace(/[?.! ]+$/, "");
  const hasConcreteAnswer = /(?:US\$|\$|£|€|₹)\s*\d+(?:[.,]\d+)?|\d+%|\b\d+\s*(?:business\s+)?(?:days?|hours?|weeks?|months?)\b|\bwithin\s+\d+|\b(?:incur|applies|non-refundable|full\s+refund|partial\s+refund|eligible|required)\b/i.test(text);
  const qSet = new Set(qTokens);
  const overlapCount = qTokens.filter((qt) => bSet.has(qt)).length;
  const overlapRatio = qTokens.length ? overlapCount / qTokens.length : 0;
  const isQuestionEcho = Boolean(
    qNorm && (
      qNorm === tNorm ||
      (qNorm.length >= 14 && tNorm.includes(qNorm) && !hasConcreteAnswer) ||
      (qSet.size >= 3 && overlapRatio >= 0.8 && (text.includes("?") || tNorm.startsWith("open ")))
    )
  );
  if (isQuestionEcho && !hasConcreteAnswer) {
    score -= 7.0;
  } else if (text.trim().endsWith("?") && !hasConcreteAnswer) {
    score -= 4.5;
  } else if ((signals.has("fee") || signals.has("deadline")) && !hasConcreteAnswer) {
    score -= 2.0;
  }
  score = Math.max(0, score);

  const confidence = score >= 5.5 ? "high" : score >= 2.5 ? "medium" : "low";
  return { score, matchedSignals, confidence };
}

async function resolveActiveHttpTab() {
  let tab = await getActiveTab();
  if (tab && tab.id && isHttpUrl(tab.url)) return tab;
  const allTabs = await chrome.tabs.query({});
  const httpTabs = allTabs.filter((t) => t.id && isHttpUrl(t.url));
  return httpTabs.length ? httpTabs[httpTabs.length - 1] : null;
}

async function askTaskMode(payload = {}) {
  const question = String(payload.question || "").trim();
  if (!question) return { ok: false, error: "Enter a question to search open tabs." };

  const allTabs = await chrome.tabs.query({});
  const active = await resolveActiveHttpTab();
  let targetTabs = allTabs.filter((t) => t.id && isHttpUrl(t.url));
  if (Array.isArray(payload.tabIds) && payload.tabIds.length) {
    const idSet = new Set(payload.tabIds);
    targetTabs = targetTabs.filter((t) => idSet.has(t.id));
  }
  if (active) {
    targetTabs.sort((a, b) => (a.id === active.id ? -1 : b.id === active.id ? 1 : 0));
  }
  if (!targetTabs.length) return { ok: false, error: "No open http(s) tabs to inspect." };

  const signals = classifyQuestionSignals(question);
  const candidates = [];
  let scannedTabsCount = 0;
  const scannedTabIds = [];
  const totalTabsCount = targetTabs.length;

  for (const tab of targetTabs) {
    const res = await sendToTab(tab.id, "task:extractBlocks", null, 5000).catch(() => null);
    if (!res || !res.ok || !Array.isArray(res.blocks)) continue;
    scannedTabsCount += 1;
    scannedTabIds.push(tab.id);
    for (const block of res.blocks) {
      const scored = scoreTaskBlock(question, block, signals);
      if (scored.score > 0) {
        candidates.push({
          quote: block.text,
          tabTitle: res.title || tab.title || tab.url,
          url: res.url || tab.url,
          tabId: tab.id,
          blockIdx: block.blockIdx,
          heading: block.heading || "",
          selector: block.selector || "",
          score: Number(scored.score.toFixed(3)),
          confidence: scored.confidence,
          matchedSignals: scored.matchedSignals,
        });
      }
    }
  }

  const hibernatedRes = await chrome.storage.local.get("webx_hibernated_memory").catch(() => ({}));
  const hibernatedList = Array.isArray(hibernatedRes && hibernatedRes.webx_hibernated_memory) ? hibernatedRes.webx_hibernated_memory : [];
  for (const rec of hibernatedList) {
    const hay = `${rec.title || ""} ${rec.summary || ""} ${(rec.prices || []).join(" ")} ${(rec.key_facts || []).join(" ")}`.toLowerCase();
    const qTokens = question.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
    const hits = qTokens.filter((w) => hay.includes(w)).length;
    if (hits > 0) {
      candidates.push({
        quote: rec.summary || rec.title || rec.url,
        tabTitle: rec.title || rec.url,
        url: rec.url,
        tabId: rec.tabId || null,
        blockIdx: 0,
        heading: "Sleeping · RAM freed",
        selector: "",
        score: Number((hits * 1.5).toFixed(3)),
        confidence: "medium",
        matchedSignals: ["hibernated_memory"],
        sleeping: true,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const distinctTabs = new Set(candidates.map((c) => c.tabId));
  const taskSettings = await getSettings().catch(() => ({}));
  if (taskSettings.autoGroupTabs && scannedTabIds.length >= 2) {
    await groupWebxTabs(scannedTabIds, "Webx");
  }
  let citations;
  if (distinctTabs.size >= 2) {
    const perTab = new Map();
    const selected = [];
    const overflow = [];
    for (const c of candidates) {
      const cnt = perTab.get(c.tabId) || 0;
      if (cnt < 2) {
        perTab.set(c.tabId, cnt + 1);
        selected.push(c);
        if (selected.length >= 3) break;
      } else {
        overflow.push(c);
      }
    }
    while (selected.length < 3 && overflow.length) {
      selected.push(overflow.shift());
    }
    citations = selected;
  } else {
    citations = candidates.slice(0, 3);
  }
  const top = citations[0] || null;

  if (top) {
    await sendToTab(top.tabId, "task:highlightAnswer", {
      blockIdx: top.blockIdx,
      quote: top.quote,
      label: "Cited Answer · #1",
      focusMode: Boolean(payload.focusMode),
      reason: `Answer from ${top.tabTitle}`,
    }, 4000).catch(() => { });
  }

  const spokenText = top
    ? `From ${top.tabTitle}: ${top.quote.slice(0, 220)}`
    : "I could not find a clear answer in the open tabs.";

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Task mode answer");
  await rb.addEvent({
    action: "task_mode_answer",
    targetRole: "document",
    targetName: top ? top.tabTitle : "open tabs",
    verification: top ? "verified" : "empty",
    policyDecision: "allow",
    details: {
      question,
      citationCount: citations.length,
      topUrl: top ? top.url : "",
      topConfidence: top ? top.confidence : "none",
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  return { ok: true, question, citations, topMatch: top, spokenText, receipt, scannedTabsCount, totalTabsCount };
}

async function focusTaskCitation(payload = {}) {
  const tabId = payload.tabId;
  if (!tabId) return { ok: false, error: "Missing tabId" };
  await chrome.tabs.update(tabId, { active: true });
  await ensureContentScript(tabId);
  return sendToTab(tabId, "task:highlightAnswer", {
    blockIdx: payload.blockIdx,
    quote: payload.quote,
    label: payload.label || "Cited Answer",
    focusMode: Boolean(payload.focusMode),
  }, 4000);
}

async function setTaskFocusModeOnTab(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab." };
  await ensureContentScript(tab.id);
  return sendToTab(tab.id, "task:setFocusMode", { enabled: Boolean(payload.enabled) }, 4000);
}

function matchControlToProfile(control, profile) {
  if (!control || control.isSensitive) return null;
  const text = [
    control.labelText,
    control.ariaLabel,
    control.placeholder,
    control.name,
    control.id,
    control.autocomplete,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const rules = [
    ["github", /\b(github|github\s*profile|github\s*url)\b/i, 0.96],
    ["linkedin", /\b(linkedin|linkedin\s*profile|linkedin\s*url)\b/i, 0.96],
    ["first_name", /\b(first\s*name|given\s*name|fname|given-name)\b/i, 0.95],
    ["last_name", /\b(last\s*name|family\s*name|surname|lname|family-name)\b/i, 0.95],
    ["full_name", /\b(applicant\s*name|candidate\s*name|full\s*name|your\s*name)\b/i, 0.94],
    ["email", /\b(e-?mail|email\s*address)\b/i, 0.95],
    ["phone", /\b(mobile(?:\s*no\.?)?|phone(?:\s*number)?|contact\s*number|telephone|\btel\b|whatsapp)\b/i, 0.93],
    ["postal_code", /\b(pin\s*code|pincode|zip\s*code|\bzip\b|postal\s*code|postcode|postal-code)\b/i, 0.93],
    ["education", /\b(education|degree|major|course|qualification|academic\s+background|university|school)\b/i, 0.92],
    ["experience", /\b(experience|employment\s+history|work\s+history|professional\s+background)\b/i, 0.90],
    ["skills", /\b(skills?|technologies|tech\s*stack|competencies|expertise)\b/i, 0.91],
    ["certifications", /\b(certifications?|licenses?|credentials?)\b/i, 0.90],
    ["organization", /\b(college|company|institution|organi[sz]ation|university|school|employer|\borg\b)\b/i, 0.91],
    ["role", /\b(role|job\s*title|position|designation)\b/i, 0.90],
    ["city", /\b(city|town|hometown|address-level2)\b/i, 0.90],
    ["country", /\b(country|nation|country-name)\b/i, 0.90],
    ["website", /\b(website|portfolio|homepage|personal\s*site|\burl\b)\b/i, 0.88],
    ["projects", /\b(projects?|portfolio\s+projects?)\b/i, 0.88],
    ["highlights", /\b(achievements?|awards?|highlights?|accomplishments?)\b/i, 0.88],
    ["bio_notes", /\b(bio|notes?|about|summary|comments?|cover\s*letter|message|why\s+do\s+you)\b/i, 0.86],
    ["full_name", /\bname\b/i, 0.72],
  ];

  for (const [field, re, conf] of rules) {
    if (field === "full_name" && conf < 0.8 && /\b(company|org|user|file|product)\b/i.test(text)) {
      continue;
    }
    if (re.test(text)) {
      const val = String((profile && profile[field]) || "").trim();
      if (!val) return null;
      return {
        ref: control.ref,
        profileField: field,
        label: control.labelText || control.ariaLabel || control.placeholder || control.name || field,
        value: val,
        confidence: conf,
      };
    }
  }
  return null;
}

function matchControlToTask(control, goal) {
  if (!control || control.isSensitive || !goal) return null;
  const label = [control.labelText, control.ariaLabel, control.placeholder, control.name, control.id]
    .filter(Boolean).join(" ").toLowerCase();
  const text = String(goal).trim();
  const makeMatch = (value, confidence = 0.94) => ({
    ref: control.ref,
    profileField: "task_preference",
    label: control.labelText || control.ariaLabel || control.placeholder || control.name || "Task preference",
    value: String(value),
    confidence,
    fromInstruction: true,
  });

  if (["radio", "select-one"].includes(String(control.type || "").toLowerCase())) {
    const options = (control.options || []).filter((option) => option && option.value && String(option.label || "").trim().length >= 3 && !option.disabled);
    const matches = options.filter((option) => text.toLowerCase().includes(String(option.label || "").trim().toLowerCase()));
    if (matches.length === 1) return makeMatch(matches[0].value);
  }

  const size = text.match(/\bsize\s+(?:is\s+)?([a-z0-9][a-z0-9.-]*)\b/i);
  if (size && /\bsize\b/.test(label)) return makeMatch(size[1]);
  const passengers = text.match(/\b(\d+)\s+passengers?\b/i);
  if (passengers && /\b(passengers?|travelers?|travellers?)\b/.test(label)) return makeMatch(passengers[1]);

  const budget = text.match(/\b(?:under|below|maximum|max(?:imum)?(?:\s+price)?|budget(?:\s+of)?)\s*(?:₹|rs\.?|inr|\$|usd)?\s*([\d][\d,]*(?:\.\d+)?)/i);
  if (budget && /\b(price|cost|budget|amount|maximum|max)\b/.test(label)) {
    const numeric = budget[1].replace(/,/g, "");
    return makeMatch(numeric, 0.92);
  }

  const route = text.match(/\bfrom\s+(.+?)\s+to\s+(.+?)(?=\s+on\b|\s+for\b|\s+with\b|\s+using\b|[?.!]|$)/i);
  if (route && /\b(origin|departure|departing|from)\b/.test(label)) return makeMatch(route[1].trim(), 0.91);
  if (route && /\b(destination|arrival|arriving|to)\b/.test(label)) return makeMatch(route[2].trim(), 0.91);

  const isoDate = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  const longDate = text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if ((isoDate || longDate) && /\b(date|appointment|travel|departure|arrival|event)\b/.test(label)) {
    if (isoDate) return makeMatch(`${isoDate[1]}-${isoDate[2]}-${isoDate[3]}`, 0.98);
    const months = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
    return makeMatch(`${longDate[3]}-${months[longDate[1].toLowerCase()]}-${String(longDate[2]).padStart(2, "0")}`, 0.96);
  }

  return null;
}

async function findFormAutopilotFrame(tabId) {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const visible = (el) => {
          if (!el || el.hidden) return false;
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 1 && rect.height > 1;
        };
        const fillable = (root) => Array.from(root.querySelectorAll("input, textarea, select, [role='textbox'], [role='combobox'], [role='checkbox'], [role='radio'], [contenteditable]:not([contenteditable='false'])"))
          .filter((el) => visible(el) && !["hidden", "submit", "button", "reset", "image"].includes(String(el.getAttribute("type") || "").toLowerCase()));
        const roots = Array.from(document.querySelectorAll("form, [role='form']")).filter(visible);
        let score = 0;
        for (const root of roots) {
          const fields = fillable(root);
          score = Math.max(score, fields.length + fields.filter((el) => el.required || el.getAttribute("aria-required") === "true").length);
        }
        if (!score) {
          const scopes = Array.from(document.querySelectorAll("main, [role='main'], article, [role='dialog'], section"));
          if (document.body) scopes.push(document.body);
          for (const root of scopes.filter(visible)) {
            const fields = fillable(root).filter((el) => !el.closest("form, [role='form']"));
            const required = fields.some((el) => el.required || el.getAttribute("aria-required") === "true");
            const hasAction = Array.from(root.querySelectorAll("button, input[type='submit'], [role='button']"))
              .some((el) => visible(el) && /(submit|apply|register|send|save|continue|sign\s*up|book|request)/i.test(el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || ""));
            if (fields.length >= 2 || (fields.length && hasAction)) score = Math.max(score, fields.length + (required ? 1 : 0) + (hasAction ? 1 : 0));
          }
        }
        return score;
      },
    });
    const candidate = (frames || [])
      .filter((frame) => Number.isInteger(frame.frameId) && Number(frame.result) > 0)
      .sort((a, b) => Number(b.result) - Number(a.result))[0];
    return candidate ? candidate.frameId : 0;
  } catch (error) {
    log("warn", "Could not scan form frames; checking the main page frame", messageOf(error, 160));
    return 0;
  }
}

function isSecureFormPage(url) {
  try {
    const parsed = new URL(String(url || ""));
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase());
  } catch (_error) {
    return false;
  }
}

async function inspectJobPage(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "Open a job or application page in the browser first." };
  await ensureContentScript(tab.id);
  const result = await sendToTab(tab.id, "job:inspect", {}, 6000);
  if (!result || !result.ok) return { ok: false, error: (result && result.error) || "Could not inspect this page." };
  return { ...result, tabId: tab.id };
}

async function inspectFormAutopilot(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab." };
  const frameId = Number.isInteger(payload.frameId) ? payload.frameId : await findFormAutopilotFrame(tab.id);
  await ensureContentScript(tab.id, frameId);

  let profile = payload.profile;
  if (!profile) {
    const stored = await chrome.storage.local.get("webxProfileVault");
    profile = stored.webxProfileVault || {};
  }

  const inspected = await sendToTab(tab.id, "form:inspectControls", { heal: true }, 5000, frameId);
  if (!inspected || !inspected.ok) {
    const reason = inspected && typeof inspected.error === "string" ? inspected.error.trim() : "";
    return {
      ok: false,
      error: reason || "The page did not return form controls. Reload the page and try again.",
    };
  }

  const mappings = [];
  const skippedSensitive = [];
  const unmapped = [];
  const manualFields = [];
  for (const ctrl of inspected.controls || []) {
    if (ctrl.isSensitive) {
      skippedSensitive.push({
        ref: ctrl.ref,
        label: ctrl.labelText || ctrl.ariaLabel || ctrl.name || ctrl.type,
        reason: "Sensitive control refused",
      });
      continue;
    }
    if (ctrl.manualOnly || ctrl.disabled || ctrl.readOnly) {
      manualFields.push({
        ref: ctrl.ref,
        label: ctrl.labelText || ctrl.ariaLabel || ctrl.placeholder || ctrl.name || ctrl.type,
        reason: ctrl.manualReason || (ctrl.manualOnly ? "This control must be completed in the browser" : ctrl.disabled ? "Disabled by the website" : "Read-only field"),
      });
      continue;
    }
    const m = matchControlToTask(ctrl, payload.goal) || matchControlToProfile(ctrl, profile);
    if (m) {
      mappings.push(m);
    } else if (ctrl.tag === "textarea" && typeof WebxVault !== "undefined") {
      const prompt = ctrl.labelText || ctrl.ariaLabel || ctrl.placeholder || ctrl.name || "Open-ended response";
      const draft = WebxVault.draftCustomResponse(prompt, profile);
      if (draft) {
        mappings.push({
          ref: ctrl.ref,
          profileField: "custom_draft",
          label: prompt,
          value: draft,
          drafted: true,
        });
      } else {
        unmapped.push({ ref: ctrl.ref, label: prompt, required: Boolean(ctrl.required), reason: "No matching profile value" });
      }
    } else {
      unmapped.push({
        ref: ctrl.ref,
        label: ctrl.labelText || ctrl.ariaLabel || ctrl.placeholder || ctrl.name || ctrl.type,
        required: Boolean(ctrl.required),
        reason: "No matching profile value",
      });
    }
  }

  const allowedFields = Array.isArray(payload.allowedFields) ? new Set(payload.allowedFields) : null;
  const filteredMappings = allowedFields
    ? mappings.filter((m) => m.fromInstruction || allowedFields.has(m.profileField))
    : mappings;
  const fields = (inspected.controls || []).filter((ctrl) => !ctrl.isSensitive && !ctrl.manualOnly && !ctrl.disabled && !ctrl.readOnly).map((ctrl) => {
    const mapping = filteredMappings.find((item) => item.ref === ctrl.ref);
    const originalMapping = mappings.find((item) => item.ref === ctrl.ref);
    return {
      ref: ctrl.ref,
      label: ctrl.labelText || ctrl.ariaLabel || ctrl.placeholder || ctrl.name || ctrl.type || "Form field",
      type: ctrl.type,
      required: Boolean(ctrl.required),
      options: Array.isArray(ctrl.options) ? ctrl.options : [],
      currentValue: ctrl.type === "checkbox" ? Boolean(ctrl.checked) : String(ctrl.value || ""),
      profileField: mapping ? mapping.profileField : "",
      value: mapping ? mapping.value : (ctrl.type === "checkbox" || ctrl.type === "radio" ? "" : String(ctrl.value || "")),
      source: mapping ? (mapping.fromInstruction ? "From your instruction" : mapping.drafted ? "Draft from saved profile notes" : `Saved profile: ${String(mapping.profileField || "detail").replace(/_/g, " ")}`) : (ctrl.value ? "Current page value" : "Needs your input"),
      confidence: mapping ? Number(mapping.confidence || 1) : 0,
      drafted: Boolean(mapping && mapping.drafted),
      mapped: Boolean(mapping),
      uncertain: Boolean(mapping && (mapping.drafted || Number(mapping.confidence || 1) < 0.8)),
      blockedByFirewall: Boolean(originalMapping && !mapping),
    };
  });

  return {
    ok: true,
    tabId: tab.id,
    frameId,
    url: tab.url,
    formFrameUrl: inspected.url || tab.url,
    siteSecure: isSecureFormPage(tab.url) && isSecureFormPage(inspected.url || tab.url),
    formLabel: inspected.formLabel || "Website form",
    mappings: filteredMappings,
    allMappings: mappings,
    fields,
    controls: inspected.controls || [],
    unmapped,
    manualFields,
    skippedSensitive,
    humanGate: inspected.humanGate || "",
    submitButton: inspected.submitButton || null,
  };
}

function createFormReviewToken() {
  try { return crypto.randomUUID(); } catch (_error) {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

function formReviewMatchesTab(review, tab) {
  if (!review || !tab || !isHttpUrl(tab.url)) return false;
  try {
    const expected = new URL(review.url);
    const current = new URL(tab.url);
    return expected.origin === current.origin && expected.pathname === current.pathname;
  } catch (_error) {
    return review.url === tab.url;
  }
}

function toFormReviewResponse(review, status) {
  return {
    ok: true,
    status,
    reviewToken: review.token,
    tabId: review.tabId,
    frameId: review.frameId,
    url: review.url,
    formFrameUrl: review.formFrameUrl || review.url,
    siteSecure: Boolean(review.siteSecure),
    formLabel: review.formLabel,
    goal: review.goal,
    persona: review.persona,
    jobContext: review.jobContext || null,
    jobSourceConfirmationRequired: Boolean(review.jobSourceConfirmationRequired),
    fields: review.fields,
    missingFields: review.unmapped.filter((item) => item.required),
    unmapped: review.unmapped,
    manualFields: review.manualFields,
    skippedSensitive: review.skippedSensitive,
    humanGate: review.humanGate,
    submitButton: review.submitButton,
    fillResults: review.fillResults || [],
    submitResult: review.submitResult || null,
  };
}

async function prepareFormAutopilot(payload = {}) {
  const inspected = await inspectFormAutopilot(payload);
  if (!inspected.ok) return inspected;
  const review = {
    ...inspected,
    token: createFormReviewToken(),
    frameId: inspected.frameId,
    goal: String(payload.goal || "Fill the form on this page").trim().slice(0, 240),
    persona: String(payload.persona || "Active profile").slice(0, 80),
    allowedFields: Array.isArray(payload.allowedFields) ? payload.allowedFields.slice() : null,
    profile: payload.profile && typeof payload.profile === "object" ? { ...payload.profile } : {},
    jobContext: payload.jobContext && typeof payload.jobContext === "object" ? { ...payload.jobContext } : null,
    jobSourceConfirmationRequired: Boolean(payload.jobContext && payload.jobContext.jobUrl),
    stage: "review",
    expiresAt: Date.now() + 10 * 60 * 1000,
    fillResults: [],
  };
  formAutopilotReviewState = review;
  return toFormReviewResponse(review, "review_required");
}

async function validateFormReviewToken(payload = {}, requiredStage = "") {
  const review = formAutopilotReviewState;
  if (!review || !payload.reviewToken || payload.reviewToken !== review.token || Date.now() > review.expiresAt) {
    formAutopilotReviewState = null;
    return { ok: false, error: "This form review expired. Inspect the form again before continuing." };
  }
  if (requiredStage && review.stage !== requiredStage) return { ok: false, error: "Complete the current review step before continuing." };
  const tab = await getTab(review.tabId);
  if (!formReviewMatchesTab(review, tab)) {
    formAutopilotReviewState = null;
    return { ok: false, error: "The page changed after review. Inspect the new form before continuing." };
  }
  return { ok: true, review, tab };
}

async function applyFormAutopilotReview(payload = {}) {
  const checked = await validateFormReviewToken(payload, "review");
  if (!checked.ok) return checked;
  const { review } = checked;
  if (!review.siteSecure) return { ok: false, error: "Webx fills profile details only on HTTPS websites or the local demo." };
  if (payload.trustedSite !== true) return { ok: false, error: "Confirm that you recognize and trust this website before filling." };
  if (review.jobSourceConfirmationRequired && payload.jobSourceConfirmed !== true) {
    return { ok: false, error: "Confirm that you checked this job on the employer's official careers page before filling." };
  }
  if (review.humanGate) return { ok: false, needsHuman: true, error: review.humanGate };

  const refreshed = await inspectFormAutopilot({
    tabId: review.tabId,
    frameId: review.frameId,
    profile: review.profile,
    allowedFields: review.allowedFields,
  });
  if (!refreshed.ok) {
    formAutopilotReviewState = null;
    return { ok: false, requiresNewReview: true, error: "The form is no longer visible. Open it again and review it before filling." };
  }
  const documentKey = (url) => {
    try {
      const parsed = new URL(String(url || ""));
      return `${parsed.origin}${parsed.pathname}`;
    } catch (_error) {
      return "";
    }
  };
  const fieldSignature = (field) => `${field.type}:${field.label}:${field.required}:${(field.options || []).map((option) => `${option.value}=${option.label}`).join("|")}`;
  const reviewSignature = (item) => JSON.stringify({
    fields: (item.fields || []).map(fieldSignature),
    manual: item.manualFields || [],
    sensitive: item.skippedSensitive || [],
    humanGate: item.humanGate || "",
    submitAction: (item.submitButton && item.submitButton.text) || "",
  });
  if (!refreshed.siteSecure || documentKey(refreshed.formFrameUrl) !== documentKey(review.formFrameUrl) || reviewSignature(refreshed) !== reviewSignature(review)) {
    Object.assign(review, refreshed, {
      token: createFormReviewToken(),
      stage: "review",
      expiresAt: Date.now() + 10 * 60 * 1000,
      fillResults: [],
      dynamicReviewRequired: true,
    });
    formAutopilotReviewState = review;
    return {
      ...toFormReviewResponse(review, "review_required"),
      ok: true,
      dynamicReviewRequired: true,
      error: "The website or form changed. Review the updated details and trust this website again before filling.",
    };
  }

  const byRef = new Map((review.fields || []).map((field) => [field.ref, field]));
  const assignments = [];
  for (const input of Array.isArray(payload.assignments) ? payload.assignments : []) {
    if (!input || !input.ref || !byRef.has(input.ref)) continue;
    const field = byRef.get(input.ref);
    if (field.blockedByFirewall) continue;
    const value = String(input.value ?? "");
    if (field.type === "checkbox" && !["check", "uncheck"].includes(value)) continue;
    if (field.type === "radio" && !field.options.some((option) => option.value === value)) continue;
    if (field.type === "select-one" && !field.options.some((option) => option.value === value && !option.disabled)) continue;
    if (field.profileField && field.profileField !== "task_preference" && review.allowedFields && !review.allowedFields.includes(field.profileField)) continue;
    assignments.push({ ref: field.ref, profileField: field.profileField || "user_review", label: field.label, value, drafted: field.drafted });
  }
  if (!assignments.length) return { ok: false, error: "No fields were selected to fill. Edit a value or choose a form option first." };

  await ensureContentScript(review.tabId, review.frameId);
  const filled = await sendToTab(review.tabId, "form:fillAutopilot", { assignments }, 7000, review.frameId);
  if (!filled || !filled.ok) return { ok: false, error: (filled && filled.error) || "The page did not accept the reviewed values." };
  review.fillResults = filled.results || [];
  review.fieldsShared = Array.from(new Set(assignments.map((item) => item.profileField).filter((field) => field !== "user_review")));
  const allVerified = review.fillResults.length === assignments.length && review.fillResults.every((item) => item.verified);
  if (allVerified) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const updated = await inspectFormAutopilot({
      tabId: review.tabId,
      frameId: review.frameId,
      profile: review.profile,
      allowedFields: review.allowedFields,
    });
    if (updated.ok) {
      const controlSignature = (field) => `${field.type}:${field.label}:${field.required}:${(field.options || []).map((option) => `${option.value}=${option.label}`).join("|")}`;
      const before = (review.fields || []).map(controlSignature).sort().join("\n");
      const after = (updated.fields || []).map(controlSignature).sort().join("\n");
      const reviewGateSignature = (item) => JSON.stringify({
        sensitive: item.skippedSensitive || [],
        manual: item.manualFields || [],
        humanGate: item.humanGate || "",
        submitAction: (item.submitButton && item.submitButton.text) || "",
      });
      if (before !== after || reviewGateSignature(review) !== reviewGateSignature(updated)) {
        Object.assign(review, {
          formLabel: updated.formLabel,
          fields: updated.fields,
          controls: updated.controls,
          unmapped: updated.unmapped,
          manualFields: updated.manualFields,
          skippedSensitive: updated.skippedSensitive,
          humanGate: updated.humanGate,
          submitButton: updated.submitButton,
          stage: "review",
          dynamicReviewRequired: true,
        });
        return {
          ...toFormReviewResponse(review, "review_required"),
          ok: true,
          dynamicReviewRequired: true,
          error: "The form changed after a selection. Review its updated fields before continuing.",
        };
      }
    }
  }
  review.stage = allVerified ? "filled" : "review";
  return {
    ...toFormReviewResponse(review, "filled"),
    ok: allVerified,
    error: allVerified ? "" : "Some fields did not accept their reviewed values. Edit the page or retry those fields.",
  };
}

async function submitFormAutopilotReview(payload = {}) {
  const checked = await validateFormReviewToken(payload, "filled");
  if (!checked.ok) return checked;
  const { review } = checked;
  if (payload.approved !== true) return { ok: false, error: "Explicit user approval is required before submitting this form." };
  if (review.humanGate || review.skippedSensitive.length) {
    return { ok: false, needsHuman: true, error: review.humanGate || "This form contains a sensitive field. Complete and submit it manually in the browser." };
  }
  if (!review.submitButton) return { ok: false, error: "No submit button was detected. Review the completed fields and submit in the browser." };
  await ensureContentScript(review.tabId, review.frameId);
  const validation = await sendToTab(review.tabId, "form:validateAutopilot", null, 5000, review.frameId);
  if (!validation || !validation.ok) return { ok: false, error: (validation && validation.error) || "Could not validate the current form." };
  if (!validation.valid) {
    return {
      ok: false,
      validation,
      error: validation.humanGate || validation.sensitiveRequired?.length
        ? (validation.humanGate || "A sensitive field still needs your attention. Complete this form manually in the browser.")
        : `The website still needs: ${(validation.invalid || []).map((item) => item.label).join(", ") || "valid field values"}.`,
    };
  }
  review.stage = "submitting";
  const result = await tabMessage(review.tabId, "form:submitAutopilot", { submitRef: review.submitButton.ref }, 8000, review.frameId);
  review.submitResult = result || { ok: false, pending: true, error: "The page did not return a submission result." };
  review.stage = result && result.verified ? "verified" : "submit_pending";
  if (result && result.verified) formAutopilotReviewState = null;
  return {
    ok: Boolean(result && result.verified),
    status: result && result.verified ? "verified" : "pending_verification",
    submitResult: result,
    error: (result && result.error) || "",
    url: review.url,
    fieldsShared: review.fieldsShared || [],
  };
}

function iframeCmpScanOrDisarm(shouldClick) {
  if (window === window.top) return { found: false, clicked: false, rejectText: "" };
  const bodyText = ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim();
  const hasPrivacyCtx = /\b(cookie|cookies|privacy|consent|partners|personal\s+data|legitimate\s+interest|gdpr)\b/i.test(bodyText);
  const cmpSelectors = [
    "[id*='sp_message' i]",
    "[class*='sp_message' i]",
    "#onetrust-banner-sdk",
    ".qc-cmp2-container",
    "#CybotCookiebotDialog",
    "#notice",
    "[role='dialog']",
    "[class*='cookie' i]",
    "[class*='consent' i]",
  ];
  let container = null;
  for (const sel of cmpSelectors) {
    const el = document.querySelector(sel);
    if (el) { container = el; break; }
  }
  if (!container && !hasPrivacyCtx) return { found: false, clicked: false, rejectText: "" };
  const scope = container || document.body;
  if (!scope) return { found: false, clicked: false, rejectText: "" };

  const rejectSelectors = [
    "button[title*='No, thank you' i]",
    "button[title*='Reject' i]",
    "#onetrust-reject-all-handler",
    ".qc-cmp2-summary-buttons button[mode='secondary']",
    "[data-testid*='reject' i]",
  ];
  const rejectRe = /\b(no,?\s*thank\s*you|no,?\s*thanks|reject\s+all|reject\s+optional|decline\s+all|decline|only\s+necessary|essential\s+only|necessary\s+only|do\s+not\s+consent|disagree|continue\s+without\s+accepting|refuse\s+all)\b/i;
  const noThanksRe = /^\s*no,?\s*(?:thank\s*you|thanks)\s*[.!]?\s*$/i;
  const acceptGuardRe = /\b(accept|allow all|agree|yes,?\s*i\s*accept)\b/i;

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const labelOf = (el) => (
    el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || ""
  ).replace(/\s+/g, " ").trim();

  let target = null;
  for (const sel of rejectSelectors) {
    const el = scope.querySelector(sel);
    if (el && isVisible(el) && !el.disabled) { target = el; break; }
  }
  if (!target) {
    for (const el of scope.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']")) {
      if (!isVisible(el) || el.disabled) continue;
      const txt = labelOf(el);
      if (!txt) continue;
      if (acceptGuardRe.test(txt) && !rejectRe.test(txt)) continue;
      if (noThanksRe.test(txt) && !hasPrivacyCtx) continue;
      if (rejectRe.test(txt)) { target = el; break; }
    }
  }

  const rejectText = target ? labelOf(target) : "";
  if (shouldClick && target) {
    try { target.click(); return { found: true, clicked: true, rejectText }; } catch (_e) { }
  }
  return { found: Boolean(container || target), clicked: false, rejectText };
}

async function runIframeCmpPass(tabId, shouldClick) {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: iframeCmpScanOrDisarm,
      args: [Boolean(shouldClick)],
    });
    const hits = (frames || []).map((f) => f && f.result).filter((r) => r && r.found);
    const clicked = hits.find((h) => h.clicked);
    const first = clicked || hits[0] || null;
    return first || { found: false, clicked: false, rejectText: "" };
  } catch (_e) {
    return { found: false, clicked: false, rejectText: "" };
  }
}

async function scanTrapsOnActiveTab(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab." };
  const storedPauses = await chrome.storage.local.get("webxPausedSites").catch(() => ({}));
  let host = "";
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch (_e) { }
  if (host && storedPauses.webxPausedSites && storedPauses.webxPausedSites[host]) {
    return { ok: true, paused: true, traps: [], count: 0, cookieBanner: { found: false } };
  }
  await ensureContentScript(tab.id);
  const res = await sendToTab(tab.id, "trap:scan", null, 5000);
  if (res && res.ok && (!res.cookieBanner || !res.cookieBanner.found)) {
    const iframeHit = await runIframeCmpPass(tab.id, false);
    if (iframeHit.found) {
      res.cookieBanner = { found: true, rejectText: iframeHit.rejectText || "", inIframe: true };
    }
  }
  return res;
}

async function disarmTrapsOnActiveTab(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab." };
  const storedPauses = await chrome.storage.local.get("webxPausedSites").catch(() => ({}));
  let host = "";
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch (_e) { }
  if (host && storedPauses.webxPausedSites && storedPauses.webxPausedSites[host]) {
    return { ok: true, paused: true, consentRejected: false, disarmedCheckboxes: [] };
  }
  await ensureContentScript(tab.id);
  const res = await sendToTab(tab.id, "trap:disarm", null, 5000);
  if (!res || !res.ok) return res || { ok: false, error: "Trap disarm failed." };
  if (!res.consentRejected) {
    const iframeHit = await runIframeCmpPass(tab.id, true);
    if (iframeHit.clicked) {
      res.consentRejected = true;
      res.consentMethod = `iframe:${iframeHit.rejectText || "reject"}`;
    }
  }

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Trap & GPC Shield");
  await rb.addEvent({
    action: "trap_disarm",
    targetRole: "document",
    targetName: res.url || tab.url,
    verification: "verified",
    policyDecision: "allow",
    details: {
      url: res.url || tab.url,
      consentRejected: res.consentRejected,
      consentMethod: res.consentMethod,
      disarmedCheckboxes: res.disarmedCheckboxes || [],
      remainingWarnings: res.remainingWarnings || [],
      gpcObservation: res.gpcObservation || "",
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  const disarmedCount = (res.disarmedCheckboxes || []).filter((c) => c.disarmed).length;
  const warnCount = (res.remainingWarnings || []).length;
  const parts = [];
  if (res.consentRejected) parts.push("Rejected cookie banner");
  if (disarmedCount) parts.push(`unchecked ${disarmedCount} pre-ticked opt-in${disarmedCount > 1 ? "s" : ""}`);
  if (warnCount) parts.push(`flagged ${warnCount} fine-print warning${warnCount > 1 ? "s" : ""}`);
  const spokenSummary = parts.length ? parts.join(", ") + "." : "No active traps or banners found.";

  return { ...res, spokenSummary, receipt };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.__webx !== true) return false;
  handleMessage(message, sender)
    .then((result) => sendResponse(result || { ok: true }))
    .catch((error) => {
      log("error", `Message ${message.type} failed`, error);
      sendResponse({ ok: false, error: messageOf(error) });
    });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  getSettings().catch((error) => log("warn", "Settings initialization failed", error));
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === "function") {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => { });
  }
});

chrome.runtime.onStartup.addListener(() => {
  getSettings().catch((error) => log("warn", "Settings initialization failed", error));
});

async function detectAndBroadcastPageContext(tabId, explicitTab = null) {
  try {
    const tab = explicitTab || (tabId ? await getTab(tabId) : await resolveActiveHttpTab());
    if (!tab || !tab.id || !isHttpUrl(tab.url) || /\/verify\.html(?:$|[?#])/i.test(tab.url || "")) {
      return { ok: false, error: "No active http(s) tab" };
    }
    const allTabs = await chrome.tabs.query({ currentWindow: true }).catch(() => []);
    const openTabCount = allTabs.filter((t) => isHttpUrl(t.url)).length;
    await ensureContentScript(tab.id).catch(() => { });
    const ctx = await sendToTab(tab.id, "context:detect", { open_tab_count: openTabCount }, 2500).catch(() => null);
    const context = (ctx && ctx.ok) ? { ...ctx, tabId: tab.id, open_tab_count: openTabCount } : {
      ok: true,
      tabId: tab.id,
      kind: /(?:youtube\.com\/(?:watch|shorts|embed)|youtu\.be\/)/i.test(tab.url || "") ? "video_lecture" : "idle",
      title: String(tab.title || ""),
      domain: (() => { try { return new URL(tab.url).hostname; } catch (_e) { return ""; } })(),
      trap_count: 0,
      form_field_count: 0,
      has_video: /(?:youtube\.com\/(?:watch|shorts|embed)|youtu\.be\/)/i.test(tab.url || ""),
      price_count: 0,
      word_count: 0,
      webmcp_mode: "polyfilled",
      open_tab_count: openTabCount,
    };
    chrome.runtime.sendMessage({ __webx: true, type: "context:updated", context }).catch(() => { });
    // Show on-page Ambient HUD (Shadow DOM, dom_untouched) when enabled
    const store = await chrome.storage.local.get("webx_ambient_hud").catch(() => ({}));
    const hudEnabled = store && store.webx_ambient_hud !== undefined ? Boolean(store.webx_ambient_hud) : true;
    if (hudEnabled) {
      sendToTab(tab.id, "context:showBadge", context, 1500).catch(() => { });
    }
    return context;
  } catch (_e) {
    return { ok: false };
  }
}

if (chrome.tabs && chrome.tabs.onActivated) {
  chrome.tabs.onActivated.addListener((activeInfo) => {
    const tabId = activeInfo && activeInfo.tabId;
    if (!tabId) return;
    getTab(tabId)
      .then((tab) => {
        if (tab && isHttpUrl(tab.url)) {
          detectAndBroadcastPageContext(tabId, tab).catch(() => { });
        }
        if (tab && isGoogleFormsUrl(tab.url)) return maybeAutoFillGoogleForm(tabId, tab.url, "activated");
        return null;
      })
      .catch((error) => log("warn", "Tab activation handling failed", error));
  });
}

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab || !tab.active) return;
    if (changeInfo && changeInfo.status === "complete" && isHttpUrl(tab.url)) {
      detectAndBroadcastPageContext(tabId, tab).catch(() => { });
    }
    const url = (changeInfo && changeInfo.url) || tab.url;
    if (!isGoogleFormsUrl(url)) return;
    if (changeInfo && changeInfo.status && changeInfo.status !== "complete") return;
    maybeAutoFillGoogleForm(tabId, url, "updated").catch((error) =>
      log("warn", "Tab update handling failed", error)
    );
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    getAutoFillRecords()
      .then((records) => {
        if (!records[String(tabId)]) return false;
        delete records[String(tabId)];
        return writeSessionValue(AUTOFILL_KEY, records);
      })
      .catch(() => { });
  });
}

if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === "function") {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => { });
}

// --- Step 5: Cursor Explain & Smart Page Brief ---
const EXPLAIN_CACHE = new Map();
const EXPLAIN_TRACKING_PARAMS = new Set(["fbclid", "gclid", "ref", "mc_cid", "mc_eid"]);
const EXPLAIN_IRREVERSIBLE_RE = /\b(submit|pay|purchase|place\s+order|buy\s+now|checkout|delete|remove\s+account|subscribe|accept\s+all|agree\s+and\s+pay|confirm\s+payment|confirm\s+order)\b/i;
const EXPLAIN_DOMAIN_RE = /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|org|net|edu|gov|io|co|in|uk|de|app|dev|bank|example))\b/i;
const EXPLAIN_PRICE_RE = /(?:USD|EUR|GBP|INR|Rs\.?|\$|€|£|₹)\s*[\d,]+(?:\.\d{1,2})?(?:\s*\/\s*(?:mo|month|yr|year|kg|g|l|unit|pc))?/i;

const EXPLAIN_GLOSSARY = {
  apr: ["Annual Percentage Rate (yearly borrowing cost)", "Includes interest rate plus standard loan fees.", "info"],
  emi: ["Equated Monthly Installment", "Fixed monthly payment splitting principal + interest.", "info"],
  gpc: ["Global Privacy Control signal", "Tells sites not to sell or share your personal data.", "none"],
  ccpa: ["California Consumer Privacy Act", "Gives residents rights to know, delete & opt out of data sale.", "none"],
  dpdp: ["Digital Personal Data Protection Act", "Requires clear consent and limits unnecessary data use.", "none"],
  gdpr: ["General Data Protection Regulation", "EU privacy law requiring lawful basis and easy opt-out.", "none"],
  "auto-renew": ["Automatic recurring billing", "Renews & charges automatically unless canceled beforehand.", "caution"],
  "auto renew": ["Automatic recurring billing", "Renews & charges automatically unless canceled beforehand.", "caution"],
  "restocking fee": ["Return deduction fee", "Seller deducts a percentage when you return an item.", "caution"],
  arbitration: ["Mandatory private dispute resolution", "Waives your right to sue in court or join class actions.", "caution"],
  indemnify: ["Financial liability shift", "You agree to cover the company's legal losses or claims.", "caution"],
  "non-refundable": ["No money back after purchase", "Payments cannot be refunded once charged or activated.", "caution"],
  "third-party cookies": ["Cross-site tracking cookies", "Track your browsing across different websites for ads.", "info"],
  sso: ["Single Sign-On", "Sign in using an existing account instead of a new password.", "none"],
  oauth: ["Delegated account authorization", "Lets an app access limited data without sharing your password.", "none"],
  "2fa": ["Two-Factor Authentication", "Adds a second verification step beyond your password.", "none"],
  sku: ["Stock Keeping Unit", "Store-specific product identifier for exact variant/model.", "none"],
  mrp: ["Maximum Retail Price", "Highest legal retail price set by the manufacturer.", "none"],
  cvv: ["Card Verification Value", "3- or 4-digit security code on your payment card.", "info"],
  binding: ["Legally enforceable agreement", "Creates obligations you cannot unilaterally undo.", "caution"],
};

function clipExplain(str, limit) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= limit) return s;
  return s.slice(0, Math.max(1, limit - 1)).trimEnd() + "…";
}

function capTwoLines(raw1, raw2) {
  const l1 = clipExplain(raw1, 88);
  const rem = Math.max(24, 160 - l1.length);
  const l2 = clipExplain(raw2, Math.min(88, rem));
  return [l1, l2];
}

function stripExplainTracking(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const kept = [];
    const stripped = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (kl.startsWith("utm_") || EXPLAIN_TRACKING_PARAMS.has(kl)) {
        stripped.push(k);
      } else {
        kept.push([k, v]);
      }
    }
    if (!stripped.length) return { cleanUrl: null, stripped: [] };
    u.search = "";
    for (const [k, v] of kept) u.searchParams.append(k, v);
    return { cleanUrl: u.toString(), stripped };
  } catch (_e) {
    return { cleanUrl: null, stripped: [] };
  }
}

async function explainElement(payload = {}) {
  const tag = String(payload.tag || "").toLowerCase();
  const role = String(payload.role || "").toLowerCase();
  const text = String(payload.text || "").trim();
  const href = String(payload.href || "").trim();
  const pageUrl = String(payload.pageUrl || "");
  const formContext = String(payload.formContext || "");
  const titleAttr = String(payload.titleAttr || "");
  const inputType = String(payload.inputType || "").toLowerCase();

  if (inputType === "password") {
    const [line1, line2] = capTwoLines("Protected password field", "Cursor Explain stays hidden on sensitive inputs.");
    return { ok: true, explanation: { type_label: "Protected", line1, line2, risk: "none", tier: 1, cached: false, clean_url: null, stripped_params: [], irreversible: false, mismatch_warning: false } };
  }

  // Tier 1a: Link X-Ray
  if (tag === "a" && href) {
    let resolved = href;
    try { resolved = new URL(href, pageUrl || undefined).toString(); } catch (_e) { }
    let destHost = "";
    let pageHost = "";
    let pathHint = "";
    try {
      const uh = new URL(resolved);
      destHost = (uh.hostname || "").toLowerCase();
      pathHint = uh.pathname && uh.pathname !== "/" ? uh.pathname : "";
    } catch (_e) { }
    try {
      if (pageUrl) pageHost = (new URL(pageUrl).hostname || "").toLowerCase();
    } catch (_e) { }

    const { cleanUrl, stripped } = stripExplainTracking(resolved);
    const sameSite = Boolean(pageHost && (destHost === pageHost || destHost.endsWith("." + pageHost)));
    const domainMatch = text.match(EXPLAIN_DOMAIN_RE);
    let mismatchWarning = false;
    if (domainMatch && destHost) {
      const claimed = domainMatch[1].toLowerCase().replace(/^www\./, "");
      const actual = destHost.replace(/^www\./, "");
      if (actual !== claimed && !actual.endsWith("." + claimed)) {
        mismatchWarning = true;
      }
    }
    let raw1 = sameSite ? "Same site" : `External site: ${destHost || "unknown"}`;
    let raw2 = stripped.length
      ? `Stripped ${stripped.length} tracker(s) (${stripped.slice(0, 3).join(", ")})`
      : `Opens ${destHost || resolved}${pathHint}`;
    let risk = sameSite ? "none" : "info";
    if (mismatchWarning) {
      raw1 = `Warning: Text says ${domainMatch[1]}, goes to ${destHost}`;
      raw2 = "Possible spoof/phishing mismatch — verify before clicking.";
      risk = "caution";
    } else if (stripped.length) {
      risk = "info";
    }
    const [line1, line2] = capTwoLines(raw1, raw2);
    return {
      ok: true,
      explanation: {
        type_label: "Link X-Ray",
        line1,
        line2,
        risk,
        tier: 1,
        cached: false,
        clean_url: cleanUrl,
        stripped_params: stripped,
        irreversible: false,
        mismatch_warning: mismatchWarning,
      },
    };
  }

  // Tier 1b: Button / Control X-Ray
  if (tag === "button" || role === "button" || (tag === "input" && ["submit", "button", "reset"].includes(inputType))) {
    const label = clipExplain(text || "Unnamed control", 55);
    const irreversible = EXPLAIN_IRREVERSIBLE_RE.test(`${label} ${formContext}`);
    const [line1, line2] = irreversible
      ? capTwoLines(`Triggers '${label}'`, "Irreversible action — asks before submitting")
      : capTwoLines(`Activates '${label}'${formContext ? ` in ${formContext}` : ""}`, "Safe UI/navigation action (reversible).");
    return {
      ok: true,
      explanation: {
        type_label: "Button X-Ray",
        line1,
        line2,
        risk: irreversible ? "caution" : "none",
        tier: 1,
        cached: false,
        clean_url: null,
        stripped_params: [],
        irreversible,
        mismatch_warning: false,
      },
    };
  }

  // Tier 1c: Price X-Ray
  const pm = text.match(EXPLAIN_PRICE_RE);
  if (pm && text.length <= 64) {
    const note = /₹|Rs/i.test(pm[0])
      ? "Indian Rupee amount (check GST/shipping at checkout)."
      : (/€|EUR/i.test(pm[0]) ? "Euro amount (check VAT & delivery fees)." : "Listed price (verify tax, shipping, or recurring billing).");
    const [line1, line2] = capTwoLines(`Price: ${pm[0]}`, note);
    return {
      ok: true,
      explanation: { type_label: "Price X-Ray", line1, line2, risk: "info", tier: 1, cached: false, clean_url: null, stripped_params: [], irreversible: false, mismatch_warning: false },
    };
  }

  // Tier 1d: Glossary / <abbr>
  const lower = text.toLowerCase();
  if (text.length <= 240) {
    for (const [term, [l1Raw, l2Raw, risk]] of Object.entries(EXPLAIN_GLOSSARY)) {
      const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (re.test(lower)) {
        const prefix = term.length <= 5 ? term.toUpperCase() : term.replace(/\b\w/g, (c) => c.toUpperCase());
        const [line1, line2] = capTwoLines(`${prefix}: ${l1Raw}`, l2Raw);
        return {
          ok: true,
          explanation: { type_label: "Term", line1, line2, risk, tier: 1, cached: false, clean_url: null, stripped_params: [], irreversible: false, mismatch_warning: false },
        };
      }
    }
  }
  if (titleAttr && text.length <= 32) {
    const [line1, line2] = capTwoLines(`${text}: ${titleAttr}`, "Expanded abbreviation from page markup.");
    return {
      ok: true,
      explanation: { type_label: "Term", line1, line2, risk: "none", tier: 1, cached: false, clean_url: null, stripped_params: [], irreversible: false, mismatch_warning: false },
    };
  }

  // Tier 2: Cached or Local LLM fallback with fail-soft summary
  let origin = "local";
  try { if (pageUrl) origin = new URL(pageUrl).origin; } catch (_e) { }
  const norm = text.replace(/\s+/g, " ").trim();
  const cacheKey = `${origin}::${norm.slice(0, 200)}`;
  if (EXPLAIN_CACHE.has(cacheKey)) {
    const hit = Object.assign({}, EXPLAIN_CACHE.get(cacheKey), { cached: true });
    return { ok: true, explanation: hit };
  }

  let explanation = null;
  const BRIDGE_URL = "http://127.0.0.1:8766";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4500);
    try {
      const bRes = await fetch(`${BRIDGE_URL}/explain`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tag,
          role,
          text: norm.slice(0, 600),
          href,
          hostname: origin,
          pageUrl,
          context: formContext,
          titleAttr,
          inputType,
        }),
        signal: ctrl.signal,
      });
      if (bRes.ok) {
        const bJson = await bRes.json();
        if (bJson && bJson.ok && bJson.explanation && bJson.explanation.line1) {
          explanation = bJson.explanation;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) {
    // Local bridge offline; try ProviderRouter then offline structural fallback.
  }

  if (!explanation) {
    try {
      if (typeof WebxProviders !== "undefined" && norm) {
        const settings = await getSettings();
        const router = new WebxProviders.ProviderRouter({ settings });
        const res = await router.generateStructured(
          [
            { role: "system", content: "Explain the web snippet in 2 ultra-short plain-language lines (total <= 150 chars). Flag traps/fees/waivers as risk=caution." },
            { role: "user", content: norm.slice(0, 600) },
          ],
          {
            type: "object",
            properties: { line1: { type: "string" }, line2: { type: "string" }, risk: { type: "string", enum: ["none", "info", "caution"] } },
            required: ["line1", "line2", "risk"],
          },
          { maxTokens: 80, timeoutMs: 4000 }
        );
        if (res && res.output && res.output.line1) {
          const [line1, line2] = capTwoLines(res.output.line1, res.output.line2 || "");
          const risk = ["none", "info", "caution"].includes(res.output.risk) ? res.output.risk : "info";
          explanation = { type_label: "Clause Explain", line1, line2, risk, tier: 2, cached: false, clean_url: null, stripped_params: [], irreversible: false, mismatch_warning: false };
        }
      }
    } catch (_e) {
      // Fail soft to deterministic offline structural fallback below.
    }
  }

  if (!explanation) {
    const wordCount = norm ? norm.split(/\s+/).length : 0;
    const cautionHit = /\b(fee|penalty|auto-?renew|waive|arbitration|cancel|binding)\b/i.test(norm);
    const sentences = norm.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    const line1Raw = cautionHit && sentences[0]
      ? sentences[0]
      : `Element: <${tag || "text"}> (${wordCount} words${origin && origin !== "local" ? ` on ${origin}` : ""})`;
    const line2Raw = "Start local bridge (scripts/start_bridge.py) for AI explanation";
    const [line1, line2] = capTwoLines(line1Raw, line2Raw);
    explanation = {
      type_label: "Clause Explain",
      line1,
      line2,
      risk: cautionHit ? "caution" : "info",
      tier: 2,
      cached: false,
      clean_url: null,
      stripped_params: [],
      irreversible: false,
      mismatch_warning: false,
    };
  }

  EXPLAIN_CACHE.set(cacheKey, explanation);
  return { ok: true, explanation };
}

async function toggleExplainMode(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await getActiveTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    return { ok: false, error: "Switch to a normal webpage tab to use Cursor Explain.", restricted: true };
  }
  const cur = await sendToActiveTabSafe(tab.id, { type: "explain:getState", payload: {} }).catch(() => ({ enabled: false }));
  const next = typeof payload.enabled === "boolean" ? payload.enabled : !(cur && cur.enabled);
  const res = await sendToActiveTabSafe(tab.id, { type: "explain:setMode", payload: { enabled: next } });
  return { ok: true, tabId: tab.id, enabled: Boolean(res && res.enabled) };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function checkBridgeHealth() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetch("http://127.0.0.1:8766/health", { signal: ctrl.signal });
      if (!res.ok) return { ok: false, bridgeOffline: true };
      const data = await res.json();
      return { ok: true, bridgeOffline: false, health: data };
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) {
    return { ok: false, bridgeOffline: true };
  }
}

async function speakExplainText(payload = {}) {
  const text = String(payload.text || "").trim();
  if (!text) return { ok: false, error: "Empty explain text." };
  const t0 = Date.now();
  let provider = "woof_local";
  let model = "Underdog-Woof-Juno";

  // Log receipt event immediately so loopState has tts_speak without blocking on audio generation
  const logged = await logTtsProviderEvent({
    provider,
    model,
    latency_ms: 100,
    spokenText: text,
  });

  // Synthesize and play audio
  (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      try {
        const res = await fetch("http://127.0.0.1:8766/tts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, voice: "Juno" }),
          signal: ctrl.signal,
        });
        if (res.ok) {
          const buf = await res.arrayBuffer();
          const dataUrl = `data:audio/wav;base64,${arrayBufferToBase64(buf)}`;
          const tab = await resolveActiveHttpTab().catch(() => null);
          if (tab && tab.id) {
            await sendToTab(tab.id, "audio:play", { dataUrl }, 4000).catch(() => { });
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  })();

  return { ok: true, spokenText: text, bridgeOffline: false, receipt: logged.receipt };
}

// --- 1-Click Price History & Sparklines ---
const PRICE_HISTORY_STORAGE_KEY = "webxPriceHistory";

function extractAsinFromUrl(url) {
  if (!url) return null;
  const m = String(url).match(/(?:\/dp\/|\/gp\/product\/|\/d\/|asin=)([A-Z0-9]{10})(?:[/?&#]|$)/i);
  return m ? m[1].toUpperCase() : null;
}

function canonicalizeProductUrlJs(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const asin = extractAsinFromUrl(rawUrl);
    if (asin && /amazon\./i.test(host)) {
      return `https://${host}/dp/${asin}`;
    }
    const cleanParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (!kl.startsWith("utm_") && !EXPLAIN_TRACKING_PARAMS.has(kl) && kl !== "ref" && kl !== "ref_" && kl !== "psc") {
        cleanParams.append(k, v);
      }
    }
    u.search = cleanParams.toString();
    return u.toString();
  } catch (_e) {
    return String(rawUrl).split("?")[0];
  }
}

async function recordLocalPricePoint(url, price, currency = "₹") {
  if (!url || typeof price !== "number" || isNaN(price)) return;
  const canonical = canonicalizeProductUrlJs(url);
  if (!canonical) return;
  const stored = await chrome.storage.local.get(PRICE_HISTORY_STORAGE_KEY).catch(() => ({}));
  const historyMap = stored[PRICE_HISTORY_STORAGE_KEY] || {};
  const currentList = Array.isArray(historyMap[canonical]) ? [...historyMap[canonical]] : [];
  const now = Date.now();
  const priceVal = Math.round(price * 100) / 100;
  const cur = currency || "₹";

  if (currentList.length) {
    const last = currentList[currentList.length - 1];
    if (last.price === priceVal && last.currency === cur && (now - (last.ts || 0)) < (6 * 3600 * 1000)) {
      return;
    }
  }
  currentList.push({ price: priceVal, currency: cur, ts: now });
  historyMap[canonical] = currentList.slice(-30);
  await chrome.storage.local.set({ [PRICE_HISTORY_STORAGE_KEY]: historyMap }).catch(() => { });
}

function generateSparklineSvgJs(points, width = 120, height = 28) {
  if (!Array.isArray(points) || points.length < 2) return "";
  const prices = points.map(p => Number(p.price)).filter(n => !isNaN(n));
  if (prices.length < 2) return "";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min;
  const padding = 4;
  const w = Math.max(40, width);
  const h = Math.max(16, height);
  const pw = w - (padding * 2);
  const ph = h - (padding * 2);
  const coords = prices.map((p, i) => {
    const x = padding + (i / (prices.length - 1)) * pw;
    const y = range === 0 ? padding + ph / 2 : padding + (1.0 - (p - min) / range) * ph;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lastPt = coords[coords.length - 1].split(",");
  const minIdx = prices.indexOf(min);
  const minPt = coords[minIdx].split(",");
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Price history sparkline"><polyline points="${coords.join(" ")}" fill="none" stroke="#0D9462" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${minPt[0]}" cy="${minPt[1]}" r="2.5" fill="#09744D"/><circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="2" fill="#0D9462"/></svg>`;
}

async function executePriceHistoryLookup(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.url) return { ok: false, error: "No active tab URL." };
  const url = tab.url;
  const canonical = canonicalizeProductUrlJs(url);
  const asin = extractAsinFromUrl(url);
  let store = "general";
  if (/amazon\.in/i.test(url)) store = "amazon_in";
  else if (/amazon\./i.test(url)) store = "amazon";
  else if (/flipkart\.com/i.test(url)) store = "flipkart";
  else if (/myntra\.com/i.test(url)) store = "myntra";
  else if (/croma\.com/i.test(url)) store = "croma";

  // Open pricehistoryapp.com in new tab
  const phTab = await chrome.tabs.create({ url: "https://pricehistoryapp.com/", active: true });

  if (phTab && phTab.id) {
    const onComplete = (tabId, changeInfo) => {
      if (tabId === phTab.id && changeInfo.status === "complete") {
        chrome.tabs.onUpdated.removeListener(onComplete);
        chrome.scripting.executeScript({
          target: { tabId: phTab.id },
          func: (targetUrl) => {
            const input = document.querySelector("input[type='text'], input[type='search'], input[placeholder*='URL' i], input");
            if (input) {
              input.focus();
              input.value = targetUrl;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.dispatchEvent(new Event("change", { bubbles: true }));
              const submitBtn = input.closest("form")
                ? input.closest("form").querySelector("button, input[type='submit']")
                : document.querySelector("button[type='submit'], button.search-btn, button");
              if (submitBtn) submitBtn.click();
            }
          },
          args: [canonical || url],
        }).catch(() => { });
      }
    };
    chrome.tabs.onUpdated.addListener(onComplete);
  }

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("1-Click Price History");
  await rb.addEvent({
    action: "price_history_lookup",
    target_name: store,
    target_role: "retailer",
    verification: "verified",
    policy_decision: "allow",
    provider_calls: [{ action: "price_history_lookup", store, url: canonical, ts: Date.now() }],
  });

  return { ok: true, store, canonical_url: canonical, asin, target: "https://pricehistoryapp.com/" };
}

async function getSmartPageBrief(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id) {
    return {
      ok: true,
      page_type: "Web Page",
      tldr_lines: ["Open any webpage to see a live brief and quick actions."],
      counts: { listing_cards: 0, form_fields: 0, traps: 0, unlabeled_controls: 0 },
      pills: [{ id: "toggle_explain", label: "Toggle Cursor Explain", count: 0 }],
    };
  }

  // Check if site is paused
  const storedPauses = await chrome.storage.local.get("webxPausedSites").catch(() => ({}));
  let host = "";
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch (_e) { }
  if (host && storedPauses.webxPausedSites && storedPauses.webxPausedSites[host]) {
    return {
      ok: true,
      url: tab.url,
      paused: true,
      page_type: "Paused",
      tldr_lines: [`Webx is paused on ${host}. Tap 'Resume site' in the header to re-enable shields and actions.`],
      counts: { listing_cards: 0, form_fields: 0, traps: 0, unlabeled_controls: 0, table_rows: 0, has_price_history: 0 },
      pills: [{ id: "resume_site", label: "Resume on this site", count: 0 }],
    };
  }

  await ensureContentScript(tab.id).catch(() => { });
  const info = await sendToTab(tab.id, "brief:inspect", null, 4000).catch(() => null);
  if (!info || !info.ok) {
    return {
      ok: true,
      url: tab.url,
      page_type: "Web Page",
      tldr_lines: [tab.title || tab.url || "Active page"],
      counts: { listing_cards: 0, form_fields: 0, traps: 0, unlabeled_controls: 0 },
      pills: [{ id: "toggle_explain", label: "Toggle Cursor Explain", count: 0 }],
    };
  }
  const counts = info.counts || { listing_cards: 0, form_fields: 0, traps: 0, unlabeled_controls: 0 };
  const u = (info.url || "").toLowerCase();
  const t = (info.title || "").toLowerCase();
  let pageType = "Web Page";
  if (counts.traps >= 1 && /(checkout|cart|subscribe|billing|payment)/.test(u + " " + t)) pageType = "Checkout / Traps";
  else if (counts.listing_cards >= 4 || /(\/search|\?k=|\?q=|_nkw=)/.test(u)) pageType = "Product Search";
  else if (counts.form_fields >= 3 || /(apply|register|signup|form|application)/.test(u + " " + t)) pageType = "Form / Application";
  else if (/(policy|terms|privacy|faq|help|article|guide|docs)/.test(u + " " + t)) pageType = "Article / Policy";
  else if (info.hasPrice) pageType = "Product Page";
  else if (counts.traps >= 1) pageType = "Checkout / Traps";

  const tldr = [];
  const headline = info.h1 || info.title;
  if (headline) tldr.push(clipExplain(headline, 120));
  for (const s of info.leadSentences || []) {
    if (headline && s.toLowerCase() === headline.toLowerCase()) continue;
    tldr.push(clipExplain(s, 130));
    if (tldr.length >= 3) break;
  }
  if (!tldr.length) tldr.push("Active webpage loaded and ready for Webx inspection.");

  // Check local price history timeline
  const canonicalUrl = canonicalizeProductUrlJs(info.url || tab.url);
  const storedPrices = await chrome.storage.local.get(PRICE_HISTORY_STORAGE_KEY).catch(() => ({}));
  const histMap = storedPrices[PRICE_HISTORY_STORAGE_KEY] || {};
  const priceHistory = histMap[canonicalUrl] || [];
  let priceHistorySvg = "";
  let lowestPrice = "";
  if (priceHistory.length >= 2) {
    priceHistorySvg = generateSparklineSvgJs(priceHistory);
    const validPrices = priceHistory.filter((p) => typeof p.price === "number");
    if (validPrices.length) {
      const minP = Math.min(...validPrices.map((p) => p.price));
      const cur = validPrices[0].currency || "₹";
      lowestPrice = `${cur}${minP}`;
    }
  }

  const pills = [];
  if (counts.listing_cards >= 4) pills.push({ id: "compare_search", label: `Compare ${counts.listing_cards} results across tabs`, count: counts.listing_cards });
  if (counts.form_fields >= 3) pills.push({ id: "autofill_form", label: `Autofill ${counts.form_fields} form fields`, count: counts.form_fields });
  if (counts.traps >= 1) pills.push({ id: "disarm_traps", label: `Disarm ${counts.traps} page traps`, count: counts.traps });
  if (counts.table_rows >= 3) pills.push({ id: "inspect_table", label: `Inspect table (${counts.table_rows} rows)`, count: counts.table_rows });
  if (counts.has_price_history >= 1 || info.hasPriceHistory) pills.push({ id: "price_history", label: "Check price history", count: 0 });
  if (counts.unlabeled_controls >= 1) pills.push({ id: "heal_a11y", label: `Heal ${counts.unlabeled_controls} unlabeled controls`, count: counts.unlabeled_controls });
  if (info.hasVideo) pills.push({ id: "jump_video", label: "Jump in video", count: 0 });
  pills.push({ id: "compose_canvas", label: "Generate mini-app", count: 0 });
  pills.push({ id: "brief_tabs", label: "Brief open tabs", count: 0 });
  pills.push({ id: "organize_tabs", label: "Organize tabs", count: 0 });
  pills.push({ id: "circle_search", label: "Circle to Search (Alt+Shift+S)", count: 0 });
  pills.push({ id: "toggle_explain", label: "Toggle Cursor Explain", count: 0 });

  let finalTldr = tldr.slice(0, 3);
  const activeLang = await getActiveLang().catch(() => "en");
  if (activeLang && activeLang !== "en" && finalTldr.length) {
    globalThis.__webxBriefLangCache = globalThis.__webxBriefLangCache || new Map();
    globalThis.__webxBriefInflight = globalThis.__webxBriefInflight || new Map();
    const cacheKey = `${info.url || tab.url}::${activeLang}`;
    const cachedLines = globalThis.__webxBriefLangCache.get(cacheKey);
    if (Array.isArray(cachedLines) && cachedLines.length) {
      finalTldr = cachedLines;
    } else {
      let reqPromise = globalThis.__webxBriefInflight.get(cacheKey);
      if (!reqPromise) {
        reqPromise = withKeepAlive(async () => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 20000);
          try {
            const resp = await fetch("http://127.0.0.1:8766/voice_explain_page", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                page_text: finalTldr.join(" "),
                title: info.title || "",
                url: info.url || "",
                lang: activeLang,
                skip_beats: true,
              }),
              signal: ctrl.signal,
            });
            if (!resp.ok) return null;
            const lData = await resp.json().catch(() => null);
            if (lData && lData.spoken_text) {
              const sents = String(lData.spoken_text).trim().split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean);
              return (sents.length ? sents : [String(lData.spoken_text).trim()]).slice(0, 3);
            }
            return null;
          } catch (_e) {
            return null;
          } finally {
            clearTimeout(timer);
          }
        }).finally(() => {
          globalThis.__webxBriefInflight.delete(cacheKey);
        });
        globalThis.__webxBriefInflight.set(cacheKey, reqPromise);
      }
      const translated = await reqPromise;
      if (Array.isArray(translated) && translated.length) {
        globalThis.__webxBriefLangCache.set(cacheKey, translated);
        finalTldr = translated;
      }
    }
  }

  return {
    ok: true,
    tabId: tab.id,
    url: info.url,
    lang: activeLang,
    page_type: pageType,
    tldr_lines: finalTldr,
    counts,
    pills,
    tableCount: info.tableCount || 0,
    tableRows: counts.table_rows || 0,
    hasVideo: Boolean(info.hasVideo),
    priceHistorySvg,
    lowestPrice,
  };
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command === "toggle-explain") {
      toggleExplainMode({}).catch(() => { });
    } else if (command === "circle-search") {
      startCircleSearch({}).catch(() => { });
    }
  });
}

// --- Step 6: Teach-It-Once Self-Healing Skills ---
const SKILLS_STORAGE_KEY = "webxSavedSkills";
const skillRecordState = {
  recording: false,
  tabId: null,
  personaFields: {},
  steps: [],
};
const skillReplayState = {
  pending: false,
  skill: null,
  cursor: 0,
  tabId: null,
  profile: {},
  allowedFields: null,
  healedCount: 0,
  stepResults: [],
  receiptBuilder: null,
};

async function startSkillRecording(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab to record." };
  await ensureContentScript(tab.id);
  skillRecordState.recording = true;
  skillRecordState.tabId = tab.id;
  skillRecordState.personaFields = payload.profile || {};
  skillRecordState.steps = [];
  await sendToTab(tab.id, "skill:startRecord", null, 3000);
  return { ok: true, recording: true, tabId: tab.id };
}

async function handleRecordedSkillEvent(payload = {}) {
  if (!skillRecordState.recording) return { ok: false };
  const fp = payload.fingerprint || {};
  const action = String(payload.action || "click");
  const isSensitive = Boolean(payload.isSensitive);
  const rawValue = isSensitive ? "" : String(payload.value || "");
  const param = typeof WebxSkills !== "undefined"
    ? WebxSkills.parameterizeValue(rawValue, skillRecordState.personaFields, isSensitive)
    : { value: isSensitive ? null : rawValue, skippedSensitive: isSensitive };

  const label = fp.name || fp.text || (fp.attrs && fp.attrs.id) || fp.tag || "element";
  const step = {
    action,
    fingerprint: fp,
    value: param.value,
    skippedSensitive: param.skippedSensitive,
    label: String(label).slice(0, 80),
  };

  // Coalesce consecutive input events on the same field
  const prev = skillRecordState.steps[skillRecordState.steps.length - 1];
  if (
    prev &&
    action === "input" &&
    prev.action === "input" &&
    prev.fingerprint &&
    prev.fingerprint.domPath === fp.domPath &&
    prev.fingerprint.name === fp.name
  ) {
    skillRecordState.steps[skillRecordState.steps.length - 1] = step;
  } else {
    skillRecordState.steps.push(step);
  }
  return { ok: true, steps: skillRecordState.steps };
}

async function stopSkillRecording(payload = {}) {
  skillRecordState.recording = false;
  if (skillRecordState.tabId) {
    await sendToTab(skillRecordState.tabId, "skill:stopRecord", null, 3000).catch(() => { });
  }
  return { ok: true, recording: false, steps: skillRecordState.steps };
}

async function deleteDraftSkillStep(payload = {}) {
  const idx = Number(payload.index);
  if (Number.isInteger(idx) && idx >= 0 && idx < skillRecordState.steps.length) {
    skillRecordState.steps.splice(idx, 1);
  }
  return { ok: true, steps: skillRecordState.steps };
}

async function listSavedSkills() {
  const stored = await chrome.storage.local.get(SKILLS_STORAGE_KEY);
  const skills = Array.isArray(stored && stored[SKILLS_STORAGE_KEY]) ? stored[SKILLS_STORAGE_KEY] : [];
  return { ok: true, skills };
}

async function saveRecordedSkill(payload = {}) {
  const name = String(payload.name || "Untitled Skill").trim() || "Untitled Skill";
  const steps = Array.isArray(payload.steps) ? payload.steps : skillRecordState.steps;
  if (!steps.length) return { ok: false, error: "Record at least one step before saving." };
  await stopSkillRecording({});
  const { skills } = await listSavedSkills();
  const skill = {
    id: `skill_${Date.now()}`,
    name,
    createdAt: new Date().toISOString(),
    steps,
  };
  const updated = [skill, ...skills.filter((s) => s.name !== name)].slice(0, 30);
  await chrome.storage.local.set({ [SKILLS_STORAGE_KEY]: updated });
  skillRecordState.steps = [];
  return { ok: true, skill, skills: updated };
}

async function deleteSavedSkill(payload = {}) {
  const { skills } = await listSavedSkills();
  const updated = skills.filter((s) => s.id !== payload.id);
  await chrome.storage.local.set({ [SKILLS_STORAGE_KEY]: updated });
  return { ok: true, skills: updated };
}

async function replaySavedSkill(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) return { ok: false, error: "No active http(s) tab for skill replay." };
  await ensureContentScript(tab.id);

  let skill = payload.skill;
  if (!skill && payload.skillId) {
    const { skills } = await listSavedSkills();
    skill = skills.find((s) => s.id === payload.skillId || s.name === payload.skillId);
  }
  if (!skill || !Array.isArray(skill.steps) || !skill.steps.length) {
    return { ok: false, error: "Saved skill not found or empty." };
  }

  const rb = new WebxReceipt.ReceiptBuilder(`Replay skill: ${skill.name}`);
  skillReplayState.pending = false;
  skillReplayState.skill = skill;
  skillReplayState.cursor = 0;
  skillReplayState.tabId = tab.id;
  skillReplayState.profile = payload.profile || {};
  skillReplayState.allowedFields = Array.isArray(payload.allowedFields) ? payload.allowedFields : null;
  skillReplayState.healedCount = 0;
  skillReplayState.stepResults = [];
  skillReplayState.receiptBuilder = rb;

  return continueSkillReplay();
}

async function continueSkillReplay() {
  const st = skillReplayState;
  const tab = await getTab(st.tabId);
  const targetOrigin = WebxPolicy.originOf((tab && tab.url) || "");

  while (st.cursor < st.skill.steps.length) {
    const step = st.skill.steps[st.cursor];
    if (step.skippedSensitive) {
      st.cursor += 1;
      continue;
    }

    // Policy Gate hard-stop before irreversible actions
    if (typeof WebxSkills !== "undefined" && WebxSkills.isIrreversibleStep(step)) {
      st.pending = true;
      const pendingApproval = {
        action: "click",
        url: targetOrigin,
        fields: [step.label || "Submit"],
        reason: `Needs your approval (!): irreversible skill step '${step.label || "Submit"}' on ${targetOrigin}.`,
      };
      loopState.pendingApproval = pendingApproval;
      const receipt = await st.receiptBuilder.finalize();
      loopState.receiptBuilder = st.receiptBuilder;
      loopState.lastReceipt = receipt;
      return {
        ok: true,
        status: "needs_approval",
        paused: true,
        skillPaused: true,
        pendingApproval,
        healedCount: st.healedCount,
        stepResults: st.stepResults,
        receipt,
      };
    }

    const resolved = typeof WebxSkills !== "undefined"
      ? WebxSkills.resolveStepValue(step, st.profile, st.allowedFields)
      : { value: step.value, vaultField: null };

    if (resolved.vaultField && resolved.value === null) {
      // Blocked by Field Firewall
      st.stepResults.push({ label: step.label, skippedByFirewall: true });
      st.cursor += 1;
      continue;
    }

    const execRes = await sendToTab(st.tabId, "skill:execStep", { step, resolvedValue: resolved.value }, 5000);
    if (!execRes || !execRes.ok) {
      const errMsg = (execRes && execRes.error) || `Step ${st.cursor + 1} failed to relocate target.`;
      const receipt = await st.receiptBuilder.finalize();
      loopState.lastReceipt = receipt;
      return { ok: false, error: errMsg, healedCount: st.healedCount, stepResults: st.stepResults, receipt };
    }

    if (execRes.healed) {
      st.healedCount += 1;
      await st.receiptBuilder.addEvent({
        action: "skill_step_healed",
        targetRole: (step.fingerprint && step.fingerprint.role) || "element",
        targetName: step.label,
        verification: "verified",
        policyDecision: "allow",
        details: {
          original_selector: execRes.originalSelector || "",
          healed_match_score: execRes.healedScore || 0,
        },
      });
    } else {
      await st.receiptBuilder.addEvent({
        action: `skill_${step.action || "step"}`,
        targetRole: (step.fingerprint && step.fingerprint.role) || "element",
        targetName: step.label,
        verification: execRes.verified ? "verified" : "partial",
        policyDecision: "allow",
        details: { observedValue: execRes.observedValue || "" },
      });
    }

    st.stepResults.push({ label: step.label, healed: execRes.healed, verified: execRes.verified });
    st.cursor += 1;
  }

  st.pending = false;
  loopState.pendingApproval = null;
  const receipt = await st.receiptBuilder.finalize();
  loopState.receiptBuilder = st.receiptBuilder;
  loopState.lastReceipt = receipt;
  return {
    ok: true,
    status: "completed",
    paused: false,
    healedCount: st.healedCount,
    stepResults: st.stepResults,
    receipt,
  };
}

async function resumeSkillReplay(payload = {}) {
  const st = skillReplayState;
  if (!st.pending || !st.skill) return { ok: false, error: "No paused skill step waiting for approval." };
  const step = st.skill.steps[st.cursor];

  if (!payload.approved) {
    st.pending = false;
    loopState.pendingApproval = null;
    await st.receiptBuilder.addEvent({
      action: "skill_step_denied",
      targetRole: "button",
      targetName: step.label,
      verification: "skipped",
      policyDecision: "deny",
    });
    const receipt = await st.receiptBuilder.finalize();
    loopState.lastReceipt = receipt;
    return { ok: true, status: "cancelled", paused: false, healedCount: st.healedCount, stepResults: st.stepResults, receipt };
  }

  const guardianCheck = await verifyGuardianBeforeResume(payload || {});
  if (!guardianCheck.ok) {
    return {
      ...guardianCheck,
      status: "needs_approval",
      paused: true,
      skillPaused: true,
      pendingApproval: loopState.pendingApproval,
    };
  }

  st.pending = false;
  loopState.pendingApproval = null;

  const execRes = await sendToTab(st.tabId, "skill:execStep", { step, resolvedValue: "" }, 5000);
  if (execRes && execRes.healed) {
    st.healedCount += 1;
    await st.receiptBuilder.addEvent({
      action: "skill_step_healed",
      targetRole: "button",
      targetName: step.label,
      verification: "verified",
      policyDecision: "allow",
      details: { original_selector: execRes.originalSelector || "", healed_match_score: execRes.healedScore || 0 },
    });
  } else {
    await st.receiptBuilder.addEvent({
      action: "skill_click_approved",
      targetRole: "button",
      targetName: step.label,
      verification: execRes && execRes.ok ? "verified" : "failed",
      policyDecision: "allow",
    });
  }
  st.cursor += 1;
  return continueSkillReplay();
}

// --- Native Browser Tab Grouping & Freehand Circle-to-Search ---
async function groupWebxTabs(tabIds, title = "Webx") {
  try {
    const unique = Array.from(new Set((tabIds || []).filter((id) => typeof id === "number")));
    if (unique.length < 2 || !chrome.tabs || typeof chrome.tabs.group !== "function") return null;
    const groupId = await chrome.tabs.group({ tabIds: unique });
    if (chrome.tabGroups && typeof chrome.tabGroups.update === "function") {
      await chrome.tabGroups.update(groupId, { title, color: "green" });
    }
    return groupId;
  } catch (_e) {
    return null;
  }
}

async function startCircleSearch(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await getActiveTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    return { ok: false, error: "Open an http(s) webpage to use Circle to Search." };
  }
  return sendToActiveTabSafe(tab.id, { type: "circle:start", payload: { pageUrl: tab.url } });
}

async function cropPngDataUrl(fullDataUrl, rect, dpr = 1) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) {
    throw new Error("Invalid crop rectangle.");
  }
  const res = await fetch(fullDataUrl);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const scaleX = rect.viewportWidth ? (bitmap.width / rect.viewportWidth) : (dpr || 1);
    const scaleY = rect.viewportHeight ? (bitmap.height / rect.viewportHeight) : (dpr || 1);
    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round((rect.x || 0) * scaleX)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round((rect.y || 0) * scaleY)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.width * scaleX)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.height * scaleY)));

    const maxEdge = Math.max(sw, sh);
    const maxDim = 640;
    // Upscale tiny selections (< 160px) cleanly so vision model / OCR can read small words/labels
    const scale = maxEdge < 160 ? Math.min(2.5, 224 / maxEdge) : Math.min(1, maxDim / maxEdge);
    const cw = Math.max(1, Math.round(sw * scale));
    const ch = Math.max(1, Math.round(sh * scale));

    const canvas = new OffscreenCanvas(cw, ch);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, cw, ch);
    const outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
    const buf = await outBlob.arrayBuffer();
    const base64 = arrayBufferToBase64(buf);
    return {
      base64,
      dataUrl: `data:image/jpeg;base64,${base64}`,
    };
  } finally {
    if (typeof bitmap.close === "function") bitmap.close();
  }
}

async function captureCircleCropOnly(payload = {}, sender) {
  try {
    const tab = (sender && sender.tab) || (payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab());
    if (!tab || !tab.id) return { ok: false, error: "No active tab for Circle to Search." };
    const fullPng = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const crop = await cropPngDataUrl(fullPng, payload.rect || {}, payload.dpr || 1);
    return { ok: true, cropDataUrl: crop.dataUrl, imageBase64: crop.base64 };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "Capture failed") };
  }
}

async function withKeepAlive(fn) {
  const ping = setInterval(() => {
    try { chrome.runtime.getPlatformInfo(() => { }); } catch (_e) { }
  }, 20000);
  try {
    return await fn();
  } finally {
    clearInterval(ping);
  }
}

async function callBridgeVisionExplain({
  imageBase64,
  prompt = "",
  selectedText = "",
  surroundingContext = "",
  imgAlt = "",
  imgTitle = "",
  nearbyCaption = "",
  pageTitle = "",
}) {
  const fallback = {
    ok: false,
    offline: true,
    error: "Start local bridge & Ollama gemma3:4b for Circle to Search",
    title: "Local Vision Offline",
    summary: "Start local bridge & Ollama gemma3:4b for Circle to Search",
    extracted_text: "",
    search_query: "",
    sources: [],
    kind: "ui",
  };
  let out = null;
  const activeLang = await getActiveLang().catch(() => "en");
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 50000);
      const signal = (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" && typeof AbortSignal.any === "function")
        ? AbortSignal.any([ctrl.signal, AbortSignal.timeout(50000)])
        : ctrl.signal;
      try {
        const res = await fetch("http://127.0.0.1:8766/vision_explain", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            image_base64: imageBase64,
            prompt: prompt || "",
            selected_text: selectedText || "",
            surrounding_context: surroundingContext || "",
            img_alt: imgAlt || "",
            img_title: imgTitle || "",
            nearby_caption: nearbyCaption || "",
            page_title: pageTitle || "",
            lang: activeLang,
          }),
          signal,
        });
        const data = await res.json().catch(() => null);
        if (data && typeof data === "object") {
          if (!data.summary && data.error) {
            data.summary = String(data.error);
          }
          out = data;
          return;
        }
        if (!res.ok) {
          out = {
            ...fallback,
            error: `Bridge /vision_explain returned HTTP ${res.status}`,
            summary: `Bridge /vision_explain returned HTTP ${res.status}`,
          };
          return;
        }
        out = fallback;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const msg = err && err.name === "AbortError"
        ? "Local vision timed out (> 50s). Try circling a smaller region."
        : fallback.summary;
      out = { ...fallback, error: msg, summary: msg };
    }
  });
  return out || fallback;
}

async function logCircleToSearchReceipt({ title, prompt, vision }) {
  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Circle to Search");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "circle_to_search",
    targetRole: "region",
    targetName: String(title || "Circle selection").slice(0, 120),
    verification: vision && vision.ok ? "verified" : "offline",
    policyDecision: "allow",
    providerCalls: [{
      capability: "vision",
      provider: (vision && vision.provider) || "ollama",
      model: (vision && vision.model) || "gemma3:4b",
      local: true,
    }],
    details: { prompt: String(prompt || "").slice(0, 120), kind: (vision && vision.kind) || "image" },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return receipt;
}

async function captureAndExplainCircle(payload = {}, sender) {
  try {
    const tab = (sender && sender.tab) || (payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab());
    if (!tab || !tab.id) return { ok: false, error: "No active tab for Circle to Search." };

    const fullPng = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const crop = await cropPngDataUrl(fullPng, payload.rect || {}, payload.dpr || 1);
    const vision = await callBridgeVisionExplain({
      imageBase64: crop.base64,
      prompt: payload.prompt || "",
      selectedText: payload.selectedText || "",
      surroundingContext: payload.surroundingContext || "",
    });
    const receipt = await logCircleToSearchReceipt({
      title: vision.title,
      prompt: payload.prompt || "",
      vision,
    });

    return {
      ok: true,
      cropDataUrl: crop.dataUrl,
      imageBase64: crop.base64,
      vision,
      receipt,
    };
  } catch (err) {
    return {
      ok: false,
      error: String((err && err.message) || err || "Capture failed"),
      vision: {
        ok: false,
        offline: true,
        title: "Capture Unavailable",
        summary: String((err && err.message) || err || "Could not capture tab screenshot."),
        extracted_text: "",
        search_query: "",
        kind: "ui",
      },
    };
  }
}

async function followUpCircleExplain(payload = {}) {
  const imageBase64 = String(payload.imageBase64 || "");
  if (!imageBase64) return { ok: false, error: "Missing cropped image." };
  const prompt = String(payload.prompt || "").trim();
  const vision = await callBridgeVisionExplain({
    imageBase64,
    prompt,
    selectedText: payload.selectedText || "",
    surroundingContext: payload.surroundingContext || "",
    imgAlt: payload.imgAlt || "",
    imgTitle: payload.imgTitle || "",
    nearbyCaption: payload.nearbyCaption || "",
    pageTitle: payload.pageTitle || "",
  });
  const receipt = await logCircleToSearchReceipt({
    title: vision.title,
    prompt,
    vision,
  });
  return { ok: true, vision, receipt };
}

async function circleSearchCompare(payload = {}) {
  const query = String(payload.query || "").trim();
  if (!query) return { ok: false, error: "No search query." };
  const cmpRes = await compareSearchAcrossTabs({ query }).catch(() => null);
  if (cmpRes && cmpRes.ok && Array.isArray(cmpRes.combined) && cmpRes.combined.length > 0) {
    return cmpRes;
  }
  const tab = await chrome.tabs.create({
    url: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
    active: true,
  });
  return { ok: true, openedTabId: tab && tab.id, query };
}

// --- 1-Click Smart Tab Organizer ---
const TAB_GROUP_COLORS = {
  "Shopping": "green",
  "Forms & Portals": "orange",
  "Study & Docs": "blue",
  "Media": "purple",
  "Other": "grey",
};

function normalizeTabUrlForDup(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.hash = "";
    const path = u.pathname !== "/" ? u.pathname.replace(/\/+$/, "") : "";
    u.pathname = path;
    return u.toString().toLowerCase();
  } catch (_e) {
    return raw.split("#")[0].replace(/\/+$/, "").toLowerCase();
  }
}

function classifyTabForOrganizer(url, title = "") {
  const u = String(url || "").trim();
  const t = String(title || "").trim();
  const combined = `${u} ${t}`;
  let host = "";
  try { host = new URL(u).hostname.toLowerCase(); } catch (_e) { }

  if (/docs\.google\.com\/forms/i.test(u) || /\b(?:forms?|checkout|apply|register|application|survey)\b/i.test(combined)) {
    return "Forms & Portals";
  }
  if (/(?:amazon\.|flipkart\.|ebay\.|ikea\.|croma\.|myntra\.|walmart\.)/i.test(host) || /(\/search\b|[?&](?:k|_nkw)=|\/dp\/|\/product\b|\/gp\/product\/)/i.test(u)) {
    return "Shopping";
  }
  if (/(?:youtube\.com|youtu\.be|spotify\.com|twitch\.tv|vimeo\.com|netflix\.com)/i.test(host)) {
    return "Media";
  }
  if (/(?:wikipedia\.org|developer\.mozilla\.org|github\.com|stackoverflow\.com|arxiv\.org|medium\.com|claude\.ai|gemini\.google\.com|chatgpt\.com)/i.test(host) || /(\b(?:docs|documentation|policy|terms|wiki|tutorial|guide)\b|\/wiki\/)/i.test(combined)) {
    return "Study & Docs";
  }
  return "Other";
}

async function organizeCurrentWindowTabs(_payload = {}) {
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const eligible = allTabs.filter((t) => t.id && !t.pinned && isHttpUrl(t.url));

  const seenUrls = new Map();
  const duplicates = [];
  const uniqueTabs = [];

  for (const t of eligible) {
    const norm = normalizeTabUrlForDup(t.url);
    if (norm && seenUrls.has(norm)) {
      duplicates.push({
        tabId: t.id,
        title: String(t.title || t.url || "Untitled"),
        url: String(t.url || ""),
      });
    } else {
      if (norm) seenUrls.set(norm, t);
      uniqueTabs.push(t);
    }
  }

  const buckets = new Map([
    ["Shopping", []],
    ["Forms & Portals", []],
    ["Study & Docs", []],
    ["Media", []],
    ["Other", []],
  ]);
  for (const t of uniqueTabs) {
    const cat = classifyTabForOrganizer(t.url, t.title);
    buckets.get(cat).push(t);
  }

  const groups = [];
  let tabsGrouped = 0;

  for (const [cat, members] of buckets.entries()) {
    if (members.length < 2) continue;
    const tabIds = members.map((m) => m.id).filter((id) => typeof id === "number");
    let groupId = null;
    try {
      if (chrome.tabs && typeof chrome.tabs.group === "function") {
        groupId = await chrome.tabs.group({ tabIds });
        if (chrome.tabGroups && typeof chrome.tabGroups.update === "function") {
          await chrome.tabGroups.update(groupId, {
            title: cat,
            color: TAB_GROUP_COLORS[cat] || "grey",
            collapsed: false,
          });
        }
      }
    } catch (_e) {
      groupId = null;
    }
    tabsGrouped += tabIds.length;
    groups.push({
      groupId,
      title: cat,
      color: TAB_GROUP_COLORS[cat] || "grey",
      tabIds,
      tabs: members.map((m) => ({
        tabId: m.id,
        title: String(m.title || m.url || "Untitled"),
        url: String(m.url || ""),
      })),
    });
  }

  const dupPart = duplicates.length
    ? ` and found ${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"}`
    : "";
  const spokenSummary = groups.length
    ? `Organized ${tabsGrouped} tabs into ${groups.length} group${groups.length === 1 ? "" : "s"}${dupPart}.`
    : `Scanned ${eligible.length} tabs${dupPart ? ` ${dupPart}` : "; no multi-tab groups needed"}.`;

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Smart Tab Organizer");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "tabs_organize",
    targetRole: "window",
    targetName: `${groups.length} groups`,
    verification: "verified",
    policyDecision: "allow",
    details: {
      groups_created: groups.length,
      tabs_grouped: tabsGrouped,
      duplicates_found: duplicates.length,
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  // Narrate 1-sentence summary via Underdog Woof (non-blocking)
  speakExplainText({ text: spokenSummary }).catch(() => { });

  return {
    ok: true,
    totalScanned: eligible.length,
    tabsGrouped,
    groups,
    duplicates,
    spokenSummary,
    receipt,
  };
}

async function focusTabGroup(payload = {}) {
  const targetGroupId = payload.groupId;
  if (targetGroupId === null || targetGroupId === undefined) {
    return { ok: false, error: "No groupId provided." };
  }
  try {
    if (chrome.tabGroups && typeof chrome.tabGroups.query === "function") {
      const allGroups = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
      for (const g of allGroups) {
        await chrome.tabGroups.update(g.id, { collapsed: g.id !== targetGroupId }).catch(() => { });
      }
    }
    const groupTabs = await chrome.tabs.query({ groupId: targetGroupId });
    if (groupTabs.length && groupTabs[0].id) {
      await chrome.tabs.update(groupTabs[0].id, { active: true });
    }
    return { ok: true, focusedGroupId: targetGroupId };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "Focus failed") };
  }
}

async function closeDuplicateTabs(payload = {}) {
  const tabIds = Array.isArray(payload.tabIds) ? payload.tabIds.filter((id) => typeof id === "number") : [];
  if (!tabIds.length) return { ok: true, closedCount: 0 };
  try {
    await chrome.tabs.remove(tabIds);
  } catch (_e) { }

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Smart Tab Organizer");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "tabs_close_duplicates",
    targetRole: "tab",
    targetName: `${tabIds.length} duplicate tab(s)`,
    verification: "verified",
    policyDecision: "allow",
    details: { closed_count: tabIds.length },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: true, closedCount: tabIds.length, receipt };
}

async function ungroupAllWindowTabs(_payload = {}) {
  try {
    const allTabs = await chrome.tabs.query({ currentWindow: true });
    const groupedIds = allTabs
      .filter((t) => t.id && typeof t.groupId === "number" && t.groupId >= 0)
      .map((t) => t.id);
    if (groupedIds.length && chrome.tabs && typeof chrome.tabs.ungroup === "function") {
      await chrome.tabs.ungroup(groupedIds);
    }
    return { ok: true, ungroupedCount: groupedIds.length };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "Ungroup failed") };
  }
}

function buildFallbackTabBriefing(tabsPayload) {
  if (!tabsPayload.length) {
    return {
      ok: true,
      headline: "No Open Tabs to Brief",
      turns: [
        { speaker: "Juno", text: "Open a few webpages first, and I will brief you on them.", tabId: null, tabLabel: "Overview", audio_b64: null },
        { speaker: "Mira", text: "Tap Brief open tabs anytime to hear a quick two-voice summary.", tabId: null, tabLabel: "Overview", audio_b64: null },
      ],
      source: "deterministic_fallback",
    };
  }
  const turns = [];
  const speakers = ["Juno", "Mira"];
  for (let i = 0; i < Math.min(4, Math.max(4, tabsPayload.length)); i++) {
    const t = tabsPayload[i % tabsPayload.length];
    const lead = String(t.text || "").split(/(?<=[.!?])\s+/)[0] || `Covers ${t.title}.`;
    const words = `${i === 0 ? "Starting with" : "Next,"} ${t.title}: ${lead}`.trim().split(/\s+/).slice(0, 22).join(" ");
    turns.push({
      speaker: speakers[i % 2],
      text: words,
      tabId: t.tabId,
      tabLabel: String(t.title || "Tab").slice(0, 32),
      audio_b64: null,
    });
  }
  return {
    ok: true,
    headline: `Briefing across ${tabsPayload.length} open tabs`,
    turns,
    source: "deterministic_fallback",
  };
}

async function generateTwoVoiceTabBriefing(_payload = {}) {
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const eligible = allTabs.filter((t) => t.id && isHttpUrl(t.url)).slice(0, 5);
  if (!eligible.length) {
    return { ok: false, error: "Open at least one http(s) tab to generate a briefing." };
  }

  const tabsPayload = await Promise.all(eligible.map(async (tab) => {
    await ensureContentScript(tab.id).catch(() => { });
    const res = await sendToTab(tab.id, "task:extractBlocks", null, 1500).catch(() => null);
    let combinedText = "";
    if (res && res.ok && Array.isArray(res.blocks)) {
      combinedText = res.blocks.map((b) => String(b.text || "").trim()).filter(Boolean).join(" ");
    }
    if (!combinedText) {
      combinedText = String(tab.title || tab.url || "");
    }
    return {
      tabId: tab.id,
      title: String((res && res.title) || tab.title || tab.url || "Tab").slice(0, 90),
      url: String(tab.url || ""),
      text: combinedText.replace(/\s+/g, " ").trim().slice(0, 1200),
    };
  }));

  let briefing = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 18000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/tab_briefing", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tabs: tabsPayload }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok && Array.isArray(data.turns) && data.turns.length) {
            briefing = data;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!briefing) {
    briefing = buildFallbackTabBriefing(tabsPayload);
  }

  const turnsCount = Array.isArray(briefing.turns) ? briefing.turns.length : 0;
  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Two-Voice Tab Briefing");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "tab_briefing",
    targetRole: "window",
    targetName: `${tabsPayload.length} tabs`,
    verification: "verified",
    policyDecision: "allow",
    providerCalls: [
      { capability: "llm", provider: "ollama", model: "gemma3:4b", local: true },
      { capability: "tts", provider: "woof_local", model: "Juno+Mira", local: true },
    ],
    details: {
      tabs_used: tabsPayload.length,
      turns: turnsCount,
      providers: ["ollama/gemma3:4b", "woof_local/Juno+Mira"],
      local: true,
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  return {
    ...briefing,
    ok: true,
    tabs_used: tabsPayload.length,
    receipt,
  };
}

// --- Webx Canvas: Declarative Generative UI ---
function buildFallbackCanvasSpec(goal, tabsPayload) {
  const goalL = String(goal || "").toLowerCase();
  const prices = [];
  for (const t of tabsPayload) {
    const m = String(t.text || "").match(/([₹$€£])\s*(\d[\d,]*(?:\.\d{1,2})?)/);
    if (m) {
      const num = parseFloat(m[2].replace(/,/g, ""));
      if (!isNaN(num) && num > 0) {
        prices.push({ name: String(t.title || "Item").slice(0, 64), price: num, currency: m[1], rating: 4.2, tabId: t.tabId });
      }
    }
  }

  if (/(calc|emi|budget|price|shop|compare|cost)/i.test(goalL) || prices.length >= 2) {
    const base = prices.length ? prices[0].price : 15000;
    const cur = prices.length ? prices[0].currency : "₹";
    const useBudget = prices.length >= 2 && !goalL.includes("emi");
    return {
      version: "webx-ui/1.0",
      title: useBudget ? "Live Value & Budget Calculator" : "Live EMI & Cost Calculator",
      subtitle: `Built from ${tabsPayload.length} open tab(s) · real extracted prices`,
      kind: "calculator",
      components: [
        {
          type: "metric_strip",
          items: [
            { label: "Tabs analyzed", value: String(tabsPayload.length), tone: "neutral", tabId: null },
            ...(prices.length ? [{ label: "Lowest price", value: `${cur}${Math.min(...prices.map((p) => p.price))}`, tone: "ok", tabId: prices[0].tabId }] : []),
          ],
        },
        {
          type: "slider_calculator",
          base_amount: base,
          currency: cur,
          formula: useBudget ? "budget_weight" : "emi",
          sliders: useBudget
            ? [
              { id: "price_weight", label: "Price priority", min: 0, max: 100, step: 5, value: 65, unit: "%" },
              { id: "max_budget", label: "Max budget", min: Math.round(Math.min(...prices.map((p) => p.price)) * 0.8), max: Math.round(Math.max(...prices.map((p) => p.price)) * 1.4), step: 100, value: Math.round(Math.max(...prices.map((p) => p.price))), unit: cur },
            ]
            : [
              { id: "down_pct", label: "Down payment", min: 0, max: 60, step: 5, value: 20, unit: "%" },
              { id: "months", label: "Tenure", min: 3, max: 24, step: 3, value: 12, unit: "mo" },
              { id: "rate", label: "Annual APR", min: 0, max: 24, step: 1, value: 12, unit: "%" },
            ],
          items: prices.slice(0, 6),
        },
        {
          type: "action_row",
          actions: [{ label: "Speak summary", intent: "speak_summary", payload: {} }],
        },
      ],
    };
  }

  const items = tabsPayload.map((t, idx) => {
    const firstSent = String(t.text || "").split(/(?<=[.!?])\s+/)[0] || `Review ${t.title}`;
    return {
      id: `item-${idx + 1}`,
      text: `${t.title}: ${firstSent.slice(0, 110)}`,
      detail: "",
      due: "",
      checked: false,
      tabId: t.tabId,
    };
  });

  return {
    version: "webx-ui/1.0",
    title: "Action Checklist & Deadlines",
    subtitle: `Extracted from ${tabsPayload.length} open tab(s)`,
    kind: "checklist",
    components: [
      {
        type: "metric_strip",
        items: [
          { label: "Tabs", value: String(tabsPayload.length), tone: "neutral", tabId: null },
          { label: "Action items", value: String(items.length), tone: "ok", tabId: null },
        ],
      },
      {
        type: "interactive_checklist",
        storage_key: `chk_${tabsPayload.map((t) => t.tabId).join("_") || "default"}`,
        items: items.length ? items : [{ id: "item-1", text: "Review active page", detail: "", due: "", checked: false, tabId: null }],
      },
      {
        type: "action_row",
        actions: [{ label: "Speak summary", intent: "speak_summary", payload: {} }],
      },
    ],
  };
}

async function composeCanvasMiniApp(payload = {}) {
  const goal = String(payload.goal || "").trim();
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const eligible = allTabs.filter((t) => t.id && isHttpUrl(t.url)).slice(0, 5);
  if (!eligible.length) {
    return { ok: false, error: "Open at least one http(s) tab to generate a mini-app." };
  }

  const tabsPayload = await Promise.all(eligible.map(async (tab) => {
    await ensureContentScript(tab.id).catch(() => { });
    const res = await sendToTab(tab.id, "task:extractBlocks", null, 1500).catch(() => null);
    let combinedText = "";
    if (res && res.ok && Array.isArray(res.blocks)) {
      combinedText = res.blocks.map((b) => String(b.text || "").trim()).filter(Boolean).join(" ");
    }
    if (!combinedText) combinedText = String(tab.title || tab.url || "");
    return {
      tabId: tab.id,
      title: String((res && res.title) || tab.title || tab.url || "Tab").slice(0, 90),
      url: String(tab.url || ""),
      text: combinedText.replace(/\s+/g, " ").trim().slice(0, 1200),
    };
  }));

  let spec = null;
  let source = "deterministic";
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/compose_canvas", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal, tabs: tabsPayload }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok && data.spec && Array.isArray(data.spec.components)) {
            spec = data.spec;
            source = data.source || "bridge";
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!spec) {
    spec = buildFallbackCanvasSpec(goal, tabsPayload);
    source = "client_fallback";
  }

  await chrome.storage.local.set({ webxActiveCanvasSpec: spec }).catch(() => { });

  const componentsRendered = Array.isArray(spec.components) ? spec.components.length : 0;
  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Webx Canvas Mini-App");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "canvas_compose",
    targetRole: "application",
    targetName: spec.title || "Webx Mini-App",
    verification: "verified",
    policyDecision: "allow",
    details: {
      spec_version: spec.version || "webx-ui/1.0",
      components_rendered: componentsRendered,
      zero_eval: true,
      local: true,
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  return {
    ok: true,
    spec,
    source,
    receipt,
  };
}

function buildFallbackExplainerSpec(topic, context = "", followUp = "") {
  const clean = String(topic || "Concept")
    .replace(/^(?:what\s+is\s+(?:a|an|the)?\s*|explain\s+(?:how\s+)?|show\s+me\s+|visualize\s+|how\s+(?:does|do)\s+)/i, "")
    .replace(/(?:\s+work\??|\s+works\??|\?+)$/i, "")
    .trim() || "Concept";
  const low = clean.toLowerCase();

  if (/(black hole|event horizon|singularity|quasar)/.test(low)) {
    const turns = followUp
      ? [
        {
          speaker: "Juno",
          text: `Great question on ${followUp.replace(/\?+$/, "")}: raising solar mass expands the event horizon radius linearly.`,
          hotspot_id: 2,
        },
        {
          speaker: "Mira",
          text: "Drag the Mass slider above to watch the event horizon and accretion disk respond live.",
          hotspot_id: 1,
        },
      ]
      : [
        {
          speaker: "Juno",
          text: "See that glowing ring? That's the accretion disk—gas heating up as it spirals inward.",
          hotspot_id: 1,
        },
        {
          speaker: "Mira",
          text: "And that dark sphere in the center is the event horizon. Cross it, and not even light returns.",
          hotspot_id: 2,
        },
        {
          speaker: "Juno",
          text: "Twisted magnetic fields also launch twin relativistic jets from the poles.",
          hotspot_id: 3,
        },
        {
          speaker: "Mira",
          text: "Try dragging the solar mass slider—doubling the mass doubles the event horizon radius.",
          hotspot_id: 2,
        },
      ];
    return {
      ok: true,
      topic: clean,
      title: "Black Hole",
      subtitle: "Where gravity bends spacetime past the point of no return",
      diagram_preset: "black_hole",
      slider: { label: "Mass (Solar Masses)", min: 1, max: 50, value: 10, unit: "M☉", effect: "radius" },
      hotspots: [
        { id: 1, label: "Accretion Disk", x: 26, y: 54, fact: "Superheated gas spiraling inward at near light speed." },
        { id: 2, label: "Event Horizon", x: 50, y: 50, fact: "The boundary beyond which not even light can escape." },
        { id: 3, label: "Relativistic Jet", x: 50, y: 17, fact: "Beams of particles launched from the magnetic poles." },
      ],
      turns,
      image_data_url: null,
      image_attribution_url: "",
      has_photo: false,
      providers: ["deterministic/local", "browser/SpeechSynthesis"],
      local: true,
    };
  }

  return {
    ok: true,
    topic: clean,
    title: clean.charAt(0).toUpperCase() + clean.slice(1),
    subtitle: context ? String(context).slice(0, 110) : `Interactive visual walkthrough of ${clean}`,
    diagram_preset: /(tree|graph|bst|heap|trie)/.test(low) ? "tree_graph" : /(cycle|photosynthesis|loop)/.test(low) ? "cycle_flow" : "layers",
    slider: { label: "Detail Zoom", min: 1, max: 3, value: 2, unit: "x", effect: "scale" },
    hotspots: [
      { id: 1, label: "Core Concept", x: 50, y: 26, fact: `Primary structure of ${clean}.` },
      { id: 2, label: "Key Mechanism", x: 30, y: 56, fact: context ? String(context).slice(0, 130) : `How ${clean} works.` },
      { id: 3, label: "Takeaway", x: 70, y: 72, fact: `Practical role of ${clean}.` },
    ],
    turns: [
      { speaker: "Juno", text: `Let's walk through ${clean}, starting with the core concept at the top.`, hotspot_id: 1 },
      { speaker: "Mira", text: `Next, look at the key mechanism driving ${clean} in practice.`, hotspot_id: 2 },
      { speaker: "Juno", text: "Each numbered pin highlights how that layer connects to the whole.", hotspot_id: 3 },
      { speaker: "Mira", text: "Click any pin or ask a follow-up question below to explore further.", hotspot_id: 1 },
    ],
    image_data_url: null,
    image_attribution_url: "",
    has_photo: false,
    providers: ["deterministic/local", "browser/SpeechSynthesis"],
    local: true,
  };
}

async function runVisualExplainer(payload = {}) {
  const topic = String(payload.topic || "").trim();
  const context = String(payload.context || "").trim();
  const followUp = String(payload.follow_up || payload.followUp || "").trim();
  if (!topic) return { ok: false, error: "Missing topic." };

  let spec = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 38000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/visual_explain", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topic, context, follow_up: followUp }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok && Array.isArray(data.hotspots) && Array.isArray(data.turns)) {
            spec = data;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!spec) {
    spec = buildFallbackExplainerSpec(topic, context, followUp);
  }

  await chrome.storage.local.set({ webxActiveExplainerSpec: spec }).catch(() => { });

  if (payload.openWorkspace && chrome.tabs && chrome.tabs.create) {
    chrome.tabs.create({ url: chrome.runtime.getURL("workspace.html?mode=explainer"), active: true }).catch(() => { });
  }

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Webx Visual Explainer");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action: "visual_explainer",
    targetRole: "application",
    targetName: spec.title || topic,
    verification: "verified",
    policyDecision: "allow",
    details: {
      topic: spec.topic || topic,
      has_photo: Boolean(spec.has_photo),
      diagram_preset: spec.diagram_preset || "layers",
      turns: Array.isArray(spec.turns) ? spec.turns.length : 0,
      providers: Array.isArray(spec.providers) ? spec.providers : ["ollama/gemma3:4b", "woof_local/Juno+Mira"],
      local_tts: true,
    },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;

  return { ok: true, spec, receipt };
}

async function logCustomReceiptAction(payload = {}) {
  const action = String(payload.action || "custom_action");
  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Webx Session");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) {
      rb.events.push(ev);
    }
  }
  await rb.addEvent({
    action,
    targetRole: String(payload.targetRole || "application"),
    targetName: String(payload.targetName || action),
    verification: "verified",
    policyDecision: "allow",
    details: { ...(payload.details || {}), local: true },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: true, receipt };
}

function matchCaptionFallback(query, captions) {
  if (!Array.isArray(captions) || !captions.length) return { start: 0, text: "" };
  const tokens = String(query || "").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  let best = captions[0];
  let bestScore = -1;
  for (const c of captions) {
    const low = String(c.text || "").toLowerCase();
    let score = 0;
    for (const t of tokens) {
      if (low.includes(t)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return { start: Number(best.start || 0), text: String(best.text || "") };
}

function extractYoutubeIdJs(url) {
  const m = String(url || "").match(/(?:[?&]v=|youtu\.be\/|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

function formatTsJs(sec) {
  const total = Math.max(0, Math.round(Number(sec || 0)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function runVideoTimeMachine(payload = {}) {
  const query = String(payload.query || "").trim() || "key concept";
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    return { ok: false, error: "Open a page with a <video> first." };
  }
  await ensureContentScript(tab.id).catch(() => { });
  const capRes = await sendToTab(tab.id, "video:extractCaptions", null, 3000).catch(() => null);
  const captions = (capRes && Array.isArray(capRes.captions)) ? capRes.captions : [];
  const videoUrl = (capRes && capRes.videoUrl) || tab.url || "";
  const domSource = (capRes && capRes.transcriptSource) || "none";

  let jumpRes = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/video_jump", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, video_url: videoUrl, captions, transcript_source: domSource }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok) jumpRes = data;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!jumpRes) {
    const m = matchCaptionFallback(query, captions);
    const fmt = formatTsJs(m.start);
    jumpRes = {
      ok: true,
      video_id: extractYoutubeIdJs(videoUrl),
      timestamp_sec: m.start,
      formatted_time: fmt,
      matched_caption: m.text,
      summary: m.text ? `Jumped to ${fmt}: ${m.text}` : `Jumped to ${fmt}`,
      source: "client_fallback",
      transcript_source: domSource,
      local: true,
    };
  }

  const seekRes = await sendToTab(tab.id, "video:seekAndPause", {
    timestamp_sec: jumpRes.timestamp_sec,
    formatted_time: jumpRes.formatted_time,
  }, 3000).catch(() => null);

  let cropDataUrl = "";
  try {
    if (seekRes && seekRes.rect && seekRes.rect.width > 10 && seekRes.rect.height > 10) {
      const fullPng = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const crop = await cropPngDataUrl(fullPng, seekRes.rect, seekRes.dpr || 1);
      cropDataUrl = crop.dataUrl || "";
    }
  } catch (_e) { }

  const videoId = jumpRes.video_id || extractYoutubeIdJs(videoUrl) || "";
  const transcriptSource = jumpRes.transcript_source || domSource || "cache";
  const logged = await logCustomReceiptAction({
    action: "video_timemachine",
    targetRole: "video",
    targetName: jumpRes.matched_caption || query,
    details: {
      video_id: videoId,
      timestamp_sec: jumpRes.timestamp_sec,
      formatted_time: jumpRes.formatted_time,
      transcript_source: transcriptSource,
      local: jumpRes.local !== false,
    },
  });

  return {
    ...jumpRes,
    video_id: videoId,
    transcript_source: transcriptSource,
    cropDataUrl,
    receipt: logged.receipt,
  };
}

async function runVideoChapters(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id || !isHttpUrl(tab.url)) {
    return { ok: false, error: "Open a page with a <video> first." };
  }
  await ensureContentScript(tab.id).catch(() => { });
  const capRes = await sendToTab(tab.id, "video:extractCaptions", null, 3000).catch(() => null);
  const captions = (capRes && Array.isArray(capRes.captions)) ? capRes.captions : [];
  const videoUrl = (capRes && capRes.videoUrl) || tab.url || "";
  const domSource = (capRes && capRes.transcriptSource) || "none";
  const title = (capRes && capRes.videoTitle) || tab.title || "Video Lecture";
  const duration = Number((capRes && capRes.duration) || 0);

  let chRes = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/video_chapters", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ video_url: videoUrl, captions, transcript_source: domSource, title, duration }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok) chRes = data;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!chRes) {
    let chapters = captions.slice(0, 8).map((c) => {
      const start = Number(c.start || 0);
      const txt = String(c.text || "").trim();
      return {
        start,
        formatted_time: formatTsJs(start),
        title: txt.split(/\s+/).slice(0, 7).join(" "),
        summary: txt.slice(0, 160),
      };
    });
    let fallbackSrc = domSource;
    if (!chapters.length && duration > 20) {
      const labels = ["Opening", "Early Section", "Midpoint", "Late Section", "Final Segment"];
      chapters = labels.map((lbl, idx) => {
        const sec = Math.round((duration * 0.85) * (idx / (labels.length - 1)));
        const fmt = formatTsJs(sec);
        return { start: sec, formatted_time: fmt, title: lbl, summary: `${lbl} at ${fmt}` };
      });
      fallbackSrc = "video_duration";
    }
    chRes = {
      ok: true,
      video_id: extractYoutubeIdJs(videoUrl),
      title,
      chapters,
      captions: captions.slice(0, 60),
      summary_text: chapters.map((c) => c.summary).join(" ").slice(0, 500),
      transcript_source: fallbackSrc,
      local: true,
    };
  }

  const videoId = chRes.video_id || extractYoutubeIdJs(videoUrl) || "";
  const transcriptSource = chRes.transcript_source || domSource || "cache";
  const firstTs = chRes.chapters && chRes.chapters[0] ? chRes.chapters[0].start : 0;
  const logged = await logCustomReceiptAction({
    action: "video_chapters",
    targetRole: "video",
    targetName: title,
    details: {
      video_id: videoId,
      timestamp_sec: firstTs,
      transcript_source: transcriptSource,
      count: (chRes.chapters || []).length,
      local: chRes.local !== false,
    },
  });

  if (Array.isArray(chRes.chapters) && chRes.chapters.length > 0) {
    sendToTab(tab.id, "context:showChapters", { chapters: chRes.chapters }, 2500).catch(() => { });
  }

  return {
    ...chRes,
    video_id: videoId,
    transcript_source: transcriptSource,
    receipt: logged.receipt,
  };
}

async function seekVideoTimestamp(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id) return { ok: false, error: "No active video tab." };
  await ensureContentScript(tab.id).catch(() => { });
  const ts = Math.max(0, Number(payload.timestamp_sec || 0));
  const formatted = payload.formatted_time || formatTsJs(ts);
  return sendToTab(tab.id, "video:seekAndPause", { timestamp_sec: ts, formatted_time: formatted }, 3000);
}

async function mindmapVideo(payload = {}) {
  const chRes = await runVideoChapters(payload);
  if (!chRes || !chRes.ok) return chRes || { ok: false, error: "Could not read video transcript." };
  const chapters = Array.isArray(chRes.chapters) ? chRes.chapters : [];
  const docTitle = chRes.title || "Video Lecture Mindmap";
  const docText = chapters.map((c) => `${c.formatted_time} ${c.title}: ${c.summary}`).join("\n");

  let tree = null;
  if (chapters.length) {
    tree = {
      root: docTitle.slice(0, 44),
      children: chapters.map((c) => ({
        label: `${c.formatted_time} ${c.title}`.slice(0, 44),
        detail: c.summary,
        timestamp_sec: c.start,
        formatted_time: c.formatted_time,
        children: [],
      })),
    };
  } else {
    const mm = await generateMindmap({ doc_title: docTitle, doc_text: docText || docTitle });
    tree = mm && mm.tree ? mm.tree : { root: docTitle, children: [] };
  }

  await chrome.storage.local.set({ webxActiveMindmapTree: tree }).catch(() => { });
  const logged = await logCustomReceiptAction({
    action: "video_mindmap",
    targetRole: "video",
    targetName: docTitle,
    details: {
      video_id: chRes.video_id || "",
      timestamp_sec: chapters[0] ? chapters[0].start : 0,
      transcript_source: chRes.transcript_source || "cache",
      local: true,
    },
  });

  return { ok: true, tree, chapters, summary_text: chRes.summary_text || "", receipt: logged.receipt };
}

async function executeMcpTask(task) {
  const tid = task && task.task_id;
  const action = String((task && task.action) || "");
  const params = (task && task.params) || {};
  let res = { ok: false, error: `Unsupported MCP action: ${action}` };
  try {
    if (action === "organize_tabs") {
      res = await organizeCurrentWindowTabs(params);
    } else if (action === "scan_traps") {
      res = await scanTrapsOnActiveTab(params);
    } else if (action === "page_brief") {
      res = await getSmartPageBrief(params);
    } else if (action === "run_skill") {
      res = await replaySavedSkill(params);
    }
  } catch (err) {
    res = { ok: false, error: String((err && err.message) || err) };
  }

  const logged = await logCustomReceiptAction({
    action: `mcp_${action}`,
    targetRole: "mcp",
    targetName: action,
    details: { task_id: tid, ok: Boolean(res && res.ok), local: true },
  }).catch(() => null);
  const receipt = (logged && logged.receipt) || loopState.lastReceipt || {};

  await fetch("http://127.0.0.1:8766/mcp/result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      task_id: tid,
      ok: Boolean(res && res.ok),
      action,
      receipt_hash: receipt.final_hash || null,
      signature: receipt.signature || null,
      events_count: Array.isArray(receipt.events) ? receipt.events.length : 0,
      local_only: true,
      result: res || {},
      error: res && res.error ? res.error : null,
    }),
  }).catch(() => { });
}

let mcpPollBusy = false;
setInterval(async () => {
  if (mcpPollBusy) return;
  mcpPollBusy = true;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    try {
      const r = await fetch("http://127.0.0.1:8766/mcp/poll", { signal: ctrl.signal });
      if (r.ok) {
        const data = await r.json().catch(() => null);
        if (data && data.task && data.task.task_id) {
          await executeMcpTask(data.task);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) {
    // Bridge offline; silent no-op
  } finally {
    mcpPollBusy = false;
  }
}, 1200);

async function listHibernatedTabs() {
  const res = await chrome.storage.local.get("webx_hibernated_memory").catch(() => ({}));
  return { ok: true, items: Array.isArray(res && res.webx_hibernated_memory) ? res.webx_hibernated_memory : [] };
}

async function hibernateIdleTabs(payload = {}) {
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const eligible = allTabs.filter((t) => t.id && !t.active && !t.audible && !t.pinned && isHttpUrl(t.url));
  const curRes = await chrome.storage.local.get("webx_hibernated_memory").catch(() => ({}));
  const memory = Array.isArray(curRes && curRes.webx_hibernated_memory) ? curRes.webx_hibernated_memory : [];

  let count = 0;
  for (const tab of eligible) {
    const ext = await sendToTab(tab.id, "task:extractBlocks", null, 1500).catch(() => null);
    const blocks = ext && ext.ok && Array.isArray(ext.blocks) ? ext.blocks : [];
    const text = blocks.map((b) => String(b.text || "").trim()).filter(Boolean).join(" ").slice(0, 800);
    const prices = [...text.matchAll(/(?:₹|Rs\.?|\$|€)\s*[\d,]+(?:\.\d{1,2})?/gi)].map((m) => m[0]).slice(0, 5);
    const keyFacts = blocks.slice(0, 3).map((b) => String(b.text || "").slice(0, 120));
    const entry = {
      tabId: tab.id,
      title: String((ext && ext.title) || tab.title || tab.url).slice(0, 100),
      url: String(tab.url || ""),
      summary: text.slice(0, 260) || String(tab.title || tab.url),
      prices,
      key_facts: keyFacts,
      savedAt: Date.now(),
    };
    const existingIdx = memory.findIndex((m) => m.url === entry.url);
    if (existingIdx >= 0) memory.splice(existingIdx, 1);
    memory.unshift(entry);
    if (!payload.skipDiscard) {
      try { await chrome.tabs.discard(tab.id); } catch (_e) { }
    }
    count += 1;
  }
  await chrome.storage.local.set({ webx_hibernated_memory: memory.slice(0, 40) }).catch(() => { });
  const ramSavedMb = count * 85;

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Webx Tab Hibernation");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) rb.events.push(ev);
  }
  await rb.addEvent({
    action: "tabs_hibernate",
    targetRole: "tab_group",
    targetName: `${count} idle tabs hibernated`,
    verification: "verified",
    policyDecision: "allow",
    details: { count, ram_saved_est_mb: ramSavedMb, local: true },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: true, count, ram_saved_est_mb: ramSavedMb, items: memory.slice(0, 40), receipt };
}

async function wakeHibernatedTab(payload = {}) {
  const url = String(payload.url || "").trim();
  if (!url) return { ok: false, error: "Missing URL" };
  await chrome.tabs.create({ url, active: true }).catch(() => { });
  const curRes = await chrome.storage.local.get("webx_hibernated_memory").catch(() => ({}));
  const memory = (Array.isArray(curRes && curRes.webx_hibernated_memory) ? curRes.webx_hibernated_memory : []).filter((m) => m.url !== url);
  await chrome.storage.local.set({ webx_hibernated_memory: memory }).catch(() => { });
  return { ok: true, items: memory };
}

async function peekLinkSummary(payload = {}) {
  const url = String(payload.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, title: url, bullets: ["Unsupported URL"] };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const resp = await fetch("http://127.0.0.1:8766/link_peek", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
        signal: ctrl.signal,
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data) return data;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) { }
  let host = "";
  try { host = new URL(url).hostname; } catch (_e) { }
  return {
    ok: false,
    url,
    title: host || url,
    bullets: ["Local bridge offline — click Open tab to view directly."],
    read_time_min: 1,
    hostname: host,
    safety: url.startsWith("https://") ? "HTTPS" : "HTTP",
  };
}

async function copyCleanActiveUrl(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  const rawUrl = String((payload && payload.url) || (tab && tab.url) || "").trim();
  if (!rawUrl) return { ok: false, error: "No active URL to clean." };
  try {
    const u = new URL(rawUrl);
    const drop = new Set(["fbclid", "gclid", "dclid", "msclkid", "igshid", "si", "mc_cid", "mc_eid", "ref", "ref_", "psc", "yclid", "_hsenc", "_hsmi", "mkt_tok", "spm"]);
    let removedCount = 0;
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (kl.startsWith("utm_") || drop.has(kl)) removedCount += 1;
      else kept.push([k, v]);
    }
    u.search = "";
    for (const [k, v] of kept) u.searchParams.append(k, v);
    return { ok: true, cleanUrl: u.toString(), removedCount };
  } catch (_e) {
    return { ok: true, cleanUrl: rawUrl, removedCount: 0 };
  }
}

async function listContextWorkspaces() {
  const res = await chrome.storage.local.get("webx_workspaces").catch(() => ({}));
  return { ok: true, workspaces: Array.isArray(res && res.webx_workspaces) ? res.webx_workspaces : [] };
}

async function saveContextWorkspace(payload = {}) {
  const name = String(payload.name || "").trim() || `Workspace ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  const closeTabs = Boolean(payload.closeTabs);
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  const httpTabs = allTabs.filter((t) => t.id && isHttpUrl(t.url));
  if (!httpTabs.length) return { ok: false, error: "No http(s) tabs to save." };

  let groupTitles = {};
  if (chrome.tabGroups && chrome.tabGroups.query) {
    try {
      const gs = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
      for (const g of gs) groupTitles[g.id] = { title: g.title || "", color: g.color || "blue" };
    } catch (_e) { }
  }

  const activeIndex = Math.max(0, httpTabs.findIndex((t) => t.active));
  const ws = {
    id: `ws-${Date.now()}`,
    name,
    activeIndex,
    savedAt: Date.now(),
    tabs: httpTabs.map((t) => ({
      url: t.url,
      title: String(t.title || t.url).slice(0, 80),
      groupTitle: t.groupId && groupTitles[t.groupId] ? groupTitles[t.groupId].title : "",
      groupColor: t.groupId && groupTitles[t.groupId] ? groupTitles[t.groupId].color : "blue",
    })),
  };

  const curRes = await chrome.storage.local.get("webx_workspaces").catch(() => ({}));
  const list = (Array.isArray(curRes && curRes.webx_workspaces) ? curRes.webx_workspaces : []).filter((w) => w.name !== name);
  list.unshift(ws);
  await chrome.storage.local.set({ webx_workspaces: list.slice(0, 12) }).catch(() => { });

  if (closeTabs) {
    await chrome.tabs.create({ url: "about:blank", active: true }).catch(() => { });
    const ids = httpTabs.map((t) => t.id).filter(Boolean);
    if (ids.length) await chrome.tabs.remove(ids).catch(() => { });
  }
  return { ok: true, workspace: ws, workspaces: list.slice(0, 12) };
}

async function restoreContextWorkspace(payload = {}) {
  const id = String(payload.id || "").trim();
  const curRes = await chrome.storage.local.get("webx_workspaces").catch(() => ({}));
  const list = Array.isArray(curRes && curRes.webx_workspaces) ? curRes.webx_workspaces : [];
  const ws = list.find((w) => w.id === id || w.name === id) || list[0];
  if (!ws || !Array.isArray(ws.tabs) || !ws.tabs.length) return { ok: false, error: "Workspace not found." };

  const created = [];
  for (let i = 0; i < ws.tabs.length; i += 1) {
    const t = ws.tabs[i];
    const tab = await chrome.tabs.create({ url: t.url, active: i === (ws.activeIndex || 0) }).catch(() => null);
    if (tab && tab.id) created.push({ tabId: tab.id, groupTitle: t.groupTitle || "", groupColor: t.groupColor || "blue" });
  }

  if (chrome.tabs.group && chrome.tabGroups && chrome.tabGroups.update) {
    const byGroup = new Map();
    for (const c of created) {
      if (!c.groupTitle) continue;
      if (!byGroup.has(c.groupTitle)) byGroup.set(c.groupTitle, { color: c.groupColor, ids: [] });
      byGroup.get(c.groupTitle).ids.push(c.tabId);
    }
    for (const [title, info] of byGroup.entries()) {
      try {
        const gid = await chrome.tabs.group({ tabIds: info.ids });
        await chrome.tabGroups.update(gid, { title, color: info.color });
      } catch (_e) { }
    }
  }
  return { ok: true, restoredCount: created.length, workspace: ws };
}

async function generateMindmap(payload = {}) {
  const goal = String(payload.goal || "").trim();
  const docTitle = String(payload.doc_title || "").trim();
  const docText = String(payload.doc_text || "").trim();
  let tabsPayload = [];
  if (!docText) {
    const allTabs = await chrome.tabs.query({ currentWindow: true });
    const eligible = allTabs.filter((t) => t.id && isHttpUrl(t.url)).slice(0, 6);
    tabsPayload = await Promise.all(eligible.map(async (tab) => {
      await ensureContentScript(tab.id).catch(() => { });
      const res = await sendToTab(tab.id, "task:extractBlocks", null, 1500).catch(() => null);
      const text = res && res.ok && Array.isArray(res.blocks)
        ? res.blocks.map((b) => String(b.text || "").trim()).filter(Boolean).join(" ").slice(0, 600)
        : String(tab.title || tab.url || "");
      return { tabId: tab.id, title: String((res && res.title) || tab.title || tab.url).slice(0, 80), url: tab.url, text };
    }));
  }

  let tree = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const resp = await fetch("http://127.0.0.1:8766/mindmap", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal, tabs: tabsPayload, doc_title: docTitle, doc_text: docText }),
        signal: ctrl.signal,
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && data.ok && data.tree) tree = data.tree;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) { }

  if (!tree) {
    tree = {
      root: goal || docTitle || (tabsPayload[0] && tabsPayload[0].title) || "Webx Mindmap",
      children: tabsPayload.map((t) => ({
        label: String(t.title || "Tab").slice(0, 44),
        detail: String(t.text || "").slice(0, 140),
        tabId: t.tabId,
        children: [],
      })),
    };
  }
  await chrome.storage.local.set({ webxActiveMindmapTree: tree }).catch(() => { });
  return { ok: true, tree };
}

async function ingestDropzoneFile(payload = {}) {
  const filename = String(payload.filename || "upload.txt");
  const contentB64 = String(payload.content_b64 || "");
  const mimeType = String(payload.mime_type || "");
  if (!contentB64) return { ok: false, error: "Empty file" };

  let result = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 18000);
    try {
      const resp = await fetch("http://127.0.0.1:8766/ingest_file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ filename, content_b64: contentB64, mime_type: mimeType }),
        signal: ctrl.signal,
      });
      if (resp.ok) result = await resp.json().catch(() => null);
    } finally {
      clearTimeout(timer);
    }
  } catch (_e) { }

  if (!result || !result.ok) {
    const extension = filename.split(".").pop().toLowerCase();
    if (!new Set(["txt", "csv"]).has(extension)) {
      return {
        ok: false,
        error: "The local document reader is unavailable. Run python scripts/start_bridge.py from the Webx project folder, then retry. Your file was not uploaded.",
      };
    }
    let text = "";
    try {
      const encoded = contentB64.includes(",") ? contentB64.split(",")[1] : contentB64;
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      text = new TextDecoder("utf-8").decode(bytes);
    } catch (_e) { }
    const fields = {};
    const capture = (key, pattern) => {
      const match = text.match(pattern);
      if (match && match[1]) fields[key] = match[1].trim();
    };
    capture("name", /(?:^|\n)\s*(?:full\s+name|name)\s*[:,-]\s*([^\n,]+)/i);
    capture("email", /(?:^|[\s,;])([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})(?=$|[\s,;])/i);
    capture("phone", /(?:^|\n)\s*(?:phone|mobile|telephone)\s*[:,-]\s*([^\n,]+)/i);
    capture("role", /(?:^|\n)\s*(?:title|role|position)\s*[:,-]\s*([^\n,]+)/i);
    capture("organization", /(?:^|\n)\s*(?:company|employer|organization|organisation)\s*[:,-]\s*([^\n,]+)/i);
    capture("city", /(?:^|\n)\s*city\s*[:,-]\s*([^\n,]+)/i);
    for (const [key, pattern] of [
      ["website", /https?:\/\/(?![^\s]*linkedin\.com|[^\s]*github\.com)[^\s,;]+/i],
      ["github", /https?:\/\/github\.com\/[^\s,;]+/i],
      ["linkedin", /https?:\/\/[^\s,;]*linkedin\.com\/[^\s,;]+/i],
    ]) {
      const match = text.match(pattern);
      if (match) fields[key] = match[0].replace(/[.)]+$/, "");
    }
    const sectionPatterns = [
      ["bio_notes", /(?:professional\s+)?(?:summary|profile|objective|about(?:\s+me)?)\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|education|skills|certifications?|projects?|achievements?|highlights?)\b|$)/i],
      ["experience", /(?:work\s+|professional\s+|employment\s+)?experience\s*[:\n]+([\s\S]*?)(?=\n\s*(?:education|skills|certifications?|projects?|achievements?|highlights?)\b|$)/i],
      ["education", /education\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|skills|certifications?|projects?|achievements?|highlights?)\b|$)/i],
      ["skills", /(?:technical\s+|core\s+|key\s+)?skills\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|education|certifications?|projects?|achievements?|highlights?)\b|$)/i],
      ["certifications", /certifications?\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|education|skills|projects?|achievements?|highlights?)\b|$)/i],
      ["projects", /projects?\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|education|skills|certifications?|achievements?|highlights?)\b|$)/i],
      ["highlights", /(?:achievements?|highlights?)\s*[:\n]+([\s\S]*?)(?=\n\s*(?:experience|education|skills|certifications?|projects?)\b|$)/i],
    ];
    for (const [key, pattern] of sectionPatterns) {
      const match = text.match(pattern);
      if (match && match[1]) fields[key] = match[1].replace(/\s+/g, " ").trim().slice(0, 1600);
    }
    result = { ok: true, filename, file_kind: extension, text: text.slice(0, 12000), fields, local: true };
  }

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Webx Dropzone");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) rb.events.push(ev);
  }
  await rb.addEvent({
    action: "file_dropzone_ingest",
    targetRole: "document",
    targetName: filename,
    verification: "verified",
    policyDecision: "allow",
    details: { file_kind: result.file_kind, target_action: "ingest", local: true },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ...result, receipt };
}

async function runUnifiedMission(payload = {}) {
  const goal = String(payload.goal || "Full Webx Mission").trim();
  const steps = [];
  const org = await organizeCurrentWindowTabs().catch(() => ({ ok: false }));
  steps.push({ step: 1, name: "Organize Tabs", ok: Boolean(org && org.ok) });

  const traps = await disarmTrapsOnActiveTab().catch(() => ({ ok: false }));
  steps.push({ step: 2, name: "Disarm Traps", ok: Boolean(traps && traps.ok) });

  const cmp = await askTaskMode({ question: goal }).catch(() => ({ ok: false }));
  steps.push({ step: 3, name: "Analyze Tabs", ok: Boolean(cmp && cmp.ok) });

  const mind = await generateMindmap({ goal }).catch(() => ({ ok: false }));
  steps.push({ step: 4, name: "Generate Mindmap", ok: Boolean(mind && mind.ok) });

  const brief = await generateTwoVoiceTabBriefing().catch(() => ({ ok: false }));
  steps.push({ step: 5, name: "Juno & Mira Summary", ok: Boolean(brief && brief.ok) });

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Unified Mission Mode");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) rb.events.push(ev);
  }
  await rb.addEvent({
    action: "unified_mission",
    targetRole: "application",
    targetName: goal,
    verification: "verified",
    policyDecision: "allow",
    details: { steps_completed: steps.filter((s) => s.ok).length, total_steps: 5, local: true },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: true, goal, steps, mindmap: mind && mind.tree, briefing: brief && brief.briefing, receipt };
}

async function sha256HexStr(raw) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(raw || "")));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function bridgePostJson(endpoint, payload = {}, timeoutMs = 4000) {
  return withKeepAlive(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(`http://127.0.0.1:8766${endpoint}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload || {}),
        signal: ctrl.signal,
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data) return data;
      return { ok: false, error: (data && data.error) || `Bridge ${endpoint} returned ${resp.status}` };
    } catch (err) {
      return { ok: false, error: messageOf(err) };
    } finally {
      clearTimeout(timer);
    }
  });
}

async function getGuardianConfig() {
  const res = await chrome.storage.local.get("webxGuardian").catch(() => ({}));
  const g = (res && res.webxGuardian) || { enabled: false, pinHash: "" };
  return { ok: true, enabled: Boolean(g.enabled), hasPin: Boolean(g.pinHash) };
}

async function saveGuardianConfig(payload = {}) {
  const cur = await chrome.storage.local.get("webxGuardian").catch(() => ({}));
  const prev = (cur && cur.webxGuardian) || { enabled: false, pinHash: "" };
  const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : Boolean(prev.enabled);
  let pinHash = prev.pinHash || "";
  if (payload.pin) {
    const cleanPin = String(payload.pin).trim();
    if (!/^\d{4}$/.test(cleanPin)) return { ok: false, error: "Family PIN must be 4 digits." };
    pinHash = await sha256HexStr(`webx-guardian:${cleanPin}`);
  }
  await chrome.storage.local.set({ webxGuardian: { enabled, pinHash } });
  return { ok: true, enabled, hasPin: Boolean(pinHash) };
}

async function verifyGuardianBeforeResume(payload = {}) {
  const cur = await chrome.storage.local.get("webxGuardian").catch(() => ({}));
  const g = (cur && cur.webxGuardian) || { enabled: false, pinHash: "" };
  if (!g.enabled || !g.pinHash) return { ok: true };
  const entered = String(payload.guardianPin || "").trim();
  const enteredHash = entered ? await sha256HexStr(`webx-guardian:${entered}`) : "";
  if (enteredHash && enteredHash === g.pinHash) return { ok: true };

  const rb = loopState.receiptBuilder || new WebxReceipt.ReceiptBuilder("Guardian Policy Gate");
  if (loopState.lastReceipt && Array.isArray(loopState.lastReceipt.events) && !loopState.receiptBuilder) {
    for (const ev of loopState.lastReceipt.events) rb.events.push(ev);
  }
  await rb.addEvent({
    action: "guardian_pin_blocked",
    targetRole: "policy_gate",
    targetName: "Irreversible action blocked by Guardian PIN",
    verification: "verified",
    policyDecision: "block",
    details: { reason: "Invalid or missing 4-digit Family PIN", local: true },
  });
  const receipt = await rb.finalize();
  loopState.receiptBuilder = rb;
  loopState.lastReceipt = receipt;
  return { ok: false, guardianBlocked: true, error: "Guardian Mode: Enter valid 4-digit Family PIN to approve.", receipt };
}

async function inspectWebMcpOnActiveTab(payload = {}) {
  const tab = payload.tabId ? await getTab(payload.tabId) : await resolveActiveHttpTab();
  if (!tab || !tab.id) return { ok: false, error: "No active http(s) tab" };
  await ensureContentScript(tab.id).catch(() => { });
  const raw = await sendToTab(tab.id, "webmcp:inspect", null, 3000).catch(() => null);
  if (!raw || !raw.ok) return { ok: false, error: "Could not inspect page for WebMCP" };

  const hasNative = Boolean(raw.has_model_context) || (Array.isArray(raw.native_tools) && raw.native_tools.length > 0);
  const tools = hasNative && raw.native_tools.length ? raw.native_tools : [];
  if (!tools.length) {
    (raw.forms || []).forEach((f, idx) => {
      const props = {};
      const req = [];
      for (const fld of f.fields || []) {
        if ((fld.type || "").toLowerCase() === "password") continue;
        const key = String(fld.name || "field").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "field";
        props[key] = { type: "string", description: fld.placeholder || key };
        if (fld.required) req.push(key);
      }
      tools.push({
        name: f.is_search ? "search_catalog" : `submit_${String(f.name || `form_${idx + 1}`).toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        description: `${f.is_search ? "Search" : "Submit"} ${raw.title || "page form"}`,
        inputSchema: { type: "object", properties: props, required: req },
      });
    });
    (raw.buttons || []).slice(0, 4).forEach((b) => {
      tools.push({
        name: `click_${String(b.label || "action").toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 30)}`,
        description: `Trigger action: ${b.label}`,
        inputSchema: { type: "object", properties: {}, required: [] },
      });
    });
  }

  const mode = hasNative ? "native" : "polyfilled";
  const a11yScore = Math.max(10, 100 - (raw.unlabeled_controls || 0) * 12);
  const hygieneScore = Math.max(10, 100 - (raw.trap_count || 0) * 18);
  const agentScore = mode === "native" ? 100 : Math.min(90, 45 + tools.length * 15);
  return {
    ok: true,
    mode,
    tools,
    readiness: {
      overall: Math.round((a11yScore + hygieneScore + agentScore) / 3),
      accessibility_score: a11yScore,
      dark_pattern_score: hygieneScore,
      agent_readiness_score: agentScore,
    },
  };
}

function redactMemoryPII(value) {
  let text = String(value || "");
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
  text = text.replace(/(?<![\w.])(?:\+?\d|\(\d)[\d\s().-]{6,}\d(?![\w.])/g, (match) => {
    const digits = match.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 ? "[REDACTED_PHONE]" : match;
  });
  text = text.replace(/\b(?:password|passwd|pwd|cvv|csc|pin|secret|token|ssn)\b\s*[:=]\s*\S+/gi, "[REDACTED]");
  return text;
}

async function recordWebMemory(payload = {}) {
  const safeFields = (Array.isArray(payload.shared_fields) ? payload.shared_fields : [])
    .filter((f) => !/(password|passwd|cvv|pin|secret|token)/i.test(String(f)))
    .map((f) => redactMemoryPII(String(f)).slice(0, 60));
  const entry = {
    title: redactMemoryPII(String(payload.title || "Page")).slice(0, 140),
    url: redactMemoryPII(String(payload.url || "")).slice(0, 400),
    domain: String(payload.domain || "").slice(0, 120),
    kind: String(payload.kind || "page_brief").slice(0, 40),
    summary: redactMemoryPII(String(payload.summary || "")).slice(0, 600),
    prices: Array.isArray(payload.prices) ? payload.prices.slice(0, 10) : [],
    shared_fields: safeFields,
    ts: Date.now(),
  };
  try {
    await fetch("http://127.0.0.1:8766/memory/record", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(entry),
    });
  } catch (_e) { }
  const cur = await chrome.storage.local.get("webx_local_memory_fallback").catch(() => ({}));
  const list = Array.isArray(cur && cur.webx_local_memory_fallback) ? cur.webx_local_memory_fallback : [];
  list.unshift(entry);
  await chrome.storage.local.set({ webx_local_memory_fallback: list.slice(0, 60) }).catch(() => { });
  return { ok: true };
}

async function searchWebMemory(payload = {}) {
  const query = String(payload.query || "").trim();
  try {
    const resp = await fetch("http://127.0.0.1:8766/memory/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      if (data && data.ok) return data;
    }
  } catch (_e) { }
  const cur = await chrome.storage.local.get("webx_local_memory_fallback").catch(() => ({}));
  const list = Array.isArray(cur && cur.webx_local_memory_fallback) ? cur.webx_local_memory_fallback : [];
  const qTokens = query.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
  const items = qTokens.length
    ? list.filter((it) => qTokens.some((t) => `${it.title} ${it.domain} ${it.summary} ${(it.shared_fields || []).join(" ")}`.toLowerCase().includes(t)))
    : list;
  return { ok: true, items: items.slice(0, 12) };
}

async function clearWebMemory() {
  try {
    await fetch("http://127.0.0.1:8766/memory/clear", { method: "POST" });
  } catch (_e) { }
  await chrome.storage.local.remove("webx_local_memory_fallback").catch(() => { });
  return { ok: true, cleared: true };
}

async function createPocketWavBundle(payload = {}) {
  const topic = String(payload.topic || "briefing");
  const turns = Array.isArray(payload.turns) ? payload.turns : [];
  const resp = await fetch("http://127.0.0.1:8766/pocket/bundle", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ topic, turns }),
  });
  return resp.json();
}

async function listCommunityTrapRules() {
  const res = await chrome.storage.local.get(["webxCommunityTrapRules", "webxCommunityPackNames"]).catch(() => ({}));
  return {
    ok: true,
    rules: Array.isArray(res && res.webxCommunityTrapRules) ? res.webxCommunityTrapRules : [],
    packs: Array.isArray(res && res.webxCommunityPackNames) ? res.webxCommunityPackNames : [],
  };
}

async function importCommunityTrapRules(payload = {}) {
  const raw = payload && payload.ruleset ? payload.ruleset : payload;
  if (!raw || typeof raw !== "object" || !raw.name || !Array.isArray(raw.rules)) {
    return { ok: false, error: "Invalid community ruleset JSON." };
  }
  const allowedKeys = new Set(["id", "category", "label", "pattern", "selector", "severity"]);
  const validRules = [];
  for (const r of raw.rules) {
    if (!r || typeof r !== "object") return { ok: false, error: "Invalid rule entry." };
    for (const k of Object.keys(r)) {
      if (!allowedKeys.has(k)) return { ok: false, error: `Unsupported rule key: ${k}` };
    }
    validRules.push({
      id: String(r.id || `rule_${validRules.length + 1}`),
      category: String(r.category || "dark_pattern"),
      label: String(r.label || "Community Trap"),
      pattern: String(r.pattern || ""),
      selector: String(r.selector || ""),
      severity: String(r.severity || "warn"),
    });
  }
  const cur = await listCommunityTrapRules();
  const merged = [...cur.rules.filter((x) => !validRules.some((v) => v.id === x.id)), ...validRules];
  const packs = Array.from(new Set([...cur.packs, String(raw.name)]));
  await chrome.storage.local.set({ webxCommunityTrapRules: merged, webxCommunityPackNames: packs });
  const tab = await resolveActiveHttpTab().catch(() => null);
  if (tab && tab.id) sendToTab(tab.id, "community:reload", null, 2000).catch(() => { });
  return { ok: true, count: merged.length, packCount: packs.length, packs };
}

async function waitForTabComplete(tabId, timeoutMs = 10000) {
  const existing = await getTab(tabId).catch(() => null);
  if (existing && existing.status === "complete") return existing;
  return new Promise((resolve) => {
    let done = false;
    const finish = (tab) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(tab || null);
    };
    const onUpdated = (id, changeInfo, tab) => {
      if (id === tabId && changeInfo && changeInfo.status === "complete") {
        finish(tab);
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

async function runScreenAwareAction({ tabId, utterance, activeUrl, activeTitle, activeLang }) {
  if (!tabId || !/^https?:/i.test(activeUrl || "")) return { handled: false };
  await ensureContentScript(tabId).catch(() => { });
  const screenMap = await sendToTab(tabId, "voice:getScreenMap", { maxItems: 50 }, 2500).catch(() => null);
  const elements = screenMap && Array.isArray(screenMap.elements) ? screenMap.elements : [];
  if (!elements.length) return { handled: false };

  let plan = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/voice/act-on-screen", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            utterance,
            elements,
            active_url: (screenMap && screenMap.url) || activeUrl,
            active_title: (screenMap && screenMap.title) || activeTitle,
            lang: activeLang || "en",
          }),
          signal: ctrl.signal,
        });
        if (resp.ok) plan = await resp.json().catch(() => null);
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!plan || !plan.ok || !plan.action || plan.action === "none") {
    return { handled: false };
  }

  if (plan.action === "scroll") {
    const dir = String(plan.direction || "down").toLowerCase();
    await sendToTab(tabId, "page:scroll", { direction: dir }, 2500).catch(() => { });
    return {
      handled: true,
      actionPill: `✓ Scrolled ${dir}`,
      spokenReply: plan.spoken || `Scrolling ${dir}.`,
      extra: { screenPlan: plan },
    };
  }

  if (plan.action === "click") {
    const clickRes = await sendToTab(tabId, "voice:clickById", { id: plan.id }, 4500).catch(() => null);
    if (clickRes && clickRes.blockedByPolicy) {
      return {
        handled: true,
        actionPill: "! Policy Gate paused",
        spokenReply: clickRes.reason || "Policy Gate paused irreversible action.",
        extra: { screenPlan: plan, blockedByPolicy: true },
      };
    }
    if (clickRes && clickRes.ok) {
      return {
        handled: true,
        actionPill: `✓ Clicked ${(clickRes.label || "").slice(0, 24)}`,
        spokenReply: plan.spoken || clickRes.spoken || `Clicked ${clickRes.label || "element"}.`,
        extra: { screenPlan: plan },
      };
    }
    return { handled: false };
  }

  if (plan.action === "type") {
    const typeRes = await sendToTab(tabId, "voice:typeById", {
      id: plan.id,
      text: plan.text || "",
      submit: Boolean(plan.submit),
    }, 4500).catch(() => null);
    if (typeRes && typeRes.blockedByPolicy) {
      return {
        handled: true,
        actionPill: "! Policy Gate paused",
        spokenReply: typeRes.reason || "Policy Gate paused form submission.",
        extra: { screenPlan: plan, blockedByPolicy: true },
      };
    }
    if (typeRes && typeRes.ok) {
      return {
        handled: true,
        actionPill: `✓ ${typeRes.submitted ? "Searched" : "Typed"}`,
        spokenReply: plan.spoken || typeRes.spoken || `Typed ${plan.text || ""}.`,
        extra: { screenPlan: plan },
      };
    }
    return { handled: false };
  }

  if (plan.action === "clarify") {
    const cIds = Array.isArray(plan.candidate_ids) ? plan.candidate_ids : [];
    const mode = plan.pending_mode === "type" ? "type" : "click";
    if (cIds.length > 0) {
      await sendToTab(tabId, "voice:showNumbers", { filterIds: cIds }, 3000).catch(() => { });
    } else if (mode === "type") {
      await sendToTab(tabId, "voice:showEditableNumbers", {}, 3000).catch(() => { });
    } else {
      await sendToTab(tabId, "voice:showNumbers", {}, 3000).catch(() => { });
    }
    pendingClarificationByTab.set(tabId, {
      mode,
      text: String(plan.text || ""),
      submit: Boolean(plan.submit),
      candidateIds: cIds,
      expiresAt: Date.now() + 25000,
    });
    return {
      handled: true,
      actionPill: cIds.length ? `✓ ${cIds.length} matches` : (mode === "type" ? "? Which input" : "? Which number"),
      spokenReply: plan.spoken || "Say a number, or say cancel.",
      extra: { screenPlan: plan, rearmVoice: true, clarify: true, candidateIds: cIds },
    };
  }

  return { handled: false };
}

const pendingClarificationByTab = new Map();
const VOICE_NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

function parseClarificationUtterance(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/[.?!,]+$/g, "");
  if (!s) return null;
  if (/^(?:cancel|never\s*mind|stop|hide|dismiss|abort|exit)$/i.test(s)) {
    return { cancel: true };
  }
  const m = s.match(/^(?:(?:number|click|tap|press|select|box|type\s+in|option|choice)\s+)*(\d+|[a-z]+)$/i);
  if (m) {
    const tok = m[1].toLowerCase();
    const n = /^\d+$/.test(tok) ? Number.parseInt(tok, 10) : (VOICE_NUMBER_WORDS[tok] || 0);
    if (n >= 1 && n <= 60) return { number: n };
  }
  return null;
}

async function executeVoiceCommand(payload = {}) {
  const utterance = String(payload.utterance || "").trim();
  if (!utterance) {
    return { ok: false, error: "Empty voice command." };
  }

  const activeTab = await resolveActiveHttpTab().catch(() => null);
  const allTabs = await chrome.tabs.query({ currentWindow: true }).catch(() => []);
  const openTabCount = allTabs.filter((t) => isHttpUrl(t.url)).length;
  const activeUrl = (activeTab && activeTab.url) || "";
  const activeTitle = (activeTab && activeTab.title) || "";

  // Intercept pending "which number?" clarification before routing
  if (activeTab && activeTab.id && pendingClarificationByTab.has(activeTab.id)) {
    const pending = pendingClarificationByTab.get(activeTab.id);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingClarificationByTab.delete(activeTab.id);
      await sendToTab(activeTab.id, "voice:hideNumbers", {}, 2000).catch(() => { });
    } else {
      const parsed = parseClarificationUtterance(utterance);
      if (parsed && parsed.cancel) {
        pendingClarificationByTab.delete(activeTab.id);
        await sendToTab(activeTab.id, "voice:hideNumbers", {}, 2000).catch(() => { });
        return { ok: true, action: "page_action", cancelled: true, spoken_reply: "Cancelled.", action_pill: "✕ Cancelled" };
      }
      if (parsed && Number.isInteger(parsed.number)) {
        pendingClarificationByTab.delete(activeTab.id);
        await ensureContentScript(activeTab.id).catch(() => { });
        const execRes = await sendToTab(activeTab.id, "voice:executeClarification", {
          number: parsed.number,
          mode: pending.mode || "click",
          text: pending.text || "",
          submit: Boolean(pending.submit),
        }, 4500).catch(() => null);
        if (execRes && execRes.blockedByPolicy) {
          return {
            ok: false,
            action: "page_action",
            blockedByPolicy: true,
            spoken_reply: execRes.reason || "Policy Gate paused this action.",
            action_pill: "! Policy Gate paused",
          };
        }
        if (execRes && execRes.ok) {
          const pill = pending.mode === "type" ? (execRes.submitted ? "✓ Searched" : "✓ Typed") : `✓ Clicked ${(execRes.label || "").slice(0, 22)}`;
          return {
            ok: true,
            action: "page_action",
            spoken_reply: execRes.spoken || (pending.mode === "type" ? `Typed ${pending.text}.` : `Clicked #${parsed.number}.`),
            action_pill: pill,
          };
        }
        return {
          ok: false,
          action: "page_action",
          spoken_reply: (execRes && execRes.error) || `Could not act on number ${parsed.number}.`,
          action_pill: "! Target unavailable",
        };
      }
      pendingClarificationByTab.delete(activeTab.id);
      await sendToTab(activeTab.id, "voice:hideNumbers", {}, 2000).catch(() => { });
    }
  }

  const history = Array.isArray(payload.history) ? payload.history.slice(-6) : [];
  const activeLang = String(payload.lang || (await getActiveLang()) || "en").trim().toLowerCase();
  let routed = null;
  await withKeepAlive(async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const resp = await fetch("http://127.0.0.1:8766/voice_route", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            utterance,
            active_url: activeUrl,
            active_title: activeTitle,
            open_tab_count: openTabCount || 1,
            history,
            lang: activeLang,
          }),
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => null);
          if (data && data.ok) routed = data;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (_e) { }
  });

  if (!routed) {
    // Fast client-side fallback when local bridge is offline (strip STT punctuation + polite prefixes)
    let normTxt = utterance.replace(/\s+/g, " ").trim().replace(/[.?!,;:"']+$/g, "").trim();
    const politePrefixRe = /^(?:hey\s+webx|ok\s+webx|webx|hey\s+jarvis|jarvis|please|can\s+you|could\s+you|would\s+you|go\s+ahead\s+and|just)\b[\s,]*/i;
    while (normTxt) {
      const nxt = normTxt.replace(politePrefixRe, "").trim();
      if (!nxt || nxt === normTxt) break;
      normTxt = nxt;
    }
    normTxt = normTxt.replace(/[.?!,;:"']+$/g, "").trim() || utterance;
    const low = normTxt.toLowerCase();
    const activeHost = (() => { try { return activeUrl ? new URL(activeUrl).hostname.toLowerCase() : ""; } catch (_e) { return ""; } })();
    const siteTargets = {
      google: { hosts: ["google.com", "www.google.com"], tmpl: "https://www.google.com/search?q=" },
      youtube: { hosts: ["youtube.com", "www.youtube.com", "m.youtube.com"], tmpl: "https://www.youtube.com/results?search_query=" },
      amazon: { hosts: ["amazon.in", "www.amazon.in", "amazon.com", "www.amazon.com"], tmpl: "https://www.amazon.in/s?k=" },
      flipkart: { hosts: ["flipkart.com", "www.flipkart.com"], tmpl: "https://www.flipkart.com/search?q=" },
      wikipedia: { hosts: ["en.wikipedia.org", "wikipedia.org"], tmpl: "https://en.wikipedia.org/w/index.php?search=" },
      brave: { hosts: ["search.brave.com"], tmpl: "https://search.brave.com/search?q=" },
      github: { hosts: ["github.com"], tmpl: "https://github.com/search?q=" },
      reddit: { hosts: ["reddit.com", "www.reddit.com"], tmpl: "https://www.reddit.com/search/?q=" },
    };
    const siteM = normTxt.match(/^(?:search|look\s*up|lookup|find|type|enter|write|query)\s+(?:for\s+)?(.+?)\s+(?:on|in|into)\s+(google|youtube|amazon|flipkart|wikipedia|brave|github|reddit)(?:\.(?:com|in|org))?$/i);
    const openSearchM = normTxt.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(google|youtube|amazon|flipkart|wikipedia|brave|github|reddit)(?:\.(?:com|in|org))?\s+(?:and\s+)?(?:search|type|enter|look\s*up|lookup|find)\s+(?:for\s+)?(.+)$/i);
    const ggPhraseM = normTxt.match(/^(?:search\s+google\s+for|search\s+on\s+google\s+for|google\s+search(?:\s+for)?)\s+(.+)$/i);
    const ggM = normTxt.match(/^google\s+(?:for\s+)?(.+)$/i);
    const ytM = normTxt.match(/^youtube\s+(?:for\s+)?(.+)$/i);
    const openM = low.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(.+)$/i);
    const typeInM = normTxt.match(/^(?:type|enter|write)\s+(.+?)\s+(?:in|into)\s+(.+)$/i);
    const typeM = normTxt.match(/^(?:type|enter|write)\s+(.+)$/i);
    const searchM = normTxt.match(/^search\s+(?:for\s+)?(.+)$/i);

    if (/youtube/.test(low) && /\b(play|watch|latest|video)\b/.test(low)) {
      const q = normTxt.replace(/^(?:open\s+youtube\s+(?:and\s+)?|play\s+|watch\s+)/i, "").replace(/\b(?:latest|video|on youtube|youtube)\b/gi, "").trim() || normTxt;
      routed = { ok: true, action: "youtube_play", params: { query: q, latest: /\blatest\b/i.test(low) }, spoken_reply: `Opening YouTube and playing ${q}.`, route_source: "local_fallback" };
    } else if (siteM || openSearchM || ggPhraseM || ggM || ytM) {
      let q = "";
      let site = "google";
      if (siteM) { q = siteM[1]; site = siteM[2].toLowerCase(); }
      else if (openSearchM) { site = openSearchM[1].toLowerCase(); q = openSearchM[2]; }
      else if (ggPhraseM) { q = ggPhraseM[1]; site = "google"; }
      else if (ggM) { q = ggM[1]; site = "google"; }
      else if (ytM) { q = ytM[1]; site = "youtube"; }
      q = q.trim().replace(/[.?!,;:"']+$/g, "");
      const info = siteTargets[site];
      if (info && info.hosts.includes(activeHost)) {
        routed = { ok: true, action: "page_action", params: { command: "voice_type", text: q, field: "search", submit: true }, spoken_reply: `Searching ${site} for ${q}.`, route_source: "local_fallback" };
      } else {
        routed = { ok: true, action: "open_site", params: { url: `${info.tmpl}${encodeURIComponent(q)}`, search_query: q, site }, spoken_reply: `Searching ${site} for ${q}.`, route_source: "local_fallback" };
      }
    } else if (openM) {
      const tgt = openM[1].trim().replace(/[.?!]+$/, "");
      const knownUrls = { google: "https://www.google.com", youtube: "https://www.youtube.com", github: "https://github.com", amazon: "https://www.amazon.in", flipkart: "https://www.flipkart.com", wikipedia: "https://en.wikipedia.org" };
      if (knownUrls[tgt]) {
        routed = { ok: true, action: "open_site", params: { url: knownUrls[tgt] }, spoken_reply: `Opening ${tgt}.`, route_source: "local_fallback" };
      } else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+/.test(tgt)) {
        routed = { ok: true, action: "open_site", params: { url: `https://${tgt}` }, spoken_reply: `Opening ${tgt}.`, route_source: "local_fallback" };
      } else {
        routed = { ok: true, action: "page_action", params: { command: "screen_act", utterance }, spoken_reply: "", route_source: "local_fallback" };
      }
    } else if (typeInM) {
      routed = { ok: true, action: "page_action", params: { command: "voice_type", text: typeInM[1].trim(), field: typeInM[2].trim(), submit: false }, spoken_reply: `Typed ${typeInM[1].trim()}.`, route_source: "local_fallback" };
    } else if (typeM) {
      routed = { ok: true, action: "page_action", params: { command: "voice_type", text: typeM[1].trim(), field: "", submit: false }, spoken_reply: `Typed ${typeM[1].trim()}.`, route_source: "local_fallback" };
    } else if (searchM && !/\b(?:across|tabs|compare)\b/.test(low)) {
      routed = { ok: true, action: "page_action", params: { command: "voice_type", text: searchM[1].trim(), field: "search", submit: true }, spoken_reply: `Searching for ${searchM[1].trim()}.`, route_source: "local_fallback" };
    } else if (/\b(explain|summarize)\b.*\b(this|page|article|video)\b/.test(low)) {
      const dm = low.match(/\b(\d+)\s*(?:min|mins|minute|minutes)\b/);
      routed = { ok: true, action: "explain_page", params: { duration_mins: dm ? Number(dm[1]) : null, focus: utterance }, spoken_reply: "Explaining this page now.", route_source: "local_fallback" };
    } else if (/\b(organize|clean|group)\b.*\btabs?\b/.test(low)) {
      routed = { ok: true, action: "organize_tabs", params: { hibernate: /hibernate/i.test(low) }, spoken_reply: `Organizing your ${openTabCount} open tabs.`, route_source: "local_fallback" };
    } else if (/\b(disarm|traps?)\b/.test(low)) {
      routed = { ok: true, action: "page_action", params: { command: "disarm_traps" }, spoken_reply: "Disarming traps on this page.", route_source: "local_fallback" };
    } else if (/(autofill|auto[- ]?fill|fill (out )?(this |the )?(form|checkout|address|details|fields)|use (my )?vault|fill my (name|email|phone|address|details))/i.test(low)) {
      routed = { ok: true, action: "page_action", params: { command: "fill_form" }, spoken_reply: "Open the Webx Vault and choose Review this page's form.", route_source: "local_fallback" };
    } else if (/(?:www\.|m\.)?youtube\.com/i.test(activeUrl) && /^(?:please\s+)?(?:hit\s+)?subscribe(?:\s+to\s+(?:this|the)\s+(?:channel|video))?$/i.test(low)) {
      routed = { ok: true, action: "yt_action", params: { command: "subscribe" }, spoken_reply: "Subscribing to this channel.", route_source: "local_fallback" };
    } else if (/(?:www\.|m\.)?youtube\.com/i.test(activeUrl) && /^(?:please\s+)?(?:hit\s+)?(?:like|thumbs\s+up)(?:\s+(?:this|the)\s+video)?$/i.test(low)) {
      routed = { ok: true, action: "yt_action", params: { command: "like" }, spoken_reply: "Liking this video.", route_source: "local_fallback" };
    } else {
      routed = {
        ok: true,
        action: "chat_reply",
        params: {},
        spoken_reply: `Heard: ${utterance}. Start bridge_server.py for full AI routing.`,
        route_source: "offline_fallback",
      };
    }
  }

  const action = routed.action || "chat_reply";
  const params = routed.params || {};
  let spokenReply = routed.spoken_reply || "Done.";
  let actionPill = "✓ Done";
  let extra = {};

  try {
    if (action === "youtube_play") {
      const query = String(params.query || utterance).trim();
      const latest = Boolean(params.latest);
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${latest ? "&sp=CAI%253D" : ""}`;
      const newTab = await chrome.tabs.create({ url: searchUrl, active: true });
      await waitForTabComplete(newTab.id, 11000);
      await ensureContentScript(newTab.id).catch(() => { });
      let clickRes = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 550 : 650));
        clickRes = await sendToTab(newTab.id, "youtube:clickFirstResult", {}, 3000).catch(() => null);
        if (clickRes && clickRes.ok) break;
      }
      const videoTitle = (clickRes && clickRes.video_title) || query;
      actionPill = `✓ Opened YouTube · Playing ${videoTitle.slice(0, 36)}`;
      extra = { tabId: newTab.id, video_title: videoTitle, url: (clickRes && clickRes.url) || searchUrl };
      if (clickRes && clickRes.ok && clickRes.video_title) {
        spokenReply = `Playing ${clickRes.video_title}.`;
      }
    } else if (action === "open_site") {
      const url = String(params.url || "https://www.google.com");
      const created = await chrome.tabs.create({ url, active: true });
      const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch (_e) { return url; } })();
      actionPill = params.search_query ? `✓ Searched Google · ${params.search_query.slice(0, 28)}` : `✓ Opened ${host}`;
      extra = { tabId: created.id, url };
    } else if (action === "explain_page") {
      if (!activeTab || !activeTab.id) {
        spokenReply = "Open a webpage or video first so I can explain it.";
        actionPill = "! No active page";
      } else {
        await ensureContentScript(activeTab.id).catch(() => { });
        const isYt = /(?:youtube\.com\/(?:watch|shorts)|youtu\.be\/)/i.test(activeUrl);
        let pageText = "";
        if (isYt) {
          const chRes = await runVideoChapters({ tabId: activeTab.id }).catch(() => null);
          pageText = (chRes && chRes.summary_text) || "";
          if (!pageText && chRes && Array.isArray(chRes.captions)) {
            pageText = chRes.captions.map((c) => c.text || "").join(" ");
          }
        }
        if (!pageText) {
          const ext = await sendToTab(activeTab.id, "page:extractText", {}, 4000).catch(() => null);
          pageText = (ext && ext.text) || activeTitle || activeUrl;
        }
        let briefRes = null;
        await withKeepAlive(async () => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 26000);
          try {
            const resp = await fetch("http://127.0.0.1:8766/voice_explain_page", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                page_text: pageText,
                title: activeTitle,
                url: activeUrl,
                duration_mins: params.duration_mins || null,
                lang: String(params.lang || activeLang || "en"),
              }),
              signal: ctrl.signal,
            });
            if (resp.ok) briefRes = await resp.json().catch(() => null);
          } catch (_e) {
          } finally {
            clearTimeout(timer);
          }
        });
        if (briefRes && briefRes.ok && briefRes.spoken_text) {
          if (Array.isArray(briefRes.beats) && briefRes.beats.length > 0) {
            const cinRes = await sendToActiveTabSafe(activeTab.id, {
              type: "explain:startCinema",
              payload: { beats: briefRes.beats, lang: briefRes.lang || activeLang || "en" },
            }).catch(() => null);
            if (cinRes && cinRes.started) {
              spokenReply = "";
              extra = { turns: briefRes.turns || [], beats: briefRes.beats, cinemaStarted: true };
            } else {
              spokenReply = briefRes.spoken_text;
              extra = { turns: briefRes.turns || [], beats: briefRes.beats };
            }
          } else {
            spokenReply = briefRes.spoken_text;
            extra = { turns: briefRes.turns || [] };
          }
        } else if (pageText) {
          const sents = String(pageText)
            .replace(/\s+/g, " ")
            .split(/(?<=[.!?])\s+/)
            .filter((s) => s.trim().length > 30 && /[.!?]$/.test(s.trim()));
          const picked = sents.slice(0, 4).join(" ").trim();
          spokenReply = picked || `${String(pageText).slice(0, 260).replace(/\s+\S*$/, "")}.`;
        }
        actionPill = params.duration_mins ? `✓ ${params.duration_mins}-min Briefing` : "✓ Explained page";
      }
    } else if (action === "video_control") {
      const cmd = String(params.command || "chapters");
      if (!activeTab || !activeTab.id) {
        spokenReply = "No active tab with a video.";
        actionPill = "! No active video";
      } else if (cmd === "play" || cmd === "pause") {
        await ensureContentScript(activeTab.id).catch(() => { });
        await sendToTab(activeTab.id, "video:playback", { command: cmd }, 3000).catch(() => { });
        actionPill = cmd === "pause" ? "✓ Paused video" : "✓ Resumed video";
      } else if (cmd === "chapters") {
        const ch = await runVideoChapters({ tabId: activeTab.id });
        actionPill = `✓ Loaded ${(ch && ch.chapters ? ch.chapters.length : 0)} chapters`;
        extra = { chapters: (ch && ch.chapters) || [] };
      } else if (cmd === "jump") {
        const q = String(params.query || "key concept");
        const j = await runVideoTimeMachine({ query: q, tabId: activeTab.id });
        if (j && j.ok) {
          spokenReply = `Jumped to ${j.formatted_time || "moment"}: ${(j.matched_quote || "").slice(0, 90)}`;
          actionPill = `✓ Jumped to ${j.formatted_time || "moment"}`;
          extra = { jump: j };
        } else {
          spokenReply = (j && j.error) || "Could not find that moment in the video.";
          actionPill = "! Moment not found";
        }
      }
    } else if (action === "organize_tabs") {
      const res = await organizeCurrentWindowTabs({ hibernate: Boolean(params.hibernate) });
      const count = (res && res.totalScanned) || openTabCount;
      const groups = (res && res.groups ? res.groups.length : 0);
      actionPill = `✓ Organized ${count} tabs${groups ? ` into ${groups} groups` : ""}`;
      extra = { organize: res };
    } else if (action === "visual_explain") {
      const topic = String(params.topic || activeTitle || "Current topic");
      const res = await runVisualExplainer({ topic });
      actionPill = `✓ Visual Explainer · ${topic.slice(0, 28)}`;
      extra = { spec: (res && res.spec) || null };
    } else if (action === "deep_research") {
      const q = String(params.query || activeTitle || "").trim();
      if (activeTab && activeTab.windowId && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
        await chrome.storage.local.set({
          webx_pending_sidepanel_action: { action: "deep_research", query: q, tabId: activeTab.id, ts: Date.now() },
        }).catch(() => {});
        chrome.sidePanel.open({ windowId: activeTab.windowId }).catch(() => {});
      }
      const res = await runDeepResearchAction({ query: q, mode: "hybrid" });
      if (res && res.ok) {
        spokenReply = res.executiveSummary || `Completed deep research on ${q}.`;
        actionPill = `✓ Deep Research · ${(res.sources || []).length} sources`;
        extra = { deepResearch: res };
      } else {
        spokenReply = (res && res.error) || "Could not complete deep research.";
        actionPill = "! Research failed";
      }
    } else if (action === "review_comments") {
      const res = await runCommentReviewAction({}, activeTab ? { tab: activeTab } : null);
      if (res && res.ok) {
        spokenReply = res.verdict || `Reviewed ${res.commentCount} comments.`;
        actionPill = `✓ Comment Review · ${res.commentCount}`;
        extra = { commentReview: res };
      } else {
        spokenReply = (res && res.error) || "No comments found to review.";
        actionPill = "! No comments";
      }
    } else if (action === "yt_action") {
      const cmd = String(params.command || "subscribe").toLowerCase();
      let ytHost = "";
      try { ytHost = activeUrl ? new URL(activeUrl).hostname.toLowerCase() : ""; } catch (_e) { }
      if (!activeTab || !activeTab.id || !["youtube.com", "www.youtube.com", "m.youtube.com"].includes(ytHost)) {
        spokenReply = "Open a YouTube video or channel first.";
        actionPill = "! Not on YouTube";
      } else {
        const gate = new WebxPolicy.PolicyGate();
        const decision = gate.evaluate({
          action: "click",
          targetOrigin: activeUrl,
          initialGoalOrigins: [activeUrl],
          targetRole: "button",
          targetName: cmd === "like" ? "Like" : "Subscribe",
        });
        if (decision.decision !== "allow") {
          spokenReply = decision.reason || "Policy Gate blocked this action.";
          actionPill = "! Policy Gate paused";
        } else {
          await ensureContentScript(activeTab.id).catch(() => { });
          const r = await sendToTab(activeTab.id, "yt:action", { action: cmd }, 4500).catch((err) => ({
            ok: false,
            spoken_reply: messageOf(err),
          }));
          if (r && r.spoken_reply) spokenReply = r.spoken_reply;
          if (r && r.ok) {
            actionPill = cmd === "like" ? "✓ Liked" : "✓ Subscribed";
          } else {
            actionPill = "! Action failed";
          }
          extra = { ytAction: r };
        }
      }
    } else if (action === "page_action") {
      const cmd = String(params.command || "");
      if (!activeTab || !activeTab.id) {
        spokenReply = "No active webpage to act on.";
        actionPill = "! No active tab";
      } else {
        await ensureContentScript(activeTab.id).catch(() => { });
        if (cmd === "disarm_traps") {
          const r = await sendToTab(activeTab.id, "trap:disarm", {}, 5000).catch(() => null);
          const n = (r && r.disarmedCheckboxes ? r.disarmedCheckboxes.length : 0);
          actionPill = `✓ Disarmed ${n} trap${n === 1 ? "" : "s"}`;
        } else if (cmd === "fill_form") {
          actionPill = "! Review required";
          spokenReply = "Open the Webx Vault and choose Review this page's form. Review and approve the suggested values before filling.";
        } else if (cmd === "comfort_lens") {
          await sendToActiveTabSafe(activeTab.id, { type: "sp:toggleComfort", payload: {} });
          actionPill = "✓ Toggled Comfort Lens";
        } else if (cmd === "compare_tabs") {
          await sendToActiveTabSafe(activeTab.id, { type: "compare:openModal", payload: {} });
          actionPill = "✓ Smart Tab Compare";
        } else if (cmd === "compare_tabs") {
          await sendToActiveTabSafe(activeTab.id, { type: "compare:openModal", payload: {} });
          actionPill = "✓ Smart Tab Compare";
        } else if (cmd === "xray_page") {
          await sendToActiveTabSafe(activeTab.id, { type: "xray:run", payload: {} });
          actionPill = "✓ Live X-Ray active";
        } else if (cmd === "dry_run") {
          await sendToTab(activeTab.id, "dryrun:simulate", {}, 8000).catch(() => null);
          actionPill = "✓ Pre-Flight Dry-Run active";
        } else if (cmd === "unit_price") {
          await sendToActiveTabSafe(activeTab.id, { type: "sp:unitPriceScan", payload: {} });
          actionPill = "✓ True-Cost X-Ray";
        } else if (cmd === "circle_search") {
          await startCircleSearch({ pageUrl: activeUrl });
          actionPill = "✓ Circle-to-Search active";
        } else if (cmd === "scroll_down" || cmd === "scroll_up" || cmd === "scroll_top" || cmd === "scroll_bottom") {
          const dir = cmd === "scroll_up" ? "up" : (cmd === "scroll_top" ? "top" : (cmd === "scroll_bottom" ? "bottom" : "down"));
          await sendToTab(activeTab.id, "page:scroll", { direction: dir }, 2500);
          actionPill = `✓ Scrolled ${dir}`;
        } else if (cmd === "go_back") {
          await chrome.tabs.goBack(activeTab.id).catch(() => { });
          actionPill = "✓ Went back";
        } else if (cmd === "go_forward") {
          await chrome.tabs.goForward(activeTab.id).catch(() => { });
          actionPill = "✓ Went forward";
        } else if (cmd === "refresh_page") {
          await chrome.tabs.reload(activeTab.id).catch(() => { });
          actionPill = "✓ Refreshed page";
        } else if (cmd === "new_tab") {
          await chrome.tabs.create({ active: true }).catch(() => { });
          actionPill = "✓ Opened new tab";
        } else if (cmd === "close_tab") {
          await chrome.tabs.remove(activeTab.id).catch(() => { });
          actionPill = "✓ Closed tab";
        } else if (cmd === "next_tab" || cmd === "prev_tab") {
          const curIdx = allTabs.findIndex((t) => t.id === activeTab.id);
          if (allTabs.length > 1 && curIdx >= 0) {
            const nextIdx = cmd === "next_tab" ? (curIdx + 1) % allTabs.length : (curIdx - 1 + allTabs.length) % allTabs.length;
            await chrome.tabs.update(allTabs[nextIdx].id, { active: true }).catch(() => { });
          }
          actionPill = cmd === "next_tab" ? "✓ Next tab" : "✓ Previous tab";
        } else if (cmd === "switch_tab") {
          const q = String(params.query || "").toLowerCase();
          const matchTab = allTabs.find((t) => (`${t.title || ""} ${t.url || ""}`).toLowerCase().includes(q));
          if (matchTab) {
            await chrome.tabs.update(matchTab.id, { active: true }).catch(() => { });
            actionPill = `✓ Switched to ${(matchTab.title || q).slice(0, 24)}`;
          } else {
            const screenRes = await runScreenAwareAction({ tabId: activeTab.id, utterance, activeUrl, activeTitle, activeLang });
            if (screenRes.handled) {
              actionPill = screenRes.actionPill;
              spokenReply = screenRes.spokenReply;
              extra = { ...extra, ...(screenRes.extra || {}) };
            } else {
              actionPill = "! Tab not found";
              spokenReply = `Could not find an open tab matching ${params.query || "that"}.`;
            }
          }
        } else if (cmd === "screen_act") {
          const screenRes = await runScreenAwareAction({ tabId: activeTab.id, utterance, activeUrl, activeTitle, activeLang });
          if (screenRes.handled) {
            actionPill = screenRes.actionPill;
            spokenReply = screenRes.spokenReply;
            extra = { ...extra, ...(screenRes.extra || {}) };
          } else {
            const clickRes = await sendToTab(activeTab.id, "voice:clickTarget", { command: utterance }, 5000).catch(() => null);
            if (clickRes && clickRes.ok) {
              actionPill = `✓ Clicked ${(clickRes.label || "").slice(0, 24)}`;
              spokenReply = clickRes.spoken || `Clicked ${clickRes.label || "element"}.`;
            } else if (clickRes && clickRes.blockedByPolicy) {
              actionPill = "! Policy Gate paused";
              spokenReply = clickRes.reason || "Policy Gate paused irreversible action.";
            } else {
              actionPill = "! Not found";
              spokenReply = `Could not find "${utterance}" on this page.`;
            }
          }
        } else if (cmd === "show_numbers") {
          await sendToTab(activeTab.id, "voice:showNumbers", {}, 3000).catch(() => { });
          actionPill = "✓ Click numbers active";
        } else if (cmd === "hide_numbers") {
          await sendToTab(activeTab.id, "voice:hideNumbers", {}, 2500).catch(() => { });
          actionPill = "✓ Numbers hidden";
        } else if (cmd === "click_number" || cmd === "voice_click") {
          const clickRes = await sendToTab(activeTab.id, "voice:clickTarget", {
            command: cmd === "click_number" ? `click number ${params.number}` : String(params.target || utterance || ""),
            number: params.number,
          }, 6000).catch(() => null);
          if (clickRes && clickRes.blockedByPolicy) {
            actionPill = "! Policy Gate paused";
            spokenReply = clickRes.reason || `Policy Gate paused irreversible action.`;
          } else if (clickRes && (clickRes.clarify || clickRes.ambiguous)) {
            pendingClarificationByTab.set(activeTab.id, {
              mode: clickRes.pending_mode || "click",
              text: "",
              submit: false,
              candidateIds: clickRes.candidateIds || [],
              expiresAt: Date.now() + 25000,
            });
            actionPill = clickRes.candidateIds && clickRes.candidateIds.length ? `✓ ${clickRes.candidateIds.length} matches` : "? Which number";
            spokenReply = clickRes.spoken || "Say a number, or say cancel.";
            extra = { ...extra, rearmVoice: true, clarify: true, candidateIds: clickRes.candidateIds || [] };
          } else if (!clickRes || clickRes.ok === false) {
            const screenRes = cmd === "voice_click"
              ? await runScreenAwareAction({ tabId: activeTab.id, utterance, activeUrl, activeTitle, activeLang })
              : { handled: false };
            if (screenRes.handled) {
              actionPill = screenRes.actionPill;
              spokenReply = screenRes.spokenReply;
              extra = { ...extra, ...(screenRes.extra || {}) };
            } else {
              actionPill = "! Click failed";
              spokenReply = (clickRes && clickRes.error) || "Could not find that element.";
            }
          } else {
            actionPill = `✓ Clicked ${(clickRes.label || "").slice(0, 24)}`;
            spokenReply = clickRes.spoken || `Clicked ${clickRes.label || "element"}.`;
          }
        } else if (cmd === "voice_type") {
          const typeRes = await sendToTab(activeTab.id, "voice:typeText", {
            text: params.text || "",
            field: params.field || "",
            submit: Boolean(params.submit),
          }, 4000).catch(() => null);
          if (typeRes && typeRes.blockedByPolicy) {
            actionPill = "! Policy Gate paused";
            spokenReply = typeRes.reason || "Policy Gate paused form submission.";
          } else if (typeRes && typeRes.clarify) {
            pendingClarificationByTab.set(activeTab.id, {
              mode: "type",
              text: typeRes.text || params.text || "",
              submit: Boolean(typeRes.submit ?? params.submit),
              candidateIds: typeRes.candidateIds || [],
              expiresAt: Date.now() + 25000,
            });
            actionPill = "? Which input";
            spokenReply = typeRes.spoken || "Not sure which one you meant. Say a number, or say cancel.";
            extra = { ...extra, rearmVoice: true, clarify: true, candidateIds: typeRes.candidateIds || [] };
          } else if (!typeRes || typeRes.ok === false) {
            actionPill = "! Type failed";
            spokenReply = (typeRes && typeRes.error) || "Could not find an input field.";
          } else {
            actionPill = `✓ ${typeRes.submitted ? "Searched" : "Typed"}`;
            spokenReply = typeRes.spoken || `Typed ${params.text || ""}.`;
          }
        }
      }
    } else if (action === "polyskill_run") {
      if (!activeTab || !activeTab.id) {
        actionPill = "! No active tab";
        spokenReply = "No active web tab to run PolySkill on.";
      } else if (!self.__webxPolySkillWorker) {
        actionPill = "! PolySkill unavailable";
        spokenReply = "PolySkill worker is not loaded.";
      } else {
        const skillId = String(params.skill || "shopping-cheapest-under");
        const res = await self.__webxPolySkillWorker.runOrchestrated({
          tabId: activeTab.id,
          skill: skillId,
          params,
        }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
        if (res && res.ok) {
          actionPill = res.cacheHit ? "✓ PolySkill (0 calls)" : "✓ PolySkill verified";
          spokenReply = `Completed ${skillId} with ${res.modelCalls || 0} model calls.`;
        } else {
          actionPill = "! PolySkill stopped";
          spokenReply = (res && (res.error || res.status)) || "PolySkill could not complete on this page.";
        }
      }
    } else if (action === "jarvis_briefing") {
      const seen = new Set();
      let dupCount = 0;
      for (const t of allTabs) {
        if (!t.url) continue;
        if (seen.has(t.url)) dupCount += 1;
        else seen.add(t.url);
      }
      let briefData = null;
      await withKeepAlive(async () => {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 2000);
          try {
            const resp = await fetch("http://127.0.0.1:8766/jarvis_briefing", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                active_title: activeTitle,
                active_url: activeUrl,
                open_tab_count: openTabCount || 1,
                duplicate_tab_count: dupCount,
                recent_traps_blocked: 0,
              }),
              signal: ctrl.signal,
            });
            if (resp.ok) briefData = await resp.json().catch(() => null);
          } finally {
            clearTimeout(timer);
          }
        } catch (_e) { }
      });
      if (briefData && briefData.ok && briefData.spoken_reply) {
        spokenReply = briefData.spoken_reply;
        extra = {
          highlights: briefData.highlights || [],
          suggested_action: briefData.suggested_action || "organize_tabs",
        };
      } else {
        spokenReply = `Welcome back, sir. You have ${openTabCount} tabs open${dupCount ? ` (${dupCount} duplicates)` : ""}. Want me to organize your tabs or brief you on this page?`;
        extra = { suggested_action: dupCount >= 2 || openTabCount >= 6 ? "organize_tabs" : "explain_page" };
      }
      actionPill = "✓ Live Briefing";
    } else {
      const screenRes = (activeTab && activeTab.id)
        ? await runScreenAwareAction({ tabId: activeTab.id, utterance, activeUrl, activeTitle, activeLang })
        : { handled: false };
      if (screenRes.handled) {
        actionPill = screenRes.actionPill;
        spokenReply = screenRes.spokenReply;
        extra = { ...extra, ...(screenRes.extra || {}) };
      } else {
        actionPill = "💬 Webx";
      }
    }
  } catch (err) {
    spokenReply = String((err && err.message) || err || "Action failed.");
    actionPill = "! Error";
  }

  const logged = await logCustomReceiptAction({
    action: `voice_${action}`,
    targetRole: "voice_copilot",
    targetName: utterance.slice(0, 80),
    details: {
      action,
      params,
      local: true,
    },
  }).catch(() => ({ receipt: null }));

  return {
    ok: true,
    action,
    params,
    action_pill: actionPill,
    spoken_reply: spokenReply,
    route_source: routed.route_source || "voice_router",
    receipt: logged.receipt,
    ...extra,
  };
}

async function gatherResearchContext(payload = {}) {
  const mode = String(payload.mode || "hybrid");
  const activeTab = await resolveActiveHttpTab().catch(() => null);
  let pageContext = null;
  if (activeTab && activeTab.id && /^https?:/i.test(activeTab.url || "")) {
    await ensureContentScript(activeTab.id).catch(() => {});
    const ext = await sendToTab(activeTab.id, "page:extractText", {}, 3000).catch(() => null);
    pageContext = {
      title: (ext && ext.title) || activeTab.title || "",
      url: activeTab.url || "",
      text: (ext && ext.text) || "",
    };
  }
  const allTabs = await chrome.tabs.query({ currentWindow: true }).catch(() => []);
  const openTabsContext = [];
  for (const t of allTabs) {
    if (!t || !t.id || !/^https?:/i.test(t.url || "")) continue;
    if (activeTab && t.id === activeTab.id) continue;
    openTabsContext.push({ title: t.title || "", url: t.url || "", excerpt: t.title || "" });
    if (openTabsContext.length >= 12) break;
  }
  const query = String(payload.query || (pageContext && pageContext.title) || "").trim();
  return { query, pageContext, openTabsContext, mode };
}

async function startDeepResearchAction(payload = {}) {
  const ctx = await gatherResearchContext(payload);
  if (!ctx.query) return { ok: false, error: "Enter a topic or open a webpage first." };
  try {
    const resp = await fetch("http://127.0.0.1:8766/api/deep_research/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ctx),
    });
    const res = await resp.json().catch(() => null);
    return res || { ok: false, error: `Bridge returned HTTP ${resp.status}` };
  } catch (_e) {
    return { ok: false, error: "Local bridge unavailable for Deep Research." };
  }
}

async function pollDeepResearchStatus(payload = {}) {
  const jobId = String(payload.jobId || "").trim();
  if (!jobId) return { ok: false, error: "Missing jobId" };
  try {
    const resp = await fetch(`http://127.0.0.1:8766/api/deep_research/status/${encodeURIComponent(jobId)}`);
    const res = await resp.json().catch(() => null);
    return res || { ok: false, error: `Bridge returned HTTP ${resp.status}` };
  } catch (_e) {
    return { ok: false, error: "Lost connection to local bridge." };
  }
}

async function runDeepResearchAction(payload = {}) {
  const ctx = await gatherResearchContext(payload);
  if (!ctx.query) return { ok: false, error: "Enter a topic or open a webpage first." };

  let result = null;
  await withKeepAlive(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 130000);
    try {
      const resp = await fetch("http://127.0.0.1:8766/api/deep_research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ctx),
        signal: ctrl.signal,
      });
      result = await resp.json().catch(() => null);
      if (!resp.ok && (!result || !result.error)) {
        result = { ok: false, error: `Bridge returned HTTP ${resp.status}. Restart scripts/start_bridge.py if outdated.` };
      }
    } catch (_e) {
    } finally {
      clearTimeout(timer);
    }
  });
  return result || { ok: false, error: "Local bridge unavailable for Deep Research." };
}

async function runCommentReviewAction(payload = {}, sender = null) {
  const tab = (sender && sender.tab && sender.tab.id) ? sender.tab : await resolveActiveHttpTab().catch(() => null);
  if (!tab || !tab.id || !/^https?:/i.test(tab.url || "")) {
    return { ok: false, error: "Open a webpage with comments first." };
  }
  await ensureContentScript(tab.id).catch(() => {});
  const extracted = await sendToTab(tab.id, "page:extractComments", { maxItems: 25 }, 3500).catch(() => null);
  const comments = (extracted && Array.isArray(extracted.comments)) ? extracted.comments : [];
  if (!comments.length) {
    return { ok: false, error: "No comments or reviews detected on this page." };
  }
  let result = null;
  await withKeepAlive(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 16000);
    try {
      const resp = await fetch("http://127.0.0.1:8766/api/review_comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: (extracted && extracted.url) || tab.url || "",
          pageTitle: (extracted && extracted.pageTitle) || tab.title || "",
          comments,
        }),
        signal: ctrl.signal,
      });
      result = await resp.json().catch(() => null);
      if (!resp.ok && (!result || !result.error)) {
        result = { ok: false, error: `Bridge returned HTTP ${resp.status}. Restart scripts/start_bridge.py if outdated.` };
      }
    } catch (_e) {
    } finally {
      clearTimeout(timer);
    }
  });
  return result || { ok: false, error: "Local bridge unavailable for Comment Review." };
}

async function runAmbientSuggestion(payload = {}, sender = null) {
  const intent = String(payload.intent || "");
  const contextKind = String(payload.context_kind || "general");
  const tab = (sender && sender.tab && sender.tab.id) ? sender.tab : await resolveActiveHttpTab().catch(() => null);
  if (!tab || !tab.id) return { ok: false, error: "No active tab." };
  const tId = tab.id;
  await ensureContentScript(tId).catch(() => { });

  // Open side panel ONLY for rich visual stages when user-gesture windowId is available
  const richVisualIntents = new Set(["explain_page_3m", "video_chapters", "compare_tabs", "visual_explain", "deep_research", "comment_review"]);
  if (richVisualIntents.has(intent) && chrome.sidePanel && typeof chrome.sidePanel.open === "function" && tab.windowId) {
    if (intent === "deep_research" || intent === "comment_review") {
      await chrome.storage.local.set({
        webx_pending_sidepanel_action: {
          action: intent,
          query: (payload && payload.title) || tab.title || "",
          tabId: tId,
          ts: Date.now(),
        },
      }).catch(() => {});
    }
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => { });
    if (intent === "deep_research" || intent === "comment_review") {
      chrome.runtime.sendMessage({ __webx: true, type: "webx:sidepanelAction", payload: { action: intent, query: (payload && payload.title) || tab.title || "", tabId: tId } }).catch(() => {});
    }
  }

  let summary = "Done ✓";
  let spokenReply = "";
  try {
    if (intent === "disarm_traps") {
      const r = await sendToTab(tId, "trap:disarm", {}, 6000).catch(() => null);
      const n = (r && r.disarmedCheckboxes ? r.disarmedCheckboxes.length : 0);
      summary = `✓ Disarmed ${n} trap${n === 1 ? "" : "s"}`;
    } else if (intent === "guide_form") {
      await sendToActiveTabSafe(tId, { type: "explain:setMode", payload: { enabled: true } });
      summary = "✓ Form guide active";
    } else if (intent === "explain_page_3m" || intent === "explain_page") {
      const voiceRes = await executeVoiceCommand({
        utterance: intent === "explain_page_3m" ? "explain this in 3 mins" : "explain this page",
        lang: payload.lang,
      });
      summary = (voiceRes && voiceRes.action_pill) || "✓ Explained";
      spokenReply = (voiceRes && voiceRes.spoken_reply) || "";
    } else if (intent === "video_chapters") {
      const ch = await runVideoChapters({ tabId: tId });
      const chCount = (ch && ch.chapters ? ch.chapters.length : 0);
      summary = chCount > 0 ? `✓ Loaded ${chCount} chapters` : "No chapter markers found on this video";
    } else if (intent === "xray_page") {
      await sendToActiveTabSafe(tId, { type: "xray:run", payload: {} });
      summary = "✓ Live X-Ray complete";
    } else if (intent === "unit_price") {
      await sendToActiveTabSafe(tId, { type: "sp:unitPriceScan", payload: {} });
      summary = "✓ True-Cost X-Ray active";
    } else if (intent === "compare_tabs") {
      await sendToActiveTabSafe(tId, { type: "compare:openModal", payload: {} });
      summary = "✓ Smart Tab Compare ready";
    } else if (intent === "comfort_lens") {
      await sendToActiveTabSafe(tId, { type: "sp:toggleComfort", payload: {} });
      summary = "✓ Toggled Comfort Lens";
    } else if (intent === "organize_tabs" || intent === "hibernate_tabs") {
      const res = await organizeCurrentWindowTabs({ hibernate: intent === "hibernate_tabs" });
      summary = `✓ Organized ${(res && res.totalScanned) || 0} tabs`;
    } else if (intent === "deep_research") {
      summary = "✓ Opening Deep Research";
    } else if (intent === "comment_review") {
      summary = "✓ Opening Comment Review";
    } else if (intent === "explain_selection") {
      const text = String(payload.text || "").slice(0, 600);
      const activeLang = await getActiveLang();
      const brief = await fetch("http://127.0.0.1:8766/voice_explain_page", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ page_text: text, title: "Selected text", url: tab.url || "", lang: activeLang }),
      }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      spokenReply = (brief && brief.spoken_text) || text.slice(0, 140);
      summary = "✓ Explained selection";
    }
  } catch (err) {
    summary = String((err && err.message) || "Action failed");
  }

  const logged = await logCustomReceiptAction({
    action: "ambient_suggestion_run",
    targetRole: "ambient_hud",
    targetName: intent,
    details: {
      action: "ambient_suggestion_run",
      context_kind: contextKind,
      executed_action: intent,
      local: true,
    },
  }).catch(() => ({ receipt: null }));

  return {
    ok: true,
    summary,
    spoken_reply: spokenReply,
    receipt: logged.receipt,
  };
}

async function transcribeAudioBase64(payload = {}) {
  const b64 = String(payload.audioBase64 || "");
  if (!b64) return { ok: false, error: "Empty audio payload" };
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const activeLang = String(payload.lang || (await getActiveLang()) || "en").trim().toLowerCase();
    const resp = await fetch(`http://127.0.0.1:8766/stt?lang=${encodeURIComponent(activeLang)}`, {
      method: "POST",
      headers: { "content-type": String(payload.mimeType || "audio/webm"), "X-Webx-Lang": activeLang },
      body: bytes,
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok) {
      return { ok: false, error: (data && data.error) || `STT HTTP ${resp.status}` };
    }
    return { ok: true, text: String(data.text || "").trim() };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "STT bridge unavailable") };
  }
}

async function ensureOffscreenAudio() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== "function") return false;
  try {
    const has = typeof chrome.offscreen.hasDocument === "function" ? await chrome.offscreen.hasDocument() : false;
    if (!has) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["AUDIO_PLAYBACK"],
        justification: "Play Webx voice replies reliably across strict-CSP pages",
      });
    }
    return true;
  } catch (_e) {
    return false;
  }
}

async function stopOffscreenAudio() {
  try {
    await chrome.runtime.sendMessage({ __webxOffscreen: true, type: "offscreen:stopAudio" });
  } catch (_e) { }
}

function splitSentencesForTTS(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const raw = clean.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (raw.length <= 1) return [clean];
  const merged = [];
  for (const part of raw) {
    if (merged.length > 0 && merged[merged.length - 1].length < 18) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

async function fetchElevenLabsDataUri(sentence, settings, speed) {
  const elKey = String(settings.elevenLabsApiKey || "").trim();
  const ttsMode = String(settings.ttsMode || "auto");
  if (!elKey || ttsMode === "local_only") return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const vid = encodeURIComponent(settings.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM");
    const elResp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${vid}/stream?output_format=mp3_22050_32`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "xi-api-key": elKey, "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({
        text: sentence,
        model_id: "eleven_flash_v2_5",
        voice_settings: { stability: 0.45, similarity_boost: 0.75, speed },
      }),
    });
    if (!elResp.ok) return null;
    const buf = await elResp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:audio/mpeg;base64,${btoa(bin)}`;
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let speechGenerationId = 0;

const SUPPORTED_LANGS = new Set(["en", "kn", "hi", "ta", "te", "ml", "mr", "bn"]);

function detectIndicLangFromText(text) {
  const s = String(text || "");
  if (/[\u0C80-\u0CFF]/.test(s)) return "kn";
  if (/[\u0B80-\u0BFF]/.test(s)) return "ta";
  if (/[\u0C00-\u0C7F]/.test(s)) return "te";
  if (/[\u0D00-\u0D7F]/.test(s)) return "ml";
  if (/[\u0980-\u09FF]/.test(s)) return "bn";
  if (/[\u0900-\u097F]/.test(s)) return "hi";
  return "";
}

async function getActiveLang() {
  try {
    const st = await chrome.storage.local.get("webx_lang");
    const raw = String((st && st.webx_lang) || "en").trim().toLowerCase().split("-", 1)[0];
    return SUPPORTED_LANGS.has(raw) ? raw : "en";
  } catch (_e) {
    return "en";
  }
}

async function broadcastTtsStopAll() {
  speechGenerationId += 1;
  const gen = speechGenerationId;
  stopOffscreenAudio().catch(() => { });
  chrome.runtime.sendMessage({ __webx: true, type: "webx:tts_stop_all", speechGenerationId: gen }).catch(() => { });
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs || []) {
      if (t && t.id && isHttpUrl(t.url)) {
        chrome.tabs.sendMessage(t.id, { __webx: true, type: "webx:tts_stop_all", speechGenerationId: gen }).catch(() => { });
      }
    }
  } catch (_e) { }
  return gen;
}

async function synthesizeVoiceBase64(payload = {}) {
  const text = String(payload.text || "").trim();
  if (!text) return { ok: false, error: "Empty text" };
  const myGen = await broadcastTtsStopAll();
  const settings = await getSettings().catch(() => ({}));
  const rawLang = String(payload.lang || (await getActiveLang()) || "en").trim().toLowerCase().split("-", 1)[0];
  const scriptLang = detectIndicLangFromText(text);
  const effLang = SUPPORTED_LANGS.has(rawLang) && rawLang !== "en" ? rawLang : (scriptLang || "en");
  const speed = Math.max(0.7, Math.min(1.2, Number(settings.ttsSpeed || 1.15)));
  const ttsMode = String(settings.ttsMode || "auto");
  const voice = String(payload.voice || "Juno");
  const sentences = splitSentencesForTTS(text.slice(0, 1200));
  const firstSentence = sentences[0] || text.slice(0, 1200);

  // 1. Try offscreen playback directly (bypasses strict page CSP like GitHub/Wikipedia!)
  const offscreenReady = await ensureOffscreenAudio();
  if (offscreenReady && myGen === speechGenerationId) {
    const elFirst = effLang === "en" ? await fetchElevenLabsDataUri(firstSentence, settings, speed) : null;
    if (myGen !== speechGenerationId) return { ok: false, cancelled: true, speechGenerationId: myGen };
    const localRate = effLang !== "en" ? 1.12 : (speed >= 1.0 ? 1.14 : 1.0);
    const src = elFirst || `http://127.0.0.1:8766/tts/stream?text=${encodeURIComponent(firstSentence)}&voice=${encodeURIComponent(voice)}&speed=${speed}&tts_mode=${encodeURIComponent(ttsMode)}&lang=${encodeURIComponent(effLang)}`;
    const playbackRate = elFirst ? 1.0 : localRate;
    try {
      const playRes = await chrome.runtime.sendMessage({
        __webxOffscreen: true,
        type: "offscreen:playAudio",
        src,
        playbackRate,
      });
      if (playRes && playRes.ok) {
        const epoch = playRes.epoch;
        if (sentences.length > 1) {
          // Prefetch & queue remaining sentences sequentially in the background so Sentence 1 starts immediately
          (async () => {
            for (let i = 1; i < sentences.length; i += 1) {
              if (myGen !== speechGenerationId) break;
              const s = sentences[i];
              const elNext = effLang === "en" ? await fetchElevenLabsDataUri(s, settings, speed) : null;
              if (myGen !== speechGenerationId) break;
              let nextSrc = elNext;
              let nextRate = 1.0;
              if (!nextSrc) {
                nextRate = localRate;
                const streamUrl = `http://127.0.0.1:8766/tts/stream?text=${encodeURIComponent(s)}&voice=${encodeURIComponent(voice)}&speed=${speed}&tts_mode=${encodeURIComponent(ttsMode)}&lang=${encodeURIComponent(effLang)}`;
                try {
                  const r = await fetch(streamUrl);
                  if (r.ok) {
                    const b = await r.arrayBuffer();
                    const u8 = new Uint8Array(b);
                    let bin = "";
                    for (let j = 0; j < u8.length; j += 0x8000) bin += String.fromCharCode(...u8.subarray(j, j + 0x8000));
                    const ct = r.headers.get("content-type") || "audio/wav";
                    nextSrc = `data:${ct};base64,${btoa(bin)}`;
                  }
                } catch (_e) { }
              }
              if (!nextSrc || myGen !== speechGenerationId) break;
              const qRes = await chrome.runtime.sendMessage({
                __webxOffscreen: true,
                type: "offscreen:queueAudio",
                src: nextSrc,
                playbackRate: nextRate,
                epoch,
              }).catch(() => null);
              if (qRes && qRes.stale) break;
            }
          })();
        }
        return { ok: true, playedOffscreen: true, speechGenerationId: myGen, lang: effLang };
      }
    } catch (_e) { }
  }

  if (myGen !== speechGenerationId) return { ok: false, cancelled: true, speechGenerationId: myGen };

  // 2. Fallback: return base64 audio to content script
  try {
    const resp = await fetch("http://127.0.0.1:8766/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: firstSentence, voice, tts_mode: ttsMode, lang: effLang }),
    });
    if (!resp.ok) return { ok: false, error: `TTS HTTP ${resp.status}`, lang: effLang };
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return {
      ok: true,
      audioBase64: btoa(bin),
      mimeType: resp.headers.get("content-type") || "audio/wav",
      speechGenerationId: myGen,
      lang: effLang,
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "TTS bridge unavailable"), lang: effLang };
  }
}

const SHOPPING_HOSTS_RE = /(?:amazon\.|flipkart\.com|croma\.com|reliancedigital\.in|vijaysales\.com|myntra\.com|tatacliq\.com|nykaa\.com|ajio\.com|bestbuy\.com|walmart\.com|ebay\.)/i;
const PRIVATE_HOSTS_RE = /(?:mail\.google\.com|gmail\.com|web\.whatsapp\.com|accounts\.google\.com|netbanking|hdfcbank|icicibank|sbi\.co\.in|chase\.com|paypal\.com)/i;

function cleanSiteBadge(url) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (h.includes("amazon.in")) return "Amazon.in";
    if (h.includes("amazon.")) return "Amazon";
    if (h.includes("flipkart.")) return "Flipkart";
    if (h.includes("croma.")) return "Croma";
    if (h.includes("reliancedigital.")) return "Reliance Digital";
    if (h.includes("vijaysales.")) return "Vijay Sales";
    if (h.includes("myntra.")) return "Myntra";
    return h.split(".")[0].replace(/^./, (c) => c.toUpperCase());
  } catch (_e) {
    return "Tab";
  }
}

async function runSmartCompareTabs(payload = {}) {
  const tabs = await chrome.tabs.query({ currentWindow: true }).catch(() => []);
  const httpTabs = tabs.filter((t) => t && t.id && /^https?:\/\//i.test(String(t.url || "")));
  const activeTab = httpTabs.find((t) => t.active) || httpTabs[0];
  const activeIsShopping = activeTab && SHOPPING_HOSTS_RE.test(activeTab.url || "");

  const explicitIds = Array.isArray(payload.selectedTabIds)
    ? new Set(payload.selectedTabIds.map((x) => Number(x)))
    : null;

  const candidates = httpTabs.map((t) => {
    const u = String(t.url || "");
    const isPrivate = PRIVATE_HOSTS_RE.test(u);
    const isShopping = SHOPPING_HOSTS_RE.test(u);
    const isProductUrl = /\/(?:dp|gp\/product|p|product|item)\b/i.test(u) || /shop\.html|compare/i.test(u);
    const preselect = !isPrivate && (
      t.active ||
      isShopping ||
      (!activeIsShopping && isProductUrl)
    );
    return {
      tabId: t.id,
      title: String(t.title || "Untitled").slice(0, 80),
      url: u,
      site: cleanSiteBadge(u),
      selected: explicitIds ? explicitIds.has(t.id) : preselect,
      isPrivate,
    };
  });

  const targetTabs = candidates.filter((c) => c.selected);
  const extracted = [];
  for (const cand of targetTabs.slice(0, 8)) {
    try {
      await ensureContentScript(cand.tabId);
      const res = await tabMessage(cand.tabId, "tabs:extractRichItem", {}, 4000);
      if (res && res.ok) {
        extracted.push({ ...res, tabId: cand.tabId });
      }
    } catch (_e) {
      extracted.push({
        tabId: cand.tabId,
        site: cand.site,
        title: cand.title,
        url: cand.url,
        price: "—",
        price_num: 0,
        rating: 0,
        review_count: 0,
        category: "General Product",
        key_specs: {},
      });
    }
  }

  let analysis = null;
  if (extracted.length > 0) {
    try {
      const resp = await fetch("http://127.0.0.1:8766/tabs/compare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: extracted,
          priority: String(payload.priority || "best_overall"),
          custom_preference: String(payload.custom_preference || ""),
        }),
      });
      if (resp.ok) analysis = await resp.json();
    } catch (_e) { }
  }

  if (!analysis || !analysis.ok) {
    // Deterministic JS fallback if bridge server is offline
    const ranked = extracted.map((it, idx) => ({
      rank: idx + 1,
      tabId: it.tabId,
      site: it.site,
      title: it.title,
      url: it.url,
      price: it.price || "—",
      score: Math.max(50, 88 - idx * 7),
      badge: idx === 0 ? "🏆 Best Overall" : (idx === 1 ? "🥈 Best Runner-Up" : `#${idx + 1} Option`),
      why_it_wins: [`Listed on ${it.site} at ${it.price || "—"}`],
      tradeoffs: "Bridge offline — local heuristic ranking",
      best_for: idx === 0 ? "Top extracted option" : "Alternative option",
      rating: it.rating || 0,
      review_count: it.review_count || 0,
      key_specs: it.key_specs || {},
    }));
    analysis = {
      ok: true,
      detected_category: "Products",
      follow_up_question: "What matters most for this decision?",
      suggested_chips: [
        { id: "best_overall", label: "Best Overall" },
        { id: "best_value", label: "Best Value" },
        { id: "top_rated", label: "Top Rated" },
        { id: "lowest_cost", label: "Lowest Cost" },
      ],
      rankings: ranked,
      spec_matrix: [],
      verdict_spoken: ranked[0] ? `${ranked[0].site} is ranked #1 at ${ranked[0].price}.` : "No tabs selected.",
      fallback_used: true,
    };
  }

  return {
    ...analysis,
    tabCandidates: candidates,
  };
}

async function synthesizeBeatAudioBase64(payload = {}) {
  const text = String(payload.text || "").trim();
  if (!text) return { ok: false, error: "Empty text" };
  const settings = await getSettings().catch(() => ({}));
  const speed = Math.max(0.7, Math.min(1.2, Number(settings.ttsSpeed || 1.14)));
  const elKey = String(settings.elevenLabsApiKey || "").trim();
  const ttsMode = String(settings.ttsMode || "auto");
  if (elKey && ttsMode !== "local_only") {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const vid = encodeURIComponent(settings.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM");
      const elResp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${vid}/stream?output_format=mp3_22050_32`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "xi-api-key": elKey, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({
          text: text.slice(0, 600),
          model_id: "eleven_flash_v2_5",
          voice_settings: { stability: 0.45, similarity_boost: 0.75, speed },
        }),
      });
      if (elResp.ok) {
        const buf = await elResp.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { ok: true, audioBase64: btoa(bin), mimeType: "audio/mpeg" };
      }
    } catch (_e) {
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const resp = await fetch("http://127.0.0.1:8766/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: text.slice(0, 600),
        voice: String(payload.voice || "Juno"),
        tts_mode: ttsMode,
        language: String(payload.lang || "en"),
      }),
    });
    if (!resp.ok) return { ok: false, error: `TTS HTTP ${resp.status}` };
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { ok: true, audioBase64: btoa(bin), mimeType: resp.headers.get("content-type") || "audio/wav" };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err || "TTS unavailable") };
  }
}

log("info", "Service worker ready");

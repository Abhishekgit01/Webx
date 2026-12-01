/* PolySkill MV3 Service Worker — brokers chrome.storage.local and Ollama ranker calls. */
"use strict";

const ADAPTERS_KEY = "polyskill_adapters_v1";
const RUN_STATE_KEY = "polyskill_run_state_v1";
const SKILLS_KEY = "polyskill_compiled_skills_v1";
const OLLAMA_URL = "http://127.0.0.1:11434/api/generate";
const OLLAMA_MODEL = "bonsai-2:4b";
const OLLAMA_TIMEOUT_MS = 8000;

async function getAdapters() {
  const data = await chrome.storage.local.get(ADAPTERS_KEY);
  const map = data && data[ADAPTERS_KEY];
  return map && typeof map === "object" ? map : {};
}

async function setAdapters(adapters) {
  const clean = adapters && typeof adapters === "object" ? adapters : {};
  await chrome.storage.local.set({ [ADAPTERS_KEY]: clean });
  return clean;
}

async function setRunState(state) {
  await chrome.storage.local.set({ [RUN_STATE_KEY]: state || null });
  return state;
}

async function getRunState() {
  const data = await chrome.storage.local.get(RUN_STATE_KEY);
  return (data && data[RUN_STATE_KEY]) || null;
}

async function rankWithOllama({ intent, candidates, model = OLLAMA_MODEL }) {
  const list = Array.isArray(candidates)
    ? candidates.slice(0, 8).map((c, i) => `${i}. [${c.role}] ${c.label}`).join("\n")
    : "";
  if (!list) return { ok: false, choice: -1, error: "no_candidates" };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), OLLAMA_TIMEOUT_MS);
  try {
    const resp = await fetch(OLLAMA_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: "json",
        options: { temperature: 0, num_predict: 32 },
        prompt: `Task: ${intent}\nPick the ONE control that does this. Reply JSON {"choice":<number>}.\n${list}`,
      }),
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      return { ok: false, choice: -1, error: `http_${resp.status}` };
    }
    const body = await resp.json();
    const raw = String((body && body.response) || "").trim();
    const parsed = JSON.parse(raw);
    const choice = Number.isInteger(parsed && parsed.choice) ? parsed.choice : -1;
    return { ok: choice >= 0 && choice < candidates.length, choice, model };
  } catch (err) {
    return { ok: false, choice: -1, error: String((err && err.name) || err || "ollama_unavailable") };
  } finally {
    clearTimeout(timer);
  }
}

async function debuggerClickAt(tabId, x, y) {
  if (!tabId || !chrome.debugger) return { ok: false, error: "debugger_unavailable" };
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: Math.round(x),
      y: Math.round(y),
      button: "left",
      clickCount: 1,
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: Math.round(x),
      y: Math.round(y),
      button: "left",
      clickCount: 1,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    try { await chrome.debugger.detach(target); } catch (_e) {}
  }
}

function waitForTabComplete(tabId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve(ok);
    };
    const onUpd = (id, info) => {
      if (id === tabId && info && info.status === "complete") finish(true);
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    const timer = setTimeout(() => finish(false), timeoutMs);
    chrome.tabs.get(tabId, (t) => {
      if (chrome.runtime.lastError) return;
      if (t && t.status === "complete") {
        // Give content_bridge 150ms if already complete after reload
        setTimeout(() => finish(true), 150);
      }
    });
  });
}

async function sendToTabSafe(tabId, msg) {
  return await chrome.tabs.sendMessage(tabId, { __polyskill: true, ...msg });
}

async function sha256Hex(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function appendReceipt(receipts, body) {
  const prev = receipts.length ? receipts[receipts.length - 1].hash : "0".repeat(64);
  const hash = await sha256Hex(prev + JSON.stringify(body));
  receipts.push({ ...body, prev, hash });
}

async function runSkillOrchestrated({ tabId, skill = "cheapest_under", params = {}, rankMode = "ollama", manifest = null, signedBundle = null }) {
  if (!tabId) return { ok: false, error: "no_tab" };
  const runKey = `polyskill_active_run_${tabId}`;
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  if (signedBundle) {
    const ver = await sendToTabSafe(tabId, { type: "trust:verifyBundle", signedBundle }).catch(() => ({ valid: false, reason: "verify_failed" }));
    if (!ver || !ver.valid) {
      return { ok: false, steps: [], receipts: [], needsHuman: { reason: (ver && ver.reason) || "manifest_signature_invalid" }, stats: { modelCalls: 0, learned: 0, healed: 0, reused: 0, reuseRate: 0 } };
    }
  }

  let adapters = await getAdapters();
  const pendingCandidateByTab = new Map();
  const steps = [];
  const receipts = [];
  let ok = true;
  let newTabId = null;

  const onTabCreated = (t) => {
    if (t && t.openerTabId === tabId && !newTabId) newTabId = t.id;
  };
  chrome.tabs.onCreated.addListener(onTabCreated);

  try {
    for (let stepIdx = 0; stepIdx < 3; stepIdx += 1) {
      const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
      const site = (() => {
        try { const u = new URL((tabInfo && tabInfo.url) || ""); return u.host || u.pathname.split("/").pop(); }
        catch (_e) { return "unknown"; }
      })();

      const activeRun = {
        runId, tabId, skill, params, stepIdx, totalSteps: 3, phase: "exec",
        adapters, receipts, startedAt: Date.now(),
      };
      await chrome.storage.local.set({ [runKey]: activeRun });
      await setRunState({ status: "running", site, skill, params, steps: steps.slice(), stats: { modelCalls: 0, learned: 0, healed: 0, reused: 0, reuseRate: 0 } });

      const actionName = stepIdx === 0 ? "search" : (stepIdx === 1 ? "sort" : "open_result");
      const cap = await sendToTabSafe(tabId, {
        type: "trust:enforce",
        manifest,
        ctx: { site, action: actionName },
      }).catch(() => ({ allowed: true }));

      if (cap && cap.allowed === false) {
        const blocked = { id: actionName, ok: false, reason: cap.reason || "capability_blocked", guardianPinRequired: Boolean(cap.guardianPinRequired), modelCalls: 0, tries: 0 };
        steps.push(blocked);
        await appendReceipt(receipts, { skill, site, step: blocked.id, ok: false, resolver: "policy_gate", level: 0, modelCalls: 0, guardianPinRequired: blocked.guardianPinRequired });
        ok = false;
        break;
      }

      const preUrl = (tabInfo && tabInfo.url) || "";
      let execRes = null;
      let navError = false;
      const hadAdapter = Boolean(adapters[site] && (actionName === "search" ? adapters[site].search : (actionName === "sort" ? adapters[site].sort : false)));
      newTabId = null;
      try {
        execRes = await sendToTabSafe(tabId, {
          type: "skill:execStep",
          payload: { skill, stepIdx, params, adapters, rankMode },
        });
      } catch (_err) {
        navError = true;
      }

      if (execRes && execRes.adapters) adapters = execRes.adapters;
      if (execRes && Array.isArray(execRes.dismissed)) {
        for (const lbl of execRes.dismissed) {
          await appendReceipt(receipts, { skill, site, step: "dismiss_consent", ok: true, resolver: "consent_allowlist", level: 0, modelCalls: 0, control: lbl });
        }
      }

      let stepRec = null;
      if (!navError && execRes && execRes.status === "settled") {
        stepRec = execRes.step;
      } else {
        // Expected full-page HTTP navigation OR new-tab open_result
        const preState = (execRes && execRes.preState) || { url: preUrl, prices: [] };
        const pendingCand = (await chrome.storage.local.get(`polyskill_cand_${tabId}`))[`polyskill_cand_${tabId}`] || null;
        const candidate = (execRes && execRes.candidate) || pendingCand || { resolver: hadAdapter ? "adapter" : "learned", level: hadAdapter ? 1 : 0 };

        if (stepIdx === 2) {
          await new Promise((r) => setTimeout(r, 900));
          if (!newTabId && candidate.href) {
            const curTabs = await chrome.tabs.query({}).catch(() => []);
            const matchNt = curTabs.find((t) => t.id !== tabId && t.url && t.url.startsWith(candidate.href));
            if (matchNt) newTabId = matchNt.id;
          }
        }
        if (stepIdx === 2 && newTabId) {
          await waitForTabComplete(newTabId, 12000);
          const nt = await chrome.tabs.get(newTabId).catch(() => null);
          const okNewTab = Boolean(nt && nt.url && nt.url !== preUrl && (!candidate.price || candidate.price <= params.budget));
          stepRec = {
            id: "open_result",
            ok: okNewTab,
            resolver: "generic",
            level: 0,
            modelCalls: 0,
            tries: 1,
            control: candidate.title || (nt && nt.title) || "",
            price: candidate.price,
            newTabId,
            reason: okNewTab ? undefined : "open_not_verified",
          };
        } else {
          await waitForTabComplete(tabId, 12000);
          await new Promise((r) => setTimeout(r, 350));
          const verRes = await sendToTabSafe(tabId, {
            type: "skill:verifyStep",
            payload: { skill, stepIdx, params, preState, candidate, adapters },
          }).catch(() => ({ ok: false, step: { id: actionName, ok: false, reason: `${actionName}_not_verified`, modelCalls: 0 } }));
          if (verRes && verRes.adapters) adapters = verRes.adapters;
          stepRec = verRes && verRes.step ? verRes.step : { id: actionName, ok: false, reason: `${actionName}_not_verified`, modelCalls: 0 };
        }
      }

      steps.push(stepRec);
      if (stepRec.ok) {
        await setAdapters(adapters);
      } else {
        adapters = await getAdapters();
      }
      await appendReceipt(receipts, {
        skill, site, step: stepRec.id, ok: stepRec.ok, resolver: stepRec.resolver,
        level: stepRec.level, modelCalls: stepRec.modelCalls || 0, control: stepRec.control,
      });
      if (!stepRec.ok) {
        ok = false;
        break;
      }
    }
  } finally {
    chrome.tabs.onCreated.removeListener(onTabCreated);
    await chrome.storage.local.remove(runKey);
  }

  const stat = (k) => steps.filter((s) => s.resolver === k).length;
  const stats = {
    modelCalls: steps.reduce((n, s) => n + (s.modelCalls || 0), 0),
    learned: stat("learned"),
    healed: stat("healed"),
    reused: stat("adapter"),
    reuseRate: steps.length ? stat("adapter") / steps.length : 0,
  };
  const signRes = await sendToTabSafe(tabId, {
    type: "trust:signBundle",
    manifest: manifest || { id: skill, allowedDomains: ["*"], allowedActions: ["search", "sort", "open_result", "read_snapshot", "dismiss_consent"], piiFields: [] },
    receipts,
  }).catch(() => null);

  const finalState = {
    ok,
    status: ok ? "completed" : "failed",
    steps,
    adapters,
    receipts,
    signedBundle: signRes && signRes.signedBundle ? signRes.signedBundle : null,
    needsHuman: ok ? null : steps[steps.length - 1],
    stats,
    finishedAt: Date.now(),
  };
  await setRunState(finalState);
  return finalState;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.__polyskill) return false;
  (async () => {
    switch (msg.type) {
      case "adapters:get":
        return { ok: true, adapters: await getAdapters() };
      case "adapters:set":
        return { ok: true, adapters: await setAdapters(msg.adapters) };
      case "adapters:clear":
        await chrome.storage.local.remove(ADAPTERS_KEY);
        return { ok: true, adapters: {} };
      case "run:setState":
        return { ok: true, state: await setRunState(msg.state) };
      case "run:getState":
        return { ok: true, state: await getRunState() };
      case "run:setCandidate": {
        const tabId = sender && sender.tab && sender.tab.id;
        if (tabId) await chrome.storage.local.set({ [`polyskill_cand_${tabId}`]: msg.candidate || null });
        return { ok: true };
      }
      case "skills:save": {
        const d = await chrome.storage.local.get(SKILLS_KEY);
        const list = Array.isArray(d && d[SKILLS_KEY]) ? d[SKILLS_KEY] : [];
        const sk = msg.skill;
        if (sk && sk.id) {
          const next = [sk, ...list.filter((x) => x && x.id !== sk.id)].slice(0, 20);
          await chrome.storage.local.set({ [SKILLS_KEY]: next });
          return { ok: true, skills: next };
        }
        return { ok: false, error: "invalid_skill" };
      }
      case "skills:list": {
        const d = await chrome.storage.local.get(SKILLS_KEY);
        return { ok: true, skills: Array.isArray(d && d[SKILLS_KEY]) ? d[SKILLS_KEY] : [] };
      }
      case "ollama:rank":
        return await rankWithOllama(msg.payload || {});
      case "skill:runOrchestrated": {
        const p = msg.payload || {};
        const tabId = p.tabId || (sender && sender.tab && sender.tab.id);
        return await runSkillOrchestrated({ ...p, tabId });
      }
      case "debugger:clickAt": {
        const tabId = (sender && sender.tab && sender.tab.id) || (msg.payload && msg.payload.tabId);
        return await debuggerClickAt(tabId, Number(msg.payload && msg.payload.x), Number(msg.payload && msg.payload.y));
      }
      default:
        return { ok: false, error: `Unknown message type: ${msg.type}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

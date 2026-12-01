/* Webx PolySkill Multi-Page Worker Orchestrator (loaded via importScripts in background.js).
 * All messages are namespaced under `polyskill:*` so they never collide with existing Webx handlers. */
(function (root) {
  "use strict";

  const ADAPTERS_KEY = "webx_polyskill_adapters_v1";
  const RUN_STATE_KEY = "webx_polyskill_run_state_v1";
  const SKILLS_KEY = "webx_polyskill_compiled_skills_v1";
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

  async function clearSiteAdapter(site) {
    const map = await getAdapters();
    if (site && map[site]) {
      delete map[site];
      await setAdapters(map);
    } else if (!site) {
      await chrome.storage.local.remove(ADAPTERS_KEY);
      return {};
    }
    return map;
  }

  async function setRunState(state) {
    await chrome.storage.local.set({ [RUN_STATE_KEY]: state || null });
    return state;
  }

  async function getRunState() {
    const data = await chrome.storage.local.get(RUN_STATE_KEY);
    return (data && data[RUN_STATE_KEY]) || null;
  }

  async function rankWithOllama({ intent, candidates, model = OLLAMA_MODEL } = {}) {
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
      if (!resp.ok) return { ok: false, choice: -1, error: `http_${resp.status}` };
      const body = await resp.json();
      const parsed = JSON.parse(String((body && body.response) || "").trim());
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
        type: "mousePressed", x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1,
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseReleased", x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    } finally {
      try { await chrome.debugger.detach(target); } catch (_e) {}
    }
  }

  function waitForTabComplete(tabId, timeoutMs = 12000, prevUrl = "") {
    return new Promise((resolve) => {
      let done = false;
      let sawLoading = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(onUpd);
        clearTimeout(timer);
        resolve(ok);
      };
      const onUpd = (id, info) => {
        if (id !== tabId || !info) return;
        if (info.status === "loading" || info.url) sawLoading = true;
        if (info.status === "complete") finish(true);
      };
      chrome.tabs.onUpdated.addListener(onUpd);
      const timer = setTimeout(() => finish(false), timeoutMs);
      chrome.tabs.get(tabId, (t) => {
        if (chrome.runtime.lastError) return;
        if (t && t.status === "complete" && (sawLoading || !prevUrl || t.url !== prevUrl)) {
          setTimeout(() => finish(true), 150);
        }
      });
    });
  }

  async function sendToTab(tabId, type, payload = {}) {
    return await chrome.tabs.sendMessage(tabId, { __webx: true, type, payload });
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

  async function runOrchestrated({ tabId, skill = "cheapest_under", params = {}, rankMode = "ollama", manifest = null, signedBundle = null } = {}) {
    if (!tabId) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = active && active.id;
    }
    if (!tabId) return { ok: false, error: "no_active_tab" };

    const runKey = `webx_polyskill_active_run_${tabId}`;
    const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (signedBundle) {
      const ver = await sendToTab(tabId, "polyskill:verifyBundle", { signedBundle }).catch(() => ({ valid: false, reason: "verify_failed" }));
      if (!ver || !ver.valid) {
        return { ok: false, steps: [], receipts: [], needsHuman: { reason: (ver && ver.reason) || "manifest_signature_invalid" }, stats: { modelCalls: 0, learned: 0, healed: 0, reused: 0, reuseRate: 0 } };
      }
    }

    let adapters = await getAdapters();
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

        await chrome.storage.local.set({ [runKey]: { runId, tabId, skill, params, stepIdx, phase: "exec", adapters, receipts, startedAt: Date.now() } });
        await setRunState({ status: "running", site, skill, params, steps: steps.slice(), stats: { modelCalls: 0, learned: 0, healed: 0, reused: 0, reuseRate: 0 } });

        const actionName = stepIdx === 0 ? "search" : (stepIdx === 1 ? "sort" : "open_result");
        const cap = await sendToTab(tabId, "polyskill:enforceTrust", { manifest, ctx: { site, action: actionName } }).catch(() => ({ allowed: true }));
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
          execRes = await sendToTab(tabId, "polyskill:execStep", { skill, stepIdx, params, adapters, rankMode });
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
          const preState = (execRes && execRes.preState) || { url: preUrl, prices: [] };
          const pendingCand = (await chrome.storage.local.get(`webx_polyskill_cand_${tabId}`))[`webx_polyskill_cand_${tabId}`] || null;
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
              id: "open_result", ok: okNewTab, resolver: "generic", level: 0, modelCalls: 0, tries: 1,
              control: candidate.title || (nt && nt.title) || "", price: candidate.price, detail: candidate.detail || "", newTabId,
              reason: okNewTab ? undefined : "open_not_verified",
            };
          } else {
            await waitForTabComplete(tabId, 12000, preUrl);
            await new Promise((r) => setTimeout(r, 350));
            let verRes = await sendToTab(tabId, "polyskill:verifyStep", { skill, stepIdx, params, preState, candidate, adapters })
              .catch(() => null);
            if (!verRes) {
              await new Promise((r) => setTimeout(r, 300));
              verRes = await sendToTab(tabId, "polyskill:verifyStep", { skill, stepIdx, params, preState, candidate, adapters })
                .catch((err) => ({ ok: false, step: { id: actionName, ok: false, reason: `${actionName}_not_verified: ${(err && err.name) || "Error"}: ${(err && err.message) || err}`, modelCalls: 0 } }));
            }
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
          if (stepRec.id === "sort") {
            await sendToTab(tabId, "polyskill:promptClickToFix", { stepId: "sort", item: params.item || "", adapters }).catch(() => null);
          }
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
    const signRes = await sendToTab(tabId, "polyskill:signBundle", {
      manifest: manifest || { id: skill, allowedDomains: ["*"], allowedActions: ["search", "sort", "open_result", "read_snapshot", "dismiss_consent"], piiFields: [] },
      receipts,
    }).catch(() => null);

    const errReason = ok ? undefined : ((steps[steps.length - 1] && (steps[steps.length - 1].reason || steps[steps.length - 1].error)) || "run_failed");
    const finalState = {
      ok, status: ok ? "completed" : "failed", error: errReason, steps, logs: steps, adapters, receipts,
      signedBundle: signRes && signRes.signedBundle ? signRes.signedBundle : null,
      needsHuman: ok ? null : steps[steps.length - 1],
      stats,
      modelCalls: stats.modelCalls,
      cacheHit: stats.reused > 0 && stats.learned === 0 && stats.healed === 0,
      finishedAt: Date.now(),
    };
    await setRunState(finalState);
    return finalState;
  }

  async function handleMessage(type, payload = {}, sender = null) {
    const tabId = (payload && payload.tabId) || (sender && sender.tab && sender.tab.id);
    switch (type) {
      case "polyskill:run":
        return await runOrchestrated({ ...(payload || {}), tabId });
      case "polyskill:adaptersGet":
        return { ok: true, adapters: await getAdapters() };
      case "polyskill:adaptersSet":
        return { ok: true, adapters: await setAdapters(payload && payload.adapters) };
      case "polyskill:adaptersClear":
        return { ok: true, adapters: await clearSiteAdapter(payload && (payload.site || payload.host)) };
      case "polyskill:runStateGet":
        return { ok: true, state: await getRunState() };
      case "polyskill:runStateSet":
        return { ok: true, state: await setRunState(payload && payload.state) };
      case "polyskill:setCandidate":
        if (tabId) await chrome.storage.local.set({ [`webx_polyskill_cand_${tabId}`]: (payload && payload.candidate) || null });
        return { ok: true };
      case "polyskill:ollamaRank":
        return await rankWithOllama(payload || {});
      case "polyskill:debuggerClick":
        return await debuggerClickAt(tabId, Number(payload && payload.x), Number(payload && payload.y));
      case "polyskill:skillSave": {
        const d = await chrome.storage.local.get(SKILLS_KEY);
        const list = Array.isArray(d && d[SKILLS_KEY]) ? d[SKILLS_KEY] : [];
        const sk = payload && payload.skill;
        if (sk && sk.id) {
          const next = [sk, ...list.filter((x) => x && x.id !== sk.id)].slice(0, 20);
          await chrome.storage.local.set({ [SKILLS_KEY]: next });
          return { ok: true, skills: next };
        }
        return { ok: false, error: "invalid_skill" };
      }
      case "polyskill:skillsList": {
        const d = await chrome.storage.local.get(SKILLS_KEY);
        return { ok: true, skills: Array.isArray(d && d[SKILLS_KEY]) ? d[SKILLS_KEY] : [] };
      }
      default:
        return { ok: false, error: `Unknown polyskill message: ${type}` };
    }
  }

  root.__webxPolySkillWorker = { handleMessage, runOrchestrated, getAdapters, setAdapters, clearSiteAdapter, getRunState };
})(typeof self !== "undefined" ? self : globalThis);

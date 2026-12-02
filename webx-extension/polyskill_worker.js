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
      try { await chrome.debugger.detach(target); } catch (_e) { }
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

  const recLocks = new Map();
  function withRecLock(tabId, fn) {
    const key = tabId || "global";
    const prev = recLocks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    recLocks.set(key, next);
    return next;
  }

  async function sendToTab(tabId, type, payload = {}) {
    return await chrome.tabs.sendMessage(tabId, { __webx: true, type, payload });
  }

  async function ensurePolySkillContent(tabId) {
    if (!tabId) return false;
    try {
      const ping = await sendToTab(tabId, "polyskill:ping", {});
      if (ping && ping.ok && ping.hasEngine) return true;
    } catch (_err) {
      // Not attached yet (e.g. tab was opened before extension reload)
    }
    if (chrome.scripting && chrome.scripting.executeScript) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: [
            "policy.js",
            "polyskill_trust.js",
            "polyskill_engine.js",
            "polyskill_overlay.js",
            "polyskill_recorder.js",
            "polyskill_compiler.js",
            "polyskill_content.js",
          ],
        });
        const ping2 = await sendToTab(tabId, "polyskill:ping", {}).catch(() => null);
        return Boolean(ping2 && ping2.ok && ping2.hasEngine);
      } catch (_injErr) {
        return false;
      }
    }
    return false;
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

  async function runOrchestrated({ tabId, skill = "cheapest_under", params = {}, rankMode = "ollama", manifest = null, signedBundle = null, customSteps = null, startUrl = null } = {}) {
    if (!tabId) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = active && active.id;
    }
    if (!tabId) return { ok: false, error: "no_active_tab" };

    const isCustom = skill === "custom_workflow" && Array.isArray(customSteps) && customSteps.length > 0;
    if (isCustom && startUrl) {
      const curTab = await chrome.tabs.get(tabId).catch(() => null);
      if (curTab && curTab.url && curTab.url !== startUrl) {
        await chrome.tabs.update(tabId, { url: startUrl });
        await waitForTabComplete(tabId, 12000, curTab.url);
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    await ensurePolySkillContent(tabId);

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

    const SKILL_STEPS = {
      cheapest_under: ["search", "sort", "open_result"],
      "shopping-cheapest-under": ["search", "sort", "open_result"],
      video_search_play: ["search", "open_video"],
      "video-search-play": ["search", "open_video"],
      "docs-research-brief": ["search", "open_article"],
      "github-top-repo": ["search", "sort", "open_repo"],
      "safe-form-guard": ["fill_safe_fields", "guard_submit"],
      form_fill: ["fill_fields"],
    };
    const stepNames = isCustom
      ? customSteps.map((cs, idx) => cs.op || cs.kind || `step_${idx + 1}`)
      : (SKILL_STEPS[skill] || ["search", "sort", "open_result"]);
    let haltedByPolicy = false;
    let guardianPinRequired = false;

    try {
      for (let stepIdx = 0; stepIdx < stepNames.length; stepIdx += 1) {
        const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
        const site = (() => {
          try { const u = new URL((tabInfo && tabInfo.url) || ""); return u.host || u.pathname.split("/").pop(); }
          catch (_e) { return "unknown"; }
        })();

        await chrome.storage.local.set({ [runKey]: { runId, tabId, skill, params, stepIdx, phase: "exec", adapters, receipts, startedAt: Date.now() } });
        await setRunState({ status: "running", site, skill, params, steps: steps.slice(), stats: { modelCalls: 0, learned: 0, healed: 0, reused: 0, reuseRate: 0 } });

        const actionName = stepNames[stepIdx] || "open_result";
        const stepParams = isCustom ? { ...(params || {}), __customStep: customSteps[stepIdx] } : params;
        const cap = await sendToTab(tabId, "polyskill:enforceTrust", {
          manifest,
          ctx: {
            site,
            action: actionName,
            targetName: isCustom ? ((customSteps[stepIdx].target && (customSteps[stepIdx].target.name || customSteps[stepIdx].target.text || customSteps[stepIdx].target.ariaLabel || customSteps[stepIdx].target.id)) || customSteps[stepIdx].label || "") : "",
            targetRole: isCustom ? ((customSteps[stepIdx].target && customSteps[stepIdx].target.role) || "button") : "button",
            isSearchSubmit: Boolean(isCustom && customSteps[stepIdx].target && customSteps[stepIdx].target.isSearchSubmit),
            skill,
          },
        }).catch(() => ({ allowed: true }));
        if (cap && cap.allowed === false) {
          const blocked = { id: actionName, ok: false, reason: cap.reason || "capability_blocked", guardianPinRequired: Boolean(cap.guardianPinRequired), modelCalls: 0, tries: 0 };
          steps.push(blocked);
          await appendReceipt(receipts, { skill, site, step: blocked.id, ok: false, resolver: "policy_gate", level: 0, modelCalls: 0, guardianPinRequired: blocked.guardianPinRequired });
          ok = false;
          if (cap.guardianPinRequired) { haltedByPolicy = true; guardianPinRequired = true; }
          break;
        }

        const preUrl = (tabInfo && tabInfo.url) || "";
        let execRes = null;
        let navError = false;
        const hadAdapter = Boolean(adapters[site] && (actionName === "search" ? adapters[site].search : (actionName === "sort" ? adapters[site].sort : false)));
        newTabId = null;

        try {
          execRes = await sendToTab(tabId, "polyskill:execStep", { skill, stepIdx, params: stepParams, adapters, rankMode });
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

          const isLastOpen = stepIdx === stepNames.length - 1 && actionName.startsWith("open_");
          if (isLastOpen) {
            await new Promise((r) => setTimeout(r, 900));
            if (!newTabId && candidate.href) {
              const curTabs = await chrome.tabs.query({}).catch(() => []);
              const matchNt = curTabs.find((t) => t.id !== tabId && t.url && t.url.startsWith(candidate.href));
              if (matchNt) newTabId = matchNt.id;
            }
          }
          if (isLastOpen && newTabId) {
            await waitForTabComplete(newTabId, 12000);
            const nt = await chrome.tabs.get(newTabId).catch(() => null);
            const okNewTab = Boolean(nt && nt.url && nt.url !== preUrl && (!candidate.price || candidate.price <= params.budget));
            stepRec = {
              id: actionName, ok: okNewTab, resolver: "generic", level: 0, modelCalls: 0, tries: 1,
              control: candidate.title || (nt && nt.title) || "", price: candidate.price, detail: candidate.detail || "", newTabId,
              reason: okNewTab ? undefined : "open_not_verified",
            };
          } else {
            await waitForTabComplete(tabId, 12000, preUrl);
            await ensurePolySkillContent(tabId);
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
          if (stepRec.haltedByPolicy) haltedByPolicy = true;
          if (stepRec.guardianPinRequired) guardianPinRequired = true;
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
      ok, status: haltedByPolicy ? "halted_by_policy" : (ok ? "completed" : "failed"), error: errReason,
      haltedByPolicy, guardianPinRequired,
      steps, logs: steps, adapters, receipts,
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
      case "polyskill:run": {
        const t0 = performance.now();
        const res = await runOrchestrated({ ...(payload || {}), tabId });
        if (typeof self !== "undefined" && typeof self.__webxEmitObs === "function") {
          const skName = (payload && payload.skill) || "run";
          self.__webxEmitObs({
            action: `polyskill/${skName}`,
            route: `polyskill/${skName}`,
            ok: Boolean(res && res.ok),
            statusCode: res && res.haltedByPolicy ? 403 : (res && res.ok ? 200 : 500),
            latencyMs: performance.now() - t0,
            errorDetail: (res && (res.error || (res.haltedByPolicy ? "PolicyGate halted" : ""))) || "",
          });
        }
        return res;
      }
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
      case "polyskill:startRecord":
      case "polyskill:demoStart": {
        if (!tabId) return { ok: false, error: "no_active_tab" };
        const recKey = `polyskill_recording_${tabId}`;
        const tInfo = await chrome.tabs.get(tabId).catch(() => null);
        const startUrl = (tInfo && tInfo.url) || "";
        const origin = (() => { try { return new URL(startUrl).origin; } catch (_e) { return ""; } })();
        if (!/^https?:/i.test(startUrl)) {
          return { ok: false, error: "Cannot record on browser internal page. Open a website tab first." };
        }
        await chrome.storage.local.set({
          [recKey]: { active: true, tabId, origin, startUrl, narration: (payload && payload.narration) || "", events: [] },
        });
        const attached = await ensurePolySkillContent(tabId);
        if (!attached) {
          return { ok: false, error: "Could not attach recorder to this tab. Reload the page and try again." };
        }
        return await sendToTab(tabId, "polyskill:demoStart", payload || {}).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      }
      case "polyskill:recordEvent":
      case "polyskill:demoAppendEvent": {
        const recTabId = (sender && sender.tab && sender.tab.id) || tabId;
        if (!recTabId) return { ok: false, error: "no_active_tab" };
        return await withRecLock(recTabId, async () => {
          const recKey = `polyskill_recording_${recTabId}`;
          const d = await chrome.storage.local.get(recKey);
          const rec = (d && d[recKey]) || { active: true, tabId: recTabId, narration: "", events: [] };
          if (payload && payload.event) {
            if (payload.event.replaceLastInput && rec.events.length && rec.events[rec.events.length - 1].kind === "input") {
              rec.events[rec.events.length - 1] = payload.event;
            } else {
              rec.events.push(payload.event);
            }
          }
          await chrome.storage.local.set({ [recKey]: rec });
          return { ok: true, count: rec.events.length };
        });
      }
      case "polyskill:stopAndCompile":
      case "polyskill:demoStopAndCompile": {
        let recKey = tabId ? `polyskill_recording_${tabId}` : "";
        let rec = null;
        if (recKey) {
          const d = await chrome.storage.local.get(recKey);
          if (d && d[recKey]) rec = d[recKey];
        }
        if (!rec) {
          const all = await chrome.storage.local.get(null).catch(() => ({}));
          const candidates = Object.entries(all || {})
            .filter(([k, v]) => k.startsWith("polyskill_recording_") && v && typeof v === "object")
            .sort((a, b) => Number((b[1] && b[1].updatedAt) || 0) - Number((a[1] && a[1].updatedAt) || 0));
          if (candidates.length) {
            const activeFirst = candidates.find(([, v]) => v.active) || candidates[0];
            recKey = activeFirst[0];
            rec = activeFirst[1];
          }
        }
        const recTabId = (rec && rec.tabId) || tabId;
        if (recKey) {
          await chrome.storage.local.remove(recKey).catch(() => { });
        }
        let localStop = { events: [] };
        if (recTabId) {
          try {
            localStop = (await sendToTab(recTabId, "polyskill:flushRecorder", {})) || { events: [] };
          } catch (_disconnectErr) {
            // Non-fatal: tab may have closed or navigated; use events already flushed to chrome.storage.local
            localStop = { events: [] };
          }
        }
        const storedEvents = Array.isArray(rec && rec.events) ? rec.events : [];
        const localEvents = Array.isArray(localStop && localStop.events) ? localStop.events : [];
        const events = storedEvents.slice();
        for (const ev of localEvents) {
          const dup = events.some((x) => x.ts === ev.ts && x.kind === ev.kind);
          if (!dup) events.push(ev);
        }
        if (!events.length) {
          return { ok: false, error: "No actions were recorded. Stay on the target site while recording." };
        }
        const comp = root.__polySkillCompiler;
        if (!comp || typeof comp.compileDemo !== "function") {
          return { ok: false, error: "Compiler unavailable in service worker." };
        }
        const startUrl = (rec && rec.startUrl) || "";
        const origin = (rec && rec.origin) || (() => { try { return startUrl ? new URL(startUrl).origin : ""; } catch (_e) { return ""; } })();
        const site = (() => {
          try { return startUrl ? new URL(startUrl).host : "unknown"; } catch (_e) { return "unknown"; }
        })();
        const t0 = performance.now();
        const skill = comp.compileDemo(events, {
          narration: (payload && payload.narration) || (rec && rec.narration) || "",
          site,
          startUrl,
          origin,
        });
        if (skill.blueprint === "custom_workflow" && (!skill.steps || !skill.steps.length)) {
          if (typeof self !== "undefined" && typeof self.__webxEmitObs === "function") {
            self.__webxEmitObs({ action: "polyskill/compile", route: "polyskill/compile", ok: false, statusCode: 400, latencyMs: performance.now() - t0, errorDetail: "No actions recorded" });
          }
          return { ok: false, error: "No actions were recorded. Stay on the target site while recording." };
        }
        await chrome.storage.local.set({ webx_polyskill_draft_v1: skill }).catch(() => { });
        if (typeof self !== "undefined" && typeof self.__webxEmitObs === "function") {
          self.__webxEmitObs({ action: "polyskill/compile", route: "polyskill/compile", ok: true, statusCode: 200, latencyMs: performance.now() - t0 });
        }
        return {
          ok: true,
          eventsCount: events.length,
          eventCount: events.length,
          compiled: skill,
          skill,
          teachBack: skill.teachBack || "",
          skillMd: (skill.bundle && skill.bundle["SKILL.md"]) || "",
        };
      }
      case "polyskill:selfTest": {
        if (!tabId) return { ok: false, error: "no_active_tab" };
        const t0 = performance.now();
        const sk = (payload && payload.skill) || {};
        const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
        const tabOrigin = (() => { try { return new URL((tabInfo && tabInfo.url) || "").origin; } catch (_e) { return ""; } })();
        if (sk.origin && tabOrigin && sk.origin !== tabOrigin) {
          return { ok: false, error: `Origin mismatch: expected ${sk.origin}, got ${tabOrigin}` };
        }
        if (sk.startUrl && tabInfo && tabInfo.url !== sk.startUrl) {
          await chrome.tabs.update(tabId, { url: sk.startUrl });
          await waitForTabComplete(tabId, 12000, tabInfo.url || "");
          await new Promise((r) => setTimeout(r, 250));
        }
        const runRes = await runOrchestrated({
          tabId,
          skill: sk.blueprint === "custom_workflow" ? "custom_workflow" : "cheapest_under",
          customSteps: sk.steps || sk.customSteps || null,
          manifest: sk.manifest || null,
          params: (payload && payload.params) || sk.params || { item: "headphones", budget: 5000 },
          rankMode: "none",
          startUrl: sk.startUrl || null,
        });
        let saved = false;
        if (runRes && runRes.ok && sk.id) {
          const d = await chrome.storage.local.get(SKILLS_KEY);
          const list = Array.isArray(d && d[SKILLS_KEY]) ? d[SKILLS_KEY] : [];
          const next = [sk, ...list.filter((x) => x && x.id !== sk.id)].slice(0, 20);
          await chrome.storage.local.set({ [SKILLS_KEY]: next });
          saved = true;
        }
        if (typeof self !== "undefined" && typeof self.__webxEmitObs === "function") {
          self.__webxEmitObs({
            action: "polyskill/self_test",
            route: "polyskill/self_test",
            ok: Boolean(runRes && runRes.ok),
            statusCode: runRes && runRes.haltedByPolicy ? 403 : (runRes && runRes.ok ? 200 : 500),
            latencyMs: performance.now() - t0,
            errorDetail: (runRes && (runRes.error || (runRes.haltedByPolicy ? "PolicyGate halted" : ""))) || "",
          });
        }
        return { ...(runRes || { ok: false }), saved };
      }
      case "polyskill:demoSelfTest":
        if (!tabId) return { ok: false, error: "no_active_tab" };
        return await sendToTab(tabId, type, payload || {});
      default:
        return { ok: false, error: `Unknown polyskill message: ${type}` };
    }
  }

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (!changeInfo || changeInfo.status !== "complete" || !tab || !tab.url) return;
    await withRecLock(tabId, async () => {
      const recKey = `polyskill_recording_${tabId}`;
      const d = await chrome.storage.local.get(recKey).catch(() => null);
      const rec = d && d[recKey];
      if (!rec || !rec.active) return;
      const last = rec.events[rec.events.length - 1];
      if (tab.url !== rec.startUrl && (!last || last.kind !== "navigate" || last.url !== tab.url)) {
        rec.events.push({ kind: "navigate", url: tab.url, title: tab.title || "", ts: Date.now() });
        await chrome.storage.local.set({ [recKey]: rec }).catch(() => { });
      }
      await ensurePolySkillContent(tabId);
      await sendToTab(tabId, "polyskill:demoResume", { narration: rec.narration || "", events: rec.events }).catch(() => { });
    });
  });

  root.__webxPolySkillWorker = { handleMessage, runOrchestrated, getAdapters, setAdapters, clearSiteAdapter, getRunState };
})(typeof self !== "undefined" ? self : globalThis);

/* Webx PolySkill Content Bridge — connects PolySkill engine, trust layer, Shadow DOM overlay,
 * click-to-fix, and teach-by-demo recorder to Webx's background worker via `polyskill:*` messages. */
(function (root) {
  "use strict";

  if (root !== root.top) return; // Top-frame orchestrator only
  if (root.__webxPolySkillContentLoaded) return;
  root.__webxPolySkillContentLoaded = true;

  function siteKeyForLocation(loc) {
    return (loc && loc.host) || (loc && loc.pathname ? loc.pathname.split("/").pop() : "") || "unknown";
  }

  function sendWorker(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ __webx: true, type, payload }, (reply) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(reply || { ok: false });
        });
      } catch (err) {
        resolve({ ok: false, error: String((err && err.message) || err) });
      }
    });
  }

  function makeWorkerRanker(rankMode) {
    if (rankMode === "none") return undefined;
    if (rankMode === "stub") {
      return async ({ candidates }) => candidates.findIndex((c) => /bargain/i.test(c.label));
    }
    return async ({ intent, candidates }) => {
      const res = await sendWorker("polyskill:ollamaRank", { intent, candidates });
      return res && Number.isInteger(res.choice) ? res.choice : -1;
    };
  }

  async function trustedClick(el) {
    if (!el || !el.getBoundingClientRect) return;
    if (typeof el.scrollIntoView === "function") {
      try { el.scrollIntoView({ block: "center", behavior: "instant" }); } catch (_e) {}
    }
    const r = el.getBoundingClientRect();
    let x = r.left + r.width / 2;
    let y = r.top + r.height / 2;
    let win = el.ownerDocument && el.ownerDocument.defaultView;
    while (win && win !== root && win.frameElement) {
      const fr = win.frameElement.getBoundingClientRect();
      x += fr.left;
      y += fr.top;
      win = win.parent;
    }
    await sendWorker("polyskill:debuggerClick", { x, y });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.__webx || typeof msg.type !== "string" || !msg.type.startsWith("polyskill:")) return false;
    const p = msg.payload || {};

    if (msg.type === "polyskill:execStep") {
      root.PolySkill.execStep(p.skill || "cheapest_under", Number(p.stepIdx || 0), p.params || {}, {
        adapters: p.adapters || {},
        rank: makeWorkerRanker(p.rankMode),
        trustedClick,
        slow: Number(p.slow || 0),
        onCandidate: async (candidate) => {
          await sendWorker("polyskill:setCandidate", { candidate });
        },
      })
        .then(sendResponse)
        .catch((err) => sendResponse({ status: "error", error: String((err && err.message) || err) }));
      return true;
    }

    if (msg.type === "polyskill:verifyStep") {
      root.PolySkill.verifyStep(p.skill || "cheapest_under", Number(p.stepIdx || 0), p.params || {}, p.preState || {}, p.candidate || {}, {
        adapters: p.adapters || {},
      })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
      return true;
    }

    if (msg.type === "polyskill:enforceTrust") {
      const trust = root.__polySkillTrust;
      sendResponse(trust ? trust.enforceCapability(p.manifest, p.ctx || {}) : { allowed: true });
      return false;
    }

    if (msg.type === "polyskill:signBundle") {
      const trust = root.__polySkillTrust;
      if (!trust) { sendResponse({ ok: false }); return false; }
      trust.signManifestAndReceipts(p.manifest, p.receipts || [])
        .then((signedBundle) => sendResponse({ ok: true, signedBundle }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (msg.type === "polyskill:verifyBundle") {
      const trust = root.__polySkillTrust;
      if (!trust) { sendResponse({ valid: false, reason: "trust_unavailable" }); return false; }
      trust.verifySignedBundle(p.signedBundle, p.receipts)
        .then(sendResponse)
        .catch((err) => sendResponse({ valid: false, reason: String((err && err.message) || err) }));
      return true;
    }

    if (msg.type === "polyskill:promptClickToFix") {
      const ov = root.__polySkillOverlay;
      if (!ov) { sendResponse({ ok: false }); return false; }
      const beforePrices = root.PolySkill.extractResults(root.document).map((r) => r.price);
      ov.promptClickToFix(
        p.stepId || "sort",
        async (pickedEl) => {
          const taught = await root.PolySkill.teachClick(root.document, p.stepId || "sort", pickedEl, {
            beforePrices,
            item: p.item || "",
            adapters: p.adapters || {},
          });
          if (taught.ok) {
            await sendWorker("polyskill:adaptersSet", { adapters: taught.adapters });
            await sendWorker("polyskill:runStateSet", { state: { status: "taught_by_human", ok: true, taught, finishedAt: Date.now() } });
            await ov.showGhost(pickedEl, `Saved! Taught: ${taught.control}`, 900);
          } else {
            await ov.showGhost(pickedEl, `Not verified: ${taught.reason}`, 900);
          }
        },
        () => {}
      );
      sendResponse({ ok: true, prompted: true });
      return false;
    }

    if (msg.type === "polyskill:demoStart") {
      const rec = root.__polySkillRecorder;
      sendResponse(rec ? rec.start(p.narration || "") : { ok: false, error: "recorder_unavailable" });
      return false;
    }

    if (msg.type === "polyskill:demoStopAndCompile") {
      const rec = root.__polySkillRecorder;
      const comp = root.__polySkillCompiler;
      if (!rec || !comp) { sendResponse({ ok: false, error: "recorder_unavailable" }); return false; }
      const stopped = rec.stop();
      const skill = comp.compileDemo(stopped.events, { narration: p.narration || stopped.narration || "", site: siteKeyForLocation(root.location) });
      sendResponse({ ok: true, eventsCount: stopped.events.length, skill });
      return false;
    }

    if (msg.type === "polyskill:demoSelfTest") {
      const sk = p.skill;
      const params = p.params || (sk && sk.params) || { item: "speaker", budget: 3000 };
      sendWorker("polyskill:run", { skill: (sk && sk.skillKey) || "cheapest_under", params, rankMode: "none" })
        .then(async (res) => {
          if (res && res.ok && sk) {
            await sendWorker("polyskill:skillSave", { skill: sk });
          }
          sendResponse({ ok: Boolean(res && res.ok), runResult: res, saved: Boolean(res && res.ok && sk) });
        })
        .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
      return true;
    }

    return false;
  });
})(typeof window !== "undefined" ? window : globalThis);

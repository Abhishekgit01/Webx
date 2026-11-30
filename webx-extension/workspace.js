/* Full-tab Webx Canvas Workspace controller (zero-eval, DOM-safe). */
"use strict";

(async () => {
  const mount = document.getElementById("workspace-canvas-mount");
  const themeBtn = document.getElementById("ws-theme-btn");
  const speakBtn = document.getElementById("ws-speak-btn");

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const isDark = document.documentElement.dataset.theme === "dark";
      document.documentElement.dataset.theme = isDark ? "light" : "dark";
    });
  }

  const mode = new URLSearchParams(window.location.search).get("mode") || "canvas";
  let activeSpec = null;
  try {
    const key = mode === "explainer" ? "webxActiveExplainerSpec" : mode === "mindmap" ? "webxActiveMindmapTree" : "webxActiveCanvasSpec";
    const stored = await chrome.storage.local.get(key);
    activeSpec = stored && stored[key];
  } catch (_e) { }

  if (mode === "mindmap" && activeSpec && mount && window.WebxMindmapRenderer) {
    if (speakBtn) speakBtn.hidden = true;
    window.WebxMindmapRenderer.render(mount, activeSpec, {
      onFocusTab: (tabId) => {
        chrome.runtime.sendMessage({ __webx: true, type: "tab:focus", payload: { tabId } }).catch(() => { });
      },
      onExplainNode: (node) => {
        chrome.runtime.sendMessage({
          __webx: true,
          type: "explainer:open",
          payload: { topic: node.label, context: node.detail || "", openWorkspace: true },
        }).catch(() => { });
      },
    });
    return;
  }

  if (!activeSpec) {
    const msg = document.createElement("p");
    msg.className = "field-note";
    msg.textContent = mode === "explainer"
      ? "No active visual explainer yet. Ask 'What is a black hole?' in the Webx side panel."
      : "No active mini-app generated yet. Click 'Generate mini-app' in the Webx side panel.";
    if (mount) mount.appendChild(msg);
    return;
  }

  if (mode === "explainer" && mount && window.WebxExplainerStage) {
    if (speakBtn) speakBtn.hidden = true;
    const renderExplainer = (spec) => {
      const ctrl = window.WebxExplainerStage.render(mount, spec, {
        onFollowUp: async (q, prev) => {
          const resp = await chrome.runtime.sendMessage({
            __webx: true,
            type: "explainer:followUp",
            payload: { topic: prev.topic || prev.title, context: prev.extract || "", follow_up: q },
          });
          if (resp && resp.ok && resp.spec) {
            resp.spec.follow_up = resp.spec.follow_up || q;
            const nextCtrl = renderExplainer(resp.spec);
            if (nextCtrl) nextCtrl.play();
            return true;
          }
          return false;
        },
      });
      return ctrl;
    };
    renderExplainer(activeSpec);
    return;
  }

  const handlers = {
    onFocusTab: (tabId) => {
      chrome.runtime.sendMessage({ __webx: true, type: "tab:focus", payload: { tabId } }).catch(() => { });
    },
    onAction: (act) => {
      if (act && act.intent === "speak_summary") {
        const text = `${activeSpec.title || "Webx Canvas"}. ${activeSpec.subtitle || ""}`;
        chrome.runtime.sendMessage({ __webx: true, type: "explain:speak", payload: { text } }).catch(() => { });
      } else if (act && act.intent === "export_sheets") {
        chrome.runtime.sendMessage({ __webx: true, type: "table:openSheets", payload: {} }).catch(() => { });
      } else if (act && act.intent === "focus_tab" && act.payload && act.payload.tabId) {
        chrome.runtime.sendMessage({ __webx: true, type: "tab:focus", payload: { tabId: act.payload.tabId } }).catch(() => { });
      }
    },
  };

  if (mount && window.WebxCanvasRenderer) {
    window.WebxCanvasRenderer.render(mount, activeSpec, handlers);
  }

  if (speakBtn) {
    speakBtn.addEventListener("click", () => {
      handlers.onAction({ intent: "speak_summary" });
    });
  }
})();

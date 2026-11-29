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

  let activeSpec = null;
  try {
    const stored = await chrome.storage.local.get("webxActiveCanvasSpec");
    activeSpec = stored && stored.webxActiveCanvasSpec;
  } catch (_e) { }

  if (!activeSpec) {
    const msg = document.createElement("p");
    msg.className = "field-note";
    msg.textContent = "No active mini-app generated yet. Click 'Generate mini-app' in the Webx side panel.";
    if (mount) mount.appendChild(msg);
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

(() => {
  "use strict";

  try {
    const host = typeof location !== "undefined" ? String(location.hostname || "") : "";
    const isLocalTestHost = host === "127.0.0.1" || host === "localhost";
    if (isLocalTestHost && typeof window !== "undefined" && !window.__webxOverlay) {
      const callBridge = (method, args) => {
        if (!document.documentElement) return undefined;
        document.documentElement.setAttribute("data-webx-method", method);
        if (args !== undefined) {
          document.documentElement.setAttribute("data-webx-args", JSON.stringify(args));
        }
        document.dispatchEvent(new CustomEvent("__webx_overlay_req"));
        const raw = document.documentElement.getAttribute("data-webx-res");
        document.documentElement.removeAttribute("data-webx-method");
        document.documentElement.removeAttribute("data-webx-args");
        document.documentElement.removeAttribute("data-webx-res");
        if (raw !== null && raw !== undefined) {
          try { return JSON.parse(raw); } catch (_e) { return raw; }
        }
        return undefined;
      };

      window.__webxOverlay = {
        isMounted: () => Boolean(callBridge("isMounted")),
        isHidden: () => Boolean(callBridge("isHidden")),
        isFocusModeActive: () => Boolean(callBridge("isFocusModeActive")),
        getEvidenceBoxes: () => callBridge("getEvidenceBoxes") || [],
        getTrapBadges: () => callBridge("getTrapBadges") || [],
        getFilledBoxes: () => callBridge("getFilledBoxes") || [],
        getFocusableCount: () => callBridge("getFocusableCount") || 0,
        getLastAnnouncement: () => callBridge("getLastAnnouncement") || "",
        getHostAttr: () => callBridge("getHostAttr") || "",
        getBadgeBoxes: () => callBridge("getBadgeBoxes") || [],
        getExplainTooltip: () => callBridge("getExplainTooltip") || null,
        clearExplainTooltip: () => callBridge("clearExplainTooltip"),
        clickExplainSpeak: () => Boolean(callBridge("clickExplainSpeak")),
        getDraftBadges: () => callBridge("getDraftBadges") || [],
        getHealedBadges: () => callBridge("getHealedBadges") || [],
        toggle: () => callBridge("toggle"),
        restore: () => callBridge("restore"),
        destroy: () => callBridge("destroy"),
        render: (data) => callBridge("render", data),
        setFocusMode: (enabled) => callBridge("setFocusMode", enabled),
        startCircleSearch: (opts) => callBridge("startCircleSearch", opts),
        getCircleSearchState: () => callBridge("getCircleSearchState") || null,
        submitCircleFollowUp: (prompt) => Boolean(callBridge("submitCircleFollowUp", prompt)),
        typeAndSubmitCircleFollowUp: (opts) => Boolean(callBridge("typeAndSubmitCircleFollowUp", opts)),
        clickCircleAction: (name) => Boolean(callBridge("clickCircleAction", name)),
      };
    }
  } catch {
    // Ignore environments without DOM.
  }

  try {
    if (typeof navigator === "undefined") {
      return;
    }
    if (navigator.globalPrivacyControl === true) {
      return;
    }

    const descriptor = {
      get: () => true,
      enumerable: true,
      configurable: true,
    };

    const proto = typeof Navigator !== "undefined" ? Navigator.prototype : null;
    if (proto) {
      const protoDesc = Object.getOwnPropertyDescriptor(proto, "globalPrivacyControl");
      if (!protoDesc || protoDesc.configurable) {
        Object.defineProperty(proto, "globalPrivacyControl", descriptor);
        if (navigator.globalPrivacyControl === true) {
          return;
        }
      }
    }

    const ownDesc = Object.getOwnPropertyDescriptor(navigator, "globalPrivacyControl");
    if (!ownDesc || ownDesc.configurable) {
      Object.defineProperty(navigator, "globalPrivacyControl", descriptor);
    }
  } catch {
    // Ignore restricted or non-configurable environments.
  }
})();

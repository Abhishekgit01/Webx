/* PolySkill Closed Shadow DOM Overlay — Narrated Ghost Cursor, Break-Diff View, and Click-to-Fix Capture.
 * Zero innerHTML/outerHTML/eval. Site CSS cannot break it. */
(function (root) {
  "use strict";

  if (root.__polySkillOverlay) return;

  let host = null;
  let shadow = null;
  let layer = null;

  function ensureLayer() {
    if (host && host.isConnected && shadow && layer) return layer;
    host = document.createElement("div");
    host.setAttribute("data-polyskill-overlay", "true");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      .ps-layer { position: fixed; inset: 0; pointer-events: none; font: 13px/1.4 system-ui, sans-serif; }
      .ps-box { position: fixed; border-radius: 6px; pointer-events: none; transition: all 140ms ease; }
      .ps-box-active { border: 3px solid #7c3aed; background: rgba(124, 58, 237, 0.10); box-shadow: 0 0 0 2px rgba(124, 58, 237, 0.25); }
      .ps-box-old { border: 2px dashed #ef4444; background: rgba(239, 68, 68, 0.08); opacity: 0.8; }
      .ps-box-new { border: 3px solid #10b981; background: rgba(16, 185, 129, 0.12); }
      .ps-caption {
        position: fixed; bottom: 16px; left: 16px; max-width: 420px;
        background: #0f172a; color: #f8fafc; padding: 10px 14px; border-radius: 8px;
        border: 1px solid #334155; box-shadow: 0 10px 25px rgba(0,0,0,0.35); pointer-events: auto;
      }
      .ps-caption-title { font-weight: 700; margin-bottom: 2px; color: #a78bfa; }
      .ps-banner {
        position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
        background: #0f172a; color: #f8fafc; padding: 12px 16px; border-radius: 10px;
        border: 2px solid #f59e0b; box-shadow: 0 12px 30px rgba(0,0,0,0.4);
        pointer-events: auto; display: flex; gap: 12px; align-items: center;
      }
      .ps-btn {
        background: #334155; color: #f8fafc; border: 0; border-radius: 6px;
        padding: 5px 10px; cursor: pointer; font-weight: 600; font-size: 12px;
      }
      .ps-diff-tag {
        position: fixed; font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 4px;
      }
      .ps-diff-old { background: #ef4444; color: #fff; }
      .ps-diff-new { background: #10b981; color: #052e16; }
    `;
    shadow.appendChild(style);

    layer = document.createElement("div");
    layer.className = "ps-layer";
    shadow.appendChild(layer);
    (document.body || document.documentElement).appendChild(host);
    return layer;
  }

  function clear() {
    if (layer) layer.textContent = "";
  }

  function addBox(rect, cls, tagText, tagCls) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const l = ensureLayer();
    const box = document.createElement("div");
    box.className = `ps-box ${cls}`;
    box.style.left = `${Math.max(0, rect.left - 3)}px`;
    box.style.top = `${Math.max(0, rect.top - 3)}px`;
    box.style.width = `${rect.width + 6}px`;
    box.style.height = `${rect.height + 6}px`;
    l.appendChild(box);
    if (tagText) {
      const tag = document.createElement("div");
      tag.className = `ps-diff-tag ${tagCls || ""}`;
      tag.textContent = tagText;
      tag.style.left = `${Math.max(0, rect.left)}px`;
      tag.style.top = `${Math.max(0, rect.top - 22)}px`;
      l.appendChild(tag);
    }
  }

  function showGhost(el, caption, ms = 650) {
    if (!ms) return Promise.resolve();
    const l = ensureLayer();
    l.textContent = "";
    if (el && el.getBoundingClientRect) {
      addBox(el.getBoundingClientRect(), "ps-box-active");
    }
    const cap = document.createElement("div");
    cap.className = "ps-caption";
    const title = document.createElement("div");
    title.className = "ps-caption-title";
    title.textContent = "PolySkill";
    const body = document.createElement("div");
    body.textContent = String(caption || "");
    cap.appendChild(title);
    cap.appendChild(body);
    l.appendChild(cap);
    return new Promise((resolve) => setTimeout(() => { clear(); resolve(); }, ms));
  }

  function showBreakDiff(oldRect, oldLabel, newEl, newLabel, ms = 1400) {
    const l = ensureLayer();
    l.textContent = "";
    if (oldRect) addBox(oldRect, "ps-box-old", `Old: ${oldLabel}`, "ps-diff-old");
    if (newEl && newEl.getBoundingClientRect) {
      addBox(newEl.getBoundingClientRect(), "ps-box-new", `New: ${newLabel}`, "ps-diff-new");
    }
    if (ms > 0) return new Promise((resolve) => setTimeout(() => { clear(); resolve(); }, ms));
    return Promise.resolve();
  }

  function promptClickToFix(stepId, onPick, onCancel) {
    const l = ensureLayer();
    l.textContent = "";
    const banner = document.createElement("div");
    banner.className = "ps-banner";
    banner.setAttribute("data-polyskill-clicktofix", "true");

    const msg = document.createElement("span");
    msg.textContent = `I couldn't verify '${stepId}'. Click the control that does this.`;
    banner.appendChild(msg);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "ps-btn";
    cancelBtn.textContent = "Cancel";
    banner.appendChild(cancelBtn);
    l.appendChild(banner);

    let done = false;
    const cleanup = () => {
      document.removeEventListener("click", handleClick, true);
      clear();
    };
    const handleClick = (ev) => {
      if (done) return;
      if (host && (ev.target === host || host.contains(ev.target))) return;
      done = true;
      cleanup();
      if (typeof onPick === "function") onPick(ev.target);
    };
    cancelBtn.addEventListener("click", () => {
      if (done) return;
      done = true;
      cleanup();
      if (typeof onCancel === "function") onCancel();
    });
    document.addEventListener("click", handleClick, true);
    return cleanup;
  }

  root.__polySkillOverlay = {
    showGhost,
    showBreakDiff,
    promptClickToFix,
    clear,
    isPromptVisible: () => Boolean(shadow && shadow.querySelector("[data-polyskill-clicktofix]")),
    getState: () => ({
      mounted: Boolean(host && host.isConnected),
      closedShadow: true,
      promptVisible: Boolean(shadow && shadow.querySelector("[data-polyskill-clicktofix]")),
    }),
  };
})(typeof window !== "undefined" ? window : globalThis);

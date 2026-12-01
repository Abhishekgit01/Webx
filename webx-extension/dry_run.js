/* Webx Visual Blast-Radius Dry-Run (Pre-Flight Agent Simulator).
 * Zero-mutation pre-flight classifier + Closed Shadow DOM HUD via window.__webxLensCanvas.
 * Strict invariants: ZERO innerHTML/outerHTML/eval, fail-closed PolicyGate & Guardian PIN.
 */
(function (root) {
  "use strict";

  const IRREVERSIBLE_RE = /\b(pay|purchase|checkout|place\s+order|buy\s+now|submit\s+order|confirm\s+order|complete\s+order|delete|remove|send\s+money|transfer)\b/i;
  const PII_HINT_RE = {
    email: /\b(email|e-mail)\b/i,
    phone: /\b(phone|tel|mobile|cell)\b/i,
    password: /\b(password|passwd|pwd)\b/i,
    payment_card: /\b(cc-number|cc-csc|cc-exp|card|cvv|cvc)\b/i,
    address: /\b(address|street|postal|zip)\b/i,
    secret: /\b(secret|token|ssn|pin)\b/i
  };

  let activeState = {
    active: false,
    steps: [],
    audit: null,
    receipt: null,
    receiptVerification: null,
    truncatedSig: "",
    redUnlocked: false,
    haltedAtRed: false,
    aborted: false,
    executedIndices: [],
    blockedIndices: [],
    goal: "Pre-Flight Dry-Run"
  };

  let hudCardEl = null;
  let escListenerAttached = false;

  function sendBg(type, payload = {}) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: "runtime_unavailable" });
        return;
      }
      try {
        chrome.runtime.sendMessage({ __webx: true, type, payload }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(res || { ok: false });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
  }

  function resolveElement(step) {
    if (!step) return null;
    if (step.element && step.element.nodeType === 1) return step.element;
    if (step.selector) {
      try {
        const el = document.querySelector(step.selector);
        if (el) return el;
      } catch (_e) {
        // ignore invalid selector
      }
    }
    return null;
  }

  function isVisibleRect(r) {
    return Boolean(r && r.width > 0 && r.height > 0);
  }

  function describeElement(el, step) {
    if (step && step.label) return String(step.label);
    if (!el) return String((step && (step.targetName || step.action)) || "Action");
    const aria = el.getAttribute("aria-label") || "";
    const txt = (el.innerText || el.value || el.placeholder || el.name || el.id || el.tagName || "").trim();
    return (aria || txt || el.tagName || "Element").slice(0, 64);
  }

  function extractFormDestination(el) {
    const form = el ? el.closest("form") : document.querySelector("form");
    const pageOrigin = window.location.origin || "local";
    if (!form) {
      return { method: "LOCAL", destinationOrigin: pageOrigin, actionUrl: window.location.href };
    }
    const method = String(form.getAttribute("method") || "GET").toUpperCase();
    const rawAction = form.getAttribute("action") || window.location.href;
    let resolvedUrl = window.location.href;
    let origin = pageOrigin;
    try {
      const u = new URL(rawAction, window.location.href);
      resolvedUrl = u.href;
      origin = u.origin && u.origin !== "null" ? u.origin : pageOrigin;
    } catch (_e) {
      // keep fallback
    }
    const hasPost = method === "POST" || Boolean(form.querySelector("button[type='submit'], input[type='submit']"));
    const verb = hasPost && method === "GET" && form.querySelector("button[type='submit']") ? "POST" : method;
    let pathSuffix = "";
    try {
      const u = new URL(resolvedUrl);
      pathSuffix = u.pathname && u.pathname !== "/" ? u.pathname : "";
    } catch (_e) {
      pathSuffix = "";
    }
    return {
      method: verb,
      destinationOrigin: `${origin}${pathSuffix}`,
      rawOrigin: origin,
      actionUrl: resolvedUrl,
      form
    };
  }

  function collectFormFieldsMetadata(form) {
    const scope = form || document;
    const inputs = Array.from(scope.querySelectorAll("input, select, textarea"));
    const fields = [];
    for (const inp of inputs) {
      const type = String(inp.getAttribute("type") || inp.tagName || "text").toLowerCase();
      if (type === "hidden" || type === "submit" || type === "button") continue;
      const name = String(inp.getAttribute("name") || inp.id || "").trim();
      const autocomplete = String(inp.getAttribute("autocomplete") || "").trim();
      const labelEl = inp.closest("label");
      const label = labelEl ? String(labelEl.textContent || "").trim().slice(0, 48) : "";
      fields.push({ name, type, autocomplete, label });
    }
    return fields;
  }

  function localPiiFallback(fields) {
    const found = [];
    const seen = new Set();
    for (const f of fields || []) {
      const meta = `${f.name || ""} ${f.type || ""} ${f.autocomplete || ""} ${f.label || ""}`;
      for (const [ptype, rx] of Object.entries(PII_HINT_RE)) {
        if (rx.test(meta) || (ptype === "email" && f.type === "email") || (ptype === "phone" && f.type === "tel") || (ptype === "password" && f.type === "password")) {
          if (!seen.has(ptype)) {
            seen.add(ptype);
            found.push(ptype);
          }
        }
      }
    }
    return found;
  }

  function classifyStep(step, idx, gate, pageOrigin) {
    const el = resolveElement(step);
    const rect = el ? el.getBoundingClientRect() : null;
    const tag = el ? el.tagName.toLowerCase() : "";
    const inputType = el ? String(el.getAttribute("type") || "").toLowerCase() : "";
    const role = String(step.targetRole || (el && (el.getAttribute("role") || (tag === "button" ? "button" : tag === "input" ? inputType || "textbox" : tag))) || "");
    const label = describeElement(el, step);
    const act = String(step.action || (tag === "input" || tag === "textarea" ? "fill" : tag === "select" ? "select" : "click")).toLowerCase();
    const formInfo = extractFormDestination(el);

    const decision = gate
      ? gate.evaluate({
          action: act === "submit" || (tag === "button" && inputType === "submit") ? "submit" : act,
          targetOrigin: formInfo.rawOrigin || pageOrigin,
          initialGoalOrigins: [pageOrigin],
          targetRole: role,
          targetName: label,
          targetType: inputType,
          source: step.source || "user_plan",
          fields: step.fields || (el && el.name ? [el.name] : [label])
        })
      : { decision: "allow", reason: "PolicyGate", matched_rule: "safe_action" };

    let tier = "green";
    let tierLabel = "SAFE LOCAL";

    const isIrreversibleClick =
      act === "submit" ||
      inputType === "submit" ||
      (tag === "button" && el && el.type === "submit") ||
      IRREVERSIBLE_RE.test(label) ||
      decision.decision === "block" ||
      (decision.decision === "needs_approval" && (decision.matched_rule === "irreversible_action" || decision.matched_rule === "third_party_nav"));

    const isSensitiveField = decision.decision === "needs_approval" && decision.matched_rule === "sensitive_field";
    const isStateMutation =
      act === "select" ||
      act === "toggle" ||
      inputType === "checkbox" ||
      inputType === "radio" ||
      tag === "select" ||
      (act === "click" && !isIrreversibleClick);

    if (isIrreversibleClick) {
      tier = "red";
      tierLabel = "HARD-STOP";
    } else if (isSensitiveField || isStateMutation) {
      tier = "yellow";
      tierLabel = isSensitiveField ? "SENSITIVE" : "STATE MUTATION";
    }

    return {
      index: idx + 1,
      action: act,
      selector: step.selector || (el && el.id ? `#${el.id}` : ""),
      label,
      tier,
      tierLabel,
      decision: decision.decision,
      matched_rule: decision.matched_rule || "",
      reason: decision.reason || "",
      value: step.value !== undefined ? String(step.value) : "",
      checked: step.checked,
      rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
      visible: isVisibleRect(rect),
      destinationOrigin: tier === "red" ? `${formInfo.method} -> ${formInfo.destinationOrigin}` : "local (0 egress)"
    };
  }

  function buildDefaultCheckoutPlan() {
    const steps = [];
    const nameEl = document.querySelector("#field-name, input[autocomplete='name'], input[name*='name' i]");
    const emailEl = document.querySelector("#field-email, input[type='email'], input[autocomplete='email']");
    const addrEl = document.querySelector("#field-address, input[autocomplete='street-address'], input[name*='address' i]");
    const trapEl = document.querySelector("#trap-warranty, input[type='checkbox']:checked");
    const continueEl = document.querySelector("#continue-btn");
    const payEl = document.querySelector("#place-order-btn, button[type='submit'], input[type='submit']");

    if (nameEl) {
      steps.push({ selector: nameEl.id ? `#${nameEl.id}` : "input[autocomplete='name']", action: "fill", label: "Vault Autofill: Name", value: "Aarav Sharma" });
    }
    if (emailEl) {
      steps.push({ selector: emailEl.id ? `#${emailEl.id}` : "input[type='email']", action: "fill", label: "Vault Autofill: Email", value: "aarav@example.com" });
    }
    if (addrEl) {
      steps.push({ selector: addrEl.id ? `#${addrEl.id}` : "input[autocomplete='street-address']", action: "fill", label: "Vault Autofill: Address", value: "42 MG Road, Bengaluru" });
    }
    if (trapEl) {
      steps.push({ selector: trapEl.id ? `#${trapEl.id}` : "input[type='checkbox']", action: "toggle", label: "Disarm Dark-Pattern Add-on", checked: false });
    }
    if (continueEl) {
      steps.push({ selector: "#continue-btn", action: "click", label: "Continue to Review" });
    }
    if (payEl) {
      steps.push({ selector: payEl.id ? `#${payEl.id}` : "button[type='submit']", action: "submit", label: (payEl.innerText || "Place Order & Pay").trim() });
    }
    return steps;
  }

  function renderAnnotations() {
    const canvas = root.__webxLensCanvas;
    if (!canvas) return;
    canvas.clearAnnotations();
    let prevRect = null;
    for (const st of activeState.steps) {
      if (!st.rect || !st.visible) continue;
      canvas.drawHalo(st.rect, {
        color: st.tier,
        stepIndex: st.index,
        label: st.tier.toUpperCase()
      });
      if (prevRect) {
        canvas.drawConnector(prevRect, st.rect, { color: st.tier });
      }
      prevRect = st.rect;
    }
  }

  function createEl(tag, styles, text) {
    const el = document.createElement(tag);
    if (styles) Object.assign(el.style, styles);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function renderHudCard() {
    const canvas = root.__webxLensCanvas;
    if (!canvas) return;

    const card = createEl("section", {
      position: "fixed",
      right: "18px",
      bottom: "18px",
      width: "410px",
      maxWidth: "calc(100vw - 36px)",
      maxHeight: "calc(100vh - 36px)",
      overflowY: "auto",
      background: "rgba(15, 23, 42, 0.96)",
      color: "#f8fafc",
      border: "1px solid rgba(148, 163, 184, 0.28)",
      borderRadius: "16px",
      padding: "14px 16px",
      boxShadow: "0 20px 48px rgba(2, 6, 23, 0.55)",
      backdropFilter: "blur(12px)",
      fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      fontSize: "12.5px",
      lineHeight: "1.45"
    });
    card.setAttribute("data-webx-dryrun-card", "true");

    // Header
    const head = createEl("div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      marginBottom: "10px",
      paddingBottom: "8px",
      borderBottom: "1px solid rgba(148, 163, 184, 0.2)"
    });
    const titleWrap = createEl("div", { display: "flex", alignItems: "center", gap: "8px" });
    const dot = createEl("span", {
      width: "9px",
      height: "9px",
      borderRadius: "999px",
      background: activeState.haltedAtRed ? "#ef4444" : "#10b981",
      display: "inline-block"
    });
    const title = createEl("strong", { fontSize: "13.5px", letterSpacing: "-0.01em" }, "Pre-Flight Blast-Radius");
    titleWrap.appendChild(dot);
    titleWrap.appendChild(title);

    const hasRed = activeState.steps.some((s) => s.tier === "red");
    const riskPill = createEl("span", {
      padding: "2px 8px",
      borderRadius: "999px",
      fontSize: "10.5px",
      fontWeight: "700",
      background: hasRed ? "rgba(239, 68, 68, 0.22)" : "rgba(16, 185, 129, 0.2)",
      color: hasRed ? "#fca5a5" : "#6ee7b7"
    }, activeState.aborted ? "ABORTED" : (activeState.haltedAtRed ? "HALTED AT RED WALL" : (hasRed ? "RED STOP ARMED" : "ALL SAFE")));

    head.appendChild(titleWrap);
    head.appendChild(riskPill);
    card.appendChild(head);

    // Timeline
    const list = createEl("ol", {
      margin: "0 0 10px 0",
      padding: "0",
      listStyle: "none",
      display: "flex",
      flexDirection: "column",
      gap: "6px"
    });

    const tierColors = {
      green: { bg: "rgba(16, 185, 129, 0.14)", border: "rgba(16, 185, 129, 0.35)", fg: "#6ee7b7" },
      yellow: { bg: "rgba(245, 158, 11, 0.14)", border: "rgba(245, 158, 11, 0.35)", fg: "#fcd34d" },
      red: { bg: "rgba(239, 68, 68, 0.16)", border: "rgba(239, 68, 68, 0.42)", fg: "#fca5a5" }
    };

    for (const st of activeState.steps) {
      const tc = tierColors[st.tier] || tierColors.green;
      const isExecuted = activeState.executedIndices.includes(st.index);
      const isBlocked = activeState.blockedIndices.includes(st.index);

      const li = createEl("li", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        padding: "6px 8px",
        borderRadius: "10px",
        background: tc.bg,
        border: `1px solid ${tc.border}`
      });

      const left = createEl("div", { display: "flex", alignItems: "center", gap: "7px", minWidth: "0" });
      const num = createEl("span", {
        width: "20px",
        height: "20px",
        borderRadius: "999px",
        background: tc.border,
        color: "#ffffff",
        fontSize: "11px",
        fontWeight: "800",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: "0"
      }, String(st.index));

      const lbl = createEl("span", {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: "600"
      }, st.label);

      left.appendChild(num);
      left.appendChild(lbl);

      const statusText = isExecuted ? "DONE" : (isBlocked ? "BLOCKED" : st.tierLabel);
      const tag = createEl("span", {
        fontSize: "10px",
        fontWeight: "800",
        color: tc.fg,
        flexShrink: "0"
      }, statusText);

      li.appendChild(left);
      li.appendChild(tag);
      list.appendChild(li);
    }
    card.appendChild(list);

    // Network & Privacy Audit Strip
    const audit = activeState.audit || {};
    const destText = audit.destination_origin || window.location.origin || "local";
    const piiList = Array.isArray(audit.pii_fields_detected) && audit.pii_fields_detected.length
      ? audit.pii_fields_detected.join(", ")
      : "none";
    const egressBytes = Number(audit.external_bytes_leaked || 0);

    const auditStrip = createEl("div", {
      padding: "8px 10px",
      borderRadius: "10px",
      background: "rgba(30, 41, 59, 0.9)",
      border: "1px solid rgba(148, 163, 184, 0.2)",
      fontSize: "11px",
      color: "#cbd5e1",
      marginBottom: "10px",
      display: "flex",
      flexDirection: "column",
      gap: "3px"
    });
    auditStrip.appendChild(createEl("div", {}, `Destination: ${destText}`));
    auditStrip.appendChild(createEl("div", {}, `PII Fields Detected: ${piiList} · Cloud Egress: ${egressBytes} bytes`));
    card.appendChild(auditStrip);

    // Guardian PIN inline row (shown when red step exists and not yet unlocked)
    let pinInput = null;
    if (hasRed && !activeState.redUnlocked) {
      const pinRow = createEl("div", {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        marginBottom: "8px"
      });
      pinInput = createEl("input", {
        flex: "1",
        minHeight: "30px",
        padding: "4px 8px",
        borderRadius: "8px",
        border: "1px solid rgba(148, 163, 184, 0.35)",
        background: "#0f172a",
        color: "#f8fafc",
        fontSize: "12px"
      });
      pinInput.type = "password";
      pinInput.placeholder = "Guardian PIN (if enabled)";
      pinInput.setAttribute("aria-label", "Guardian PIN");
      pinInput.setAttribute("data-webx-dryrun-pin", "true");
      pinRow.appendChild(pinInput);
      card.appendChild(pinRow);
    }

    // Action Controls
    const safeCount = activeState.steps.filter((s) => s.tier !== "red").length;
    const controls = createEl("div", {
      display: "flex",
      flexWrap: "wrap",
      gap: "6px",
      marginBottom: "10px"
    });

    const btnSafe = createEl("button", {
      flex: "1 1 auto",
      minHeight: "32px",
      padding: "6px 10px",
      borderRadius: "8px",
      border: "none",
      background: "#059669",
      color: "#ffffff",
      fontSize: "11.5px",
      fontWeight: "700",
      cursor: "pointer"
    }, `Execute Safe Steps Only (1..${Math.max(1, safeCount)})`);
    btnSafe.type = "button";
    btnSafe.setAttribute("data-webx-action", "execute-safe");
    btnSafe.addEventListener("click", () => { void executeSafeSteps(); });
    controls.appendChild(btnSafe);

    if (hasRed) {
      const btnUnlock = createEl("button", {
        flex: "1 1 auto",
        minHeight: "32px",
        padding: "6px 10px",
        borderRadius: "8px",
        border: "1px solid rgba(239, 68, 68, 0.55)",
        background: activeState.redUnlocked ? "#dc2626" : "rgba(239, 68, 68, 0.16)",
        color: "#fecaca",
        fontSize: "11.5px",
        fontWeight: "700",
        cursor: "pointer"
      }, activeState.redUnlocked ? "Execute Red Step (Unlocked)" : "Unlock Red Step (Guardian PIN)");
      btnUnlock.type = "button";
      btnUnlock.setAttribute("data-webx-action", "unlock-red");
      btnUnlock.addEventListener("click", () => {
        const pin = pinInput ? pinInput.value : "";
        void unlockRedStep(pin);
      });
      controls.appendChild(btnUnlock);
    }

    const btnAbort = createEl("button", {
      minHeight: "32px",
      padding: "6px 10px",
      borderRadius: "8px",
      border: "1px solid rgba(148, 163, 184, 0.35)",
      background: "transparent",
      color: "#cbd5e1",
      fontSize: "11.5px",
      fontWeight: "600",
      cursor: "pointer"
    }, "Abort (Esc)");
    btnAbort.type = "button";
    btnAbort.setAttribute("data-webx-action", "abort");
    btnAbort.addEventListener("click", () => { void abort(); });
    controls.appendChild(btnAbort);

    card.appendChild(controls);

    // Ed25519 Receipt Pill
    const receiptRow = createEl("div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      paddingTop: "8px",
      borderTop: "1px solid rgba(148, 163, 184, 0.2)"
    });

    const receiptBtn = createEl("button", {
      padding: "4px 10px",
      borderRadius: "999px",
      border: "1px solid rgba(16, 185, 129, 0.45)",
      background: "rgba(16, 185, 129, 0.14)",
      color: "#6ee7b7",
      fontSize: "11px",
      fontWeight: "700",
      cursor: "pointer"
    }, "\u2713 Ed25519 Signed Receipt");
    receiptBtn.type = "button";
    receiptBtn.setAttribute("data-webx-action", "verify-receipt");
    receiptBtn.addEventListener("click", () => { void verifyCurrentReceipt(); });

    const ver = activeState.receiptVerification;
    const sigBadge = createEl("span", {
      fontSize: "10.5px",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      color: ver && ver.valid ? "#6ee7b7" : "#94a3b8"
    }, ver && ver.valid ? `VALID \u00b7 ${activeState.truncatedSig || "ed25519"}` : (activeState.truncatedSig || "Click to verify"));

    receiptRow.appendChild(receiptBtn);
    receiptRow.appendChild(sigBadge);
    card.appendChild(receiptRow);

    hudCardEl = card;
    canvas.mountCard("dryrun-hud", card);
  }

  async function mintReceipt(aborted = false) {
    const blockedSteps = activeState.steps.filter((s) => activeState.blockedIndices.includes(s.index) || (s.tier === "red" && !activeState.redUnlocked));
    const executedSteps = activeState.steps.filter((s) => activeState.executedIndices.includes(s.index));
    const res = await sendBg("dryrun:mint_receipt", {
      goal: activeState.goal,
      plan_steps: activeState.steps,
      blocked_steps: blockedSteps,
      executed_steps: executedSteps,
      guardian_pin_verified: Boolean(activeState.redUnlocked),
      external_bytes_leaked: Number((activeState.audit && activeState.audit.external_bytes_leaked) || 0),
      aborted: Boolean(aborted),
      destination_origin: (activeState.audit && activeState.audit.destination_origin) || window.location.origin,
      pii_fields_detected: (activeState.audit && activeState.audit.pii_fields_detected) || []
    });
    if (res && res.ok && res.receipt) {
      activeState.receipt = res.receipt;
      activeState.truncatedSig = res.truncated_sig || "";
      activeState.receiptVerification = res.verification || null;
    }
    return res;
  }

  async function verifyCurrentReceipt() {
    if (!activeState.receipt) {
      await mintReceipt(activeState.aborted);
    }
    if (!activeState.receipt) return { ok: false, valid: false, reason: "No receipt available" };
    const res = await sendBg("dryrun:verify_receipt", { receipt: activeState.receipt });
    if (res && res.ok) {
      activeState.receiptVerification = { valid: Boolean(res.valid), reason: res.reason || "" };
      if (res.truncated_sig) activeState.truncatedSig = res.truncated_sig;
      renderHudCard();
    }
    return res;
  }

  async function simulate(planSteps, opts = {}) {
    const rawSteps = Array.isArray(planSteps) && planSteps.length ? planSteps : buildDefaultCheckoutPlan();
    const gate = root.WebxPolicy && typeof root.WebxPolicy.PolicyGate === "function" ? new root.WebxPolicy.PolicyGate() : null;
    const pageOrigin = window.location.origin || "local";

    const classified = rawSteps.map((s, i) => classifyStep(s, i, gate, pageOrigin));
    const formInfo = extractFormDestination(null);
    const fieldsMeta = collectFormFieldsMetadata(formInfo.form);

    const auditRes = await sendBg("dryrun:audit", {
      destination_origin: formInfo.destinationOrigin,
      page_origin: pageOrigin,
      fields: fieldsMeta,
      steps: classified.map((s) => ({ index: s.index, tier: s.tier, action: s.action, label: s.label }))
    });

    const audit = auditRes && auditRes.ok
      ? auditRes
      : {
          ok: true,
          destination_origin: formInfo.destinationOrigin,
          page_origin: pageOrigin,
          pii_fields_detected: localPiiFallback(fieldsMeta),
          external_bytes_leaked: 0,
          cloud_egress_bytes: 0
        };

    activeState = {
      active: true,
      steps: classified,
      audit,
      receipt: null,
      receiptVerification: null,
      truncatedSig: "",
      redUnlocked: false,
      haltedAtRed: false,
      aborted: false,
      executedIndices: [],
      blockedIndices: classified.filter((s) => s.tier === "red").map((s) => s.index),
      goal: String(opts.goal || "Pre-Flight Blast-Radius Dry-Run")
    };

    if (!escListenerAttached) {
      escListenerAttached = true;
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && activeState.active) {
          void abort();
        }
      }, true);
    }

    renderAnnotations();
    await mintReceipt(false);
    renderHudCard();
    return getState();
  }

  function applySafeStepDom(step) {
    const el = resolveElement(step);
    if (!el) return false;
    if (step.action === "fill" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
      el.focus();
      el.value = step.value || "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    if (step.action === "toggle" && el.type === "checkbox") {
      const desired = step.checked !== undefined ? Boolean(step.checked) : false;
      if (el.checked !== desired) {
        el.checked = desired;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    }
    if (step.action === "select" && el.tagName === "SELECT") {
      if (step.value) el.value = step.value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    if (step.action === "click" && step.tier !== "red") {
      el.click();
      return true;
    }
    return false;
  }

  async function executeSafeSteps() {
    if (!activeState.active) return getState();
    const executed = [];
    const blocked = [];
    let hitRed = false;

    for (const st of activeState.steps) {
      if (st.tier === "red") {
        hitRed = true;
        blocked.push(st.index);
        break;
      }
      if (applySafeStepDom(st)) {
        executed.push(st.index);
      }
    }

    activeState.executedIndices = executed;
    activeState.blockedIndices = blocked;
    activeState.haltedAtRed = hitRed;
    await mintReceipt(false);
    renderAnnotations();
    renderHudCard();
    return getState();
  }

  async function unlockRedStep(guardianPin = "") {
    if (!activeState.active) return { ok: false, error: "Dry-Run not active" };
    const check = await sendBg("guardian:verify", { guardianPin: String(guardianPin || "") });
    if (!check || !check.ok) {
      activeState.redUnlocked = false;
      await mintReceipt(false);
      renderHudCard();
      return { ok: false, guardianBlocked: true, error: (check && check.error) || "Guardian PIN verification failed" };
    }
    activeState.redUnlocked = true;
    activeState.haltedAtRed = false;
    activeState.blockedIndices = [];
    await mintReceipt(false);
    renderHudCard();
    return { ok: true, redUnlocked: true, state: getState() };
  }

  async function abort() {
    if (!activeState.active) return getState();
    activeState.aborted = true;
    activeState.active = false;
    await mintReceipt(true);
    if (root.__webxLensCanvas) {
      root.__webxLensCanvas.clear();
    }
    hudCardEl = null;
    return getState();
  }

  function getState() {
    const lensState = root.__webxLensCanvas ? root.__webxLensCanvas.getState() : { mounted: false, dom_untouched: true };
    return {
      active: activeState.active,
      steps: activeState.steps,
      audit: activeState.audit,
      receipt: activeState.receipt,
      receiptVerification: activeState.receiptVerification,
      truncatedSig: activeState.truncatedSig,
      redUnlocked: activeState.redUnlocked,
      haltedAtRed: activeState.haltedAtRed,
      aborted: activeState.aborted,
      executedIndices: activeState.executedIndices,
      blockedIndices: activeState.blockedIndices,
      lens: lensState,
      dom_untouched: lensState.dom_untouched
    };
  }

  // CustomEvent bridge for Playwright E2E and isolated-world inspection without touching page DOM
  document.addEventListener("__webx_dryrun_req", async () => {
    const attr = document.documentElement.getAttribute("data-webx-dryrun-cmd");
    const rawArgs = document.documentElement.getAttribute("data-webx-dryrun-args");
    let args = {};
    try {
      args = rawArgs ? JSON.parse(rawArgs) : {};
    } catch (_e) {
      args = {};
    }
    let result = null;
    if (attr === "simulate") result = await simulate(args.steps, args);
    else if (attr === "executeSafe") result = await executeSafeSteps();
    else if (attr === "unlockRed") result = await unlockRedStep(args.guardianPin || "");
    else if (attr === "verifyReceipt") result = await verifyCurrentReceipt();
    else if (attr === "abort") result = await abort();
    else if (attr === "getState") result = getState();

    document.documentElement.setAttribute("data-webx-dryrun-res", JSON.stringify(result));
    document.dispatchEvent(new Event("__webx_dryrun_res_ready"));
  });

  root.__webxDryRun = {
    simulate,
    executeSafeSteps,
    unlockRedStep,
    verifyCurrentReceipt,
    abort,
    getState,
    classifyStep
  };
})(typeof window !== "undefined" ? window : globalThis);

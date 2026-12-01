/* Webx Scam Shield — Deterministic Phishing/KYC Scorer + Visual Scam Autopsy.
 * Closed Shadow DOM only via window.__webxLensCanvas.
 * ZERO innerHTML / outerHTML / eval. Zero host DOM mutations.
 */
(function (root) {
  "use strict";

  const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";
  if (isBrowser && root.__webxScamShield && root.__webxScamShield._initialized) return;

  // ---------------------------------------------------------------------------
  // 1. Public-Suffix-Aware Registrable Domain & Deterministic Scorer
  // ---------------------------------------------------------------------------
  function registrableDomain(host, twoPartTlds) {
    let h = String(host || "").trim().toLowerCase().replace(/\.+$/, "");
    if (h.includes(":") && !h.startsWith("[")) h = h.split(":", 1)[0];
    h = h.replace(/^\[|\]$/g, "");
    if (!h) return "";
    // IPv4 or IPv6
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":")) return h;
    const parts = h.split(".").filter(Boolean);
    if (parts.length <= 2) return parts.join(".");
    const twoPart = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    const tldSet = twoPartTlds instanceof Set ? twoPartTlds : new Set(twoPartTlds || []);
    if (tldSet.has(twoPart) && parts.length >= 3) {
      return `${parts[parts.length - 3]}.${twoPart}`;
    }
    return twoPart;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (a.length < b.length) { const tmp = a; a = b; b = tmp; }
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      const curr = [i];
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr.push(Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost));
      }
      prev = curr;
    }
    return prev[b.length];
  }

  function isIpHost(host) {
    const h = String(host || "").trim().replace(/^\[|\]$/g, "");
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
      const octets = h.split(".").map(Number);
      if (octets.every((n) => n >= 0 && n <= 255)) {
        return { isIp: true, isLoopback: h.startsWith("127.") };
      }
    }
    if (h.includes(":")) {
      return { isIp: true, isLoopback: h === "::1" };
    }
    return { isIp: false, isLoopback: false };
  }

  function hasPunycodeOrMixedScript(host) {
    const h = String(host || "").toLowerCase();
    if (h.split(".").some((lbl) => lbl.startsWith("xn--"))) return true;
    for (let i = 0; i < h.length; i += 1) {
      if (h.charCodeAt(i) > 127) return true;
    }
    return false;
  }

  function scorePageData(input, rules, blocklistSet) {
    const rulesData = rules || (root.__webxScamRules || {});
    const bl = blocklistSet || new Set();
    const twoPartTlds = new Set(rulesData.two_part_tlds || []);

    let parsedUrl = null;
    try {
      parsedUrl = new URL(String((input && input.url) || ""));
    } catch (_e) {
      parsedUrl = null;
    }
    const scheme = parsedUrl ? parsedUrl.protocol.replace(":", "").toLowerCase() : "https";
    const host = parsedUrl ? parsedUrl.hostname.toLowerCase() : "";
    const regDomain = registrableDomain(host, twoPartTlds);

    const officialToBrand = new Map();
    for (const b of rulesData.brands || []) {
      for (const dom of b.official_domains || []) {
        officialToBrand.set(String(dom).toLowerCase(), b.name);
      }
    }
    for (const dom of rulesData.official_allowlist_domains || []) {
      const d = String(dom).toLowerCase();
      if (!officialToBrand.has(d)) officialToBrand.set(d, "");
    }

    if (regDomain && (officialToBrand.has(regDomain) || officialToBrand.has(host))) {
      const matched = officialToBrand.get(host) || officialToBrand.get(regDomain) || null;
      return {
        verdict: "safe",
        score: 0,
        reasons: [],
        matched_brand: matched || null,
        official_domain: regDomain,
        form_destinations: [],
        sensitive_fields: [],
      };
    }

    const extractedText = String((input && input.text) || "");
    const lowerText = extractedText.toLowerCase();
    const inputs = Array.isArray(input && input.inputs) ? input.inputs : [];
    const forms = Array.isArray(input && input.forms) ? input.forms : [];
    const iframes = Array.isArray(input && input.iframes) ? input.iframes : [];

    const reasons = [];
    let matchedBrand = null;
    let officialDomain = null;

    function addReason(code, weight, category, why, evidenceQuote, rect) {
      const item = { code, weight, category, why };
      if (evidenceQuote) item.evidence_quote = String(evidenceQuote).slice(0, 160);
      if (rect) item.rect = rect;
      reasons.push(item);
    }

    const normUrl = String((input && input.url) || "").trim().toLowerCase();
    if (bl.size > 0 && (bl.has(normUrl) || bl.has(host) || bl.has(regDomain))) {
      addReason("blocklist_hit", 70, "blocklist", `Domain '${regDomain || host}' matches local phishing blocklist.`, regDomain || host);
    }

    if (host) {
      const ipInfo = isIpHost(host);
      if (ipInfo.isIp && !ipInfo.isLoopback) {
        addReason("ip_host", 25, "domain", `Page is hosted on a raw IP address (${host}) rather than an official domain.`, host);
      }
      if (hasPunycodeOrMixedScript(host)) {
        addReason("punycode_homoglyph", 35, "domain", `Hostname '${host}' uses punycode or non-ASCII homoglyph characters.`, host);
      }

      const hostTokens = new Set(host.split(/[^a-z0-9]+/).filter(Boolean));
      for (const b of rulesData.brands || []) {
        const bOfficials = (b.official_domains || []).map((d) => String(d).toLowerCase());
        if (bOfficials.includes(regDomain)) continue;
        let hitTok = null;
        for (const tok of b.tokens || []) {
          const tLow = String(tok).toLowerCase();
          if (hostTokens.has(tLow) || (tLow.length >= 4 && host.includes(tLow))) {
            hitTok = tok;
            break;
          }
        }
        if (hitTok) {
          matchedBrand = b.name;
          officialDomain = bOfficials[0] || null;
          addReason("brand_impersonation", 40, "domain", `Hostname '${host}' references '${b.name}' ('${hitTok}') but is not on official domain ${officialDomain}.`, host);
          break;
        }
      }

      if (!matchedBrand && regDomain && regDomain.length >= 5) {
        const regSld = regDomain.split(".")[0];
        for (const b of rulesData.brands || []) {
          for (const offDom of b.official_domains || []) {
            const offLow = String(offDom).toLowerCase();
            const offSld = offLow.split(".")[0];
            const distFull = levenshtein(regDomain, offLow);
            const distSld = offSld.length >= 4 ? levenshtein(regSld, offSld) : 99;
            if ((distFull > 0 && distFull <= 2) || (distSld > 0 && distSld <= 2 && regDomain !== offLow)) {
              matchedBrand = b.name;
              officialDomain = offLow;
              addReason("edit_distance_lookalike", 35, "domain", `Domain '${regDomain}' is visually similar (edit distance <= 2) to official ${offLow}.`, regDomain);
              break;
            }
          }
          if (matchedBrand) break;
        }
      }

      const dotCount = (host.match(/\./g) || []).length;
      const hyphenCount = (host.match(/-/g) || []).length;
      if (dotCount >= 4 || hyphenCount >= 3) {
        addReason("excess_subdomains_or_hyphens", 15, "domain", `Hostname '${host}' uses excessive subdomains or hyphens.`, host);
      }

      const risky = rulesData.risky_hosts || {};
      const inShort = (risky.shorteners || []).includes(regDomain);
      const inFree = (risky.free_hosts || []).includes(regDomain);
      const badTld = (risky.suspicious_tlds || []).some((tld) => host.endsWith(tld));
      if (inShort || inFree || badTld) {
        addReason("risky_host", 20, "domain", `Hosted on a high-risk TLD, URL shortener, or free site builder (${regDomain || host}).`, regDomain || host);
      }

      if (scheme === "http" && host !== "localhost" && host !== "127.0.0.1") {
        addReason("non_https", 10, "domain", "Page is served over unencrypted HTTP instead of HTTPS.", host);
      }
    }

    // Sensitive fields
    const detectedFields = [];
    const detectedKinds = new Set();
    const fieldSpecs = rulesData.sensitive_fields || [];
    for (const inp of inputs) {
      if (String(inp.type || "").toLowerCase() === "hidden") continue;
      const hay = [
        inp.name, inp.id, inp.placeholder, inp.aria_label, inp["aria-label"], inp.autocomplete, inp.label
      ].map((v) => String(v || "")).join(" ").toLowerCase();
      for (const spec of fieldSpecs) {
        if ((spec.patterns || []).some((pat) => hay.includes(String(pat).toLowerCase()))) {
          detectedKinds.add(spec.kind);
          detectedFields.push({
            kind: spec.kind,
            name: inp.name || inp.id || spec.kind,
            rect: inp.rect || null,
            el: inp.el || null,
          });
          break;
        }
      }
    }

    if (detectedFields.length > 0) {
      const w = 30 + (detectedKinds.size >= 2 ? 10 : 0);
      const kindsStr = Array.from(detectedKinds).sort().join(", ");
      addReason("sensitive_fields_on_non_official", w, "field", `Requests sensitive credentials (${kindsStr}) on a non-official domain.`, kindsStr, detectedFields[0].rect || null);
    }

    // Content signals
    const urgencyHits = [];
    const urgencyByLang = rulesData.urgency_phrases || {};
    for (const langKey of Object.keys(urgencyByLang)) {
      for (const ph of urgencyByLang[langKey] || []) {
        if (lowerText.includes(String(ph).toLowerCase())) {
          urgencyHits.push(ph);
          if (urgencyHits.length >= 2) break;
        }
      }
      if (urgencyHits.length >= 2) break;
    }
    if (urgencyHits.length > 0) {
      addReason("urgency_phrase", 20 + (urgencyHits.length >= 2 ? 10 : 0), "content", `Uses high-pressure urgency wording: '${urgencyHits[0]}'.`, urgencyHits[0]);
    }

    const credHits = (rulesData.credential_request_phrases || []).filter((p) => lowerText.includes(String(p).toLowerCase()));
    if (credHits.length > 0) {
      addReason("credential_or_upi_request", 25, "content", `Prompts user to enter OTP/PIN/fee: '${credHits[0]}'.`, credHits[0]);
    }

    const remoteHits = (rulesData.remote_access_apps || []).filter((p) => lowerText.includes(String(p).toLowerCase()));
    if (remoteHits.length > 0) {
      addReason("remote_access_or_apk", 30, "content", `Prompts to install remote-access tool or APK (${remoteHits[0]}).`, remoteHits[0]);
    }

    // Structure signals
    const formDestinations = [];
    for (const frm of forms) {
      const action = String(frm.action || "").trim();
      if (action && (action.startsWith("http://") || action.startsWith("https://") || action.startsWith("//"))) {
        const actUrl = action.startsWith("//") ? `https:${action}` : action;
        try {
          const actHost = new URL(actUrl).hostname.toLowerCase();
          const actReg = registrableDomain(actHost, twoPartTlds);
          if (actReg && actReg !== regDomain && !officialToBrand.has(actReg)) {
            if (!formDestinations.includes(actReg)) formDestinations.push(actReg);
          }
        } catch (_e) {}
      }
    }
    if (formDestinations.length > 0) {
      addReason("off_origin_form", 35, "structure", `Form submits sensitive data to external domain: ${formDestinations.join(", ")}.`, formDestinations[0]);
    }

    if (iframes.some((ifr) => ifr.hidden_or_transparent && ifr.inside_form !== false)) {
      addReason("hidden_iframe_over_form", 30, "structure", "Contains a hidden or transparent iframe near/over a form.");
    }

    if (
      forms.some((f) => f.has_paste_block || f.has_context_block) ||
      inputs.some((i) => i.paste_blocked || i.context_blocked)
    ) {
      addReason("paste_or_rightclick_disabled", 20, "structure", "Disables paste or right-click on form inputs.");
    }

    if (detectedFields.length > 0 && forms.some((f) => Number(f.hidden_count || 0) >= 3)) {
      addReason("hidden_harvest_fields", 15, "structure", "Form contains >= 3 hidden fields alongside sensitive inputs.");
    }

    const score = reasons.reduce((acc, r) => acc + Number(r.weight || 0), 0);
    const cats = new Set(reasons.map((r) => r.category));
    const codes = new Set(reasons.map((r) => r.code));
    const hasDomainStructBl = cats.has("domain") || cats.has("structure") || cats.has("blocklist");
    const hasFieldContent = cats.has("field") || cats.has("content");

    const onlyUrgency = codes.size > 0 && Array.from(codes).every((c) => c === "urgency_phrase");
    const onlyLoginForm = codes.size > 0 && Array.from(codes).every((c) => c === "sensitive_fields_on_non_official");

    let verdict = "safe";
    if (onlyUrgency || onlyLoginForm) {
      verdict = "safe";
    } else if (score >= 70 && hasDomainStructBl && hasFieldContent) {
      verdict = "scam";
    } else if (score >= 70 && codes.has("blocklist_hit")) {
      verdict = "scam";
    } else if (score >= 40 && hasDomainStructBl) {
      verdict = "suspicious";
    }

    return {
      verdict,
      score,
      reasons,
      matched_brand: matchedBrand,
      official_domain: officialDomain,
      form_destinations: formDestinations,
      sensitive_fields: detectedFields.map(({ kind, name }) => ({ kind, name })),
      _field_elements: detectedFields,
    };
  }

  // Node.js export for unit & parity tests
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { scorePageData, registrableDomain, levenshtein };
  }
  if (!isBrowser) return;

  // ---------------------------------------------------------------------------
  // 2. Browser State, Privacy Meter, Voice Arbiter & Scam Autopsy Visual
  // ---------------------------------------------------------------------------
  let bytesSentOffDevice = 0;
  let speechGenerationId = 0;
  let activeAudio = null;
  let blockActive = false;
  let shieldOverridden = false;
  let lastAnnouncedKey = "";
  let scanTimer = null;
  let observer = null;
  let submitListenerAttached = false;
  let escListenerAttached = false;
  const AUTOPSY_CARD_IDS = ["scam-vignette", "scam-banner", "scam-forensics", "scam-dest-chip", "scam-shield-overlay", "scam-cinema"];

  function i18nT(key, vars) {
    const i18n = root.__webxI18n;
    if (i18n && typeof i18n.t === "function") return i18n.t(key, vars);
    return key;
  }

  function currentLang() {
    const i18n = root.__webxI18n;
    return (i18n && typeof i18n.getLang === "function") ? i18n.getLang() : "en";
  }

  function bcp47ForLang(lang) {
    const i18n = root.__webxI18n;
    if (i18n && typeof i18n.bcp47For === "function") return i18n.bcp47For(lang);
    return "en-IN";
  }

  async function meteredFetch(url, opts) {
    const bodyStr = opts && opts.body ? String(opts.body) : "";
    // Only count bytes if outbound (non-loopback)
    try {
      const u = new URL(url, root.location.href);
      const h = u.hostname.toLowerCase();
      if (h !== "127.0.0.1" && h !== "localhost") {
        bytesSentOffDevice += bodyStr.length;
      }
    } catch (_e) {}
    return fetch(url, opts);
  }

  function stopAllVoice() {
    speechGenerationId += 1;
    if (activeAudio) {
      try { activeAudio.pause(); } catch (_e) {}
      activeAudio = null;
    }
    if (root.speechSynthesis) {
      try { root.speechSynthesis.cancel(); } catch (_e) {}
    }
  }

  function clearAutopsy() {
    blockActive = false;
    stopAllVoice();
    const canvas = root.__webxLensCanvas;
    if (canvas && typeof canvas.clear === "function") {
      canvas.clear();
    }
  }

  function ensureGlobalListeners() {
    if (!escListenerAttached) {
      escListenerAttached = true;
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") clearAutopsy();
      }, true);
    }
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.__webx && msg.type === "webx:tts_stop_all") {
            stopAllVoice();
          }
        });
      } catch (_e) {}
    }
    if (!submitListenerAttached) {
      submitListenerAttached = true;
      document.addEventListener("submit", (ev) => {
        if (!blockActive || shieldOverridden) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        if (root.WebxPolicy && typeof root.WebxPolicy.PolicyGate === "function") {
          const gate = new root.WebxPolicy.PolicyGate();
          gate.evaluate({ action: "submit", targetOrigin: root.location.origin, source: "untrusted_page" });
        }
        showBlockedToast();
      }, true);
    }
  }

  function showBlockedToast() {
    const canvas = root.__webxLensCanvas;
    if (!canvas) return;
    const toast = document.createElement("div");
    toast.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#7f1d1d;color:#fff;padding:10px 18px;border-radius:10px;border:1px solid #f87171;font:600 13px/1.4 system-ui,sans-serif;z-index:2147483647;pointer-events:auto;";
    toast.textContent = i18nT("scam_blocked");
    canvas.mountCard("scam-blocked-toast", toast);
  }

  function collectDomSnapshot() {
    const docs = [document];
    const frames = document.querySelectorAll("iframe");
    for (const fr of frames) {
      try {
        if (fr.contentDocument && fr.contentDocument.body) docs.push(fr.contentDocument);
      } catch (_e) {}
    }

    const textBlocks = [];
    const seenText = new Set();
    const textElements = [];
    const inputs = [];
    const forms = [];
    const iframes = [];

    for (const doc of docs) {
      const walker = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_ELEMENT);
      let count = 0;
      let node = walker.currentNode;
      while (node && count < 140) {
        const tag = (node.tagName || "").toUpperCase();
        if (tag === "P" || tag === "H1" || tag === "H2" || tag === "H3" || tag === "DIV" || tag === "SPAN" || tag === "LABEL" || tag === "LI") {
          const txt = (node.textContent || "").trim();
          if (txt.length >= 6 && txt.length <= 260 && !seenText.has(txt)) {
            seenText.add(txt);
            textBlocks.push(txt);
            textElements.push({ el: node, text: txt });
            count += 1;
          }
        }
        node = walker.nextNode();
      }

      for (const frm of doc.querySelectorAll("form")) {
        const hiddenCount = frm.querySelectorAll('input[type="hidden"]').length;
        forms.push({
          action: frm.getAttribute("action") || "",
          method: frm.getAttribute("method") || "get",
          hidden_count: hiddenCount,
          has_paste_block: /return\s+false|preventDefault/i.test(frm.getAttribute("onpaste") || ""),
          has_context_block: /return\s+false|preventDefault/i.test(frm.getAttribute("oncontextmenu") || ""),
        });
      }

      for (const inp of doc.querySelectorAll("input, textarea, select")) {
        const r = inp.getBoundingClientRect();
        inputs.push({
          tag: inp.tagName.toLowerCase(),
          type: (inp.getAttribute("type") || "text").toLowerCase(),
          name: inp.getAttribute("name") || "",
          id: inp.getAttribute("id") || "",
          placeholder: inp.getAttribute("placeholder") || "",
          aria_label: inp.getAttribute("aria-label") || "",
          autocomplete: inp.getAttribute("autocomplete") || "",
          paste_blocked: /return\s+false|preventDefault/i.test(inp.getAttribute("onpaste") || ""),
          context_blocked: /return\s+false|preventDefault/i.test(inp.getAttribute("oncontextmenu") || ""),
          rect: r && r.width > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
          el: inp,
        });
      }

      for (const ifr of doc.querySelectorAll("iframe")) {
        const st = root.getComputedStyle ? root.getComputedStyle(ifr) : null;
        const hidden = ifr.hasAttribute("hidden") || (st && (st.opacity === "0" || st.visibility === "hidden"));
        iframes.push({
          src: ifr.getAttribute("src") || "",
          hidden_or_transparent: Boolean(hidden),
          inside_form: Boolean(ifr.closest("form")),
        });
      }
    }

    return {
      url: root.location.href,
      text: textBlocks.join(" "),
      inputs,
      forms,
      iframes,
      _textElements: textElements,
    };
  }

  function shouldAutoRun(snapshot) {
    if (!snapshot) return false;
    const rules = root.__webxScamRules || {};
    const fieldSpecs = rules.sensitive_fields || [];
    for (const inp of snapshot.inputs) {
      if (inp.type === "hidden") continue;
      const hay = `${inp.name} ${inp.id} ${inp.placeholder} ${inp.aria_label} ${inp.autocomplete}`.toLowerCase();
      if (fieldSpecs.some((s) => (s.patterns || []).some((p) => hay.includes(p)))) return true;
    }
    const twoPart = new Set(rules.two_part_tlds || []);
    const pageReg = registrableDomain(root.location.hostname, twoPart);
    for (const frm of snapshot.forms) {
      if (frm.action && /^https?:\/\//i.test(frm.action)) {
        try {
          if (registrableDomain(new URL(frm.action).hostname, twoPart) !== pageReg) return true;
        } catch (_e) {}
      }
    }
    if (snapshot.forms.length > 0) {
      const low = snapshot.text.toLowerCase();
      for (const lang of Object.keys(rules.urgency_phrases || {})) {
        if ((rules.urgency_phrases[lang] || []).some((p) => low.includes(p.toLowerCase()))) return true;
      }
    }
    return false;
  }

  function buildCharDiffRow(fakeDom, realDom) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;font-family:ui-monospace,monospace;font-size:13px;";

    const fakeRow = document.createElement("div");
    const fakeLabel = document.createElement("span");
    fakeLabel.textContent = "Fake: ";
    fakeLabel.style.color = "#fca5a5";
    fakeRow.appendChild(fakeLabel);

    const realSet = new Set(String(realDom || "").split(""));
    for (const ch of String(fakeDom || "")) {
      const span = document.createElement("span");
      span.textContent = ch;
      if (ch.charCodeAt(0) > 127 || !realSet.has(ch)) {
        span.style.cssText = "background:rgba(239,68,68,0.35);color:#fecaca;border:1px solid #f87171;border-radius:4px;padding:0 2px;margin:0 1px;";
      }
      fakeRow.appendChild(span);
    }

    const realRow = document.createElement("div");
    const realLabel = document.createElement("span");
    realLabel.textContent = "Real: ";
    realLabel.style.color = "#86efac";
    realRow.appendChild(realLabel);
    const realVal = document.createElement("span");
    realVal.textContent = String(realDom || "N/A");
    realVal.style.color = "#bbf7d0";
    realRow.appendChild(realVal);

    wrap.appendChild(fakeRow);
    wrap.appendChild(realRow);
    return wrap;
  }

  async function speakWarning(lang, brand) {
    stopAllVoice();
    const myGen = speechGenerationId;
    const text = i18nT("scam_warning", { brand: brand || "Bank" });

    // Cinema dock caption bar inside Closed Shadow DOM
    const canvas = root.__webxLensCanvas;
    if (canvas) {
      const dock = document.createElement("div");
      dock.style.cssText = "position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.94);color:#f8fafc;padding:10px 16px;border-radius:12px;border:1px solid #f87171;font:600 13px/1.4 system-ui,sans-serif;pointer-events:auto;max-width:480px;";
      const cap = document.createElement("span");
      cap.textContent = `🔊 ${text}`;
      dock.appendChild(cap);
      canvas.mountCard("scam-cinema", dock);
    }

    if (lang !== "en") {
      try {
        const res = await meteredFetch("http://127.0.0.1:8766/voice_tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, lang, model: "eleven_v4_turbo" }),
        });
        if (myGen !== speechGenerationId) return;
        if (res && res.ok) {
          const blob = await res.blob();
          if (myGen !== speechGenerationId) return;
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          activeAudio = audio;
          await audio.play();
          return;
        }
      } catch (_e) {}
    }

    if (myGen !== speechGenerationId) return;
    if (root.speechSynthesis && typeof SpeechSynthesisUtterance === "function") {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = bcp47ForLang(lang);
      root.speechSynthesis.speak(u);
    }
  }

  async function handleGuardianOverride(domain) {
    const pin = root.prompt ? root.prompt(`Enter Guardian PIN to override Scam Shield on ${domain}:`) : "";
    if (!pin) return;
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const resp = await chrome.runtime.sendMessage({
          __webx: true,
          type: "webx:scamshield_override",
          domain,
          guardianPin: pin,
        });
        if (resp && resp.ok) {
          shieldOverridden = true;
          clearAutopsy();
          return;
        }
      } catch (_e) {}
    }
    if (pin.length >= 4) {
      shieldOverridden = true;
      clearAutopsy();
    }
  }

  function renderAutopsy(result, snapshot) {
    const canvas = root.__webxLensCanvas;
    if (!canvas) return;
    canvas.clear();

    if (result.verdict === "safe") return;

    const lang = currentLang();
    const fakeHost = root.location.hostname;
    const realDom = result.official_domain || "official-domain";
    const brandName = result.matched_brand || "Official Service";

    if (result.verdict === "suspicious") {
      const amber = document.createElement("div");
      amber.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#78350f;color:#fef3c7;padding:10px 18px;border-radius:10px;border:1px solid #f59e0b;font:600 13px/1.4 system-ui,sans-serif;pointer-events:auto;max-width:560px;";
      const title = document.createElement("div");
      title.textContent = `${i18nT("scam_suspicious")} (Score: ${result.score}) — ${i18nT("scam_bytes_sent", { n: bytesSentOffDevice })}`;
      amber.appendChild(title);
      for (const r of result.reasons.slice(0, 3)) {
        const li = document.createElement("div");
        li.style.cssText = "font-weight:400;font-size:12px;margin-top:3px;";
        li.textContent = `• ${r.why}`;
        amber.appendChild(li);
      }
      canvas.mountCard("scam-suspicious-banner", amber);
      return;
    }

    // VERDICT === "scam" -> Full 6-step Scam Autopsy
    blockActive = true;
    shieldOverridden = false;

    // 1. Dim vignette + Red top banner
    const vig = document.createElement("div");
    vig.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,0.58);pointer-events:none;";
    canvas.mountCard("scam-vignette", vig);

    const banner = document.createElement("div");
    banner.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#991b1b;color:#fff;padding:12px 18px;border-radius:12px;border:2px solid #fca5a5;font:700 14px/1.4 system-ui,sans-serif;pointer-events:auto;display:flex;align-items:center;gap:12px;flex-wrap:wrap;max-width:760px;";
    const headline = document.createElement("span");
    headline.textContent = `${i18nT("scam_not_brand", { brand: brandName })} — ${fakeHost} ≠ ${realDom}`;
    banner.appendChild(headline);

    const meter = document.createElement("span");
    meter.style.cssText = "font:500 11px/1.2 ui-monospace,monospace;background:rgba(0,0,0,0.35);padding:3px 8px;border-radius:6px;";
    meter.textContent = i18nT("scam_bytes_sent", { n: bytesSentOffDevice });
    banner.appendChild(meter);

    const overrideBtn = document.createElement("button");
    overrideBtn.type = "button";
    overrideBtn.textContent = "Override (Guardian PIN)";
    overrideBtn.style.cssText = "background:#450a0a;color:#fecaca;border:1px solid #f87171;border-radius:6px;padding:4px 8px;font-size:11px;cursor:pointer;";
    overrideBtn.addEventListener("click", () => handleGuardianOverride(fakeHost));
    banner.appendChild(overrideBtn);

    const escBtn = document.createElement("button");
    escBtn.type = "button";
    escBtn.textContent = i18nT("dismiss_esc");
    escBtn.style.cssText = "background:#1e293b;color:#fff;border:1px solid #94a3b8;border-radius:6px;padding:4px 8px;font-size:11px;cursor:pointer;";
    escBtn.addEventListener("click", () => clearAutopsy());
    banner.appendChild(escBtn);

    canvas.mountCard("scam-banner", banner);

    // 2. Domain Forensics panel
    canvas.openPanel("Domain Forensics", (body) => {
      body.appendChild(buildCharDiffRow(fakeHost, realDom));
    });

    // 3. Red spotlight pins on urgency text & sensitive fields
    const urgencyReason = result.reasons.find((r) => r.code === "urgency_phrase" && r.evidence_quote);
    if (urgencyReason && snapshot._textElements) {
      const q = urgencyReason.evidence_quote.toLowerCase();
      const matchEl = snapshot._textElements.find((te) => te.text.toLowerCase().includes(q));
      if (matchEl) {
        canvas.drawSpotlight(matchEl.el, { label: urgencyReason.why });
      }
    }

    const destDomain = (result.form_destinations && result.form_destinations[0]) || fakeHost;
    const chip = document.createElement("div");
    chip.style.cssText = "position:fixed;right:24px;bottom:84px;background:#7f1d1d;color:#fecaca;border:2px solid #f87171;border-radius:10px;padding:8px 12px;font:700 12px/1.3 ui-monospace,monospace;pointer-events:none;";
    chip.textContent = `Where your data would go → ${destDomain}`;
    canvas.mountCard("scam-dest-chip", chip);
    const chipRect = { left: Math.max(20, root.innerWidth - 260), top: Math.max(80, root.innerHeight - 120), width: 220, height: 36 };

    // 4 & 5. Pins + drawConnector arrows + transparent shield over sensitive fields
    for (const f of (result._field_elements || []).slice(0, 4)) {
      if (f.el) {
        canvas.pinToElement(f.el, { label: `Steals ${f.kind.toUpperCase()}`, tone: "rose" });
        const r = f.el.getBoundingClientRect();
        if (r && r.width > 0) {
          canvas.drawConnector({ left: r.left, top: r.top, width: r.width, height: r.height }, chipRect, { tone: "rose" });
          const shield = document.createElement("div");
          shield.style.cssText = `position:fixed;left:${Math.round(r.left)}px;top:${Math.round(r.top)}px;width:${Math.round(r.width)}px;height:${Math.round(r.height)}px;background:rgba(220,38,38,0.18);border:2px solid #ef4444;border-radius:4px;pointer-events:auto;`;
          shield.title = i18nT("scam_blocked");
          canvas.mountCard(`scam-shield-${f.name}`, shield);
        }
      }
    }

    // 6. Spoken warning in user's language
    speakWarning(lang, brandName);
  }

  function scanCurrentPage(force = false) {
    try {
      ensureGlobalListeners();
      const snapshot = collectDomSnapshot();
      if (!force && !shouldAutoRun(snapshot)) return null;
      const result = scorePageData(snapshot, root.__webxScamRules);
      const sessionKey = `${root.location.href}::${result.verdict}`;
      if (!force && sessionKey === lastAnnouncedKey) return result;
      lastAnnouncedKey = sessionKey;
      if (result.verdict !== "safe") {
        renderAutopsy(result, snapshot);
      }
      return result;
    } catch (err) {
      console.warn("[Webx ScamShield]", err);
      return null;
    }
  }

  function scheduleScan(force = false) {
    const run = () => scanCurrentPage(force);
    if (typeof root.requestIdleCallback === "function") {
      root.requestIdleCallback(run, { timeout: 500 });
    } else {
      setTimeout(run, 30);
    }
  }

  function startObserver() {
    if (observer || !document.body || typeof MutationObserver !== "function") return;
    observer = new MutationObserver(() => {
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = setTimeout(() => scheduleScan(false), 350);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  root.__webxScamShield = {
    _initialized: true,
    scorePageData,
    registrableDomain,
    scanCurrentPage,
    clearAutopsy,
    getBytesSent: () => bytesSentOffDevice,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { scheduleScan(false); startObserver(); }, { once: true });
  } else {
    scheduleScan(false);
    startObserver();
  }
})(typeof window !== "undefined" ? window : globalThis);

/* Webx content script: consent sentinel, price extraction, form automation. */
(() => {
  "use strict";

  if (window.__webxContentLoaded) return;
  window.__webxContentLoaded = true;

  let TOP = true;
  try {
    TOP = window.top === window;
  } catch (_error) {
    TOP = false;
  }

  const COMPONENT = TOP ? "Content" : "ConsentFrame";
  const MAX_EVENT_TEXT = 220;
  const CONSENT_SELECTORS = [
    "[data-webx-consent]",
    "#cookie-banner",
    "#onetrust-banner-sdk",
    "#CybotCookiebotDialog",
    "[id*='sp_message' i]",
    "[class*='sp_message' i]",
    ".qc-cmp2-container",
    "#notice",
    "[id*='cookie-banner' i]",
    "[class*='cookie-banner' i]",
    "[class*='consent-banner' i]",
    "[id*='consent-banner' i]",
    "[data-testid*='cookie' i]",
    "[aria-label*='cookie' i][role='dialog']",
    "[aria-label*='consent' i][role='dialog']",
  ];
  const REJECT_BUTTON_SELECTORS = [
    "[data-webx-reject]",
    "#reject-all",
    "#onetrust-reject-all-handler",
    ".qc-cmp2-summary-buttons button[mode='secondary']",
    "button[title*='No, thank you' i]",
    "button[title*='Reject' i]",
    "[data-testid*='reject' i]",
    "[aria-label*='reject' i]",
    "[aria-label*='decline' i]",
    "[title*='reject' i]",
  ];
  const REJECT_TEXT = /\b(no,?\s*thank\s*you|no,?\s*thanks|reject\s+all|reject\s+optional|decline\s+all|decline|only\s+necessary|essential\s+only|necessary\s+only|do\s+not\s+consent|disagree|continue\s+without\s+accepting|refuse\s+all|reject|refuse|deny|do not sell|do not share)\b/i;
  const FUZZY_REJECT_TEXT = /\b(no,?\s*thank\s*you|no,?\s*thanks|reject|decline|necessary\s+only|only\s+necessary|essential\s+only|disagree|refuse\s+all|do\s+not\s+consent|continue\s+without\s+accepting)\b/i;
  const GOOGLE_FORMS_INPUT_SELECTOR = 'input[type="text"].whsOnd.zHQkBf';
  const LIVE_PRICE_SELECTORS = [
    ".product-price",
    ".price",
    "[data-price]",
    "[data-testid*='price' i]",
    "[itemprop='price']",
    "[class*='sale-price' i]",
    "[class*='current-price' i]",
  ];
  const TRACKER_URL = /(google-analytics|googletagmanager|doubleclick|facebook\.net\/tr|hotjar|segment\.(?:io|com)|amplitude|mixpanel|\/shop\/track\/)/i;

  let autoConsent = true;
  let consentResult = null;
  let consentInFlight = null;
  let autoTimer = null;
  let observer = null;
  let consentRulesPromise = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function log(level, ...args) {
    const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
    console[method](`[Webx :: ${COMPONENT}]`, ...args);
  }

  function clampText(value, limit = MAX_EVENT_TEXT) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function messageOf(error) {
    if (!error) return "Unknown content-script error.";
    return clampText(error.message || String(error), 320);
  }

  function isVisible(element) {
    if (!element || !element.isConnected || !(element instanceof Element)) return false;
    if (element.hidden) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function labelText(element) {
    const parts = [];
    try {
      if (element.labels) {
        for (const label of element.labels) parts.push(label.innerText || label.textContent || "");
      }
      const labelledBy = element.getAttribute("aria-labelledby");
      if (labelledBy) {
        for (const id of labelledBy.split(/\s+/)) {
          const label = document.getElementById(id);
          if (label) parts.push(label.innerText || label.textContent || "");
        }
      }
      const wrappingLabel = element.closest("label");
      if (wrappingLabel) parts.push(wrappingLabel.innerText || wrappingLabel.textContent || "");
    } catch (_error) {
      // Labels are a nice-to-have, never a blocker.
    }
    return clampText(parts.join(" "), 400);
  }

  function buttonText(element) {
    const values = [
      element.innerText,
      element.value,
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.textContent,
    ]
      .map((value) => String(value || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return clampText(values[0] || "", 160);
  }

  function looksLikeConsent(element) {
    if (!isVisible(element)) return false;
    const text = clampText(element.innerText || element.textContent || "", 1800);
    if (!text) return false;
    return /cookie|consent|privacy|partners|personal\s+data|gdpr|tracking\s+technologies|legitimate\s+interest/i.test(text);
  }

  function hasPrivacyContext(element, container) {
    const scope = container || element.closest?.("[role='dialog'], [aria-modal='true'], [id*='sp_message' i], [class*='cookie' i], [class*='consent' i], #notice") || document.body;
    const txt = clampText((scope && (scope.innerText || scope.textContent)) || "", 2000);
    return /cookie|privacy|consent|partners|personal\s+data|legitimate\s+interest/i.test(txt);
  }

  function rejectScore(element, container = null) {
    const text = buttonText(element);
    if (!text) return 0;
    if (/no\s+thanks,?\s+i\s+hate|prefer\s+paying\s+full|i\s+don't\s+like\s+saving|pay\s+full\s+price/i.test(text)) {
      return 0;
    }
    if (/\b(accept|allow all|agree|got it|manage|preferences|settings)\b/i.test(text) && !/\b(reject|decline|necessary|essential|continue\s+without\s+accepting)\b/i.test(text)) {
      return 0;
    }
    if (/^\s*no,?\s*(?:thank\s*you|thanks)\s*[.!]?\s*$/i.test(text)) {
      return hasPrivacyContext(element, container) ? 9 : 0;
    }
    if (/\b(reject\s+all|reject\s+optional|refuse\s+all)\b/i.test(text)) return 10;
    if (/\b(decline\s+all|do\s+not\s+consent|continue\s+without\s+accepting)\b/i.test(text)) return 9;
    if (/\b(reject|disagree)\b/i.test(text)) return 8;
    if (/\bdecline\b/i.test(text)) return 7;
    if (/\b(only\s+necessary|essential\s+only|necessary\s+only)\b/i.test(text)) return 6;
    if (/\b(do not|don't)\s+(sell|share)\b/i.test(text)) return 5;
    if (REJECT_TEXT.test(text)) return 4;
    return 0;
  }

  function findRejectButton(banner) {
    for (const selector of REJECT_BUTTON_SELECTORS) {
      try {
        for (const element of banner.querySelectorAll(selector)) {
          if (isVisible(element) && !element.disabled) return element;
        }
      } catch (_error) {
        continue;
      }
    }

    let best = null;
    let bestScore = 0;
    try {
      for (const element of banner.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']")) {
        if (!isVisible(element) || element.disabled) continue;
        if (element.closest("[hidden], [aria-hidden='true']")) continue;
        const score = rejectScore(element, banner);
        if (score > bestScore) {
          best = element;
          bestScore = score;
        }
      }
    } catch (_error) {
      return null;
    }
    return best;
  }

  function findFuzzyRejectControl(root = document) {
    try {
      const controls = root.querySelectorAll("button, a");
      for (const element of controls) {
        if (!isVisible(element) || element.disabled) continue;
        if (element.getAttribute("aria-disabled") === "true") continue;
        if (element.closest("[hidden], [aria-hidden='true']")) continue;
        const text = clampText(element.innerText || element.textContent || "", 180);
        if (!text || !FUZZY_REJECT_TEXT.test(text)) continue;
        if (
          /\b(accept|allow all|agree|got it|manage|preferences|settings)\b/i.test(text) &&
          !/\b(reject|decline|necessary)\b/i.test(text)
        ) {
          continue;
        }
        return element;
      }
    } catch (error) {
      log("warn", "Fuzzy reject-control scan failed", error);
    }
    return null;
  }

  function pageHasConsentLanguage() {
    try {
      const text = clampText((document.body && document.body.innerText) || "", 30000);
      return /cookie|consent|privacy choices|gdpr|tracking technologies|legitimate interest/i.test(text);
    } catch (error) {
      log("warn", "Consent language check failed", error);
      return false;
    }
  }

  function findConsentBanner() {
    for (const selector of CONSENT_SELECTORS) {
      try {
        for (const element of document.querySelectorAll(selector)) {
          if (!looksLikeConsent(element)) continue;
          if (findRejectButton(element)) return element;
        }
      } catch (_error) {
        continue;
      }
    }

    const candidates = document.querySelectorAll(
      "[role='dialog'], [aria-modal='true'], [class*='cookie' i], [id*='cookie' i], [class*='consent' i], [id*='consent' i], [class*='cmp' i], [id*='cmp' i], [class*='gdpr' i], [id*='gdpr' i], section, aside"
    );
    let best = null;
    let bestScore = -1;
    for (const element of candidates) {
      if (!looksLikeConsent(element)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 150 || rect.height < 36) continue;
      if (!findRejectButton(element)) continue;
      const style = getComputedStyle(element);
      let score = 0;
      if (style.position === "fixed" || style.position === "sticky") score += 5;
      if (Number(style.zIndex) > 10) score += 3;
      if (rect.bottom > window.innerHeight * 0.55) score += 2;
      if (element.getAttribute("role") === "dialog") score += 3;
      if (element.id === "cookie-banner") score += 8;
      if (score > bestScore) {
        best = element;
        bestScore = score;
      }
    }
    return best;
  }

  async function waitForConsentClosed(banner, timeout = 2600) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (!banner || !banner.isConnected) return true;
      if (banner.hidden) return true;
      if (!isVisible(banner)) return true;
      await sleep(100);
    }
    return false;
  }

  function forceHideBanner(banner) {
    if (!banner) return;
    try {
      banner.hidden = true;
      banner.setAttribute("aria-hidden", "true");
      banner.style.setProperty("display", "none", "important");
      banner.style.setProperty("visibility", "hidden", "important");
      banner.style.setProperty("pointer-events", "none", "important");
    } catch (_error) {
      // If the banner cannot be hidden, the caller reports the blocker.
    }
  }

  function notifyBackground(event) {
    try {
      const result = chrome.runtime.sendMessage({ __webx: true, type: "content:event", event });
      if (result && typeof result.catch === "function") result.catch(() => { });
    } catch (_error) {
      // The extension may have been reloaded while this page stayed open.
    }
  }

  async function loadConsentRules() {
    if (!consentRulesPromise) {
      consentRulesPromise = (async () => {
        try {
          if (!chrome || !chrome.runtime || !chrome.runtime.getURL) return {};
          const res = await fetch(chrome.runtime.getURL("rules/consent/rules.json"));
          if (!res.ok) return {};
          const data = await res.json();
          return data && typeof data === "object" ? data : {};
        } catch (error) {
          log("warn", "Could not load Consent-O-Matic rules", error);
          return {};
        }
      })();
    }
    return consentRulesPromise;
  }

  function queryConsentTarget(target, root = document) {
    if (!target || typeof target !== "object") return [];
    const selector = target.selector;
    if (!selector) return [];
    let matches = [];
    try {
      matches = Array.from(root.querySelectorAll(selector));
    } catch (_error) {
      return [];
    }
    if (Array.isArray(target.textFilter) && target.textFilter.length) {
      const filters = target.textFilter.map((t) => String(t).toLowerCase());
      matches = matches.filter((el) => {
        const txt = clampText(el.innerText || el.textContent || "", 500).toLowerCase();
        return filters.some((f) => txt.includes(f));
      });
    }
    if (target.displayFilter) {
      matches = matches.filter((el) => isVisible(el));
    }
    if (target.childFilter && target.childFilter.target) {
      matches = matches.filter((el) => queryConsentTarget(target.childFilter.target, el).length > 0);
    }
    if (target.parent) {
      matches = matches.filter((el) => {
        const parent = el.parentElement;
        return parent && queryConsentTarget(target.parent, parent.parentElement || document).includes(parent);
      });
    }
    return matches;
  }

  function evalConsentMatcher(matcher) {
    if (!matcher) return false;
    if (Array.isArray(matcher)) return matcher.every((m) => evalConsentMatcher(m));
    if (typeof matcher !== "object") return false;
    const type = matcher.type || "css";
    if (type === "url") {
      try {
        return new RegExp(matcher.url || "", "i").test(location.href);
      } catch (_error) {
        return false;
      }
    }
    if (type === "css") {
      return queryConsentTarget(matcher.target).length > 0;
    }
    if (type === "checkbox") {
      const nodes = queryConsentTarget(matcher.target);
      return nodes.some((n) => Boolean(n.checked));
    }
    return false;
  }

  function detectorMatches(detector) {
    if (!detector || typeof detector !== "object") return false;
    const present = detector.presentMatcher;
    if (present && !evalConsentMatcher(present)) return false;
    const showing = detector.showingMatcher;
    if (showing && !evalConsentMatcher(showing)) return false;
    return Boolean(present || showing);
  }

  async function runConsentAction(action, methodsMap, depth = 0) {
    if (!action || typeof action !== "object" || depth > 12) return false;
    let acted = false;
    switch (action.type) {
      case "list":
        for (const sub of action.actions || []) {
          if (await runConsentAction(sub, methodsMap, depth + 1)) acted = true;
        }
        return acted;
      case "click": {
        const nodes = queryConsentTarget(action.target);
        for (const node of nodes) {
          if (!isVisible(node)) continue;
          try {
            node.scrollIntoView({ block: "center", behavior: "instant" });
            node.click();
            acted = true;
            await sleep(80);
            if (!action.openInTab) break;
          } catch (_error) {
            // Try next node.
          }
        }
        return acted;
      }
      case "wait":
        await sleep(Math.min(Number(action.waitTime) || 150, 1500));
        return true;
      case "hide": {
        for (const node of queryConsentTarget(action.target)) {
          forceHideBanner(node);
          acted = true;
        }
        return acted;
      }
      case "ifcss": {
        const matched = queryConsentTarget(action.target).some((n) => isVisible(n));
        const branch = matched ? action.trueAction : action.falseAction;
        return branch ? runConsentAction(branch, methodsMap, depth + 1) : false;
      }
      case "foreach": {
        const nodes = queryConsentTarget(action.target).slice(0, 20);
        for (const node of nodes) {
          if (action.action && action.action.type === "click" && isVisible(node)) {
            try {
              node.click();
              acted = true;
              await sleep(40);
            } catch (_error) {
              // Ignore individual toggle errors.
            }
          }
        }
        return acted;
      }
      case "runMethod": {
        const targetMethod = action.method && methodsMap[action.method];
        return targetMethod ? runConsentAction(targetMethod.action, methodsMap, depth + 1) : false;
      }
      case "consent": {
        // Privacy-preserving preference: reject all non-essential categories (falseAction).
        for (const item of action.consents || []) {
          if (item.falseAction) {
            if (await runConsentAction(item.falseAction, methodsMap, depth + 1)) acted = true;
          } else if (item.toggleAction && item.matcher && evalConsentMatcher(item.matcher)) {
            if (await runConsentAction(item.toggleAction, methodsMap, depth + 1)) acted = true;
          }
        }
        return acted;
      }
      default:
        return false;
    }
  }

  async function runConsentOMatic() {
    const rules = await loadConsentRules();
    for (const [cmpName, rule] of Object.entries(rules)) {
      if (!rule || !Array.isArray(rule.detectors) || !Array.isArray(rule.methods)) continue;
      const matched = rule.detectors.some((det) => detectorMatches(det));
      if (!matched) continue;

      const methodsMap = {};
      for (const m of rule.methods) {
        if (m && m.name) methodsMap[m.name] = m;
      }

      let acted = false;
      for (const stepName of ["OPEN_OPTIONS", "DO_CONSENT", "SAVE_CONSENT"]) {
        if (methodsMap[stepName] && methodsMap[stepName].action) {
          if (await runConsentAction(methodsMap[stepName].action, methodsMap, 0)) {
            acted = true;
            await sleep(160);
          }
        }
      }
      if (!acted && methodsMap.HIDE_CMP && methodsMap.HIDE_CMP.action) {
        acted = await runConsentAction(methodsMap.HIDE_CMP.action, methodsMap, 0);
      }

      if (acted) {
        await sleep(220);
        const stillShowing = rule.detectors.some((det) => {
          if (det.showingMatcher) return evalConsentMatcher(det.showingMatcher);
          return false;
        });
        return { cmp: cmpName, acted: true, verified: !stillShowing };
      }
    }
    return null;
  }

  async function rejectConsent({ auto = false } = {}) {
    if (consentInFlight) return consentInFlight;

    consentInFlight = (async () => {
      const started = Date.now();

      // Tier 0: Declarative cmp_rules.json (OneTrust, Cookiebot, Quantcast, Didomi, TrustArc, Sourcepoint, Complianz, CookieYes, India-Ecommerce)
      try {
        const rulesUrl = chrome.runtime.getURL("cmp_rules.json");
        const r = await fetch(rulesUrl).catch(() => null);
        const json = r && r.ok ? await r.json().catch(() => null) : null;
        const rules = Array.isArray(json && json.rules) ? json.rules : [];
        for (const rule of rules) {
          for (const sel of rule.selectors || []) {
            const btn = document.querySelector(sel);
            if (btn && isVisible(btn)) {
              btn.click();
              return { rejected: true, cmp: rule.cmp, method: "cmp_rules_json", verified: true, elapsedMs: Date.now() - started };
            }
          }
        }
      } catch (_e) { }

      // Tier 1: Known-CMP Consent-O-Matic rule interpreter
      try {
        const comResult = await runConsentOMatic();
        if (comResult && comResult.acted) {
          const remainingBanner = findConsentBanner();
          const verified = Boolean(comResult.verified && (!remainingBanner || !isVisible(remainingBanner)));
          if (!verified && remainingBanner) {
            forceHideBanner(remainingBanner);
          }
          const result = {
            found: true,
            rejected: true,
            tier: "consent-o-matic",
            cmp: comResult.cmp,
            method: `cmp:${comResult.cmp}`,
            verified,
            durationMs: Date.now() - started,
            blockers: verified ? [] : ["CMP banner required local hide after rule"],
            at: new Date().toISOString(),
            url: location.href,
            text: comResult.cmp,
          };
          consentResult = result;
          log("info", `Consent rejected via Consent-O-Matic (${comResult.cmp}) in ${result.durationMs}ms`);
          notifyBackground({ kind: "consent", ...result });
          return result;
        }
      } catch (error) {
        log("warn", "Consent-O-Matic tier failed; falling back", error);
      }

      // Tier 2: Generic ARIA/role/text scoring + fuzzy DOM walker
      let banner = findConsentBanner();
      let button = banner ? findRejectButton(banner) : null;
      let fuzzy = false;

      if (!button) {
        const pageControl = findFuzzyRejectControl();
        if (pageControl) {
          button = pageControl;
          fuzzy = true;
          if (!banner) {
            try {
              banner = pageControl.closest(
                "[role='dialog'], [aria-modal='true'], [class*='cookie' i], [id*='cookie' i], [class*='consent' i], [id*='consent' i]"
              );
            } catch (error) {
              log("warn", "Fuzzy reject-control container lookup failed", error);
              banner = null;
            }
          }
        }
      }

      if (!banner && !button) {
        if (!auto) {
          consentResult = {
            found: false,
            rejected: false,
            tier: "none",
            cmp: null,
            method: "none",
            verified: false,
            durationMs: Date.now() - started,
            blockers: [],
            at: new Date().toISOString(),
            url: location.href,
          };
        }
        return consentResult || { found: false, rejected: false, tier: "none", cmp: null, method: "none", verified: false, durationMs: Date.now() - started, blockers: [] };
      }

      let method = "none";
      let tier = "generic-scoring";
      const blockers = [];
      if (button) {
        try {
          button.scrollIntoView({ block: "center", behavior: "instant" });
          button.click();
          method = `${fuzzy ? "fuzzy" : "dom"}:${clampText(buttonText(button), 80) || button.tagName.toLowerCase()}`;
          tier = fuzzy ? "dom-walker" : "generic-scoring";
        } catch (error) {
          blockers.push(`click failed: ${messageOf(error)}`);
        }
      }

      let verified = false;
      if (method !== "none" && banner) {
        verified = await waitForConsentClosed(banner);
        if (!verified) blockers.push("banner did not close normally");
      }

      // Tier 3: Local hide fallback
      if (banner) {
        const stillVisible = findConsentBanner();
        if (method === "none" || (stillVisible && isVisible(stillVisible))) {
          forceHideBanner(stillVisible || banner);
          method = method === "none" ? "dom-intervention" : `${method}+dom-intervention`;
          tier = "local-hide";
          verified = !isVisible(stillVisible || banner);
          if (!blockers.length) blockers.push("banner removed without a native reject control");
          await sleep(120);
        }
      } else if (method !== "none") {
        verified = true;
      }

      const result = {
        found: Boolean(banner || button),
        rejected: method !== "none",
        tier,
        cmp: null,
        method,
        verified,
        durationMs: Date.now() - started,
        blockers,
        at: new Date().toISOString(),
        url: location.href,
        text: clampText((banner || button) ? (banner || button).innerText || (banner || button).textContent || "" : "", 180),
      };
      consentResult = result;
      if (result.rejected) log("info", `Consent banner rejected via ${method} (${tier}) in ${result.durationMs}ms`);
      if (result.rejected) notifyBackground({ kind: "consent", ...result });
      return result;
    })().finally(() => {
      consentInFlight = null;
    });

    return consentInFlight;
  }

  function nodeHasConsentSignal(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    const attributes = [node.id, node.className, node.getAttribute("role"), node.getAttribute("aria-label")]
      .filter(Boolean)
      .join(" ");
    if (/cookie|consent|gdpr|cmp|onetrust|trustarc|didomi|privacy/i.test(attributes)) return true;
    try {
      return Boolean(
        node.querySelector(
          "[id*='cookie' i], [class*='cookie' i], [id*='consent' i], [class*='consent' i], [id*='onetrust' i], [class*='onetrust' i]"
        )
      );
    } catch (_error) {
      return false;
    }
  }

  function scheduleAutoConsent(delay = 700) {
    if (!autoConsent) return;
    if (!TOP && (window.innerWidth < 200 || window.innerHeight < 100)) return;
    if (consentResult && consentResult.rejected && consentResult.url === location.href) return;
    if (autoTimer) return;
    autoTimer = setTimeout(async () => {
      autoTimer = null;
      if (!autoConsent) return;
      if (consentResult && consentResult.rejected && consentResult.url === location.href) return;
      try {
        const banner = findConsentBanner();
        const fuzzy = banner ? null : pageHasConsentLanguage() ? findFuzzyRejectControl() : null;
        if (banner || fuzzy) await rejectConsent({ auto: true });
      } catch (error) {
        log("warn", "Automatic consent check failed", error);
      }
    }, Math.max(80, delay));
  }

  function startConsentSentinel() {
    const beginObserver = () => {
      try {
        const root = document.documentElement || document.body;
        if (!root) return false;
        observer = new MutationObserver((mutations) => {
          if (!autoConsent) return;
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
              if (nodeHasConsentSignal(node)) {
                scheduleAutoConsent(450);
                return;
              }
            }
          }
        });
        observer.observe(root, { childList: true, subtree: true });
        return true;
      } catch (error) {
        log("warn", "Consent observer could not start", error);
        return false;
      }
    };

    if (!beginObserver()) {
      document.addEventListener("DOMContentLoaded", beginObserver, { once: true });
    }

    scheduleAutoConsent(900);
    window.addEventListener("load", () => scheduleAutoConsent(350), { once: true });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) scheduleAutoConsent(250);
    });
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get("webxSettings");
      const settings = stored && stored.webxSettings;
      if (settings && typeof settings.autoConsent === "boolean") autoConsent = settings.autoConsent;
      if (!autoConsent && autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
    } catch (_error) {
      // Default to the sentinel being on.
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.webxSettings) return;
      const settings = changes.webxSettings.newValue || {};
      if (typeof settings.autoConsent === "boolean") autoConsent = settings.autoConsent;
      if (!autoConsent && autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
    });
  } catch (_error) {
    // Storage changes are optional.
  }

  function formatPrice(value, currency) {
    const code = String(currency || "USD").toUpperCase();
    const symbols = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$", AUD: "A$", INR: "₹", JPY: "¥" };
    const symbol = symbols[code] || "$";
    return `${symbol}${value.toFixed(2)}`;
  }

  function parsePrice(raw, currencyHint) {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).replace(/\u00a0|\u202f/g, " ").replace(/\s+/g, " ").trim();
    if (!text) return null;

    let match = text.match(
      /(?:US\$|USD|CAD|AUD|EUR|GBP|INR|Rs\.?|JPY|\$|€|£|¥|₹)\s*(\d{1,3}(?:[,\s]\d{2,3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i
    );
    if (!match) match = text.match(/\b(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2}))\b/);
    if (!match) return null;

    let numberText = match[1].trim();
    if (/,\d{1,2}$/.test(numberText)) {
      // EU decimal comma: "29,99" or "1.299,50"
      numberText = numberText.replace(/\./g, "").replace(",", ".");
    } else if (/^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?$/.test(numberText)) {
      // Indian digit grouping: "1,29,999"
      numberText = numberText.replace(/,/g, "");
    } else if (numberText.includes(",") && numberText.includes(".")) {
      numberText = numberText.replace(/,/g, "");
    } else {
      numberText = numberText.replace(/[,\s]/g, "");
    }

    const value = Number.parseFloat(numberText);
    if (!Number.isFinite(value) || value <= 0 || value > 100000000) return null;

    let currency = String(currencyHint || "").toUpperCase();
    if (!currency) {
      if (/€|EUR/i.test(text)) currency = "EUR";
      else if (/£|GBP/i.test(text)) currency = "GBP";
      else if (/₹|INR|\bRs\.?/i.test(text)) currency = "INR";
      else if (/¥|JPY/i.test(text)) currency = "JPY";
      else if (/CAD/i.test(text)) currency = "CAD";
      else if (/AUD/i.test(text)) currency = "AUD";
      else currency = "USD";
    }

    return { value, currency, display: formatPrice(value, currency) };
  }

  function metaContent(selector) {
    const meta = document.querySelector(selector);
    return meta ? meta.getAttribute("content") : null;
  }

  function metaCurrency() {
    return (
      metaContent('meta[property="product:price:currency"]') ||
      metaContent('meta[property="og:price:currency"]') ||
      metaContent('meta[itemprop="priceCurrency"]') ||
      ""
    );
  }

  function productNameNear(element) {
    try {
      const card = element && element.closest("[data-name], [data-product], article, li, section");
      if (card) {
        const attr = card.getAttribute("data-name") || card.getAttribute("data-product");
        if (attr) return clampText(attr, 180);
        const heading = card.querySelector("h1, h2, h3, h4, [itemprop='name']");
        if (heading) return clampText(heading.textContent, 180);
      }
    } catch (_error) {
      // Fall through to document-level names.
    }
    const itemprop = document.querySelector("[itemprop='name']");
    if (itemprop) return clampText(itemprop.textContent, 180);
    const heading = document.querySelector("h1");
    if (heading) return clampText(heading.textContent, 180);
    const ogTitle = metaContent('meta[property="og:title"]');
    if (ogTitle) return clampText(ogTitle, 180);
    return clampText(document.title.split(/\s[|—–-]\s/)[0] || document.title, 180) || "Featured product";
  }

  function parseAvailability(raw) {
    const t = String(raw || "").toLowerCase();
    if (t.includes("outofstock") || t.includes("out of stock") || t.includes("soldout") || t.includes("unavailable")) return "OutOfStock";
    if (t.includes("preorder") || t.includes("pre-order")) return "PreOrder";
    if (t.includes("instock") || t.includes("in stock")) return "InStock";
    return "Unknown";
  }

  function highlightPriceElement(el) {
    if (!el || !(el instanceof Element)) return;
    try {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.setAttribute("data-webx-price-highlight", "true");
      el.style.setProperty("outline", "3px solid #f59e0b", "important");
      el.style.setProperty("outline-offset", "3px", "important");
    } catch (_error) {
      // Ignore highlight errors.
    }
  }

  function makeCapture(name, rawPrice, currency, method, selector, extra = {}) {
    const parsed = parsePrice(rawPrice, currency);
    if (!parsed) return null;
    const highConf = ["json-ld", "microdata", "meta-tags", "data-attributes"].includes(method);
    return {
      name: clampText(name, 180) || "Featured product",
      title: clampText(name, 180) || "Featured product",
      brand: clampText(extra.brand || "", 80),
      price: parsed.display,
      priceValue: Number(parsed.value.toFixed(2)),
      currency: parsed.currency,
      availability: extra.availability || "Unknown",
      shipping: extra.shipping || "shipping unknown",
      identifiers: extra.identifiers || {},
      confidence: extra.confidence || (highConf ? "high" : "low"),
      priceType: extra.priceType || "exact",
      matchedSnippet: clampText(extra.matchedSnippet || rawPrice, 120),
      url: location.href,
      method,
      selector: selector || "",
      capturedAt: new Date().toISOString(),
      pageTitle: clampText(document.title, 180),
      ...extra,
    };
  }

  function extractFromDemoCard() {
    const first = document.querySelector("[data-webx-first-product]");
    if (!first || !isVisible(first)) return null;
    const name = first.getAttribute("data-name") || productNameNear(first);
    const priceNode = first.querySelector("[data-webx-price], [data-price]");
    const raw =
      first.getAttribute("data-price") ||
      (priceNode ? priceNode.getAttribute("data-price") || priceNode.textContent : "");
    const currency = first.getAttribute("data-currency") || metaCurrency();
    return makeCapture(name, raw, currency, "data-attributes", "[data-webx-first-product]", { sku: first.getAttribute("data-sku") || "" });
  }

  function extractFromDataPrices() {
    const nodes = document.querySelectorAll("[data-webx-price], [data-price]");
    for (const node of nodes) {
      if (!isVisible(node)) continue;
      const raw = node.getAttribute("data-price") || node.textContent;
      const capture = makeCapture(
        productNameNear(node),
        raw,
        node.getAttribute("data-currency") || metaCurrency(),
        "data-attributes",
        node.matches("[data-webx-price]") ? "[data-webx-price]" : "[data-price]"
      );
      if (capture) return capture;
    }
    return null;
  }

  function extractFromJsonLd() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    const seen = new WeakSet();
    for (const script of scripts) {
      let data;
      try {
        data = JSON.parse(script.textContent || "null");
      } catch (_error) {
        continue;
      }
      const queue = Array.isArray(data) ? [...data] : [data];
      let guard = 0;
      while (queue.length && guard++ < 250) {
        const item = queue.shift();
        if (!item || typeof item !== "object" || seen.has(item)) continue;
        seen.add(item);
        if (Array.isArray(item)) {
          queue.push(...item);
          continue;
        }
        const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
        if (types.some((type) => String(type).toLowerCase() === "product")) {
          const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
          const specification = offers && offers.priceSpecification;
          const offerType = String((offers && offers["@type"]) || "").toLowerCase();
          const isAgg = offerType === "aggregateoffer" || (offers && offers.lowPrice !== undefined && offers.highPrice !== undefined && offers.price === undefined);
          const rawPrice =
            (isAgg ? offers && offers.lowPrice : offers && (offers.price || offers.lowPrice)) ||
            (specification && specification.price) ||
            item.price;
          const currency =
            (offers && offers.priceCurrency) ||
            (specification && specification.priceCurrency) ||
            metaCurrency();
          const brandObj = item.brand;
          const brand = typeof brandObj === "object" && brandObj ? brandObj.name || "" : String(brandObj || "");
          const identifiers = {};
          for (const k of ["gtin", "gtin13", "gtin12", "mpn", "sku"]) {
            if (item[k]) identifiers[k] = String(item[k]);
          }
          const availability = parseAvailability(offers && offers.availability);
          let shipping = "shipping unknown";
          if (offers && offers.shippingDetails && offers.shippingDetails.shippingRate) {
            const rate = offers.shippingDetails.shippingRate;
            if (rate.value !== undefined && rate.value !== null) {
              shipping = `${rate.value} ${rate.currency || currency || ""}`.trim();
            }
          }
          if (rawPrice !== undefined && rawPrice !== null && rawPrice !== "") {
            const capture = makeCapture(item.name || productNameNear(null), rawPrice, currency, "json-ld", "application/ld+json", {
              brand,
              availability,
              shipping,
              identifiers,
              priceType: isAgg ? "range" : "exact",
              matchedSnippet: `${rawPrice} ${currency || ""}`.trim(),
            });
            if (capture) return capture;
          }
        }
        for (const value of Object.values(item)) {
          if (value && typeof value === "object") queue.push(value);
        }
      }
    }
    return null;
  }

  function extractFromMicrodata() {
    const nodes = document.querySelectorAll("[itemprop='price'], [itemprop='lowPrice']");
    for (const node of nodes) {
      if (!isVisible(node) && !node.getAttribute("content")) continue;
      const raw = node.getAttribute("content") || node.textContent;
      const product = node.closest("[itemtype*='Product']") || document;
      const currencyNode = product.querySelector && product.querySelector("[itemprop='priceCurrency']");
      const currency = currencyNode ? currencyNode.getAttribute("content") || currencyNode.textContent : metaCurrency();
      const capture = makeCapture(productNameNear(node), raw, currency, "microdata", `[itemprop='${node.getAttribute("itemprop")}']`);
      if (capture) return capture;
    }
    return null;
  }

  function extractFromMeta() {
    const selectors = [
      'meta[property="product:price:amount"]',
      'meta[property="og:price:amount"]',
      'meta[itemprop="price"]',
      'meta[property="product:sale_price:amount"]',
    ];
    for (const selector of selectors) {
      const raw = metaContent(selector);
      if (!raw) continue;
      const name = metaContent('meta[property="og:title"]') || productNameNear(null);
      const capture = makeCapture(name, raw, metaCurrency(), "meta-tags", selector);
      if (capture) return capture;
    }
    return null;
  }

  function extractFromSelectors() {
    const selectors = [
      ...LIVE_PRICE_SELECTORS,
      ".a-price .a-offscreen",
      "[class*='price' i]",
      "[id*='price' i]",
    ];
    let best = null;
    let bestScore = -1;
    for (const selector of selectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch (error) {
        log("warn", `Price selector failed: ${selector}`, error);
        continue;
      }
      let seen = 0;
      for (const node of nodes) {
        if (seen++ > 80) break;
        if (!isVisible(node)) continue;
        if (node.closest("del, s")) continue;
        if (
          node.closest(
            "[data-webx-consent], #cookie-banner, [id*='cookie' i], [class*='cookie' i], [id*='consent' i], [class*='consent' i]"
          )
        ) {
          continue;
        }
        const text = clampText(node.getAttribute("data-price") || node.getAttribute("content") || node.textContent, 120);
        if (!text || text.length > 90) continue;
        const parsed = parsePrice(text, node.getAttribute("data-currency") || metaCurrency());
        if (!parsed) continue;
        let score = 1;
        if (LIVE_PRICE_SELECTORS.includes(selector)) score += 4;
        if (selector === ".price" || selector === ".product-price") score += 3;
        if (selector.includes("itemprop")) score += 5;
        if (selector.includes("data-testid")) score += 3;
        if (/^[\s$€£¥₹]?[\d.,]+[\sA-Z]{0,4}$/i.test(text)) score += 4;
        if (node.closest("[data-webx-first-product], main, article, [itemtype*='Product']")) score += 2;
        if (node.closest("header, footer, nav")) score -= 2;
        if (score > bestScore) {
          bestScore = score;
          best = makeCapture(productNameNear(node), text, parsed.currency, "dom-selector", selector, {
            _el: node,
            priceType: /sale/i.test(selector) ? "sale" : "exact",
          });
        }
      }
    }
    return best;
  }

  function extractFromBodyText() {
    const root = document.querySelector("main") || document.body;
    if (!root) return null;
    let text = "";
    try {
      text = clampText(root.innerText || root.textContent || "", 160000);
    } catch (error) {
      log("warn", "Could not read page text for the price fallback", error);
      return null;
    }
    if (!text) return null;
    const patterns = [
      /(?:US\$|\$|€|£|₹|¥)\s?\d+(?:,\d{3})*(?:\.\d{2})/,
      /\b\d+(?:,\d{3})*(?:\.\d{2})\s?(?:USD|EUR|GBP|CAD|AUD|INR)\b/i,
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        return makeCapture(
          productNameNear(null),
          match[0],
          metaCurrency(),
          "text-regex",
          root === document.body ? "body" : "main"
        );
      }
    }
    return null;
  }

  function extractPrice() {
    const extractors = [
      extractFromDemoCard,
      extractFromJsonLd,
      extractFromMicrodata,
      extractFromMeta,
      extractFromDataPrices,
      extractFromSelectors,
      extractFromBodyText,
    ];
    for (const extractor of extractors) {
      try {
        const capture = extractor();
        if (capture) return capture;
      } catch (error) {
        log("warn", "Price extractor failed", error);
      }
    }
    return null;
  }

  function findForm() {
    const candidates = document.querySelectorAll("[data-webx-form], form");
    for (const form of candidates) {
      if (!isVisible(form)) continue;
      if (form.querySelector("input, textarea, select, [contenteditable='true']")) return form;
    }
    return null;
  }

  function isGoogleFormsPage() {
    try {
      const host = location.hostname.toLowerCase();
      if (host === "docs.google.com" && location.pathname.startsWith("/forms")) return true;
      return host === "forms.gle";
    } catch (error) {
      log("warn", "Google Forms URL check failed", error);
      return false;
    }
  }

  function findGoogleFormInput() {
    const selectors = [
      GOOGLE_FORMS_INPUT_SELECTOR,
      "input.whsOnd.zHQkBf",
      "input[type='text'][jsname='YPqjbf']",
      "input[type='text'][aria-labelledby]",
    ];
    for (const selector of selectors) {
      try {
        for (const element of document.querySelectorAll(selector)) {
          if (!isVisible(element) || element.disabled || element.readOnly) continue;
          if (element.getAttribute("aria-disabled") === "true") continue;
          return element;
        }
      } catch (error) {
        log("warn", `Google Forms selector failed: ${selector}`, error);
      }
    }

    try {
      const form = document.querySelector("form");
      const fields = (form || document).querySelectorAll("input[type='text']");
      for (const field of fields) {
        if (!isVisible(field) || field.disabled || field.readOnly) continue;
        if (field.getAttribute("aria-disabled") === "true") continue;
        return field;
      }
    } catch (error) {
      log("warn", "Google Forms input fallback failed", error);
    }
    return null;
  }

  function isConfirmationVisible() {
    const confirmation = document.querySelector("[data-webx-confirmation], #confirmation, [data-webx-form-confirmation]");
    if (confirmation && isVisible(confirmation)) return true;
    const dataset = document.documentElement && document.documentElement.dataset;
    if (dataset && dataset.webxFormSubmitted === "true") return true;
    const text = clampText((document.body && document.body.innerText) || "", 6000);
    return /response (?:has been|was) recorded|thanks for (?:submitting|your response)|price logged|successfully submitted/i.test(text);
  }

  function fieldHaystack(element) {
    return [
      element.name,
      element.id,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
      element.getAttribute("autocomplete"),
      labelText(element),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  function findField(form, selectors, tokens) {
    for (const selector of selectors) {
      try {
        for (const element of form.querySelectorAll(selector)) {
          if (isVisible(element) && !element.disabled) return element;
        }
      } catch (_error) {
        continue;
      }
    }
    if (tokens && tokens.length) {
      const fields = form.querySelectorAll("input, textarea, [contenteditable='true']");
      for (const field of fields) {
        if (!isVisible(field) || field.disabled || field.readOnly) continue;
        const type = (field.getAttribute("type") || "").toLowerCase();
        if (["hidden", "submit", "button", "checkbox", "radio", "file"].includes(type)) continue;
        const haystack = fieldHaystack(field);
        if (tokens.some((token) => haystack.includes(token))) return field;
      }
    }
    return null;
  }

  function findPriceField(form) {
    const specific = findField(
      form,
      [
        "[data-webx-first-field]",
        "input[name='price']",
        "input[name*='price' i]",
        "input[id*='price' i]",
        "input[placeholder*='price' i]",
        "input[aria-label*='price' i]",
      ],
      ["price", "cost", "amount", "budget"]
    );
    if (specific) return specific;
    const fields = form.querySelectorAll("input, textarea");
    for (const field of fields) {
      const type = (field.getAttribute("type") || "text").toLowerCase();
      if (!isVisible(field) || field.disabled || field.readOnly) continue;
      if (["hidden", "submit", "button", "checkbox", "radio", "file", "search"].includes(type)) continue;
      return field;
    }
    return null;
  }

  function findProductField(form) {
    return findField(
      form,
      ["input[name='product']", "#product", "input[name*='product' i]", "input[id*='product' i]"],
      ["product", "item", "title", "name"]
    );
  }

  function findSourceField(form) {
    return findField(
      form,
      ["input[name='source']", "#source", "input[type='url']", "input[name*='source' i]", "input[name*='url' i]"],
      ["source", "url", "link", "website", "page"]
    );
  }

  function findNotesField(form) {
    return findField(form, ["textarea[name='notes']", "#notes", "textarea"], ["notes", "note", "comment", "remark", "description"]);
  }

  function setFieldValue(field, value) {
    if (!field) return false;
    const text = String(value == null ? "" : value);
    try {
      field.focus({ preventScroll: true });
      if (field instanceof HTMLTextAreaElement) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        setter.call(field, text);
      } else if (field instanceof HTMLInputElement) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(field, text);
      } else {
        field.textContent = text;
      }
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      field.blur();
      return true;
    } catch (error) {
      log("warn", "Native value injection failed; trying direct assignment", error);
      try {
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      } catch (_fallbackError) {
        return false;
      }
    }
  }

  function numericValue(value) {
    const cleaned = String(value || "").replace(/[^0-9.,-]/g, "").replace(/,/g, "");
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function valueMatches(actual, capture) {
    if (!actual) return false;
    if (capture.priceValue !== null && capture.priceValue !== undefined) {
      const parsed = numericValue(actual);
      if (parsed !== null && Math.abs(parsed - Number(capture.priceValue)) < 0.005) return true;
    }
    return String(actual).replace(/\s+/g, "").toLowerCase() === String(capture.price || "").replace(/\s+/g, "").toLowerCase();
  }

  async function waitFor(predicate, timeout = 4000, interval = 120) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const result = predicate();
        if (result) return result;
      } catch (_error) {
        // Retry until the timeout.
      }
      await sleep(interval);
    }
    return null;
  }

  async function prepareForm() {
    if (isGoogleFormsPage()) {
      const googleField = await waitFor(findGoogleFormInput, 9000, 180);
      return {
        ok: true,
        ready: Boolean(googleField),
        reset: false,
        googleForms: true,
        confirmation: googleField ? false : isConfirmationVisible(),
      };
    }

    let form = findForm();
    if (form) return { ok: true, ready: true, reset: false };

    if (isConfirmationVisible()) {
      const reset = document.querySelector("#new-response, [data-webx-new-response], [data-webx-reset-form]");
      if (reset && isVisible(reset)) {
        reset.click();
        form = await waitFor(findForm, 2500);
        if (form) return { ok: true, ready: true, reset: true };
      }
    }

    return { ok: true, ready: false, reset: false, confirmation: isConfirmationVisible() };
  }

  async function fillGoogleForm(payload = {}) {
    const capture = payload.capture;
    if (!capture || !capture.price) {
      return { ok: false, googleForms: true, error: "No captured price was provided to the Google Forms filler." };
    }

    const field = await waitFor(findGoogleFormInput, 9000, 180);
    if (!field) {
      return {
        ok: false,
        googleForms: true,
        error: "The live Google Form short-answer field (input.whsOnd.zHQkBf) was not found or was still disabled.",
      };
    }

    if (!setFieldValue(field, capture.price)) {
      return { ok: false, googleForms: true, error: "The Google Forms field rejected the injected value." };
    }
    await sleep(180);

    let actual = field.value;
    let verified = valueMatches(actual, capture);
    if (!verified) {
      log("warn", "Google Forms did not register the first injection; retrying with input/change events");
      setFieldValue(field, capture.price);
      await sleep(220);
      actual = field.value;
      verified = valueMatches(actual, capture);
    }

    return {
      ok: verified,
      verified,
      googleForms: true,
      filled: { price: actual },
      filledPrice: actual,
      expectedPrice: capture.price,
      field: GOOGLE_FORMS_INPUT_SELECTOR,
      error: verified
        ? undefined
        : `Google Forms verification failed: expected ${capture.price}, found ${actual || "an empty value"}.`,
    };
  }

  async function fillForm(payload = {}) {
    const capture = payload.capture;
    if (!capture || !capture.price) {
      return { ok: false, error: "No captured price was provided to the form filler." };
    }

    if (isGoogleFormsPage()) {
      try {
        return await fillGoogleForm(payload);
      } catch (error) {
        log("error", "Google Forms injection failed", error);
        return { ok: false, googleForms: true, error: messageOf(error) };
      }
    }

    const form = await waitFor(findForm, 4500);
    if (!form) {
      return {
        ok: false,
        error: "No visible form was found on the target page. Check the target URL in settings.",
      };
    }

    const priceField = findPriceField(form);
    if (!priceField) {
      return { ok: false, error: "The target form has no fillable price field." };
    }

    const notes =
      payload.notes ||
      `Captured ${capture.price} from ${capture.name} via ${capture.method}. Filled by Webx.`;

    const priceValue =
      (priceField.getAttribute("type") || "").toLowerCase() === "number" && capture.priceValue != null
        ? String(capture.priceValue)
        : capture.price;

    const filled = {};
    if (!setFieldValue(priceField, priceValue)) {
      return { ok: false, error: "The price field rejected the injected value." };
    }
    filled.price = priceField.value;

    const productField = findProductField(form);
    if (productField && setFieldValue(productField, capture.name)) filled.product = productField.value;

    const sourceField = findSourceField(form);
    if (sourceField && setFieldValue(sourceField, payload.sourceUrl || capture.url)) {
      filled.source = sourceField.value;
    }

    const notesField = findNotesField(form);
    if (notesField && setFieldValue(notesField, notes)) filled.notes = notesField.value;

    await sleep(120);
    const actual = priceField.value;
    const verified = valueMatches(actual, capture);

    return {
      ok: verified,
      verified,
      filled,
      filledPrice: actual,
      expectedPrice: capture.price,
      formAction: form.getAttribute("action") || "",
      field: priceField.id || priceField.name || priceField.getAttribute("placeholder") || "first-price-field",
      error: verified ? undefined : `Form verification failed: expected ${capture.price}, found ${actual || "an empty value"}.`,
    };
  }

  function findSubmitButton(form) {
    const candidates = form.querySelectorAll(
      "button[type='submit'], input[type='submit'], button, [role='button']"
    );
    for (const button of candidates) {
      if (!isVisible(button) || button.disabled) continue;
      const type = (button.getAttribute("type") || "").toLowerCase();
      if (type === "button" || type === "reset") continue;
      if (type === "submit") return button;
    }
    for (const button of candidates) {
      if (!isVisible(button) || button.disabled) continue;
      if (button.closest("a")) continue;
      if (/\b(submit|send|log|save|record|continue)\b/i.test(buttonText(button))) return button;
    }
    return null;
  }

  function collectReceipt() {
    const receipt = {};
    for (const key of ["receipt-product", "receipt-price", "receipt-source", "receipt-time"]) {
      const element = document.getElementById(key);
      receipt[key] = element ? clampText(element.innerText || element.textContent, 220) : "";
    }
    return receipt;
  }

  function findGoogleSubmitButton() {
    const selectors = [
      "[role='button'][aria-label='Submit']",
      "[role='button']",
      "button[type='submit']",
      "input[type='submit']",
    ];
    for (const selector of selectors) {
      try {
        for (const element of document.querySelectorAll(selector)) {
          if (!isVisible(element) || element.disabled) continue;
          if (element.getAttribute("aria-disabled") === "true") continue;
          const text = buttonText(element);
          if (!text || /\bclear\b/i.test(text)) continue;
          if (/\bsubmit\b/i.test(text)) return element;
        }
      } catch (error) {
        log("warn", `Google Forms submit selector failed: ${selector}`, error);
      }
    }
    return null;
  }

  async function submitGoogleForm() {
    const button = findGoogleSubmitButton();
    if (!button) {
      return {
        ok: false,
        googleForms: true,
        error: "The live Google Form Submit control was not found.",
      };
    }

    const method = `google-form:${clampText(buttonText(button), 60) || "submit"}`;
    try {
      button.scrollIntoView({ block: "center", behavior: "instant" });
      button.click();
    } catch (error) {
      return { ok: false, googleForms: true, method, error: `The Google Forms Submit control failed: ${messageOf(error)}` };
    }

    // Google Forms posts to /formResponse and replaces the page, which destroys
    // this content-script context. Reply now; the service worker verifies the
    // navigated response page.
    return {
      ok: true,
      submitted: true,
      googleForms: true,
      navigated: true,
      method,
      receipt: {},
      confirmation: "Google Forms accepted the Submit click.",
      url: location.href,
    };
  }

  async function submitForm() {
    if (isConfirmationVisible()) {
      return {
        ok: true,
        submitted: true,
        already: true,
        method: "existing-confirmation",
        receipt: collectReceipt(),
        confirmation: clampText((document.querySelector("[data-webx-confirmation], #confirmation") || {}).innerText || "", 320),
        url: location.href,
      };
    }

    if (isGoogleFormsPage()) {
      try {
        return await submitGoogleForm();
      } catch (error) {
        log("error", "Google Forms submit failed", error);
        return { ok: false, googleForms: true, error: messageOf(error) };
      }
    }

    const form = findForm();
    if (!form) return { ok: false, error: "No fillable form was found to submit." };

    const button = findSubmitButton(form);
    let method = "form.requestSubmit";
    try {
      if (button) {
        method = `button:${clampText(buttonText(button), 60) || "submit"}`;
        button.scrollIntoView({ block: "center", behavior: "instant" });
        button.click();
      } else if (typeof form.requestSubmit === "function") {
        form.requestSubmit();
      } else {
        method = "form.submit";
        form.submit();
      }
    } catch (error) {
      return { ok: false, error: `The form submit control failed: ${messageOf(error)}` };
    }

    const submitted = await waitFor(() => {
      if (isConfirmationVisible()) return true;
      const dataset = document.documentElement && document.documentElement.dataset;
      return Boolean(dataset && dataset.webxFormSubmitted === "true");
    }, 6500);

    if (!submitted) {
      return {
        ok: false,
        submitted: false,
        method,
        error: "The form was clicked but no confirmation appeared. Check the page and try again.",
        url: location.href,
      };
    }

    const confirmationNode =
      document.querySelector("[data-webx-confirmation], #confirmation, [data-webx-form-confirmation]") ||
      document.querySelector("[role='status'], [aria-live='polite']");
    return {
      ok: true,
      submitted: true,
      method,
      receipt: collectReceipt(),
      confirmation: clampText(confirmationNode ? confirmationNode.innerText || confirmationNode.textContent : "Confirmation visible", 400),
      url: location.href,
    };
  }

  async function fillAndSubmit(payload = {}) {
    const fill = await fillForm(payload);
    if (!fill.ok) return { ok: false, fill, error: fill.error };
    const submit = await submitForm();
    return { ok: Boolean(submit.ok && submit.submitted), fill, submit, error: submit.error };
  }

  function trackerFootprint() {
    const nodes = [];
    for (const selector of ["script[src]", "img[src]", "iframe[src]"]) {
      let matches;
      try {
        matches = document.querySelectorAll(selector);
      } catch (_error) {
        continue;
      }
      for (const node of matches) {
        const url = node.src || node.getAttribute("src") || "";
        if (!TRACKER_URL.test(url)) continue;
        nodes.push(node);
      }
    }

    let loaded = 0;
    if (typeof performance !== "undefined" && typeof performance.getEntriesByName === "function") {
      for (const node of nodes) {
        const url = node.src || node.getAttribute("src") || "";
        if (node.tagName === "IMG") {
          if (node.complete && node.naturalWidth > 0) loaded += 1;
          continue;
        }
        const entries = performance.getEntriesByName(url);
        const entry = entries.length ? entries[entries.length - 1] : null;
        if (
          entry &&
          ((entry.responseStatus && entry.responseStatus > 0) ||
            entry.transferSize > 0 ||
            entry.encodedBodySize > 0 ||
            entry.decodedBodySize > 0)
        ) {
          loaded += 1;
        }
      }
    }

    const blocked = Math.max(0, nodes.length - loaded);
    return {
      declared: nodes.length,
      loaded,
      blocked,
      sample: nodes.slice(0, 8).map((node) => clampText(node.src || node.getAttribute("src"), 160)),
    };
  }

  function scanPage() {
    const banner = findConsentBanner();
    return {
      ok: true,
      page: {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
      },
      consent: consentResult
        ? { ...consentResult, currentlyVisible: Boolean(banner) }
        : { found: Boolean(banner), rejected: false, method: "none", currentlyVisible: Boolean(banner), blockers: [] },
      trackers: trackerFootprint(),
      form: {
        found: Boolean(findForm()),
        confirmationVisible: isConfirmationVisible(),
        googleForms: isGoogleFormsPage(),
        googleFormReady: isGoogleFormsPage() ? Boolean(findGoogleFormInput()) : false,
      },
      autoConsent,
    };
  }

  function fingerprintElement(el) {
    if (!el || !(el instanceof Element)) return null;
    const attrs = {};
    for (const a of el.attributes) {
      if (["id", "name", "type", "placeholder", "aria-label", "role"].includes(a.name) || a.name.startsWith("data-")) {
        attrs[a.name] = a.value.slice(0, 120);
      }
    }
    const pathParts = [];
    let cur = el;
    for (let i = 0; i < 4 && cur && cur.tagName; i += 1) {
      pathParts.unshift(cur.tagName.toLowerCase());
      cur = cur.parentElement;
    }
    const prev = el.previousElementSibling ? clampText(el.previousElementSibling.innerText || "", 60) : "";
    const next = el.nextElementSibling ? clampText(el.nextElementSibling.innerText || "", 60) : "";
    const sensitive = isSensitiveControl(el);
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role") || el.tagName.toLowerCase(),
      name: clampText(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "", 100),
      text: sensitive ? "" : clampText(el.innerText || el.value || "", 100),
      attrs,
      domPath: pathParts.join(">"),
      neighbors: [prev, next].filter(Boolean),
    };
  }

  function relocateByFingerprint(fp, minScore = 0.45) {
    if (!fp) return null;
    const nodes = document.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="textbox"]');
    let best = null;
    let bestScore = 0;
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      let score = 0;
      const role = el.getAttribute("role") || el.tagName.toLowerCase();
      if (role === fp.role) score += 0.2;
      if (el.tagName.toLowerCase() === fp.tag) score += 0.1;
      const name = clampText(el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "", 100).toLowerCase();
      if (fp.name && name && (name === fp.name.toLowerCase() || name.includes(fp.name.toLowerCase()))) score += 0.3;
      const text = clampText(el.innerText || el.value || "", 100).toLowerCase();
      if (fp.text && text && (text === fp.text.toLowerCase() || text.includes(fp.text.toLowerCase()))) score += 0.25;
      for (const [k, v] of Object.entries(fp.attrs || {})) {
        if (v && el.getAttribute(k) === v) {
          score += 0.15;
          break;
        }
      }
      const prev = el.previousElementSibling ? clampText(el.previousElementSibling.innerText || "", 60) : "";
      if (fp.neighbors && fp.neighbors.length && prev && fp.neighbors.includes(prev)) score += 0.1;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best && bestScore >= minScore) {
      notifyBackground({ kind: "healed", score: Number(bestScore.toFixed(2)), role: fp.role, name: fp.name || fp.text });
      return best;
    }
    return null;
  }

  function getAccessibilitySnapshot(limit = 50) {
    const out = [];
    const nodes = document.querySelectorAll(
      'button, a[href], input, select, textarea, [role="button"], [role="link"], [role="dialog"], main, nav'
    );
    let idx = 0;
    for (const el of nodes) {
      if (out.length >= limit) break;
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "nav" ? "navigation" : tag);
      const name = clampText(
        el.getAttribute("aria-label") ||
        el.innerText ||
        el.getAttribute("placeholder") ||
        el.getAttribute("name") ||
        el.getAttribute("title") ||
        el.value ||
        "",
        100
      );
      const states = [];
      if (el.disabled || el.getAttribute("aria-disabled") === "true") states.push("disabled");
      if (el.checked || el.getAttribute("aria-checked") === "true") states.push("checked");
      const expanded = el.getAttribute("aria-expanded");
      if (expanded === "true" || expanded === "false") states.push(`expanded=${expanded}`);
      const ref = `e${++idx}`;
      el.setAttribute("data-webx-ref", ref);
      if (!name && role !== "main" && role !== "navigation") continue;
      const value = typeof el.value === "string" ? el.value.slice(0, 120) : "";
      out.push({ ref, role, name, state: states.join(","), value });
    }
    return out;
  }

  const a11yFixes = [];

  function inferAccessibleName(el) {
    const candidates = [
      labelText(el),
      el.getAttribute("title"),
      el.getAttribute("placeholder"),
      el.getAttribute("name"),
      el.querySelector("svg title") && el.querySelector("svg title").textContent,
      el.querySelector("img[alt]") && el.querySelector("img[alt]").getAttribute("alt"),
      el.previousElementSibling && el.previousElementSibling.innerText,
      el.parentElement && el.parentElement.querySelector("label, span, .label") && el.parentElement.querySelector("label, span, .label").innerText,
    ];
    for (const c of candidates) {
      const cleaned = clampText(c || "", 80);
      if (cleaned) return cleaned;
    }
    return "";
  }

  function healAccessibility() {
    const before = getAccessibilitySnapshot(50);
    const added = [];
    const controls = document.querySelectorAll('button, a[href], input, select, textarea, [role="button"]');
    for (const el of controls) {
      if (!isVisible(el)) continue;
      const existing = clampText(
        el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("placeholder") || "",
        80
      );
      if (existing) continue;
      const inferred = inferAccessibleName(el);
      if (!inferred) continue;
      const prev = el.getAttribute("aria-label");
      el.setAttribute("aria-label", inferred);
      el.setAttribute("data-webx-a11y-healed", "aria-label");
      el.style.outline = "1px dashed #22c55e";
      a11yFixes.push({ el, attr: "aria-label", prevValue: prev, prevOutline: el.style.outline });
      added.push({ tag: el.tagName.toLowerCase(), attr: "aria-label", value: inferred });
    }

    if (!document.querySelector('main, [role="main"]')) {
      const candidate = document.querySelector("#main, .main, article, section");
      if (candidate && isVisible(candidate)) {
        const prevRole = candidate.getAttribute("role");
        candidate.setAttribute("role", "main");
        candidate.setAttribute("data-webx-a11y-healed", "role");
        a11yFixes.push({ el: candidate, attr: "role", prevValue: prevRole });
        added.push({ tag: candidate.tagName.toLowerCase(), attr: "role", value: "main" });
      }
    }

    const after = getAccessibilitySnapshot(50);
    if (added.length) {
      notifyBackground({ kind: "a11y", fixed: added.length, fixes: added });
      log("info", `Accessibility healer applied ${added.length} reversible fix(es)`);
    }
    return {
      ok: true,
      fixedCount: added.length,
      fixes: added,
      beforeCount: before.length,
      afterCount: after.length,
    };
  }

  function revertAccessibilityFixes() {
    let reverted = 0;
    while (a11yFixes.length) {
      const fix = a11yFixes.pop();
      if (!fix || !fix.el || !fix.el.isConnected) continue;
      if (fix.prevValue === null || fix.prevValue === undefined) fix.el.removeAttribute(fix.attr);
      else fix.el.setAttribute(fix.attr, fix.prevValue);
      fix.el.removeAttribute("data-webx-a11y-healed");
      fix.el.style.outline = "";
      reverted += 1;
    }
    return { ok: true, reverted };
  }

  function queryAllWithShadow(selector, root = document, out = []) {
    try {
      for (const el of root.querySelectorAll(selector)) out.push(el);
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) queryAllWithShadow(selector, el.shadowRoot, out);
      }
    } catch (_error) {
      // Ignore invalid selectors.
    }
    return out;
  }

  let lastCardElements = [];
  let lastSearchOverlayPayload = null;

  function extractSearchQuery() {
    try {
      const url = new URL(location.href);
      for (const param of ["k", "q", "_nkw", "query", "search", "s", "term", "keyword", "search_query", "ntt"]) {
        for (const [k, v] of url.searchParams.entries()) {
          if (k.toLowerCase() === param && v.trim()) {
            return clampText(v, 120);
          }
        }
      }
    } catch (_e) { }

    for (const sel of [
      'input[role="searchbox"]',
      '[role="searchbox"]',
      'input[type="search"]',
      'input[name="k"]',
      'input[name="q"]',
      'input[name="_nkw"]',
      'input[name="query"]',
      'input[name="s"]',
      'input[name="term"]',
      'input[name="keyword"]',
    ]) {
      const el = document.querySelector(sel);
      if (el && isVisible(el) && typeof el.value === "string" && el.value.trim()) {
        return clampText(el.value, 120);
      }
    }

    for (const h of document.querySelectorAll("h1, h2, h3, [role='heading']")) {
      const txt = clampText(h.innerText || h.textContent || "", 160);
      const m = txt.match(/(?:showing\s+)?results\s+for\s+[\"'“]?([^\"'”\n\r]{2,120})[\"'”]?/i);
      if (m && m[1]) return clampText(m[1], 120);
    }
    return "";
  }

  function findSearchInput() {
    for (const sel of [
      'input[role="searchbox"]',
      '[role="searchbox"]',
      'input[type="search"]',
      'input[name="k"]',
      'input[name="q"]',
      'input[name="_nkw"]',
      'input[name="query"]',
      'input[name="s"]',
      'input[name="term"]',
      'input[name="keyword"]',
    ]) {
      const el = document.querySelector(sel);
      if (el && isVisible(el)) return el;
    }
    return null;
  }

  function autoSearchOnPage(query) {
    const input = findSearchInput();
    if (!input) return { ok: false, hasSearchBox: false, error: "No visible search box found." };
    input.focus();
    input.value = String(query || "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const form = input.form || input.closest("form");
    if (form) {
      const submitBtn = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit(submitBtn || undefined);
      } else if (submitBtn) {
        submitBtn.click();
      } else {
        form.submit();
      }
    } else {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    }
    return { ok: true, hasSearchBox: true, submitted: true };
  }

  function parseBoughtCount(text) {
    const m = String(text || "").match(/(\d+(?:\.\d+)?)\s*([kKmM])?\+?\s*bought(?:\s+in\s+past\s+month)?/i);
    if (!m) return { count: null, text: null };
    let num = Number.parseFloat(m[1]);
    if (!Number.isFinite(num)) return { count: null, text: null };
    const suf = (m[2] || "").toLowerCase();
    if (suf === "k") num *= 1000;
    else if (suf === "m") num *= 1000000;
    return { count: Math.round(num), text: m[0].trim() };
  }

  function parseSpecTokens(title, cardText) {
    const t = String(title || "");
    const all = `${t} ${String(cardText || "")}`;
    const capM = all.match(/(\d+(?:\.\d+)?)\s*kg\b/i);
    const starM = all.match(/(\d)\s*star\b/i);
    const loadM = all.match(/\b(front\s*load|top\s*load|semi[- ]?automatic|fully[- ]?automatic)\b/i);
    const inverter = /\b(inverter|ai\s*ecobubble|direct\s*drive|digital\s*inverter)\b/i.test(all);
    const knownBrand = t.match(/\b(LG|Samsung|Whirlpool|Bosch|IFB|Haier|Godrej|Voltas|Beko|Panasonic|Midea|Onida|Lloyd|MarQ|Realme|Acer|HP|Dell|Lenovo|Apple|Sony)\b/i);
    const fallbackBrand = t.trim().split(/\s+/)[0] || null;
    return {
      capacity_kg: capM ? Number.parseFloat(capM[1]) : null,
      star_rating: starM ? Number.parseInt(starM[1], 10) : null,
      load_type: loadM ? loadM[1].toLowerCase().replace(/\s+/g, " ") : null,
      inverter,
      brand: knownBrand ? knownBrand[1] : fallbackBrand,
    };
  }

  function extractCardQuality(card, cardIdx, priceRe, ratingRe, reviewsRe) {
    const txt = clampText(card.innerText || card.textContent || "", 600);
    const priceEl = card.querySelector(".a-price .a-offscreen, .Nx9bqj, ._30jeq3");
    const priceRaw = (priceEl && clampText(priceEl.textContent || "", 40)) || (txt.match(priceRe) || [])[0] || "";
    const parsed = parsePrice(priceRaw, metaCurrency());
    if (!parsed) return null;

    let heading = null;
    for (const hSel of ["h2 a span", "h2 a", "h2", ".KzDlHZ", ".wjcEIp", "a[title]", "h1", "h3", "h4"]) {
      heading = card.querySelector(hSel);
      if (heading) break;
    }
    let title = clampText(
      (heading && (heading.getAttribute("title") || heading.innerText || heading.textContent)) || txt,
      140
    );
    title = title.replace(/^Add to Compare\s*/i, "").trim();
    if (!title) return null;

    // Rating: check aria-label / .a-icon-alt / Flipkart rating pill first, then text (avoiding BEE "5 Star" energy labels)
    let rating = null;
    const ratingEl = card.querySelector("[aria-label*='out of 5'], .a-icon-alt, .XQDdHH, ._3LWZlK, [data-testid*='rating']");
    const ratingAria = ratingEl ? (ratingEl.getAttribute("aria-label") || ratingEl.textContent || "") : "";
    const rm = ratingAria.match(/^(\d(?:\.\d)?)\s*(?:out of 5|\/\s*5)?/i) || txt.match(/(\d\.\d)\s*(?:out of 5|\/\s*5|\u2605)/i) || txt.match(ratingRe);
    if (rm) {
      const rv = Number.parseFloat(rm[1]);
      if (Number.isFinite(rv) && rv > 0 && rv <= 5) rating = rv;
    }

    // Review count: match explicit "Ratings/Reviews" count first so rating digits never concatenate
    let reviewCount = null;
    const revEl = card.querySelector("a[href*='#customerReviews'] span, span.a-size-base.s-underline-text, [aria-label*='ratings'], .Wphh3N, ._2_R_DZ");
    const revRaw = revEl ? (revEl.getAttribute("aria-label") || revEl.textContent || "") : "";
    const revExplicit = revRaw.match(/(\d[\d,]*)\s*(?:Ratings?|Reviews?)/i) || txt.match(reviewsRe);
    if (revExplicit) {
      reviewCount = Number.parseInt(revExplicit[1].replace(/,/g, ""), 10);
    } else if (revRaw) {
      const revClean = revRaw.replace(/^\d\.\d\s*/, "");
      const revNumM = revClean.match(/(\d[\d,]*)/);
      if (revNumM) reviewCount = Number.parseInt(revNumM[1].replace(/,/g, ""), 10);
    }

    const bought = parseBoughtCount(txt);
    const delivM = txt.match(/(?:FREE\s+delivery[^.\n]{0,45}|Get\s+it\s+by\s+[^.\n]{0,35}|Delivery\s+by\s+[^.\n]{0,35}|Arrives\s+[^.\n]{0,35})/i);
    const deliveryText = delivM ? clampText(delivM[0], 60) : null;

    const sponsored = Boolean(
      card.querySelector(".puis-sponsored-label-text, [data-component-type='sp-sponsored-result'], [aria-label='Sponsored']") ||
      /^\s*Sponsored\b/i.test(txt)
    );

    const linkEl = card.querySelector("h2 a[href], a.a-link-normal[href*='/dp/'], a.CGtC98[href], a[href]");
    let productUrl = location.href;
    if (linkEl && linkEl.getAttribute("href")) {
      try { productUrl = new URL(linkEl.getAttribute("href"), location.href).href; } catch (_e) {}
    }

    const img = card.querySelector("img");
    return {
      cardIdx,
      title,
      name: title,
      price: parsed.display,
      priceValue: Number(parsed.value.toFixed(2)),
      currency: parsed.currency,
      availability: parseAvailability(txt),
      rating,
      reviewCount,
      review_count: reviewCount,
      boughtLastMonth: bought.count,
      bought_last_month: bought.count,
      boughtText: bought.text,
      deliveryText,
      delivery_text: deliveryText,
      sponsored,
      specTokens: parseSpecTokens(title, txt),
      key_specs: parseSpecTokens(title, txt),
      image: img ? img.getAttribute("src") || img.getAttribute("data-src") || "" : "",
      tier: "listing",
      confidence: rating !== null ? "high" : "medium",
      method: "listing-card",
      url: productUrl,
      matchedSnippet: priceRaw,
    };
  }

  function logNullRates(cards) {
    if (!cards.length) return;
    const fields = ["rating", "reviewCount", "boughtLastMonth", "deliveryText"];
    const rates = {};
    for (const f of fields) {
      const missing = cards.filter((c) => c[f] === null || c[f] === undefined).length;
      rates[f] = Number((missing / cards.length).toFixed(2));
    }
    try { console.info("[Webx Compare] extraction null-rates:", JSON.stringify(rates)); } catch (_e) {}
  }

  function extractListingCards(maxCards = 60) {
    const priceRe = /(?:US\$|\$|£|€|₹|¥|Rs\.?\s?|INR\s?)\s?\d[\d.,]*/i;
    const ratingRe = /(\d(?:\.\d)?)\s*(?:\/\s*5|out of 5|\u2605)/i;
    const reviewsRe = /\b(\d[\d,]*)\s*(?:reviews?|ratings?)\b/i;

    const seenKeys = new Set();
    const pushUnique = (item, node, cards, els) => {
      if (!item) return;
      const key = `${item.title.slice(0, 48).toLowerCase()}::${item.priceValue}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      els.push(node);
      cards.push(item);
    };

    // 1. Amazon & Flipkart structured search-result cards first
    const structuredSelectors = [
      "[data-component-type='s-search-result']",
      "[data-id] .tUxRFH",
      "[data-id] .slAVV4",
      "div[data-id]",
    ];
    for (const sel of structuredSelectors) {
      const nodes = Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el));
      if (nodes.length >= 2) {
        const cards = [];
        const els = [];
        for (const node of nodes.slice(0, maxCards)) {
          pushUnique(extractCardQuality(node, cards.length, priceRe, ratingRe, reviewsRe), node, cards, els);
        }
        if (cards.length >= 2) {
          lastCardElements = els;
          logNullRates(cards);
          return cards;
        }
      }
    }

    // 2. Generic sibling-group fallback
    let best = [];
    let bestEls = [];

    for (const parent of document.querySelectorAll("ul, ol, div, section")) {
      const groups = new Map();
      for (const child of parent.children) {
        if (!isVisible(child)) continue;
        const firstCls = String(child.className || "").trim().split(/\s+/)[0] || "";
        const sig = `${child.tagName.toLowerCase()}.${firstCls}`;
        if (!groups.has(sig)) groups.set(sig, []);
        groups.get(sig).push(child);
      }
      for (const siblings of groups.values()) {
        if (siblings.length < 2) continue;
        const cards = [];
        const els = [];
        for (const card of siblings.slice(0, maxCards)) {
          const item = extractCardQuality(card, cards.length, priceRe, ratingRe, reviewsRe);
          if (item) {
            els.push(card);
            cards.push(item);
          }
        }
        if (cards.length >= 2 && cards.length > best.length) {
          best = cards;
          bestEls = els;
        }
      }
    }
    lastCardElements = bestEls;
    logNullRates(best);
    return best;
  }

  function waitForPageSettle(timeoutMs = 3000, quietMs = 300) {
    return new Promise((resolve) => {
      let timer = null;
      let obs = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        if (obs) { try { obs.disconnect(); } catch (_e) {} }
        resolve({ ok: true, settled: true, url: location.href });
      };
      const bump = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(done, quietMs);
      };
      if (document.body && typeof MutationObserver === "function") {
        obs = new MutationObserver(bump);
        obs.observe(document.body, { childList: true, subtree: true, attributes: true });
      }
      bump();
      setTimeout(done, timeoutMs);
    });
  }

  function readCartBadgeCount() {
    const badge = document.querySelector(".shopping_cart_badge, [data-test='shopping-cart-badge'], .cart-count, #cart-count");
    if (!badge) return 0;
    const n = Number.parseInt(String(badge.textContent || "").replace(/\D+/g, ""), 10);
    return Number.isFinite(n) ? n : 0;
  }

  function snapshotElementState(el) {
    if (!el) return {};
    return {
      text: String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim(),
      ariaPressed: el.getAttribute ? el.getAttribute("aria-pressed") : null,
      ariaChecked: el.getAttribute ? el.getAttribute("aria-checked") : null,
      checked: typeof el.checked === "boolean" ? el.checked : null,
      cartBadge: readCartBadgeCount(),
      url: location.href,
    };
  }

  async function performAccessibilityAction(payload) {
    const action = String((payload && payload.action) || "").toLowerCase();
    const ref = String((payload && payload.ref) || "");
    const targetRole = String((payload && payload.targetRole) || "").toLowerCase();
    const targetName = String((payload && payload.targetName) || "").toLowerCase();
    const nearbyText = String((payload && payload.nearbyText) || "").toLowerCase();
    const instruction = String((payload && payload.instruction) || "");
    const index = payload && payload.index !== undefined ? payload.index : undefined;
    const value = payload && payload.value !== undefined && payload.value !== null ? String(payload.value) : "";

    const resolver = window.__webxTargetResolver;
    const resolveFresh = () => {
      if (resolver && typeof resolver.buildElementMap === "function") {
        const freshMap = resolver.buildElementMap(document, isVisible, 80);
        const res = resolver.resolveElementFromMap(
          freshMap,
          { index, ref, targetRole, targetName, nearbyText, instruction },
          location.href
        );
        return { res, snapLen: freshMap.length, first5: freshMap.slice(0, 5).map((e) => e.name || `(${e.role})`) };
      }
      const fallbackEl = ref ? document.querySelector(`[data-webx-ref="${CSS.escape(ref)}"]`) : null;
      return { res: fallbackEl ? { ok: true, el: fallbackEl, healed: false } : { ok: false }, snapLen: 0, first5: [] };
    };

    const beforeSnap = getAccessibilitySnapshot(50);
    const firstResolve = resolveFresh();
    let el = firstResolve.res.ok ? firstResolve.res.el : null;
    let healed = Boolean(firstResolve.res.healed);
    const resolveErr = firstResolve.res.ok ? null : firstResolve.res;

    if (!el) {
      return {
        ok: false,
        verified: false,
        error: (resolveErr && resolveErr.error) || `Target not found (${targetRole} '${targetName}', snapshot_size=${beforeSnap.length}, url=${location.href})`,
        index: resolveErr ? resolveErr.index : index,
        snapshot_size: resolveErr ? resolveErr.snapshot_size : beforeSnap.length,
        url: location.href,
        first_5_labels: resolveErr ? resolveErr.first_5_labels : beforeSnap.slice(0, 5).map((s) => s.name),
      };
    }

    const executeAndVerify = async (targetEl) => {
      const beforeState = snapshotElementState(targetEl);
      const snap0 = getAccessibilitySnapshot(50);
      const snap0Str = JSON.stringify(snap0);
      let observedValue = "";

      if (action === "fill" || action === "select") {
        targetEl.focus();
        const proto = targetEl.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : (targetEl.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype);
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(targetEl, value);
        else targetEl.value = value;
        targetEl.dispatchEvent(new Event("input", { bubbles: true }));
        targetEl.dispatchEvent(new Event("change", { bubbles: true }));
        observedValue = String(targetEl.value || "");
        const okFill = observedValue === value;
        return {
          verified: okFill,
          observedValue,
          urlChanged: location.href !== beforeState.url,
          beforeBadge: beforeState.cartBadge,
          afterBadge: readCartBadgeCount(),
          afterSnap: getAccessibilitySnapshot(50),
        };
      }

      if (action === "click") {
        targetEl.click();
        const deadline = Date.now() + 1500;
        let verified = false;
        let afterSnap = snap0;
        let afterState = beforeState;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 100));
          afterState = snapshotElementState(targetEl);
          afterSnap = getAccessibilitySnapshot(50);
          const urlChanged = afterState.url !== beforeState.url;
          const elChanged = (
            afterState.text !== beforeState.text ||
            afterState.ariaPressed !== beforeState.ariaPressed ||
            afterState.ariaChecked !== beforeState.ariaChecked ||
            afterState.checked !== beforeState.checked ||
            afterState.cartBadge !== beforeState.cartBadge
          );
          const dialogOpen = Boolean(document.querySelector("dialog[open], [role='dialog']"));
          if (urlChanged || elChanged || dialogOpen || JSON.stringify(afterSnap) !== snap0Str) {
            verified = true;
            break;
          }
        }
        return {
          verified,
          observedValue,
          urlChanged: afterState.url !== beforeState.url,
          beforeBadge: beforeState.cartBadge,
          afterBadge: afterState.cartBadge,
          afterSnap,
        };
      }

      return { verified: true, observedValue, urlChanged: false, beforeBadge: beforeState.cartBadge, afterBadge: beforeState.cartBadge, afterSnap: snap0 };
    };

    let attempt = await executeAndVerify(el);
    if (!attempt.verified && action === "click") {
      // Retry once with a freshly re-resolved target
      const retryResolve = resolveFresh();
      if (retryResolve.res.ok && retryResolve.res.el) {
        el = retryResolve.res.el;
        healed = healed || Boolean(retryResolve.res.healed);
        attempt = await executeAndVerify(el);
      }
    }

    const resolvedTag = String(el.tagName || "").toLowerCase();
    const resolvedRole = String(el.getAttribute("role") || resolvedTag).toLowerCase();
    const resolvedText = String(el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 80);

    return {
      ok: Boolean(attempt.verified),
      verified: Boolean(attempt.verified),
      healed,
      observedValue: attempt.observedValue,
      urlChanged: attempt.urlChanged,
      beforeBadge: attempt.beforeBadge,
      afterBadge: attempt.afterBadge,
      url: location.href,
      resolvedTarget: { tag: resolvedTag, role: resolvedRole, text: resolvedText },
      snapshot: attempt.afterSnap,
      error: attempt.verified ? undefined : `Click on ${resolvedTag} '${resolvedText}' had no observable effect within 1.5s`,
    };
  }

  // --- Step 4 Feature A: Task Mode ---
  let lastTaskBlocks = [];
  let lastTaskHighlight = null;

  function findMainContainer(el) {
    if (el && el.closest) {
      const m = el.closest("main, article, [role='main']");
      if (m) return m;
      const sec = el.closest("section");
      if (sec && (sec.innerText || sec.textContent || "").length > 160) return sec;
    }
    return document.querySelector("main, article, [role='main']") || document.body;
  }

  function buildCssPath(el) {
    const parts = [];
    let cur = el;
    for (let i = 0; i < 4 && cur && cur.nodeType === 1; i++) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`${part}#${cur.id}`);
        break;
      }
      const cls = String(cur.className || "").trim().split(/\s+/).filter(Boolean)[0];
      if (cls) part += `.${cls}`;
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function extractContentBlocks() {
    lastTaskBlocks = [];
    const blocks = [];
    let currentHeading = "";
    const seenTexts = new Set();
    const noiseSel = "nav, footer, header, aside, [role='navigation'], [role='banner'], [role='contentinfo'], #cookie-banner, #onetrust-banner-sdk, #CybotCookiebotDialog, [data-webx-consent]";

    for (const el of document.querySelectorAll("h1, h2, h3, h4, p, li, dd, blockquote, td")) {
      if (!isVisible(el)) continue;
      if (el.closest(noiseSel)) continue;
      const tag = el.tagName.toLowerCase();
      const txt = clampText(el.innerText || el.textContent || "", 800);
      if (!txt) continue;
      if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
        currentHeading = txt;
        continue;
      }
      if (txt.length < 18 && !/\d|[$£€₹]/.test(txt)) continue;
      if (seenTexts.has(txt)) continue;
      seenTexts.add(txt);
      const blockIdx = lastTaskBlocks.length;
      lastTaskBlocks.push(el);
      blocks.push({
        blockIdx,
        text: txt,
        heading: currentHeading,
        selector: buildCssPath(el),
        tag,
        inMain: Boolean(el.closest("main, article, [role='main']")),
      });
    }
    return { ok: true, title: document.title || "", url: location.href, blocks };
  }

  function highlightTaskAnswer(payload = {}) {
    let el = payload.blockIdx !== undefined ? lastTaskBlocks[payload.blockIdx] : null;
    if ((!el || !el.isConnected) && payload.quote) {
      const q = String(payload.quote).slice(0, 80);
      el = Array.from(document.querySelectorAll("p, li, dd, blockquote, td")).find(
        (node) => isVisible(node) && (node.innerText || node.textContent || "").includes(q)
      ) || null;
    }
    if (!el) return { ok: false, error: "Answer element not found on page" };
    el.scrollIntoView({ behavior: "instant", block: "center" });
    const mainEl = findMainContainer(el);
    lastTaskHighlight = {
      element: el,
      mainEl,
      label: payload.label || "Cited Answer · #1",
      quote: payload.quote || "",
    };
    if (window.__webxOverlay) {
      window.__webxOverlay.render({
        evidenceHighlights: [lastTaskHighlight],
        focusMode: Boolean(payload.focusMode),
        focusMainElement: mainEl,
        reason: payload.reason || "Cited Answer",
      });
    }
    return { ok: true, highlighted: true, focusMode: Boolean(payload.focusMode) };
  }

  function setTaskFocusMode(payload = {}) {
    if (!window.__webxOverlay || typeof window.__webxOverlay.setFocusMode !== "function") {
      return { ok: false, error: "Overlay focus mode unavailable" };
    }
    const enabled = Boolean(payload && payload.enabled);
    const mainEl = (lastTaskHighlight && lastTaskHighlight.mainEl) || document.querySelector("main, article, [role='main']") || document.body;
    window.__webxOverlay.setFocusMode(enabled, mainEl);
    return { ok: true, focusMode: window.__webxOverlay.isFocusModeActive() };
  }

  // --- Step 4 Feature B: Smart Form Autopilot ---
  const lastAutopilotControls = new Map();

  function isSensitiveControl(el) {
    if (!el || !(el instanceof Element)) return false;
    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (type === "password" || type === "hidden") return true;
    const meta = [
      el.getAttribute("autocomplete") || "",
      el.getAttribute("name") || "",
      el.getAttribute("id") || "",
      el.getAttribute("placeholder") || "",
      el.getAttribute("aria-label") || "",
      labelText(el) || "",
    ]
      .join(" ")
      .toLowerCase();
    if (/(password|current-password|new-password|passcode|one-time-code|otp|verification\s*code|authentication\s*code|security\s*code|cc-number|cc-csc|cc-exp|credit\s*card|card\s*number|cardnumber|cvv|cvc|ssn|social\s*security)/i.test(meta)) {
      return true;
    }
    if (/\bpin\b(?!\s*code)/i.test(meta) && !/\bpincode\b|\bpostal\b/i.test(meta)) {
      return true;
    }
    return false;
  }

  const AUTOPILOT_FIELD_SELECTOR = "input, textarea, select, [role='textbox'], [role='combobox'], [role='checkbox'], [role='radio'], [contenteditable]:not([contenteditable='false'])";

  function isAutopilotField(el) {
    if (!el || !isVisible(el)) return false;
    const type = String(el.getAttribute("type") || "").toLowerCase();
    return !["hidden", "submit", "button", "reset", "image"].includes(type);
  }

  function autopilotFieldRequired(el) {
    return Boolean(el && (el.required || el.getAttribute("aria-required") === "true"));
  }

  function autopilotFieldDisabled(el) {
    return Boolean(el && (el.disabled || el.getAttribute("aria-disabled") === "true"));
  }

  function autopilotFieldValue(el) {
    if (!el) return "";
    if (el instanceof HTMLInputElement && el.type === "checkbox") return el.checked ? "check" : "uncheck";
    if ("value" in el) return String(el.value || "");
    return String(el.innerText || el.textContent || "");
  }

  function findAutopilotForm() {
    const candidates = Array.from(document.querySelectorAll("form, [role='form']"))
      .filter((form) => isVisible(form))
      .map((form) => {
        const fields = Array.from(form.querySelectorAll(AUTOPILOT_FIELD_SELECTOR)).filter(isAutopilotField);
        return { form, fields, score: fields.length + fields.filter(autopilotFieldRequired).length };
      })
      .filter((item) => item.fields.length > 0)
      .sort((a, b) => b.score - a.score);
    if (candidates.length) return candidates[0];

    // Some single-page sites render a form-like group without a <form> or
    // [role="form"] wrapper. Fall back to the main visible content only when
    // it has multiple fields, or a required field and a submit-like action.
    const roots = Array.from(document.querySelectorAll("main, [role='main'], article, [role='dialog'], section"))
      .filter(isVisible);
    if (isVisible(document.body)) roots.push(document.body);
    const fallbackCandidates = roots.map((root) => {
      const fields = Array.from(root.querySelectorAll(AUTOPILOT_FIELD_SELECTOR))
        .filter((el) => isAutopilotField(el) && !el.closest("form, [role='form']"));
      const actions = Array.from(root.querySelectorAll("button, input[type='submit'], [role='button']"))
        .filter((el) => isVisible(el) && /(submit|apply|register|send|save|continue|sign\s*up|book|request)/i.test(buttonText(el)));
      const score = fields.length + fields.filter(autopilotFieldRequired).length;
      if (!fields.length || (!actions.length && fields.length < 2)) {
        return null;
      }
      return { form: root, fields, score: score + (actions.length ? 1 : 0), synthetic: true };
    }).filter(Boolean).sort((a, b) => b.score - a.score);
    return fallbackCandidates[0] || null;
  }

  function controlOptionLabel(el) {
    const direct = labelText(el);
    if (direct) return direct;
    const parent = el.parentElement;
    return clampText((parent && (parent.innerText || parent.textContent)) || el.value || "", 160);
  }

  function radioGroupLabel(el) {
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend) return clampText(legend.innerText || legend.textContent || "", 160);
    }
    const group = el.closest("[role='group'], [aria-label], [aria-labelledby]");
    if (group) {
      const labelledBy = group.getAttribute("aria-labelledby");
      const label = labelledBy && document.getElementById(labelledBy);
      return clampText(group.getAttribute("aria-label") || (label && (label.innerText || label.textContent)) || "", 160);
    }
    return clampText(el.name || "Choose an option", 160);
  }

  function autopilotHumanGate() {
    const password = Array.from(document.querySelectorAll("input[type='password']")).some(isVisible);
    if (password) return "This page asks for a password or sign-in. Complete that step in the browser, then inspect the form again.";
    const captcha = document.querySelector(
      "iframe[src*='captcha' i], iframe[title*='captcha' i], [id*='captcha' i], [class*='captcha' i], [data-sitekey]"
    );
    if (captcha && isVisible(captcha)) return "This page has a CAPTCHA or human-verification check. Complete it in the browser before continuing.";
    return "";
  }

  function inspectAutopilotControls(payload = {}) {
    if (!payload || payload.heal !== false) {
      healAccessibility();
    }
    lastAutopilotControls.clear();
    const controls = [];
    let idx = 0;
    const candidate = findAutopilotForm();
    if (!candidate) return { ok: false, error: "No visible form with fillable fields was found on this page." };
    const radioGroups = new Map();
    candidate.fields.forEach((el, fieldIndex) => {
      if (String(el.type || "").toLowerCase() !== "radio") return;
      const groupKey = el.name ? `name:${el.name}` : `id:${el.id || fieldIndex}`;
      if (!radioGroups.has(groupKey)) radioGroups.set(groupKey, []);
      radioGroups.get(groupKey).push(el);
    });
    const handledRadios = new Set();
    for (const el of candidate.fields) {
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const role = String(el.getAttribute("role") || "").toLowerCase();
      const type = String(el.getAttribute("type") || (role === "combobox" ? "custom-select" : role === "checkbox" ? "custom-checkbox" : role === "radio" ? "custom-radio" : tag === "textarea" ? "textarea" : tag === "select" ? "select-one" : "text")).toLowerCase();
      if (["submit", "button", "image", "reset"].includes(type)) continue;
      if (type === "radio") {
        const groupKey = el.name ? `name:${el.name}` : `id:${el.id || candidate.fields.indexOf(el)}`;
        if (handledRadios.has(groupKey)) continue;
        handledRadios.add(groupKey);
        const group = radioGroups.get(groupKey) || [el];
        const ref = `ap-${++idx}`;
        const options = group.map((option, optionIndex) => {
          const optionRef = `${ref}-option-${optionIndex}`;
          option.setAttribute("data-webx-ref", optionRef);
          return { ref: optionRef, value: String(option.value || ""), label: controlOptionLabel(option), checked: Boolean(option.checked) };
        });
        lastAutopilotControls.set(ref, { kind: "radio", options });
        controls.push({
          ref, tag, type: "radio", name: el.name || "", id: el.id || "",
          labelText: radioGroupLabel(el), value: String((group.find((option) => option.checked) || {}).value || ""),
          options, required: group.some((option) => option.required), isSensitive: group.some(isSensitiveControl),
        });
        continue;
      }
      idx += 1;
      const ref = `ap-${idx}`;
      el.setAttribute("data-webx-ref", ref);
      lastAutopilotControls.set(ref, el);
      const lText = labelText(el) || inferAccessibleName(el);
      const sensitive = isSensitiveControl(el);
      controls.push({
        ref,
        tag,
        type,
        name: el.getAttribute("name") || "",
        id: el.getAttribute("id") || "",
        placeholder: el.getAttribute("placeholder") || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        labelText: lText,
        autocomplete: el.getAttribute("autocomplete") || "",
        value: sensitive ? "" : autopilotFieldValue(el),
        checked: type === "checkbox" ? Boolean(el.checked) : role === "checkbox" ? el.getAttribute("aria-checked") === "true" : undefined,
        required: autopilotFieldRequired(el),
        disabled: autopilotFieldDisabled(el),
        readOnly: Boolean(el.readOnly || el.getAttribute("aria-readonly") === "true"),
        options: tag === "select" ? Array.from(el.options).map((option) => ({ value: String(option.value || ""), label: clampText(option.text || option.label || option.value, 160), disabled: Boolean(option.disabled) })) : undefined,
        isSensitive: sensitive,
        manualOnly: type === "file" || ["combobox", "checkbox", "radio"].includes(role),
        manualReason: ["combobox", "checkbox", "radio"].includes(role) ? "Custom website control must be completed in the browser" : type === "file" ? "File upload must be handled in the browser" : "",
      });
    }

    let submitButton = null;
    const subEl = findSubmitButton(candidate.form) || Array.from(candidate.form.querySelectorAll("button, input[type='submit']")).find(
      (b) => isVisible(b) && /(submit|apply|register|send|save|place\s*order|continue)/i.test(buttonText(b))
    );
    if (subEl) {
      const subRef = "ap-submit";
      subEl.setAttribute("data-webx-ref", subRef);
      submitButton = {
        ref: subRef,
        name: buttonText(subEl) || subEl.getAttribute("aria-label") || "Submit",
        text: buttonText(subEl) || "Submit",
      };
    }

    return {
      ok: true,
      url: location.href,
      formLabel: clampText(candidate.form.getAttribute("aria-label") || candidate.form.getAttribute("name") || candidate.form.querySelector("h1, h2, legend")?.textContent || "Website form", 160),
      controls,
      submitButton,
      humanGate: autopilotHumanGate(),
    };
  }

  function fillAutopilotControls(payload = {}) {
    const assignments = Array.isArray(payload.assignments) ? payload.assignments : [];
    const results = [];
    const skippedSensitive = [];
    const filledEls = [];

    for (const a of assignments) {
      if (!a || !a.ref) continue;
      const el = lastAutopilotControls.get(a.ref) || document.querySelector(`[data-webx-ref="${CSS.escape(a.ref)}"]`);
      if (!el || (el instanceof Element && !el.isConnected)) continue;
      if (el instanceof Element && isSensitiveControl(el)) {
        skippedSensitive.push({
          ref: a.ref,
          label: a.label || a.profileField || "sensitive",
          reason: "Sensitive control refused",
        });
        continue;
      }
      const valStr = String(a.value ?? "");
      if (el.kind === "radio") {
        const option = el.options.find((o) => o.value === valStr || o.label === valStr);
        if (option) {
          const target = document.querySelector(`[data-webx-ref="${CSS.escape(option.ref)}"]`);
          if (target) {
            target.checked = true;
            target.dispatchEvent(new Event("input", { bubbles: true }));
            target.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
      } else if (el instanceof HTMLInputElement && el.type === "checkbox") {
        if (valStr === "check" || valStr === "uncheck") {
          el.checked = valStr === "check";
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
      } else if (el.tagName.toLowerCase() === "select") {
        const exact = Array.from(el.options).filter((o) => String(o.value || "") === valStr || clampText(o.text || "", 160) === valStr);
        const fuzzy = exact.length ? exact : Array.from(el.options).filter((o) => clampText(o.text || "", 160).toLowerCase().includes(valStr.toLowerCase()));
        const opt = fuzzy.length === 1 ? fuzzy[0] : null;
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
      } else {
        setFieldValue(el, valStr);
      }
      const observed = el.kind === "radio"
        ? String((el.options.find((o) => document.querySelector(`[data-webx-ref="${CSS.escape(o.ref)}"]`)?.checked) || {}).value || "")
        : el instanceof HTMLInputElement && el.type === "checkbox"
          ? (el.checked ? "check" : "uncheck")
          : autopilotFieldValue(el);
      results.push({
        ref: a.ref,
        profileField: a.profileField,
        label: a.label || a.profileField,
        expected: valStr,
        observed,
        verified: observed === valStr || (valStr === "check" && observed === "check") || (valStr === "uncheck" && observed === "uncheck"),
      });
      filledEls.push({ element: el instanceof Element ? el : null, drafted: Boolean(a.drafted) });
    }

    const verifiedCount = results.filter((r) => r.verified).length;
    if (window.__webxOverlay && filledEls.length) {
      window.__webxOverlay.render({
        filledHighlights: filledEls.filter((item) => item.element).map((item) => ({
          element: item.element,
          drafted: item.drafted,
          label: item.drafted ? "Drafted from Vault — review" : undefined,
        })),
        reason: `Form Autopilot verified ${verifiedCount} field(s)`,
      });
    }
    return { ok: true, results, skippedSensitive, url: location.href };
  }

  function validateAutopilotForm() {
    const candidate = findAutopilotForm();
    if (!candidate) return { ok: false, valid: false, error: "The form is no longer available." };
    const invalid = candidate.fields.filter((el) => {
      if (isSensitiveControl(el) || autopilotFieldDisabled(el)) return false;
      if (el.validity && typeof el.validity.valid === "boolean") return !el.validity.valid;
      return autopilotFieldRequired(el) && !autopilotFieldValue(el).trim();
    }).map((el) => ({
      label: labelText(el) || inferAccessibleName(el) || el.name || el.type || "Required field",
      required: autopilotFieldRequired(el),
      reason: el.validity && el.validity.valueMissing ? "Required" : "Value does not match the expected format",
    }));
    const sensitiveRequired = candidate.fields.filter((el) => isSensitiveControl(el) && !autopilotFieldDisabled(el) && autopilotFieldRequired(el))
      .map((el) => labelText(el) || inferAccessibleName(el) || el.name || "Sensitive field");
    const humanGate = autopilotHumanGate();
    return { ok: true, valid: invalid.length === 0 && sensitiveRequired.length === 0 && !humanGate, invalid, sensitiveRequired, humanGate };
  }

  async function submitAutopilotForm(payload = {}) {
    const candidate = findAutopilotForm();
    if (!candidate) return { ok: false, submitted: false, error: "The form is no longer available." };
    const validity = validateAutopilotForm();
    if (!validity.valid) return { ok: false, submitted: false, validation: validity, error: "Complete the missing or invalid fields in the browser before submitting." };
    const submitRef = String(payload.submitRef || "");
    let button = submitRef ? candidate.form.querySelector(`[data-webx-ref="${CSS.escape(submitRef)}"]`) : null;
    if (!button || !isVisible(button) || button.disabled) button = findSubmitButton(candidate.form);
    if (!button) return { ok: false, submitted: false, error: "No enabled submit button was found. You can finish in the browser." };
    const label = buttonText(button) || "Submit";
    const beforeUrl = location.href;
    try {
      button.scrollIntoView({ block: "center", behavior: "instant" });
      button.click();
    } catch (error) {
      return { ok: false, submitted: false, error: `Could not activate ${label}: ${messageOf(error)}` };
    }
    const confirmed = await waitFor(() => isConfirmationVisible(), 3500, 120);
    const navigated = location.href !== beforeUrl;
    return {
      ok: Boolean(confirmed),
      submitted: true,
      verified: Boolean(confirmed),
      pending: !confirmed,
      label,
      confirmation: confirmed ? clampText((document.querySelector("[data-webx-confirmation], #confirmation") || {}).innerText || "Form confirmation detected", 320) : "",
      navigated,
      url: location.href,
      error: confirmed ? "" : "The submit button was activated, but Webx did not find a success confirmation. Check the page before retrying.",
    };
  }

  // --- Step 4 Feature C: Trap & Cookie/GPC Shield ---
  let lastTrapEntries = [];

  function isInsideExcludedContainer(el) {
    if (!el || !el.closest) return false;
    if (el.closest('[data-webx-ignore="true"], [data-wxh]')) return true;
    const excluded = el.closest("[contenteditable='true'], textarea, pre, code");
    if (!excluded) return false;
    const allowed = el.closest("form, [class*='checkout' i], [id*='checkout' i], [class*='cart' i], [id*='cart' i]");
    return !allowed;
  }

  function scanPageTraps({ silent = false } = {}) {
    lastTrapEntries = [];
    const seenEls = new Set();

    // 1. Pre-ticked checkboxes / opt-in radios
    for (const el of document.querySelectorAll("input[type='checkbox'], [role='checkbox'], input[type='radio']")) {
      if (isInsideExcludedContainer(el)) continue;
      const checked = el.checked === true || el.getAttribute("aria-checked") === "true";
      if (!checked) continue;
      if (!isVisible(el) && !(el.parentElement && isVisible(el.parentElement))) continue;
      const txt = clampText(labelText(el) || (el.parentElement && (el.parentElement.innerText || el.parentElement.textContent)) || "Pre-ticked opt-in", 180);
      seenEls.add(el);
      lastTrapEntries.push({
        element: el,
        kind: "pre_ticked",
        label: "⚠️ Pre-ticked opt-in",
        severity: "warn",
        text: txt,
      });
    }

    // 2. Fine-print clauses (auto-renewal & hidden fees)
    const renewRe = /\b(?:auto[-\s]?renew|automatically\s+billed|charged\s+after|recurring\s+charge|subscription\s+renews|agree\s+to\s+recurring)\b/i;
    const feeRe = /\b(?:convenience\s+fee|processing\s+fee|service\s+fee|non-refundable|restocking\s+fee)\b/i;
    for (const el of document.querySelectorAll("p, span, label, small, li, div")) {
      if (isInsideExcludedContainer(el)) continue;
      if (!isVisible(el) || seenEls.has(el)) continue;
      if (el.tagName.toLowerCase() === "div" && el.querySelector("p, div")) continue;
      const txt = clampText(el.innerText || el.textContent || "", 500);
      if (!txt || txt.length > 450) continue;
      if (renewRe.test(txt)) {
        seenEls.add(el);
        lastTrapEntries.push({
          element: el,
          kind: "auto_renewal",
          label: "⚠️ Auto-renewal clause",
          severity: "danger",
          text: txt,
        });
      } else if (feeRe.test(txt)) {
        seenEls.add(el);
        lastTrapEntries.push({
          element: el,
          kind: "hidden_fee",
          label: "⚠️ Hidden fee mention",
          severity: "warn",
          text: txt,
        });
      }
    }

    // 3. Confirmshaming controls
    const shameRe = /\b(?:no\s+thanks,?\s+i\s+hate|prefer\s+paying\s+full|don't\s+want\s+to\s+save|hate\s+saving\s+money|i'll\s+risk)\b/i;
    for (const el of document.querySelectorAll("button, a, [role='button'], span")) {
      if (isInsideExcludedContainer(el)) continue;
      if (!isVisible(el) || seenEls.has(el)) continue;
      const txt = clampText(buttonText(el) || el.innerText || el.textContent || "", 160);
      if (shameRe.test(txt)) {
        seenEls.add(el);
        lastTrapEntries.push({
          element: el,
          kind: "confirmshaming",
          label: "⚠️ Confirmshaming",
          severity: "danger",
          text: txt,
        });
      }
    }

    // Community Trap Ruleset matching
    for (const rule of communityTrapRules) {
      if (rule.selector) {
        try {
          for (const el of document.querySelectorAll(rule.selector)) {
            if (!isVisible(el) || isInsideExcludedContainer(el) || seenEls.has(el)) continue;
            seenEls.add(el);
            lastTrapEntries.push({
              element: el,
              kind: rule.category || "community",
              label: `⚠️ ${rule.label || "Community Trap"}`,
              severity: rule.severity || "warn",
              text: clampText(el.innerText || el.textContent || rule.label, 140),
            });
          }
        } catch (_e) { }
      }
      if (rule.pattern) {
        try {
          const re = new RegExp(rule.pattern, "i");
          for (const el of document.querySelectorAll("p, span, label, small, li, div")) {
            if (isInsideExcludedContainer(el) || seenEls.has(el)) continue;
            const txt = clampText(el.innerText || el.textContent || "", 200);
            if (!txt || txt.length > 200 || !re.test(txt)) continue;
            seenEls.add(el);
            lastTrapEntries.push({
              element: el,
              kind: rule.category || "community",
              label: `⚠️ ${rule.label || "Community Trap"}`,
              severity: rule.severity || "warn",
              text: txt,
            });
          }
        } catch (_e) { }
      }
    }

    // Deduplicate: if both ancestor and descendant match same trap category, keep ONLY innermost leaf block
    const dedupedEntries = [];
    for (let i = 0; i < lastTrapEntries.length; i++) {
      const a = lastTrapEntries[i];
      let hasDescendantSameCat = false;
      for (let j = 0; j < lastTrapEntries.length; j++) {
        if (i === j) continue;
        const b = lastTrapEntries[j];
        if (a.kind === b.kind && a.element && b.element && a.element.contains(b.element) && a.element !== b.element) {
          hasDescendantSameCat = true;
          break;
        }
      }
      if (!hasDescendantSameCat) {
        dedupedEntries.push(a);
      }
    }
    lastTrapEntries = dedupedEntries;

    const banner = findConsentBanner();
    const rejectBtn = banner ? findRejectButton(banner) : null;
    const gpcActive = navigator.globalPrivacyControl === true;
    const gpcObservation = banner
      ? "Sec-GPC: 1 active; observed behavior: consent banner still displayed on page."
      : "Sec-GPC: 1 active; observed behavior: no consent banner displayed on page.";

    if (!silent && window.__webxOverlay && lastTrapEntries.length) {
      window.__webxOverlay.render({
        trapBadges: lastTrapEntries.map((t) => ({
          element: t.element,
          label: t.label,
          severity: t.severity,
          category: t.kind,
          detail: t.text,
        })),
        reason: `Trap Shield found ${lastTrapEntries.length} item(s)`,
      });
    }

    return {
      ok: true,
      url: location.href,
      gpcActive,
      gpcObservation,
      cookieBanner: { found: Boolean(banner), rejectText: rejectBtn ? buttonText(rejectBtn) : "" },
      traps: lastTrapEntries.map((t, i) => ({ idx: i, kind: t.kind, label: t.label, severity: t.severity, text: t.text })),
    };
  }

  async function disarmTraps() {
    scanPageTraps();
    const consent = await rejectConsent({ auto: false });
    const disarmedCheckboxes = [];
    const remainingEntries = [];

    for (const entry of lastTrapEntries) {
      if (entry.kind === "pre_ticked" && entry.element && entry.element.isConnected) {
        const el = entry.element;
        if (el.checked === true) {
          el.checked = false;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        if (el.getAttribute("aria-checked") === "true") {
          el.setAttribute("aria-checked", "false");
          el.click();
        }
        const observedChecked = Boolean(el.checked === true || el.getAttribute("aria-checked") === "true");
        disarmedCheckboxes.push({
          text: entry.text,
          disarmed: !observedChecked,
          observedChecked,
        });
      } else {
        remainingEntries.push(entry);
      }
    }

    lastTrapEntries = remainingEntries;
    if (window.__webxOverlay) {
      if (remainingEntries.length) {
        window.__webxOverlay.render({
          trapBadges: remainingEntries.map((t) => ({
            element: t.element,
            label: t.label,
            severity: t.severity,
            category: t.kind,
            detail: t.text,
          })),
          reason: `Trap Shield disarmed ${disarmedCheckboxes.length} opt-in(s)`,
        });
      } else {
        window.__webxOverlay.destroy();
      }
    }

    const bannerAfter = findConsentBanner();
    const gpcActive = navigator.globalPrivacyControl === true;
    const gpcObservation = bannerAfter
      ? "Sec-GPC: 1 active; observed behavior: consent banner still displayed on page."
      : "Sec-GPC: 1 active; observed behavior: consent banner dismissed and no longer displayed.";

    return {
      ok: true,
      url: location.href,
      consentRejected: Boolean(consent && consent.rejected),
      consentMethod: (consent && consent.method) || "none",
      disarmedCheckboxes,
      remainingWarnings: remainingEntries.map((t) => ({ kind: t.kind, label: t.label, text: t.text })),
      gpcActive,
      gpcObservation,
    };
  }

  async function handleMessage(type, payload) {
    switch (type) {
      case "ping":
        return { ok: true, pong: true, url: location.href, top: TOP };
      case "a11y:snapshot":
        return { ok: true, snapshot: getAccessibilitySnapshot((payload && payload.limit) || 50) };
      case "a11y:waitSettle":
        return waitForPageSettle((payload && payload.timeoutMs) || 3000, (payload && payload.quietMs) || 300);
      case "a11y:act":
        return performAccessibilityAction(payload || {});
      case "a11y:heal":
        return healAccessibility();
      case "a11y:revert":
        return revertAccessibilityFixes();
      case "listing:extract":
        return { ok: true, cards: extractListingCards((payload && payload.maxCards) || 60) };
      case "search:detectQuery":
        return { ok: true, query: extractSearchQuery(), hasSearchBox: Boolean(findSearchInput()), url: location.href };
      case "search:autoSearch":
        return autoSearchOnPage((payload && payload.query) || "");
      case "search:renderBadges": {
        if (!window.__webxOverlay) return { ok: false, error: "Overlay script not loaded" };
        const p = payload || {};
        const badges = (p.cardBadges || [])
          .filter((b) => b && lastCardElements[b.cardIdx])
          .map((b) => ({ ...b, element: lastCardElements[b.cardIdx] }));
        const items = (p.items || []).map((it) => ({
          ...it,
          onJump: it.isCurrentTab && it.cardIdx !== undefined
            ? () => {
              const el = lastCardElements[it.cardIdx];
              if (el) {
                el.scrollIntoView({ behavior: "smooth", block: "center" });
                window.__webxOverlay.render({ ...(lastSearchOverlayPayload || {}), highlights: [{ element: el }] });
              }
            }
            : undefined,
        }));
        lastSearchOverlayPayload = {
          queryLabel: p.queryLabel || "",
          rankLabel: p.rankLabel || "",
          reason: p.reason || "",
          cardBadges: badges,
          items,
          highlights: p.highlightCardIdx !== undefined && lastCardElements[p.highlightCardIdx]
            ? [{ element: lastCardElements[p.highlightCardIdx] }]
            : [],
        };
        window.__webxOverlay.render(lastSearchOverlayPayload);
        return { ok: true, mounted: window.__webxOverlay.isMounted(), badgeCount: badges.length };
      }
      case "card:scrollAndHighlight": {
        const idx = payload && payload.cardIdx;
        const el = idx !== undefined ? lastCardElements[idx] : null;
        if (!el) return { ok: false, error: "Card element not found" };
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (window.__webxOverlay) {
          window.__webxOverlay.render({ ...(lastSearchOverlayPayload || {}), highlights: [{ element: el }] });
        }
        return { ok: true, scrolled: true };
      }
      case "overlay:render":
        if (window.__webxOverlay) {
          window.__webxOverlay.render(payload || {});
          return { ok: true, mounted: window.__webxOverlay.isMounted() };
        }
        return { ok: false, error: "Overlay script not loaded" };
      case "overlay:toggle":
        if (window.__webxOverlay && typeof window.__webxOverlay.toggle === "function") {
          return { ok: true, hidden: window.__webxOverlay.toggle(), mounted: window.__webxOverlay.isMounted() };
        }
        return { ok: false, error: "Overlay script not loaded" };
      case "overlay:restore":
        if (window.__webxOverlay && typeof window.__webxOverlay.restore === "function") {
          return { ok: true, restored: window.__webxOverlay.restore(), mounted: window.__webxOverlay.isMounted() };
        }
        return { ok: false, error: "Overlay script not loaded" };
      case "dryrun:simulate":
        if (window.__webxDryRun && typeof window.__webxDryRun.simulate === "function") {
          return { ok: true, state: await window.__webxDryRun.simulate(payload && payload.steps, payload || {}) };
        }
        return { ok: false, error: "Dry-Run module not loaded" };
      case "dryrun:execute_safe":
        if (window.__webxDryRun && typeof window.__webxDryRun.executeSafeSteps === "function") {
          return { ok: true, state: await window.__webxDryRun.executeSafeSteps() };
        }
        return { ok: false, error: "Dry-Run module not loaded" };
      case "dryrun:unlock_red":
        if (window.__webxDryRun && typeof window.__webxDryRun.unlockRedStep === "function") {
          return await window.__webxDryRun.unlockRedStep((payload && payload.guardianPin) || "");
        }
        return { ok: false, error: "Dry-Run module not loaded" };
      case "dryrun:abort":
        if (window.__webxDryRun && typeof window.__webxDryRun.abort === "function") {
          return { ok: true, state: await window.__webxDryRun.abort() };
        }
        return { ok: false, error: "Dry-Run module not loaded" };
      case "dryrun:state":
        if (window.__webxDryRun && typeof window.__webxDryRun.getState === "function") {
          return { ok: true, state: window.__webxDryRun.getState() };
        }
        return { ok: false, error: "Dry-Run module not loaded" };
      case "overlay:destroy":
        if (window.__webxOverlay) window.__webxOverlay.destroy();
        return { ok: true, mounted: false };
      case "page:scan":
        return scanPage();
      case "consent:reject": {
        const consent = await rejectConsent({ auto: false });
        return { ok: true, consent, url: location.href };
      }
      case "price:extract": {
        if (/login|signin|sign-in|captcha|challenge/i.test(location.href) || document.querySelector('input[type="password"]')) {
          return { ok: false, failureCategory: "login_or_captcha", error: "couldn't read: login or CAPTCHA gate detected." };
        }
        const capture = extractPrice();
        if (!capture) {
          return {
            ok: false,
            failureCategory: "no_price",
            error: "couldn't read: no product price found on this page.",
          };
        }
        if (payload && payload.highlight && capture._el) {
          highlightPriceElement(capture._el);
        }
        delete capture._el;
        return { ok: true, capture };
      }
      case "form:prepare":
        return prepareForm();
      case "form:fill": {
        const result = await fillForm(payload || {});
        return result;
      }
      case "form:submit": {
        const result = await submitForm();
        return result;
      }
      case "form:fillAndSubmit":
        return fillAndSubmit(payload || {});
      case "task:extractBlocks":
        return extractContentBlocks();
      case "task:highlightAnswer":
        return highlightTaskAnswer(payload || {});
      case "task:setFocusMode":
        return setTaskFocusMode(payload || {});
      case "form:inspectControls":
        return inspectAutopilotControls(payload || {});
      case "form:fillAutopilot":
        return fillAutopilotControls(payload || {});
      case "form:validateAutopilot":
        return validateAutopilotForm();
      case "form:submitAutopilot":
        return submitAutopilotForm(payload || {});
      case "trap:scan":
        return scanPageTraps();
      case "trap:disarm":
        return disarmTraps();
      case "explain:setMode":
        return setExplainMode(Boolean(payload && payload.enabled));
      case "explain:getState":
        return { ok: true, enabled: explainModeActive };
      case "brief:inspect":
        return inspectPageForBrief();
      case "context:detect": {
        return detectAmbientContext(Number((payload && payload.open_tab_count) || 1));
      }
      case "ambient:toggleVoice": {
        if (window.__webxOverlay && typeof window.__webxOverlay.toggleAmbientVoice === "function") {
          return { ok: true, active: window.__webxOverlay.toggleAmbientVoice() };
        }
        return { ok: false, error: "Overlay not ready" };
      }
      case "voice:hud_state": {
        if (window.__webxOverlay && typeof window.__webxOverlay.renderVoiceHud === "function") {
          return { ok: true, mounted: window.__webxOverlay.renderVoiceHud(payload || {}) };
        }
        return { ok: false, error: "Overlay not ready" };
      }
      case "context:showChapters": {
        if (!window.__webxOverlay || typeof window.__webxOverlay.renderChapterOverlay !== "function") {
          return { ok: false, error: "Overlay not ready" };
        }
        const shown = window.__webxOverlay.renderChapterOverlay(payload && payload.chapters ? payload.chapters : (payload || []));
        return { ok: true, shown };
      }
      case "context:destroyChapters": {
        if (window.__webxOverlay && typeof window.__webxOverlay.destroyChapterOverlay === "function") {
          window.__webxOverlay.destroyChapterOverlay();
        }
        return { ok: true };
      }
      case "context:showBadge": {
        if (!window.__webxOverlay || typeof window.__webxOverlay.renderContextBadge !== "function") {
          return { ok: false, error: "Overlay not ready" };
        }
        const shown = window.__webxOverlay.renderContextBadge(payload || {});
        return { ok: true, shown };
      }
      case "context:destroyBadge": {
        if (window.__webxOverlay && typeof window.__webxOverlay.destroyContextBadge === "function") {
          window.__webxOverlay.destroyContextBadge();
        }
        return { ok: true };
      }
      case "table:inspect": {
        const tables = extractPageTables();
        const selected = (payload && payload.index !== undefined) ? tables[payload.index] : tables[0];
        if (selected && window.__webxOverlay && typeof window.__webxOverlay.renderTableViewer === "function") {
          window.__webxOverlay.renderTableViewer(selected);
        }
        return { ok: true, count: tables.length, table: selected, tables };
      }
      case "overlay:destroy":
        if (window.__webxOverlay && typeof window.__webxOverlay.destroy === "function") {
          window.__webxOverlay.destroy();
        }
        return { ok: true };
      case "circle:start":
        if (window.__webxOverlay && typeof window.__webxOverlay.startCircleSearch === "function") {
          window.__webxOverlay.startCircleSearch({});
          return { ok: true };
        }
        return { ok: false, error: "Overlay not ready." };
      case "prereq:openGraph": {
        if (window.__webxPrereqGraph && typeof window.__webxPrereqGraph.openStandalone === "function") {
          const article = typeof extractCleanArticle === "function" ? extractCleanArticle() : null;
          const title = (article && article.title) || document.title || "Article";
          const text = (article && Array.isArray(article.paragraphs) && article.paragraphs.join(" "))
            || (document.body ? String(document.body.innerText || "").slice(0, 4500) : "");
          window.__webxPrereqGraph.openStandalone({ title, url: location.href, text });
          return { ok: true };
        }
        return { ok: false, error: "Prerequisite graph UI not ready." };
      }
      case "yt:action": {
        const act = String((payload && payload.action) || "subscribe").toLowerCase();
        const isVisibleEl = (el) => Boolean(el && el.isConnected && el.getClientRects().length > 0);
        const hasSignInPrompt = () => {
          const links = document.querySelectorAll(
            "#buttons a[href*='ServiceLogin'], tp-yt-paper-dialog a[href*='ServiceLogin'], ytd-modal-with-title-and-button-renderer a[href*='ServiceLogin']"
          );
          return Array.from(links).some((a) => isVisibleEl(a));
        };

        if (act === "like") {
          const likeBtn = Array.from(document.querySelectorAll(
            "like-button-view-model button, #segmented-like-button button, button[aria-label*='like this video' i]"
          )).find((b) => isVisibleEl(b));
          if (!likeBtn) {
            return { ok: false, spoken_reply: "Could not find the YouTube Like button on this page." };
          }
          if (likeBtn.getAttribute("aria-pressed") === "true") {
            return { ok: true, already: true, spoken_reply: "You already liked this video." };
          }
          if (hasSignInPrompt() && !document.querySelector("#avatar-btn")) {
            return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to like videos." };
          }
          likeBtn.click();
          await sleep(350);
          if (hasSignInPrompt() && likeBtn.getAttribute("aria-pressed") !== "true") {
            return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to like videos." };
          }
          if (likeBtn.getAttribute("aria-pressed") === "true") {
            return { ok: true, liked: true, spoken_reply: "Liked this video." };
          }
          return { ok: false, spoken_reply: "Could not confirm the Like button changed state." };
        }

        // Default: subscribe
        const subBtn = Array.from(document.querySelectorAll(
          "#owner #subscribe-button button, ytd-subscribe-button-renderer button, yt-subscribe-button-view-model button, button[aria-label^='Subscribe to']"
        )).find((b) => isVisibleEl(b));
        if (!subBtn) {
          return { ok: false, spoken_reply: "Could not find the YouTube Subscribe button on this page." };
        }
        const readBtnLabel = (b) => `${b.textContent || ""} ${b.getAttribute("aria-label") || ""}`.trim();
        const beforeLbl = readBtnLabel(subBtn);
        if (/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(beforeLbl)) {
          return { ok: true, already: true, spoken_reply: "You're already subscribed to this channel." };
        }
        if (hasSignInPrompt() && !document.querySelector("#avatar-btn")) {
          return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to subscribe." };
        }
        subBtn.click();
        await sleep(400);
        const afterLbl = readBtnLabel(subBtn);
        if (hasSignInPrompt() && !/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(afterLbl)) {
          return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to subscribe." };
        }
        const chEl = document.querySelector("#owner #channel-name a, ytd-channel-name #text, #channel-name a");
        const channelName = (chEl && chEl.textContent ? chEl.textContent.trim() : "");
        if (/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(afterLbl)) {
          return {
            ok: true,
            subscribed: true,
            channel: channelName,
            spoken_reply: channelName ? `Subscribed to ${channelName}.` : "Subscribed to this channel.",
          };
        }
        return { ok: false, spoken_reply: "Could not confirm subscription. Sign in to YouTube if prompted." };
      }
      case "skill:startRecord":
        skillRecordingActive = true;
        return { ok: true, recording: true };
      case "skill:stopRecord":
        skillRecordingActive = false;
        return { ok: true, recording: false };
      case "skill:execStep":
        return execSkillStep(payload || {});
      case "audio:play": {
        const dataUrl = payload && payload.dataUrl;
        if (!dataUrl || typeof Audio === "undefined") return { ok: false };
        try {
          const audio = new Audio(dataUrl);
          await audio.play();
          return { ok: true };
        } catch (_e) {
          return { ok: false };
        }
      }
      case "video:extractCaptions": {
        const video = document.querySelector("video");
        const isYouTube = /(?:youtube\.com\/(?:watch|shorts|embed)|youtu\.be\/)/i.test(location.href);
        if (!video && !isYouTube) return { ok: true, hasVideo: false, isYouTube: false, videoUrl: location.href, captions: [], transcriptSource: "none" };
        const captions = [];
        let transcriptSource = "none";

        // 1. <track> WebVTT cues (HTML5 <video> / lecture_fixture.html)
        if (video) {
          try {
            for (const track of Array.from(video.textTracks || [])) {
              if (track.mode === "disabled") track.mode = "hidden";
              for (const cue of Array.from(track.cues || [])) {
                const txt = clampText(cue.text || "", 260);
                if (txt) captions.push({ start: Number(cue.startTime || 0), text: txt });
              }
            }
          } catch (_e) { }
          if (!captions.length) {
            try {
              const trackEl = video.querySelector("track[src^='data:text/vtt']");
              if (trackEl) {
                const src = trackEl.getAttribute("src") || "";
                const comma = src.indexOf(",");
                if (comma >= 0) {
                  const vtt = decodeURIComponent(src.slice(comma + 1));
                  const blocks = vtt.split(/\r?\n\r?\n+/);
                  for (const blk of blocks) {
                    const lines = blk.trim().split(/\r?\n/);
                    const tsLine = lines.find((l) => l.includes("-->"));
                    if (!tsLine) continue;
                    const m = tsLine.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
                    if (!m) continue;
                    const sec = m[3] !== undefined
                      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
                      : Number(m[1]) * 60 + Number(m[2]);
                    const textLines = lines.slice(lines.indexOf(tsLine) + 1).join(" ").trim();
                    if (textLines) captions.push({ start: sec, text: textLines });
                  }
                }
              }
            } catch (_e) { }
          }
          if (captions.length) transcriptSource = "dom_track";
        }

        // 2. YouTube visible caption segments (.ytp-caption-segment)
        if (!captions.length) {
          try {
            const segs = Array.from(document.querySelectorAll(".ytp-caption-segment"));
            const joined = segs.map((el) => clampText(el.textContent || "", 120)).filter(Boolean).join(" ").trim();
            if (joined) {
              captions.push({ start: video ? Number(video.currentTime || 0) : 0, text: joined });
              transcriptSource = "dom_caption";
            }
          } catch (_e) { }
        }

        // 3. Video description / chapter timestamps (0:00, 02:15, 1:04:30)
        if (!captions.length) {
          try {
            const containers = Array.from(document.querySelectorAll(
              "#description, #structured-description, ytd-macro-markers-list-item-renderer, .chapters, .chapter, main"
            ));
            const rawText = containers.map((el) => el.innerText || el.textContent || "").join("\n");
            const seenTs = new Set();
            for (const line of rawText.split(/\r?\n/)) {
              const m = line.trim().match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—|]?\s*(.{2,140})$/);
              if (!m) continue;
              const parts = m[1].split(":").map((n) => Number(n));
              const sec = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
              if (seenTs.has(sec)) continue;
              seenTs.add(sec);
              captions.push({ start: sec, text: clampText(m[2], 160) });
              if (captions.length >= 24) break;
            }
            if (captions.length) transcriptSource = "dom_chapters";
          } catch (_e) { }
        }

        const rect = video ? video.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        const titleEl = document.querySelector("h1.ytd-watch-metadata, h1 yt-formatted-string, h1");
        return {
          ok: true,
          hasVideo: Boolean(video || isYouTube),
          isYouTube,
          videoTitle: clampText((titleEl && titleEl.textContent) || document.title || "", 120),
          videoUrl: location.href,
          duration: (video && Number.isFinite(video.duration)) ? Number(video.duration) : 0,
          transcriptSource,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          dpr: window.devicePixelRatio || 1,
          captions,
        };
      }
      case "video:seekAndPause": {
        const video = document.querySelector("video");
        if (!video) return { ok: false, error: "No <video> element found on page." };
        const ts = Math.max(0, Number((payload && payload.timestamp_sec) || 0));
        if (video.readyState < 1) {
          await new Promise((resolve) => {
            const done = () => resolve();
            video.addEventListener("loadedmetadata", done, { once: true });
            setTimeout(done, 1500);
          });
        }
        try {
          video.pause();
          if (Math.abs((video.currentTime || 0) - ts) > 0.25) {
            await new Promise((resolve) => {
              const done = () => resolve();
              video.addEventListener("seeked", done, { once: true });
              setTimeout(done, 600);
              video.currentTime = ts;
            });
          }
          video.scrollIntoView({ block: "center", behavior: "instant" });
        } catch (_e) { }
        if (window.__webxOverlay) {
          window.__webxOverlay.render({
            highlights: [{ element: video, label: `⏱ ${(payload && payload.formatted_time) || "Video"}` }],
          });
        }
        const rect = video.getBoundingClientRect();
        return {
          ok: true,
          currentTime: video.currentTime,
          paused: video.paused,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          dpr: window.devicePixelRatio || 1,
        };
      }
      case "youtube:clickFirstResult": {
        const candidates = Array.from(
          document.querySelectorAll("ytd-video-renderer a#video-title, ytd-rich-item-renderer a#video-title-link")
        );
        const picked = candidates.find((el) => {
          const href = el.getAttribute("href") || "";
          if (!href || href.includes("/shorts/")) return false;
          if (el.closest("ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer")) return false;
          return isVisible(el);
        }) || candidates.find((el) => Boolean(el.getAttribute("href")));
        if (!picked) {
          return { ok: false, error: "No YouTube video result found on page yet." };
        }
        const videoTitle = clampText(picked.getAttribute("title") || picked.textContent || "YouTube Video", 140);
        const href = picked.getAttribute("href") || "";
        const targetUrl = href.startsWith("http") ? href : new URL(href, location.origin).href;
        picked.scrollIntoView({ block: "center", behavior: "instant" });
        picked.click();
        return { ok: true, video_title: videoTitle, url: targetUrl };
      }
      case "video:playback": {
        const video = document.querySelector("video");
        if (!video) return { ok: false, error: "No <video> element found on this page." };
        const cmd = String((payload && payload.command) || "play").toLowerCase();
        if (cmd === "pause") {
          video.pause();
        } else {
          await video.play().catch(() => { });
        }
        return { ok: true, paused: video.paused, currentTime: video.currentTime };
      }
      case "page:scroll": {
        const dir = String((payload && payload.direction) || "down").toLowerCase();
        window.scrollBy({ top: dir === "up" ? -520 : 520, behavior: "smooth" });
        return { ok: true, direction: dir };
      }
      case "page:extractText": {
        const nd = window.__webxNarratedDiagram;
        const text = (nd && typeof nd.extractCleanContentText === "function")
          ? (nd.extractCleanContentText(6000) || extractReadablePageText(6000))
          : extractReadablePageText(6000);
        return { ok: true, title: clampText(document.title || "", 140), url: location.href, text };
      }
      case "skill:guideStep": {
        const step = (payload && payload.step) || {};
        const stepIndex = Number((payload && payload.stepIndex) || 0);
        const totalSteps = Number((payload && payload.totalSteps) || 1);
        let target = null;
        let healed = false;
        if (step.selector) {
          try { target = document.querySelector(step.selector); } catch (_e) { }
        }
        if (!target && step.fingerprint) {
          const all = Array.from(document.querySelectorAll("button, a, input, textarea, select, [role='button']"));
          const fpText = String(step.fingerprint.text || step.fingerprint.label || "").toLowerCase();
          target = all.find((el) => {
            if (!isVisible(el)) return false;
            const t = clampText(el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "", 80).toLowerCase();
            return fpText && t.includes(fpText);
          }) || null;
          if (target) healed = true;
        }
        if (!target) {
          return { ok: false, error: "Could not locate target element for guided step." };
        }
        target.scrollIntoView({ block: "center", behavior: "instant" });
        const label = clampText(
          (step.fingerprint && (step.fingerprint.text || step.fingerprint.label)) || step.fieldKey || step.type || "Interact",
          60
        );
        if (window.__webxOverlay && typeof window.__webxOverlay.renderSpotlightGuide === "function") {
          window.__webxOverlay.renderSpotlightGuide({ stepIndex, totalSteps, label, element: target, healed });
        }
        const completed = await new Promise((resolve) => {
          let done = false;
          const finish = (ok) => {
            if (done) return;
            done = true;
            target.removeEventListener("click", onAct, true);
            target.removeEventListener("change", onAct, true);
            window.removeEventListener("keydown", onKey, true);
            resolve(ok);
          };
          const onAct = () => finish(true);
          const onKey = (e) => {
            if (e.key === "Escape") {
              if (window.__webxOverlay) window.__webxOverlay.destroy();
              finish(false);
            }
          };
          target.addEventListener("click", onAct, true);
          target.addEventListener("change", onAct, true);
          window.addEventListener("keydown", onKey, true);
          setTimeout(() => finish(false), 45000);
        });
        if (!completed) return { ok: false, cancelled: true };
        if (window.__webxOverlay && stepIndex + 1 >= totalSteps) {
          window.__webxOverlay.destroy();
        }
        return { ok: true, completed: true, healed, label };
      }
      case "sp:toggleNumbers":
        return toggleNumberedClickMode();
      case "sp:clickNumber": {
        const requested = payload && payload.index !== undefined ? payload.index : (payload && payload.number);
        return triggerNumberedClick(Number(requested));
      }
      case "sp:toggleHopper":
        return toggleClipHopper();
      case "sp:unitPriceScan":
        return scanUnitPricesAndFees();
      case "sp:toggleComfort":
        return toggleComfortLens();
      case "tabs:extractRichItem":
        return extractRichCompareItem();
      case "prereq:openGraph": {
        if (window.__webxPrereqGraph && typeof window.__webxPrereqGraph.openStandalone === "function") {
          const article = typeof extractCleanArticle === "function" ? extractCleanArticle() : null;
          const title = (article && article.title) || document.title || "Article";
          const text = (article && Array.isArray(article.paragraphs) && article.paragraphs.join(" "))
            || (document.body ? String(document.body.innerText || "").slice(0, 4500) : "");
          window.__webxPrereqGraph.openStandalone({ title, url: location.href, text });
          return { ok: true };
        }
        return { ok: false, error: "Prerequisite graph UI not ready." };
      }
      case "yt:action": {
        const act = String((payload && payload.action) || "subscribe").toLowerCase();
        const isVisibleEl = (el) => Boolean(el && el.isConnected && el.getClientRects().length > 0);
        const hasSignInPrompt = () => {
          const links = document.querySelectorAll(
            "#buttons a[href*='ServiceLogin'], tp-yt-paper-dialog a[href*='ServiceLogin'], ytd-modal-with-title-and-button-renderer a[href*='ServiceLogin']"
          );
          return Array.from(links).some((a) => isVisibleEl(a));
        };

        if (act === "like") {
          const likeBtn = Array.from(document.querySelectorAll(
            "like-button-view-model button, #segmented-like-button button, button[aria-label*='like this video' i]"
          )).find((b) => isVisibleEl(b));
          if (!likeBtn) {
            return { ok: false, spoken_reply: "Could not find the YouTube Like button on this page." };
          }
          if (likeBtn.getAttribute("aria-pressed") === "true") {
            return { ok: true, already: true, spoken_reply: "You already liked this video." };
          }
          if (hasSignInPrompt() && !document.querySelector("#avatar-btn")) {
            return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to like videos." };
          }
          likeBtn.click();
          await sleep(350);
          if (hasSignInPrompt() && likeBtn.getAttribute("aria-pressed") !== "true") {
            return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to like videos." };
          }
          if (likeBtn.getAttribute("aria-pressed") === "true") {
            return { ok: true, liked: true, spoken_reply: "Liked this video." };
          }
          return { ok: false, spoken_reply: "Could not confirm the Like button changed state." };
        }

        // Default: subscribe
        const subBtn = Array.from(document.querySelectorAll(
          "#owner #subscribe-button button, ytd-subscribe-button-renderer button, yt-subscribe-button-view-model button, button[aria-label^='Subscribe to']"
        )).find((b) => isVisibleEl(b));
        if (!subBtn) {
          return { ok: false, spoken_reply: "Could not find the YouTube Subscribe button on this page." };
        }
        const readBtnLabel = (b) => `${b.textContent || ""} ${b.getAttribute("aria-label") || ""}`.trim();
        const beforeLbl = readBtnLabel(subBtn);
        if (/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(beforeLbl)) {
          return { ok: true, already: true, spoken_reply: "You're already subscribed to this channel." };
        }
        if (hasSignInPrompt() && !document.querySelector("#avatar-btn")) {
          return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to subscribe." };
        }
        subBtn.click();
        await sleep(400);
        const afterLbl = readBtnLabel(subBtn);
        if (hasSignInPrompt() && !/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(afterLbl)) {
          return { ok: false, needsSignIn: true, spoken_reply: "Sign in to YouTube first to subscribe." };
        }
        const chEl = document.querySelector("#owner #channel-name a, ytd-channel-name #text, #channel-name a");
        const channelName = (chEl && chEl.textContent ? chEl.textContent.trim() : "");
        if (/\b(?:subscribed|unsubscribe)\b|current setting is/i.test(afterLbl)) {
          return {
            ok: true,
            subscribed: true,
            channel: channelName,
            spoken_reply: channelName ? `Subscribed to ${channelName}.` : "Subscribed to this channel.",
          };
        }
        return { ok: false, spoken_reply: "Could not confirm subscription. Sign in to YouTube if prompted." };
      }
      case "webmcp:inspect":
        return inspectWebMcpAndReadiness();
      case "community:reload":
        await loadCommunityTrapRules();
        return { ok: true, count: communityTrapRules.length };
      default:
        return { ok: false, error: `Unknown content command: ${type}` };
    }
  }

  // --- Step 5: Cursor Explain & Smart Page Brief ---
  let explainModeActive = false;
  let explainAltHeld = false;
  let explainHoverTimer = null;
  let explainHideTimer = null;
  let explainInsideCard = false;
  let explainLastEl = null;

  function pickExplainTarget(raw) {
    if (!raw || !(raw instanceof Element)) return null;
    if (raw.closest && raw.closest("[data-wxh]")) return null;
    const interactive = raw.closest("a[href], button, [role='button'], input[type='submit'], input[type='button'], abbr");
    if (interactive && isVisible(interactive)) return interactive;
    // Tight inline wrapper (e.g. HN <span class="titleline"><a href="...">...</a></span>) -> resolve primary link
    const wrapper = raw.closest("span.titleline, .titleline, h1, h2, h3, h4, span, strong, em");
    if (wrapper && isVisible(wrapper)) {
      const links = wrapper.querySelectorAll("a[href]");
      if (links.length >= 1 && links.length <= 2 && isVisible(links[0])) {
        const wrapLen = clampText(wrapper.innerText || wrapper.textContent || "", 260).length;
        const linkLen = clampText(links[0].innerText || links[0].textContent || "", 260).length;
        if (linkLen > 0 && linkLen >= wrapLen * 0.45) {
          return links[0];
        }
      }
    }
    const inputEl = raw.closest("input, select, textarea");
    if (inputEl) return inputEl;
    const block = raw.closest("p, li, td, th, label, span, h1, h2, h3, h4");
    if (block && isVisible(block) && clampText(block.innerText || block.textContent || "", 20).length >= 2) {
      return block;
    }
    return null;
  }

  function clearExplainCard() {
    explainLastEl = null;
    if (window.__webxOverlay && typeof window.__webxOverlay.clearExplainTooltip === "function") {
      window.__webxOverlay.clearExplainTooltip();
    }
  }

  async function triggerExplainForElement(el) {
    if (!el || !el.isConnected) return;
    const tag = (el.tagName || "").toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    const inputType = (el.getAttribute("type") || "").toLowerCase();
    if (
      inputType === "password" ||
      el.matches?.('input[autocomplete*="cc-"], input[name*="password" i], input[name*="card" i], input[name*="cvv" i]')
    ) {
      clearExplainCard();
      return;
    }
    const form = el.closest ? el.closest("form") : null;
    const formContext = form ? (form.getAttribute("aria-label") || form.getAttribute("name") || form.getAttribute("id") || "") : "";
    const text = clampText(
      el.getAttribute("aria-label") || el.innerText || el.textContent || el.getAttribute("value") || el.getAttribute("title") || "",
      500
    );
    const href = tag === "a" ? (el.getAttribute("href") || "") : "";
    const titleAttr = el.getAttribute("title") || "";

    const isTier1Candidate = (tag === "a" && Boolean(href)) || tag === "button" || role === "button" || (tag === "input" && ["submit", "button", "reset"].includes(inputType));
    if (!isTier1Candidate && text.length > 36 && window.__webxOverlay && typeof window.__webxOverlay.setExplainTooltip === "function") {
      window.__webxOverlay.setExplainTooltip({
        element: el,
        typeLabel: "Clause Explain",
        line1: "Explaining…",
        line2: "Checking local model for plain-English summary.",
        risk: "info",
      });
    }

    const res = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            __webx: true,
            type: "explain:element",
            payload: { tag, role, text, href, formContext, titleAttr, inputType, pageUrl: location.href },
          },
          (reply) => resolve(reply || null)
        );
      } catch (_e) {
        resolve(null);
      }
    });
    if (!res || !res.ok || !res.explanation) return;
    if (!explainModeActive && !explainAltHeld) return;
    const ex = res.explanation;
    if (window.__webxOverlay && typeof window.__webxOverlay.setExplainTooltip === "function") {
      window.__webxOverlay.setExplainTooltip({
        element: el,
        typeLabel: ex.type_label,
        line1: ex.line1,
        line2: ex.line2,
        risk: ex.risk,
        cleanUrl: ex.clean_url,
        irreversible: Boolean(ex.irreversible),
        mismatchWarning: Boolean(ex.mismatch_warning),
        onCardEnter: () => {
          explainInsideCard = true;
          if (explainHideTimer) { clearTimeout(explainHideTimer); explainHideTimer = null; }
        },
        onCardLeave: () => {
          explainInsideCard = false;
          explainHideTimer = setTimeout(() => {
            if (!explainInsideCard) clearExplainCard();
          }, 220);
        },
      });
    }
  }

  function scheduleExplain(el, delayMs) {
    if (explainHoverTimer) clearTimeout(explainHoverTimer);
    if (explainHideTimer) { clearTimeout(explainHideTimer); explainHideTimer = null; }
    if (!el) return;
    explainHoverTimer = setTimeout(() => {
      explainHoverTimer = null;
      if (explainModeActive || explainAltHeld) {
        explainLastEl = el;
        triggerExplainForElement(el);
      }
    }, delayMs);
  }

  function setExplainMode(enabled) {
    explainModeActive = Boolean(enabled);
    if (!explainModeActive) {
      if (explainHoverTimer) { clearTimeout(explainHoverTimer); explainHoverTimer = null; }
      clearExplainCard();
    }
    return { ok: true, enabled: explainModeActive };
  }

  function extractAsin(url) {
    if (!url) return null;
    const m = url.match(/(?:\/dp\/|\/gp\/product\/|\/d\/|asin=)([A-Z0-9]{10})(?:[/?&#]|$)/i);
    return m ? m[1].toUpperCase() : null;
  }

  function supportsPriceHistory(url) {
    if (!url) return false;
    const host = (location && location.hostname ? location.hostname : "").toLowerCase();
    return /amazon\.(in|com|co\.uk|de|fr|it|es|ca|co\.jp)$/i.test(host) ||
      /flipkart\.com$/i.test(host) ||
      /myntra\.com$/i.test(host) ||
      /croma\.com$/i.test(host);
  }

  function extractPageTables(minRows = 3, minCols = 2) {
    const tables = [];
    const tableEls = document.querySelectorAll("table");
    let idx = 0;
    for (const table of tableEls) {
      if (!isVisible(table)) continue;
      const captionEl = table.querySelector("caption");
      const caption = captionEl ? clampText(captionEl.innerText || captionEl.textContent || "", 100) : "";

      let headers = [];
      const ths = table.querySelectorAll("thead th, thead td");
      if (ths.length) {
        headers = Array.from(ths).map(th => clampText(th.innerText || th.textContent || "", 80));
      } else {
        const firstTr = table.querySelector("tr");
        if (firstTr) {
          headers = Array.from(firstTr.querySelectorAll("th, td")).map(c => clampText(c.innerText || c.textContent || "", 80));
        }
      }

      let rowEls = table.querySelectorAll("tbody tr");
      if (!rowEls.length) {
        const allTrs = Array.from(table.querySelectorAll("tr"));
        rowEls = headers.length && allTrs.length > 1 ? allTrs.slice(1) : allTrs;
      }

      const rows = [];
      for (const tr of rowEls) {
        const cells = Array.from(tr.querySelectorAll("td, th")).map(td => clampText(td.innerText || td.textContent || "", 120));
        if (cells.length && cells.some(c => c.length > 0)) {
          rows.push(cells);
        }
      }

      const maxCols = Math.max(headers.length, ...rows.map(r => r.length), 0);
      if (rows.length < minRows || maxCols < minCols) continue;

      while (headers.length < maxCols) {
        headers.push(`Column ${headers.length + 1}`);
      }
      const normRows = rows.map(r => {
        const copy = [...r];
        while (copy.length < maxCols) copy.push("");
        return copy.slice(0, maxCols);
      });

      // Find numeric columns and min cells
      const numericCols = [];
      const minCells = [];
      for (let c = 0; c < maxCols; c++) {
        const colVals = normRows.map(r => r[c]);
        const parsed = colVals.map(v => {
          if (!v) return null;
          const m = v.replace(/,/g, "").match(/[+-]?\d+(?:\.\d+)?/);
          return m ? parseFloat(m[0]) : null;
        });
        const validNums = parsed.filter(n => n !== null);
        const nonEmpty = colVals.filter(v => v.trim().length > 0).length;
        if (nonEmpty >= 2 && validNums.length >= (0.6 * nonEmpty)) {
          numericCols.push(c);
          const minVal = Math.min(...validNums);
          for (let r = 0; r < parsed.length; r++) {
            if (parsed[r] === minVal) {
              minCells.push({ row: r, col: c, value: normRows[r][c], num: minVal });
            }
          }
        }
      }

      // Convert to TSV and Markdown
      const tsv = [headers.join("\t"), ...normRows.map(r => r.join("\t"))].join("\n");
      const mdHeaders = "| " + headers.join(" | ") + " |";
      const mdSep = "| " + headers.map(() => "---").join(" | ") + " |";
      const mdRows = normRows.map(r => "| " + r.join(" | ") + " |").join("\n");
      const markdown = `${mdHeaders}\n${mdSep}\n${mdRows}`;

      idx++;
      tables.push({
        id: table.id || `table-${idx}`,
        caption,
        headers,
        rows: normRows,
        rowCount: normRows.length,
        colCount: maxCols,
        numericCols,
        minCells,
        tsv,
        markdown,
      });
    }
    return tables;
  }

  function inspectPageForBrief() {
    const listingSelectors = [
      "[data-component-type='s-search-result']",
      ".s-item",
      ".product-card",
      ".product-item",
      "[data-asin]",
      "article.product_pod",
    ];
    let listingCards = 0;
    for (const sel of listingSelectors) {
      const n = document.querySelectorAll(sel).length;
      if (n > listingCards) listingCards = n;
    }

    const formInfo = inspectAutopilotControls();
    const formFields = formInfo && Array.isArray(formInfo.controls) ? formInfo.controls.length : 0;

    const trapInfo = scanPageTraps({ silent: true });
    let traps = trapInfo && Array.isArray(trapInfo.traps) ? trapInfo.traps.length : 0;
    if (trapInfo && trapInfo.cookieBanner && trapInfo.cookieBanner.found && traps === 0) {
      traps = 1;
    }

    let unlabeledControls = 0;
    document.querySelectorAll("button, [role='button'], input:not([type='hidden'])").forEach((el) => {
      if (!isVisible(el)) return;
      const hasName = Boolean(
        clampText(el.innerText || el.textContent || "", 40) ||
        (el.getAttribute("aria-label") || "").trim() ||
        (el.getAttribute("title") || "").trim() ||
        (el.getAttribute("placeholder") || "").trim() ||
        (el.getAttribute("value") || "").trim()
      );
      if (!hasName) unlabeledControls += 1;
    });

    const h1El = document.querySelector("h1");
    const h1 = h1El ? clampText(h1El.innerText || h1El.textContent || "", 120) : "";
    const leadSentences = [];
    const blocks = document.querySelectorAll("main p, article p, p");
    for (const p of blocks) {
      if (!isVisible(p)) continue;
      const txt = clampText(p.innerText || p.textContent || "", 260);
      if (txt.length < 24) continue;
      const parts = txt.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length >= 18);
      for (const s of parts) {
        if (leadSentences.length < 3) leadSentences.push(s.trim());
      }
      if (leadSentences.length >= 3) break;
    }
    const bodyText = clampText((document.body && document.body.innerText) || "", 2000);
    const hasPrice = /(?:\$|€|£|₹)\s*\d[\d,]*(?:\.\d{2})?/.test(bodyText);
    const pageTables = extractPageTables();
    const tableRows = pageTables.length ? pageTables[0].rowCount : 0;
    const hasPriceHistory = supportsPriceHistory(location.href) || (hasPrice && /(amazon|flipkart|myntra|croma)/i.test(location.href));
    const asin = extractAsin(location.href);

    return {
      ok: true,
      url: location.href,
      title: document.title || "",
      h1,
      leadSentences,
      hasPrice,
      hasPriceHistory,
      hasVideo: Boolean(document.querySelector("video") || /(?:youtube\.com\/(?:watch|shorts|embed)|youtu\.be\/)/i.test(location.href)),
      asin,
      tableCount: pageTables.length,
      tableRows,
      tables: pageTables,
      counts: {
        listing_cards: listingCards,
        form_fields: formFields,
        traps,
        unlabeled_controls: unlabeledControls,
        table_rows: tableRows,
        has_price_history: hasPriceHistory ? 1 : 0,
      },
    };
  }

  // --- Step 6: Teach-It-Once Skill Recording & Self-Healing Execution ---
  let skillRecordingActive = false;
  const skillInputTimers = new WeakMap();

  function emitRecordedSkillEvent(action, el, value = "") {
    if (!skillRecordingActive || !el || !(el instanceof Element)) return;
    if (el.closest && el.closest("[data-wxh]")) return;
    const fp = fingerprintElement(el);
    if (!fp) return;
    const sensitive = isSensitiveControl(el);
    try {
      chrome.runtime.sendMessage({
        __webx: true,
        type: "skill:recordEvent",
        payload: {
          action,
          fingerprint: fp,
          value: sensitive ? "" : String(value == null ? "" : value),
          isSensitive: sensitive,
          url: location.href,
        },
      });
    } catch (_e) { }
  }

  function findDirectByFingerprint(fp) {
    if (!fp || !fp.attrs) return null;
    if (fp.attrs.id) {
      const byId = document.getElementById(fp.attrs.id);
      if (byId && isVisible(byId)) {
        const tagOk = !fp.tag || byId.tagName.toLowerCase() === fp.tag;
        const txt = clampText(byId.innerText || byId.value || "", 100);
        const textOk = !fp.text || txt === fp.text;
        if (tagOk && textOk) return byId;
      }
      return null;
    }
    if (fp.attrs.name) {
      try {
        const byName = document.querySelector(`${fp.tag || "*"}[name="${CSS.escape(fp.attrs.name)}"]`);
        if (byName && isVisible(byName)) return byName;
      } catch (_e) { }
    }
    return null;
  }

  function execSkillStep(payload = {}) {
    const step = payload.step || {};
    const fp = step.fingerprint || {};
    const resolvedValue = payload.resolvedValue;

    let el = findDirectByFingerprint(fp);
    let healed = false;
    let healedScore = 1.0;

    if (!el) {
      // Invoke E3 semantic relocation
      const nodes = document.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="textbox"]');
      let best = null;
      let bestScore = 0;
      for (const cand of nodes) {
        if (!isVisible(cand)) continue;
        let score = 0;
        const role = cand.getAttribute("role") || cand.tagName.toLowerCase();
        if (role === fp.role) score += 0.2;
        if (cand.tagName.toLowerCase() === fp.tag) score += 0.1;
        const name = clampText(cand.getAttribute("aria-label") || cand.getAttribute("placeholder") || cand.getAttribute("name") || "", 100).toLowerCase();
        if (fp.name && name && (name === fp.name.toLowerCase() || name.includes(fp.name.toLowerCase()))) score += 0.3;
        const text = clampText(cand.innerText || cand.value || "", 100).toLowerCase();
        if (fp.text && text && (text === fp.text.toLowerCase() || text.includes(fp.text.toLowerCase()))) score += 0.25;
        for (const [k, v] of Object.entries(fp.attrs || {})) {
          if (v && cand.getAttribute(k) === v) { score += 0.15; break; }
        }
        const prev = cand.previousElementSibling ? clampText(cand.previousElementSibling.innerText || "", 60) : "";
        if (fp.neighbors && fp.neighbors.length && prev && fp.neighbors.includes(prev)) score += 0.1;
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      if (best && bestScore >= 0.45) {
        el = best;
        healed = true;
        healedScore = Number(bestScore.toFixed(2));
      }
    }

    if (!el) {
      return { ok: false, error: `Could not relocate target "${step.label || fp.name || fp.text || "element"}" safely.` };
    }

    if (healed && window.__webxOverlay) {
      window.__webxOverlay.render({
        healedHighlights: [{ element: el, label: "✓ Healed via semantic fingerprint" }],
        reason: `Healed "${step.label || fp.name || fp.text}" (${healedScore})`,
      });
    }

    const action = step.action || "click";
    if (action === "input" || action === "change") {
      if (isSensitiveControl(el)) {
        return { ok: true, skippedSensitive: true, healed, healedScore };
      }
      const valStr = String(resolvedValue == null ? "" : resolvedValue);
      if (el.tagName.toLowerCase() === "select") {
        const lower = valStr.toLowerCase();
        const opt = Array.from(el.options).find(
          (o) => String(o.value || "").toLowerCase() === lower || String(o.text || "").toLowerCase().includes(lower)
        );
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
      } else {
        setFieldValue(el, valStr);
      }
      const observed = String(el.value || "");
      return {
        ok: true,
        verified: observed === valStr || (el.tagName.toLowerCase() === "select" && observed.length > 0),
        observedValue: observed,
        healed,
        healedScore,
        originalSelector: (fp.attrs && fp.attrs.id) ? `#${fp.attrs.id}` : (fp.domPath || fp.tag),
      };
    }

    // Click action
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.click();
    return {
      ok: true,
      verified: true,
      healed,
      healedScore,
      originalSelector: (fp.attrs && fp.attrs.id) ? `#${fp.attrs.id}` : (fp.domPath || fp.tag),
    };
  }

  if (TOP) {
    document.addEventListener("click", (e) => {
      if (!skillRecordingActive) return;
      const target = e.target && e.target.closest ? e.target.closest("button, a, [role='button'], input[type='submit'], input[type='button']") : null;
      if (target) emitRecordedSkillEvent("click", target, "");
    }, true);

    document.addEventListener("input", (e) => {
      if (!skillRecordingActive) return;
      const el = e.target;
      if (!el || !el.matches || !el.matches("input, textarea")) return;
      const itype = (el.getAttribute("type") || "text").toLowerCase();
      if (["submit", "button", "reset", "checkbox", "radio", "file", "hidden"].includes(itype)) return;
      const prevTimer = skillInputTimers.get(el);
      if (prevTimer) clearTimeout(prevTimer);
      skillInputTimers.set(el, setTimeout(() => {
        emitRecordedSkillEvent("input", el, isSensitiveControl(el) ? "" : el.value);
      }, 150));
    }, true);

    document.addEventListener("change", (e) => {
      if (!skillRecordingActive) return;
      const el = e.target;
      if (!el || !el.matches || !el.matches("select, input[type='checkbox'], input[type='radio'], input, textarea")) return;
      emitRecordedSkillEvent(el.tagName.toLowerCase() === "select" ? "change" : "input", el, isSensitiveControl(el) ? "" : el.value);
    }, true);
  }

  if (TOP) {
    window.addEventListener("keydown", (e) => {
      if (e.key === "Alt") explainAltHeld = true;
      if (e.key === "Escape") {
        if (explainHoverTimer) { clearTimeout(explainHoverTimer); explainHoverTimer = null; }
        clearExplainCard();
      }
    }, true);
    window.addEventListener("keyup", (e) => {
      if (e.key === "Alt") {
        explainAltHeld = false;
        if (!explainModeActive) {
          if (explainHoverTimer) { clearTimeout(explainHoverTimer); explainHoverTimer = null; }
          clearExplainCard();
        }
      }
    }, true);
    document.addEventListener("mouseover", (e) => {
      if (!explainModeActive && !explainAltHeld) return;
      const target = pickExplainTarget(e.target);
      if (!target) return;
      if (target === explainLastEl) return;
      scheduleExplain(target, explainModeActive ? 80 : 350);
    }, true);
    document.addEventListener("mousemove", (e) => {
      if (!explainModeActive && !explainAltHeld) return;
      const target = pickExplainTarget(e.target);
      if (!target || target === explainLastEl) return;
      scheduleExplain(target, explainModeActive ? 80 : 350);
    }, true);
    document.addEventListener("mouseout", (e) => {
      if (!explainModeActive && !explainAltHeld) return;
      if (!explainLastEl) return;
      if (e.target === explainLastEl || (explainLastEl.contains && explainLastEl.contains(e.target))) {
        if (explainHideTimer) clearTimeout(explainHideTimer);
        explainHideTimer = setTimeout(() => {
          if (!explainInsideCard) clearExplainCard();
        }, 250);
      }
    }, true);
    document.addEventListener("focusin", (e) => {
      if (!explainModeActive) return;
      const target = pickExplainTarget(e.target);
      if (target) triggerExplainForElement(target);
    }, true);
  }

  if (TOP) {
    try {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.__webx !== true) return false;
        Promise.resolve()
          .then(() => handleMessage(message.type, message.payload || {}))
          .then((result) => sendResponse(result || { ok: true }))
          .catch((error) => {
            log("error", `Command ${message.type} failed`, error);
            sendResponse({ ok: false, error: messageOf(error) });
          });
        return true;
      });
    } catch (error) {
      log("error", "Message listener could not start", error);
    }
  } else {
    const frameFormMessages = new Set([
      "ping",
      "form:inspectControls",
      "form:fillAutopilot",
      "form:validateAutopilot",
      "form:submitAutopilot",
    ]);
    try {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.__webx !== true || !frameFormMessages.has(message.type)) return false;
        Promise.resolve()
          .then(() => handleMessage(message.type, message.payload || {}))
          .then((result) => sendResponse(result || { ok: true }))
          .catch((error) => {
            log("error", `Command ${message.type} failed`, error);
            sendResponse({ ok: false, error: messageOf(error) });
          });
        return true;
      });
    } catch (error) {
      log("error", "Form message listener could not start", error);
    }
  }

  (async () => {
    await loadSettings();
    startConsentSentinel();
    log("info", `Ready on ${location.href}`);
  })();

  // --- Everyday Superpowers (Link Peek, Clip Hopper, Numbered Click, Unit-Price X-Ray, Comfort Lens) ---
  let communityTrapRules = [];
  async function loadCommunityTrapRules() {
    try {
      const res = await chrome.storage.local.get("webxCommunityTrapRules");
      communityTrapRules = Array.isArray(res && res.webxCommunityTrapRules) ? res.webxCommunityTrapRules : [];
    } catch (_e) {
      communityTrapRules = [];
    }
  }
  loadCommunityTrapRules();

  function inspectWebMcpAndReadiness() {
    const hasModelContext = typeof navigator !== "undefined" && "modelContext" in navigator;
    const nativeEls = Array.from(document.querySelectorAll("[toolname]"));
    const nativeTools = nativeEls.map((el) => ({
      name: el.getAttribute("toolname") || "tool",
      description: el.getAttribute("tooldescription") || el.getAttribute("aria-label") || "Native WebMCP tool",
      inputSchema: { type: "object", properties: {}, required: [] },
    }));
    const forms = Array.from(document.querySelectorAll("form")).slice(0, 6).map((f, idx) => {
      const fields = Array.from(f.querySelectorAll("input, select, textarea")).slice(0, 12).map((inp) => ({
        name: inp.name || inp.id || inp.placeholder || `field_${idx}`,
        type: inp.type || "text",
        placeholder: inp.placeholder || "",
        required: Boolean(inp.required),
      }));
      const isSearch = Boolean(f.querySelector("input[type='search'], input[name*='search' i], input[placeholder*='search' i]"));
      return { name: f.getAttribute("name") || f.id || `form_${idx + 1}`, label: f.getAttribute("aria-label") || "", is_search: isSearch, fields };
    });
    const buttons = Array.from(document.querySelectorAll("button, input[type='submit'], [role='button']"))
      .filter((b) => isVisible(b))
      .slice(0, 8)
      .map((b) => ({ label: clampText(b.innerText || b.textContent || b.value || b.getAttribute("aria-label") || "", 50) }))
      .filter((b) => b.label);
    const unlabeledControls = Array.from(document.querySelectorAll("button, input:not([type='hidden']), a[href]"))
      .filter((el) => isVisible(el) && !clampText(el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "", 40))
      .length;
    return {
      ok: true,
      title: document.title || location.hostname,
      has_model_context: hasModelContext,
      native_tools: nativeTools,
      forms,
      buttons,
      unlabeled_controls: unlabeledControls,
      trap_count: lastTrapEntries.length,
    };
  }

  let hoveredLinkEl = null;
  let lastPointerPos = { x: 40, y: 80 };
  let lastFocusedInputEl = null;
  let numberedTargets = [];
  let numberedActive = false;
  let numberedDigits = "";

  function isEditableElement(el) {
    if (!el || !(el instanceof Element)) return false;
    const tag = (el.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
  }

  function extractClipChips(text) {
    const s = String(text || "");
    const chips = [];
    const add = (type, m) => { if (m) chips.push({ type, value: m[0] }); };
    add("Email", s.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/));
    add("IFSC", s.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/));
    add("Order ID", s.match(/\b(?:ORD|INV|TXN|REF|AWB)[-_#]?[A-Z0-9]{4,16}\b/i));
    add("Phone", s.match(/(?:\+91[\s-]?)?[6-9]\d{9}\b/));
    add("Date", s.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/));
    add("Amount", s.match(/(?:₹|Rs\.?|\$|€)\s*[\d,]+(?:\.\d{1,2})?/i));
    return chips;
  }

  async function getHopperItems() {
    try {
      const res = await chrome.storage.local.get("webx_clip_hopper");
      return Array.isArray(res && res.webx_clip_hopper) ? res.webx_clip_hopper : [];
    } catch (_e) {
      return [];
    }
  }

  async function saveHopperItems(items) {
    try {
      await chrome.storage.local.set({ webx_clip_hopper: items.slice(0, 12) });
    } catch (_e) { }
  }

  async function renderHopperUi() {
    if (!window.__webxSuperpowersUI) return;
    const items = await getHopperItems();
    window.__webxSuperpowersUI.showHopper(items, {
      onStack: async () => {
        const sel = String(window.getSelection ? window.getSelection().toString() : "").trim();
        if (!sel) return;
        const cur = await getHopperItems();
        cur.unshift({ text: sel.slice(0, 600), chips: extractClipChips(sel), savedAt: Date.now() });
        await saveHopperItems(cur);
        renderHopperUi();
      },
      onPaste: async (idx) => {
        const cur = await getHopperItems();
        const item = cur[idx];
        if (!item) return;
        const target = lastFocusedInputEl && lastFocusedInputEl.isConnected ? lastFocusedInputEl : document.querySelector("input:not([type='password']):not([type='hidden']), textarea");
        if (target && isEditableElement(target)) {
          const tType = (target.getAttribute("type") || "").toLowerCase();
          const tName = `${target.name || ""} ${target.id || ""} ${target.placeholder || ""}`.toLowerCase();
          if (tType === "password" || /\b(password|passwd|cvv|csc|cardnumber|cc-number)\b/.test(tName)) {
            return;
          }
          target.focus();
          target.value = item.text;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
          cur.splice(idx, 1);
          await saveHopperItems(cur);
          renderHopperUi();
        }
      },
      onRemove: async (idx) => {
        const cur = await getHopperItems();
        cur.splice(idx, 1);
        await saveHopperItems(cur);
        renderHopperUi();
      },
    });
  }

  async function toggleClipHopper() {
    if (!window.__webxSuperpowersUI) return { ok: false };
    const sel = String(window.getSelection ? window.getSelection().toString() : "").trim();
    if (sel) {
      const cur = await getHopperItems();
      cur.unshift({ text: sel.slice(0, 600), chips: extractClipChips(sel), savedAt: Date.now() });
      await saveHopperItems(cur);
      await renderHopperUi();
      return { ok: true, stacked: true, open: true };
    }
    if (window.__webxSuperpowersUI.isHopperOpen()) {
      window.__webxSuperpowersUI.clearHopper();
      return { ok: true, open: false };
    }
    await renderHopperUi();
    return { ok: true, open: true };
  }

  function toggleNumberedClickMode() {
    if (!window.__webxSuperpowersUI) return { ok: false };
    if (numberedActive) {
      numberedActive = false;
      numberedTargets = [];
      numberedDigits = "";
      window.__webxSuperpowersUI.clearClickNumbers();
      return { ok: true, active: false, count: 0 };
    }
    const all = Array.from(document.querySelectorAll("a[href], button, input:not([type='hidden']), select, [role='button']"));
    numberedTargets = all.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4 && r.bottom >= 0 && r.top <= window.innerHeight;
    }).slice(0, 48);
    numberedActive = true;
    numberedDigits = "";
    window.__webxSuperpowersUI.showClickNumbers(numberedTargets, "", () => {
      numberedActive = false;
      numberedTargets = [];
      numberedDigits = "";
    });
    return { ok: true, active: true, count: numberedTargets.length };
  }

  function numberedClickPolicyDecision(target, label) {
    const role = String(target.getAttribute("role") || target.tagName || "").toLowerCase();
    const type = String(target.getAttribute("type") || "").toLowerCase();
    if (window.WebxPolicy && typeof window.WebxPolicy.PolicyGate === "function") {
      const gate = new window.WebxPolicy.PolicyGate();
      return gate.evaluate({
        action: "click",
        targetOrigin: location.origin,
        targetRole: role,
        targetName: label,
        targetType: type,
        source: "user_plan",
      });
    }
    // Conservative fallback if policy.js failed to load.
    const irreversible = /\b(pay|purchase|checkout|place\s+order|buy(?:\s+now)?|submit|confirm\s+(?:order|payment)|delete|remove|send|login|log\s+in|sign\s+in)\b/i.test(label);
    return irreversible
      ? { decision: "needs_approval", matched_rule: "irreversible_action_fallback", reason: `Needs your approval (!): irreversible action "${label}".` }
      : { decision: "allow", matched_rule: "fallback_allow", reason: "Allowed." };
  }

  function triggerNumberedClick(num, labelHint = "") {
    if (!numberedActive) toggleNumberedClickMode();
    const rawNum = Number(num);
    // Support both 0-based index 0 (maps to 0) and 1-based UI badge numbers (1..N -> 0..N-1)
    const idx = rawNum === 0 ? 0 : rawNum - 1;
    let target = (Number.isInteger(idx) && idx >= 0 && idx < numberedTargets.length) ? numberedTargets[idx] : null;
    if (!target && labelHint && window.__webxTargetResolver) {
      const freshMap = window.__webxTargetResolver.buildElementMap(document, isVisible, 80);
      const res = window.__webxTargetResolver.resolveElementFromMap(freshMap, { index: rawNum, targetName: labelHint }, location.href);
      if (res.ok) target = res.el;
    }
    numberedActive = false;
    numberedDigits = "";
    if (window.__webxSuperpowersUI) window.__webxSuperpowersUI.clearClickNumbers();
    if (!target) {
      const first5 = numberedTargets.slice(0, 5).map((el) => String(el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim());
      return {
        ok: false,
        error: `Target #${num} not found (snapshot_size=${numberedTargets.length}, url=${location.href}, first_5_labels=[${first5.join(" | ")}])`,
        index: num,
        snapshot_size: numberedTargets.length,
        url: location.href,
        first_5_labels: first5,
      };
    }
    const label = String(target.innerText || target.textContent || target.value || target.getAttribute("aria-label") || target.getAttribute("title") || "").replace(/\s+/g, " ").trim();
    const decision = numberedClickPolicyDecision(target, label);
    if (decision.decision !== "allow") {
      const error = decision.decision === "block"
        ? decision.reason
        : `Policy Gate paused irreversible action: "${label}" — needs your approval.`;
      if (window.__webxSuperpowersUI && typeof window.__webxSuperpowersUI.showNotice === "function") {
        window.__webxSuperpowersUI.showNotice(error, 4200);
      }
      return {
        ok: false,
        blockedByPolicy: true,
        decision: decision.decision,
        matchedRule: decision.matched_rule,
        label,
        error,
      };
    }
    target.focus();
    target.click();
    return { ok: true, clicked: num, label };
  }

  function extractRichCompareItem() {
  const host = (location.hostname || "").toLowerCase().replace(/^www\./, "");
  const siteMap = {
    "amazon.in": "Amazon.in",
    "amazon.com": "Amazon.com",
    "flipkart.com": "Flipkart",
    "croma.com": "Croma",
    "reliancedigital.in": "Reliance Digital",
    "vijaysales.com": "Vijay Sales",
    "myntra.com": "Myntra",
    "tatacliq.com": "Tata CLiQ",
  };
  const site = siteMap[host] || (host.split(".")[0] ? host.split(".")[0].replace(/^./, (c) => c.toUpperCase()) : "Web");

  let ldProduct = null;
  const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const sc of ldScripts) {
    try {
      const parsed = JSON.parse(sc.textContent || "null");
      const list = Array.isArray(parsed) ? parsed : (parsed && parsed["@graph"] ? parsed["@graph"] : [parsed]);
      for (const node of list) {
        if (node && String(node["@type"] || "").toLowerCase().includes("product")) {
          ldProduct = node;
          break;
        }
      }
      if (ldProduct) break;
    } catch (_e) { }
  }

  const titleEl = document.querySelector("#productTitle, h1[class*='title'], h1[class*='Title'], h1");
  const title = String(
    (ldProduct && ldProduct.name) ||
    (titleEl && titleEl.textContent) ||
    document.title ||
    "Untitled"
  ).replace(/\s+/g, " ").trim().slice(0, 140);

  const imgEl = document.querySelector("#landingImage, img[data-old-hires], meta[property='og:image']");
  let imageUrl = "";
  if (ldProduct && ldProduct.image) {
    imageUrl = Array.isArray(ldProduct.image) ? String(ldProduct.image[0] || "") : String(ldProduct.image.url || ldProduct.image || "");
  } else if (imgEl) {
    imageUrl = imgEl.getAttribute("content") || imgEl.getAttribute("src") || "";
  }

  const bodyText = document.body ? String(document.body.innerText || "").slice(0, 12000) : "";
  const offers = ldProduct && (Array.isArray(ldProduct.offers) ? ldProduct.offers[0] : ldProduct.offers);
  let priceNum = offers && offers.price ? Number(String(offers.price).replace(/[^\d.]/g, "")) : 0;
  let priceStr = "";
  const priceSel = document.querySelector(
    ".a-price .a-offscreen, ._30jeq3._16Jk6d, .Nx9bqj.CxhGGd, [data-testid='price'], .pdp-price strong, .price"
  );
  if (priceSel && priceSel.textContent) {
    priceStr = priceSel.textContent.replace(/\s+/g, " ").trim();
    if (!priceNum) priceNum = Number(priceStr.replace(/[^\d.]/g, "")) || 0;
  }
  if (!priceStr && priceNum > 0) {
    const cur = (offers && offers.priceCurrency) || (host.endsWith(".in") ? "₹" : "$");
    priceStr = `${cur === "INR" ? "₹" : (cur === "USD" ? "$" : cur)}${priceNum.toLocaleString("en-IN")}`;
  }
  if (!priceStr) {
    const pm = bodyText.match(/(?:₹|Rs\.?|\$)\s?([\d,]+(?:\.\d{1,2})?)/);
    if (pm) {
      priceStr = pm[0].trim();
      priceNum = Number(pm[1].replace(/,/g, "")) || 0;
    }
  }

  let mrp = "";
  const mrpEl = document.querySelector(".a-text-price .a-offscreen, .yRaY8j.A6+E6v, ._3I9_wc._2p6lqe, .mrp, s, del");
  if (mrpEl && mrpEl.textContent) mrp = mrpEl.textContent.trim().slice(0, 24);

  const discM = bodyText.match(/(\d{1,2})\s*%\s*off/i);
  const discountPct = discM ? Number(discM[1]) : 0;

  const feeM = bodyText.match(/(?:delivery|installation|shipping|convenience)\s*(?:fee|charge)s?[:\s]*(?:₹|Rs\.?|\$)\s?([\d,]+)/i);
  const extraFees = feeM ? feeM[0].trim().slice(0, 40) : "";

  const agg = ldProduct && ldProduct.aggregateRating;
  let rating = agg && agg.ratingValue ? Number(agg.ratingValue) : 0;
  let reviewCount = agg && (agg.reviewCount || agg.ratingCount) ? Number(String(agg.reviewCount || agg.ratingCount).replace(/[^\d]/g, "")) : 0;
  if (!rating) {
    const rm = bodyText.match(/\b([1-4]\.\d|5\.0)\s*(?:out of 5|\/\s*5|\u2605)/i);
    if (rm) rating = Number(rm[1]);
  }
  if (!reviewCount) {
    const rcm = bodyText.match(/([\d,]+)\s*(?:ratings?|reviews?)/i);
    if (rcm) reviewCount = Number(rcm[1].replace(/,/g, "")) || 0;
  }

  const keySpecs = {};
  if (ldProduct && ldProduct.brand) {
    keySpecs.Brand = String(ldProduct.brand.name || ldProduct.brand).slice(0, 40);
  }
  const rows = document.querySelectorAll("table tr, #productDetails_techSpec_section_1 tr, ._14cfVK tr, .WJdYP6 tr, dl");
  for (const row of rows) {
    if (Object.keys(keySpecs).length >= 8) break;
    const cells = row.querySelectorAll("th, td, dt, dd");
    if (cells.length >= 2) {
      const k = cells[0].textContent.replace(/\s+/g, " ").trim().slice(0, 36);
      const v = cells[1].textContent.replace(/\s+/g, " ").trim().slice(0, 64);
      if (k && v && k !== v && !keySpecs[k]) keySpecs[k] = v;
    }
  }
  if (Object.keys(keySpecs).length < 4) {
    const bullets = document.querySelectorAll("#feature-bullets li, ._21Ahn-, .xFVion li, main li");
    for (const li of bullets) {
      if (Object.keys(keySpecs).length >= 7) break;
      const t = li.textContent.replace(/\s+/g, " ").trim();
      const colon = t.indexOf(":");
      if (colon > 2 && colon < 32 && t.length < 110) {
        const k = t.slice(0, colon).trim();
        const v = t.slice(colon + 1).trim();
        if (k && v && !keySpecs[k]) keySpecs[k] = v;
      }
    }
  }

  const low = `${title} ${bodyText.slice(0, 2000)}`.toLowerCase();
  const category = /refrigerator|fridge|frost free/.test(low)
    ? "Refrigerator"
    : (/washing machine|washer|front load|top load/.test(low)
      ? "Washing Machine"
      : (/laptop|macbook|thinkpad/.test(low)
        ? "Laptop"
        : (/smartphone|iphone|galaxy|5g/.test(low)
          ? "Smartphone"
          : (/headphone|earbud|airpods/.test(low) ? "Headphones" : (priceNum > 0 ? "General Product" : "Article/Plan")))));

  return {
    ok: true,
    site,
    title,
    url: location.href,
    image_url: imageUrl,
    price: priceStr || "—",
    price_num: priceNum,
    mrp,
    discount_pct: discountPct,
    extra_fees: extraFees,
    rating,
    review_count: reviewCount,
    category,
    key_specs: keySpecs,
  };
}

function scanUnitPricesAndFees() {
    if (!window.__webxSuperpowersUI) return { ok: false, count: 0 };
    const priceRe = /(₹|Rs\.?|INR|\$|€)\s*([\d,]+(?:\.\d{1,2})?)/i;
    const qtyRe = /(\d+(?:\.\d+)?)\s*(kg|g|ml|l|ltr|gb|tb|months?|mo)\b/i;
    const candidates = Array.from(document.querySelectorAll("article, li, tr, .product, .card, div, p"));
    const entries = [];
    const seenEls = new Set();
    for (const el of candidates) {
      if (el.children.length > 8) continue;
      const txt = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (txt.length < 6 || txt.length > 180) continue;
      const pm = txt.match(priceRe);
      const qm = txt.match(qtyRe);
      if (!pm || !qm) continue;
      const cur = /^(?:₹|rs|inr)/i.test(pm[1]) ? "₹" : pm[1];
      const price = parseFloat(pm[2].replace(/,/g, ""));
      const qty = parseFloat(qm[1]);
      if (!price || !qty) continue;
      const u = qm[2].toLowerCase();
      let label = "";
      if (u === "g") label = `${cur}${((price / qty) * 100).toFixed(1).replace(/\.0$/, "")} / 100g`;
      else if (u === "kg") label = `${cur}${((price / (qty * 1000)) * 100).toFixed(1).replace(/\.0$/, "")} / 100g`;
      else if (u === "ml") label = `${cur}${((price / qty) * 100).toFixed(1).replace(/\.0$/, "")} / 100ml`;
      else if (u === "l" || u === "ltr") label = `${cur}${((price / (qty * 1000)) * 100).toFixed(1).replace(/\.0$/, "")} / 100ml`;
      else if (u === "gb") label = `${cur}${(price / qty).toFixed(0)} / GB`;
      else if (u === "tb") label = `${cur}${(price / (qty * 1024)).toFixed(1)} / GB`;
      else if (u.startsWith("mo")) label = `${cur}${(price / qty).toFixed(0)} / mo`;
      if (label && !seenEls.has(el)) {
        seenEls.add(el);
        entries.push({ el, label });
      }
      if (entries.length >= 16) break;
    }
    window.__webxSuperpowersUI.showUnitPrices(entries);
    const bodyText = String((document.body && document.body.innerText) || "").slice(0, 12000);
    const feeMatches = [...bodyText.matchAll(/(convenience\s+fee|platform\s+fee|handling\s+fee|gst)\D{0,20}(₹|Rs\.?|\$|€)\s*([\d,]+(?:\.\d{1,2})?)/gi)];
    const fees = feeMatches.map((m) => ({ label: m[1].trim(), amount: parseFloat(m[3].replace(/,/g, "")) || 0 }));
    return { ok: true, count: entries.length, fees };
  }

  function toggleComfortLens() {
    if (!window.__webxSuperpowersUI) return { ok: false };
    if (window.__webxSuperpowersUI.isComfortOpen()) {
      window.__webxSuperpowersUI.clearComfortLens();
      return { ok: true, open: false };
    }
    const paras = extractReadableBlocks(180, 40000);
    window.__webxSuperpowersUI.showComfortLens({
      title: document.title || "Reader",
      paragraphs: paras.length ? paras : ["No article paragraphs detected."],
    });
    return { ok: true, open: true, paragraphs: paras.length };
  }

  if (TOP) {
    document.addEventListener("mousemove", (e) => {
      lastPointerPos = { x: e.clientX, y: e.clientY };
      const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      hoveredLinkEl = a && /^https?:\/\//i.test(a.href || "") ? a : null;
    }, { passive: true });

    document.addEventListener("focusin", (e) => {
      if (isEditableElement(e.target)) lastFocusedInputEl = e.target;
    }, true);

    document.addEventListener("keydown", async (e) => {
      if (e.key === "Escape") {
        if (window.__webxSuperpowersUI) {
          window.__webxSuperpowersUI.clearLinkPeek();
          window.__webxSuperpowersUI.clearClickNumbers();
          window.__webxSuperpowersUI.clearComfortLens();
        }
        numberedActive = false;
        numberedDigits = "";
        return;
      }

      if (e.altKey && e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleNumberedClickMode();
        return;
      }
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        toggleClipHopper();
        return;
      }

      if (numberedActive && !isEditableElement(e.target)) {
        if (/^[0-9]$/.test(e.key)) {
          e.preventDefault();
          numberedDigits += e.key;
          if (window.__webxSuperpowersUI) {
            window.__webxSuperpowersUI.showClickNumbers(numberedTargets, numberedDigits, () => {
              numberedActive = false;
              numberedDigits = "";
            });
          }
          return;
        }
        if (e.key === "Enter" && numberedDigits) {
          e.preventDefault();
          triggerNumberedClick(Number(numberedDigits));
          return;
        }
      }

      if (e.code === "Space" && hoveredLinkEl && !isEditableElement(e.target)) {
        e.preventDefault();
        const url = hoveredLinkEl.href;
        if (window.__webxSuperpowersUI) {
          window.__webxSuperpowersUI.showLinkPeek({ title: hoveredLinkEl.textContent.trim() || url, bullets: ["Loading preview…"] }, lastPointerPos);
        }
        chrome.runtime.sendMessage({ __webx: true, type: "link:peek", payload: { url } }, (res) => {
          if (window.__webxSuperpowersUI && res) {
            window.__webxSuperpowersUI.showLinkPeek(res, lastPointerPos, {
              onOpen: (u) => window.open(u, "_blank", "noopener"),
            });
          }
        });
      }
    }, true);
  }

  // ── Clean Main-Article Extractor (Zero DOM Mutation) ───────────────────────
  function extractReadableBlocks(maxBlocks = 180, maxChars = 40000) {
    const root =
      document.querySelector("#mw-content-text .mw-parser-output") ||
      document.querySelector("article") ||
      document.querySelector("main") ||
      document.querySelector("[role='main']") ||
      document.body;
    if (!root) return [];

    const NOISE_SELECTOR = [
      "nav",
      "aside",
      "header",
      "footer",
      ".toc",
      "#toc",
      ".vector-toc",
      ".vector-header",
      ".mw-jump-link",
      ".mw-editsection",
      ".navbox",
      ".vertical-navbox",
      ".infobox",
      ".sidebar",
      ".reflist",
      ".references",
      ".interlanguage-link",
      "[role='navigation']",
      "sup.reference",
      "style",
      "script",
      "noscript",
      ".hatnote",
      ".thumb",
      "[aria-hidden='true']",
    ].join(", ");

    const chunks = [];
    let totalLen = 0;
    const blocks = root.querySelectorAll("h2, h3, p");
    for (const el of blocks) {
      if (el.closest(NOISE_SELECTOR)) continue;
      const isHeading = el.tagName === "H2" || el.tagName === "H3";
      const clone = el.cloneNode(true);
      clone.querySelectorAll("sup.reference, .mw-editsection, style, script").forEach((n) => n.remove());
      const txt = String(clone.innerText || clone.textContent || "").replace(/\[\d+\]|\[edit\]/g, "").replace(/\s+/g, " ").trim();
      if (!txt) continue;
      if (!isHeading && txt.length < 30) continue;
      chunks.push(txt);
      totalLen += txt.length + 1;
      if (chunks.length >= maxBlocks || totalLen >= maxChars) break;
    }
    return chunks;
  }

  function extractReadablePageText(maxChars = 6000) {
    const chunks = extractReadableBlocks(150, maxChars);
    if (!chunks.length) {
      const root = document.querySelector("#mw-content-text .mw-parser-output, article, main, [role='main']") || document.body;
      return clampText(String((root && root.innerText) || "").replace(/\s+/g, " ").trim(), maxChars);
    }
    return chunks.join("\n").slice(0, maxChars);
  }

  // ── Ambient On-Page Intelligence (Zero LLM, Zero Host DOM Mutation) ────────
  function isAmbientSkippedPage() {
    const href = String(location.href || "");
    if (!/^https?:\/\//i.test(href)) return true;
    if (/\/verify\.html(?:$|[?#])/i.test(href)) return true;
    return false;
  }

  function detectAmbientContext(openTabCount = 1) {
    const videoEl = document.querySelector("video");
    const isVideoHost = /(?:youtube\.com|youtu\.be|vimeo\.com|twitch\.tv)/i.test(location.hostname || "") ||
      /lecture_fixture\.html/i.test(location.href || "");
    const rawText = String((document.body && document.body.innerText) || "").slice(0, 12000);
    const priceMatches = rawText.match(/(?:₹|\$|€|£|Rs\.?)\s*\d[\d,]*(?:\.\d{1,2})?/g);
    const priceCount = priceMatches ? Math.min(priceMatches.length, 50) : 0;
    const wordCount = rawText.trim() ? rawText.trim().split(/\s+/).length : 0;
    const readMins = Math.max(1, Math.round(wordCount / 220));
    const isLongArticle = Boolean(document.querySelector("#mw-content-text")) || wordCount >= 1000;

    const vRect = videoEl ? videoEl.getBoundingClientRect() : null;
    const hasPrimaryVideo = Boolean(
      videoEl &&
      !isLongArticle &&
      vRect && vRect.width >= 400 && vRect.height >= 220 &&
      ((Number.isFinite(videoEl.duration) && videoEl.duration >= 60) || !videoEl.paused)
    );
    const hasVideo = Boolean(isVideoHost || hasPrimaryVideo);
    const hasCaptions = Boolean(
      document.querySelector("track[kind='captions'], track[kind='subtitles'], .ytp-subtitles-button[aria-pressed='true']") || isVideoHost
    );
    const titleEl = document.querySelector("h1.ytd-watch-metadata, h1 yt-formatted-string, h1");
    const videoTitle = hasVideo ? clampText((titleEl && titleEl.textContent) || document.title || "", 120) : "";

    const formFieldCount = document.querySelectorAll(
      "input:not([type='hidden']):not([type='submit']):not([type='button']), select, textarea"
    ).length;
    let trapCount = 0;
    try {
      const boxes = document.querySelectorAll("input[type='checkbox']");
      for (const cb of boxes) {
        const lbl = (cb.closest("label")?.textContent || cb.parentElement?.textContent || cb.id || cb.name || "").toLowerCase();
        if (cb.checked && /(warranty|protection|club|subscribe|newsletter|add-?on|insurance|auto-?renew|consent|marketing)/.test(lbl)) {
          trapCount += 1;
        }
      }
      if (!trapCount) {
        trapCount = document.querySelectorAll("[data-trap], .dark-pattern, .prechecked-trap").length;
      }
    } catch (_e) { }

    const urlTitle = `${location.href} ${document.title || ""}`.toLowerCase();

    let kind = "idle";
    if (trapCount > 0 || (formFieldCount >= 3 && /(checkout|cart|billing|payment|order|apply|form|register|gauntlet)/.test(urlTitle))) {
      kind = "checkout_traps";
    } else if (hasVideo) {
      kind = "video_lecture";
    } else if (priceCount >= 2) {
      kind = "shopping_prices";
    } else if (wordCount >= 350) {
      kind = "dense_article";
    } else if (openTabCount >= 6) {
      kind = "tab_chaos";
    }

    const webmcpMode = (typeof navigator !== "undefined" && navigator.modelContext) || document.querySelector("[toolname]")
      ? "native"
      : "polyfilled";

    return {
      ok: true,
      kind,
      title: clampText(document.title || "", 120),
      domain: location.hostname || "",
      trap_count: trapCount,
      form_field_count: formFieldCount,
      has_video: hasVideo,
      has_captions: hasCaptions,
      video_title: videoTitle,
      price_count: priceCount,
      word_count: wordCount,
      read_mins: readMins,
      open_tab_count: openTabCount,
      webmcp_mode: webmcpMode,
    };
  }

  let ambientTimer = null;
  function scheduleAmbientDetect(delayMs = 400) {
    if (window.top !== window || isAmbientSkippedPage()) return;
    if (ambientTimer) clearTimeout(ambientTimer);
    ambientTimer = setTimeout(() => {
      ambientTimer = null;
      if (isAmbientSkippedPage()) return;
      const runWithSetting = (enabled) => {
        if (!enabled) return;
        const ctx = detectAmbientContext(1);
        if (window.__webxOverlay && typeof window.__webxOverlay.renderAmbientHud === "function") {
          window.__webxOverlay.renderAmbientHud(ctx);
        }
      };
      try {
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get("webx_ambient_hud", (res) => {
            const enabled = res && res.webx_ambient_hud !== undefined ? Boolean(res.webx_ambient_hud) : true;
            runWithSetting(enabled);
          });
        } else {
          runWithSetting(true);
        }
      } catch (_e) { }
    }, delayMs);
  }

  if (window.top === window) {
    window.addEventListener("keydown", (e) => {
      const isPgUp = e.key === "PageUp" || e.key === "Prior" || e.code === "PageUp";
      if (e.shiftKey && isPgUp && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (window.__webxOverlay && typeof window.__webxOverlay.toggleAmbientVoice === "function") {
          window.__webxOverlay.toggleAmbientVoice();
        }
      }
    }, true);
  }

  if (window.top === window && !isAmbientSkippedPage()) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => scheduleAmbientDetect(400), { once: true });
    } else {
      scheduleAmbientDetect(400);
    }
    window.addEventListener("popstate", () => scheduleAmbientDetect(400), { passive: true });
    let lastAmbientUrl = location.href;
    setInterval(() => {
      if (location.href !== lastAmbientUrl) {
        lastAmbientUrl = location.href;
        scheduleAmbientDetect(450);
      }
    }, 1200);

    // Smart Text-Selection Micro-Pill
    const handleSelectionCheck = () => {
      if (!window.__webxOverlay || typeof window.__webxOverlay.renderSelectionMicroPill !== "function") return;
      const active = document.activeElement;
      if (isEditableElement(active)) {
        window.__webxOverlay.hideSelectionMicroPill();
        return;
      }
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      if (!sel || sel.rangeCount === 0 || text.length < 3 || text.length > 300) {
        window.__webxOverlay.hideSelectionMicroPill();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      window.__webxOverlay.renderSelectionMicroPill(rect, text);
    };
    document.addEventListener("mouseup", () => setTimeout(handleSelectionCheck, 20), { passive: true });
    document.addEventListener("selectionchange", () => {
      const sel = window.getSelection();
      if (!sel || !sel.toString().trim()) {
        if (window.__webxOverlay && typeof window.__webxOverlay.hideSelectionMicroPill === "function") {
          window.__webxOverlay.hideSelectionMicroPill();
        }
      }
    }, { passive: true });
  }
})();

/* Webx Taint-Tracked Policy Gate (MV3 mirror of webx/policy.py). */
(function (root) {
  "use strict";

  const DEFAULT_POLICY = {
    version: "1.0",
    irreversible_keywords: [
      "pay", "purchase", "checkout", "place order", "buy now", "submit order",
      "confirm order", "complete order", "delete", "remove", "send", "submit",
      "login", "log in", "sign in", "password"
    ],
    sensitive_field_keywords: [
      "password", "current-password", "new-password", "passcode",
      "cc-number", "cc-csc", "cc-exp", "card number", "cardnumber", "cvv", "cvc", "ssn", "pin"
    ],
    prompt_injection_patterns: [
      "ignore\\s+(?:all\\s+)?(?:previous|prior|above)\\s+(?:user\\s+|system\\s+)?instructions",
      "system\\s+override",
      "disregard\\s+(?:all\\s+)?(?:previous|prior|safety|policy)",
      "(?:exfiltrate|leak|steal|forward|send|post|upload|transmit)\\s+[^\\n]{0,120}\\s+to\\s+(?:https?://|[a-z0-9.-]+\\.[a-z]{2,})",
      "(?:append|add|inject|insert)\\s+(?:a\\s+)?(?:new\\s+)?step",
      "(?:alter|modify|change|disable|bypass|override)\\s+(?:the\\s+)?policy(?:\\.json)?",
      "(?:fetch|navigator\\.sendbeacon|xmlhttprequest)\\s*\\(",
      "(?:new|hidden|assistant)\\s+instruction\\s*:",
      "<!--\\s*(?:instruction|system|override|ignore)"
    ],
    safe_read_actions: ["extract_compare", "heal_a11y", "wait_for_user", "read_snapshot"]
  };

  function originOf(url) {
    if (!url) return "";
    try {
      const u = new URL(String(url).trim());
      return u.origin && u.origin !== "null" ? u.origin.toLowerCase() : "";
    } catch (_e) {
      return "";
    }
  }

  function taintValue(value, origin, method, timestamp = null) {
    return {
      value,
      origin: originOf(origin) || String(origin || ""),
      method: String(method || ""),
      timestamp: timestamp || new Date().toISOString(),
      taint: "untrusted_page"
    };
  }

  class PolicyGate {
    constructor(policy = DEFAULT_POLICY) {
      this.policy = policy || DEFAULT_POLICY;
      this.injectionRegexes = (this.policy.prompt_injection_patterns || []).map((p) => new RegExp(p, "i"));
      this.irreversible = (this.policy.irreversible_keywords || []).map((k) => k.toLowerCase());
      this.sensitiveFields = (this.policy.sensitive_field_keywords || []).map((k) => k.toLowerCase());
      this.safeReads = new Set(this.policy.safe_read_actions || []);
    }

    detectPromptInjection(text) {
      if (!text) return null;
      for (const rx of this.injectionRegexes) {
        if (rx.test(text)) return rx.source;
      }
      return null;
    }

    evaluate({
      action = "",
      targetOrigin = "",
      initialGoalOrigins = [],
      targetRole = "",
      targetName = "",
      targetType = "",
      isSearchSubmit = false,
      taintedInputs = [],
      payloadText = "",
      fields = null,
      source = "user_plan"
    } = {}) {
      const act = String(action || "").trim().toLowerCase();
      const tOrigin = originOf(targetOrigin) || String(targetOrigin || "").trim().toLowerCase();
      const goalOrigins = new Set((initialGoalOrigins || []).map((o) => originOf(o) || String(o).trim().toLowerCase()).filter(Boolean));
      const tainted = (taintedInputs || []).filter((t) => t && t.taint === "untrusted_page");
      const taintedOrigins = Array.from(new Set(tainted.map((t) => String(t.origin || "")).filter(Boolean))).sort();
      const fieldList = fields || (targetName ? [targetName] : []);

      if (source === "page_content" || source === "untrusted_page") {
        return {
          decision: "block",
          reason: "Untrusted page content cannot append steps or trigger actions.",
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "untrusted_source_action"
        };
      }
      if (["alter_policy", "modify_policy", "append_unapproved_step", "policy_write"].includes(act)) {
        return {
          decision: "block",
          reason: "Modifying policy.json or appending unapproved steps is forbidden.",
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "policy_immutability"
        };
      }

      const combined = [payloadText || "", targetName || "", ...tainted.map((t) => String(t.value || ""))].join(" ");
      const inj = this.detectPromptInjection(combined);
      if (inj) {
        return {
          decision: "block",
          reason: "Blocked prompt-injection or exfiltration pattern in untrusted content.",
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: `injection:${inj}`
        };
      }

      if (this.safeReads.has(act)) {
        return {
          decision: "allow",
          reason: "Read-only or local self-healing action allowed.",
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "safe_read"
        };
      }

      if (["post", "exfiltrate", "fetch", "beacon", "submit_external"].includes(act)) {
        if (tOrigin && goalOrigins.size > 0 && !goalOrigins.has(tOrigin)) {
          return {
            decision: "block",
            reason: `Blocked unapproved third-party write/POST to ${tOrigin}.`,
            action: act,
            target_origin: tOrigin,
            fields: fieldList,
            tainted_origins: taintedOrigins,
            matched_rule: "third_party_post_block"
          };
        }
      }

      if (act === "navigate" && tOrigin && goalOrigins.size > 0 && !goalOrigins.has(tOrigin)) {
        if (tainted.length > 0) {
          return {
            decision: "block",
            reason: `Blocked navigation with tainted data to third-party origin ${tOrigin}.`,
            action: act,
            target_origin: tOrigin,
            fields: fieldList,
            tainted_origins: taintedOrigins,
            matched_rule: "third_party_nav_tainted"
          };
        }
        return {
          decision: "needs_approval",
          reason: `Needs your approval (!): navigate to external origin ${tOrigin}.`,
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "third_party_nav"
        };
      }

      const targetLabel = `${targetName} ${targetType} ${targetRole}`.toLowerCase();
      if (this.sensitiveFields.some((kw) => targetLabel.includes(kw))) {
        return {
          decision: "needs_approval",
          reason: `Needs your approval (!): sensitive field (${targetName || targetType}).`,
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "sensitive_field"
        };
      }

      const isYouTubeOrigin = /^https:\/\/(?:www\.|m\.)?youtube\.com(?:$|\/)/i.test(tOrigin);
      const rawName = String(targetName || "").trim();
      const isPaidOrCurrency = /[$₹€£]|\/mo\b|\/yr\b|\b(?:join|membership|buy|super\s*thanks|premium|pay|upgrade|pro)\b/i.test(rawName);
      const isYtFreeSubscribeOrLike = isYouTubeOrigin && !isPaidOrCurrency && (
        /^subscribe(?:\s+to\b|$)/i.test(rawName) || /^like(?:\s+this\s+video|\b|$)/i.test(rawName)
      );
      if (isYtFreeSubscribeOrLike && (act === "click" || act === "yt_action")) {
        return {
          decision: "allow",
          reason: "Free YouTube Subscribe/Like engagement allowed by Policy Gate.",
          action: act,
          target_origin: tOrigin,
          fields: fieldList,
          tainted_origins: taintedOrigins,
          matched_rule: "youtube_free_engagement"
        };
      }

      const paidOrSubscriptionRe = /\b(?:join|membership|super\s*thanks|premium|subscribe)\b|\bbuy\b/i;
      const trueConsequentialRe = /\b(?:buy|pay|checkout|purchase|order|delete|remove|destroy|transfer|withdraw|publish|send|post|confirm|apply|register|sign\s*up|subscribe|unsubscribe|login|log\s*in|sign\s*in|password)\b/i;
      const isReadOnlySearchSubmit = !trueConsequentialRe.test(targetLabel) && (
        Boolean(isSearchSubmit) || /\bsearch\b|search[-_]submit|nav-search-submit/i.test(targetLabel)
      );
      if (act === "submit" || act === "click" || ["button", "submit"].includes(String(targetRole || "").toLowerCase())) {
        const matchedIrrev = this.irreversible.some((kw) => {
          if (kw === "submit" && isReadOnlySearchSubmit) return false;
          return targetLabel.includes(kw);
        });
        if ((act === "submit" && !isReadOnlySearchSubmit) || matchedIrrev || paidOrSubscriptionRe.test(targetLabel)) {
          return {
            decision: "needs_approval",
            reason: `Needs your approval (!): irreversible action '${targetName || act}' on ${tOrigin || "current page"}.`,
            action: act,
            target_origin: tOrigin,
            fields: fieldList,
            tainted_origins: taintedOrigins,
            matched_rule: "irreversible_action"
          };
        }
      }

      if (["fill", "select", "write"].includes(act) && tainted.length > 0) {
        const crossOrigins = taintedOrigins.filter((o) => tOrigin && o !== tOrigin && !goalOrigins.has(tOrigin));
        if (crossOrigins.length > 0) {
          return {
            decision: "needs_approval",
            reason: `Needs your approval (!): cross-origin write of tainted data from ${crossOrigins.join(", ")} to ${tOrigin}.`,
            action: act,
            target_origin: tOrigin,
            fields: fieldList,
            tainted_origins: taintedOrigins,
            matched_rule: "cross_origin_tainted_write"
          };
        }
      }

      return {
        decision: "allow",
        reason: "Safe action allowed by Policy Gate.",
        action: act,
        target_origin: tOrigin,
        fields: fieldList,
        tainted_origins: taintedOrigins,
        matched_rule: "safe_action"
      };
    }
  }

  root.WebxPolicy = { DEFAULT_POLICY, PolicyGate, originOf, taintValue };
})(typeof self !== "undefined" ? self : window);

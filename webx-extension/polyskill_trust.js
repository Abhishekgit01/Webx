/* PolySkill Trust Layer — Capability Manifest, WebxPolicy.PolicyGate enforcement,
 * Ed25519-signed manifest + chained receipts, and Guardian PIN marker for consequential steps. */
(function (root) {
  "use strict";

  if (root.__polySkillTrust) return;

  const DEFAULT_MANIFESTS = {
    cheapest_under: {
      id: "shopping-cheapest-under",
      allowedDomains: ["*"],
      allowedActions: ["search", "sort", "open_result", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["buy", "pay", "purchase", "checkout", "place order", "buy now", "cart", "order", "delete", "remove", "submit", "login"],
    },
    "shopping-cheapest-under": {
      id: "shopping-cheapest-under",
      allowedDomains: ["*"],
      allowedActions: ["search", "sort", "open_result", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["buy", "pay", "purchase", "checkout", "place order", "buy now", "cart", "order", "delete", "remove", "submit", "login"],
    },
    "video-search-play": {
      id: "video-search-play",
      allowedDomains: ["youtube.com", "www.youtube.com", "m.youtube.com", "127.0.0.1", "localhost"],
      allowedActions: ["search", "open_video", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["subscribe", "delete", "remove", "buy", "pay", "checkout", "login"],
    },
    "docs-research-brief": {
      id: "docs-research-brief",
      allowedDomains: ["en.wikipedia.org", "wikipedia.org", "developer.mozilla.org", "docs.python.org", "127.0.0.1", "localhost"],
      allowedActions: ["search", "open_article", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["edit", "delete", "login", "submit", "pay"],
    },
    "github-top-repo": {
      id: "github-top-repo",
      allowedDomains: ["github.com", "www.github.com", "127.0.0.1", "localhost"],
      allowedActions: ["search", "sort", "open_repo", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["delete", "fork", "star", "merge", "push", "login", "submit"],
    },
    "safe-form-guard": {
      id: "safe-form-guard",
      allowedDomains: ["*"],
      allowedActions: ["fill_safe_fields", "guard_submit", "read_snapshot", "dismiss_consent"],
      piiFields: [],
      consequentialActions: ["pay", "purchase", "checkout", "place order", "buy now", "delete", "remove", "submit", "send", "login"],
    },
  };

  function b64Encode(bytes) {
    let bin = "";
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function b64Decode(str) {
    const bin = atob(str);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function canonicalPayload(manifest, finalHash) {
    return new TextEncoder().encode(JSON.stringify({
      id: String((manifest && manifest.id) || ""),
      allowedDomains: (manifest && manifest.allowedDomains) || [],
      allowedActions: (manifest && manifest.allowedActions) || [],
      piiFields: (manifest && manifest.piiFields) || [],
      finalHash: String(finalHash || "0".repeat(64)),
    }));
  }

  const KEYPAIR_STORAGE_KEY = "webx_polyskill_ed25519_jwk_v1";
  let cachedKeyPair = null;
  async function getOrCreateKeyPair() {
    if (cachedKeyPair) return cachedKeyPair;
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      try {
        const stored = await chrome.storage.local.get(KEYPAIR_STORAGE_KEY);
        const entry = stored && stored[KEYPAIR_STORAGE_KEY];
        if (entry && entry.privateJwk && entry.publicJwk) {
          const privateKey = await crypto.subtle.importKey("jwk", entry.privateJwk, { name: "Ed25519" }, true, ["sign"]);
          const publicKey = await crypto.subtle.importKey("jwk", entry.publicJwk, { name: "Ed25519" }, true, ["verify"]);
          cachedKeyPair = { privateKey, publicKey };
          return cachedKeyPair;
        }
      } catch (_e) {
        cachedKeyPair = null;
      }
    }
    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      try {
        const privateJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
        const publicJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
        await chrome.storage.local.set({ [KEYPAIR_STORAGE_KEY]: { privateJwk, publicJwk } });
      } catch (_e) {}
    }
    cachedKeyPair = kp;
    return cachedKeyPair;
  }

  async function signManifestAndReceipts(manifest, receipts) {
    const kp = await getOrCreateKeyPair();
    const finalHash = Array.isArray(receipts) && receipts.length ? receipts[receipts.length - 1].hash : "0".repeat(64);
    const payload = canonicalPayload(manifest, finalHash);
    const sig = await crypto.subtle.sign("Ed25519", kp.privateKey, payload);
    const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
    return {
      algorithm: "Ed25519",
      manifest,
      finalHash,
      publicKeyJwk,
      signature: b64Encode(sig),
    };
  }

  async function verifySignedBundle(signedBundle, receipts) {
    if (!signedBundle || !signedBundle.manifest || !signedBundle.publicKeyJwk || !signedBundle.signature) {
      return { valid: false, reason: "missing_signature_or_manifest" };
    }
    if (Array.isArray(receipts) && root.PolySkill && typeof root.PolySkill.verifyChain === "function") {
      const chainOk = await root.PolySkill.verifyChain(receipts);
      if (!chainOk) return { valid: false, reason: "receipt_chain_tampered" };
      const tailHash = receipts.length ? receipts[receipts.length - 1].hash : "0".repeat(64);
      if (tailHash !== signedBundle.finalHash) {
        return { valid: false, reason: "receipt_hash_mismatch" };
      }
    }
    try {
      const pub = await crypto.subtle.importKey("jwk", signedBundle.publicKeyJwk, { name: "Ed25519" }, false, ["verify"]);
      const payload = canonicalPayload(signedBundle.manifest, signedBundle.finalHash);
      const ok = await crypto.subtle.verify("Ed25519", pub, b64Decode(signedBundle.signature), payload);
      return ok ? { valid: true } : { valid: false, reason: "ed25519_signature_invalid" };
    } catch (err) {
      return { valid: false, reason: String((err && err.message) || err) };
    }
  }

  function domainAllowed(allowedDomains, site) {
    const list = Array.isArray(allowedDomains) ? allowedDomains : [];
    if (list.includes("*")) return true;
    const host = String(site || "").toLowerCase().split(":")[0];
    return list.some((d) => {
      const pat = String(d || "").toLowerCase().trim();
      return pat && (host === pat || host.endsWith(`.${pat}`));
    });
  }

  const TRUE_CONSEQUENTIAL_RE = /\b(?:buy|pay|checkout|purchase|order|delete|remove|destroy|transfer|withdraw|publish|send|post|confirm|apply|register|sign\s*up|subscribe|unsubscribe|login|log\s*in|sign\s*in|password)\b/i;

  function isReadOnlySearchTrigger(targetName, isSearchSubmit = false) {
    const low = String(targetName || "").toLowerCase();
    if (TRUE_CONSEQUENTIAL_RE.test(low)) return false;
    return Boolean(isSearchSubmit) || /\bsearch\b|search[-_]submit|nav-search-submit/i.test(low);
  }

  function isConsequential(manifest, targetName, isSearchSubmit = false) {
    const words = (manifest && manifest.consequentialActions) || DEFAULT_MANIFESTS.cheapest_under.consequentialActions;
    const low = String(targetName || "").toLowerCase();
    const searchSafe = isReadOnlySearchTrigger(low, isSearchSubmit);
    return words.some((w) => {
      const kw = String(w).toLowerCase();
      if (kw === "submit" && searchSafe) return false;
      return low.includes(kw);
    });
  }

  function enforceCapability(manifest, { site = "", action = "", targetName = "", targetRole = "", isSearchSubmit = false, piiFieldsRequested = [], skill = "" } = {}) {
    const mf = manifest || DEFAULT_MANIFESTS[skill] || DEFAULT_MANIFESTS.cheapest_under;
    if (!domainAllowed(mf.allowedDomains, site)) {
      return { allowed: false, reason: "domain_not_allowed", guardianPinRequired: false };
    }
    if (Array.isArray(mf.allowedActions) && action && !mf.allowedActions.includes(action)) {
      return { allowed: false, reason: "action_class_not_allowed", guardianPinRequired: false };
    }
    const allowedPii = new Set(mf.piiFields || []);
    for (const f of piiFieldsRequested || []) {
      if (!allowedPii.has(f)) {
        return { allowed: false, reason: `pii_field_not_allowed:${f}`, guardianPinRequired: true };
      }
    }
    const gate = root.WebxPolicy && typeof root.WebxPolicy.PolicyGate === "function"
      ? new root.WebxPolicy.PolicyGate()
      : null;
    if (gate && targetName) {
      const dec = gate.evaluate({
        action: "click",
        targetOrigin: root.location ? root.location.origin : "",
        initialGoalOrigins: [root.location ? root.location.origin : ""],
        targetRole: targetRole || "button",
        targetName,
        isSearchSubmit: isReadOnlySearchTrigger(targetName, isSearchSubmit),
      });
      if (dec.decision !== "allow") {
        return { allowed: false, reason: dec.reason || "policy_gate_blocked", guardianPinRequired: true, policyDecision: dec };
      }
    }
    if (isConsequential(mf, targetName, isSearchSubmit)) {
      return { allowed: false, reason: "consequential_action_requires_guardian_pin", guardianPinRequired: true };
    }
    return { allowed: true, guardianPinRequired: false };
  }

  root.__polySkillTrust = {
    DEFAULT_MANIFESTS,
    enforceCapability,
    signManifestAndReceipts,
    verifySignedBundle,
    isConsequential,
  };
})(typeof window !== "undefined" ? window : globalThis);

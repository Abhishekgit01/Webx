/* Webx Ed25519-signed hash-chained receipt builder (MV3 WebCrypto). */
(function (root) {
  "use strict";

  const GENESIS_HASH = "0".repeat(64);
  const STORAGE_KEY = "webxEd25519Keypair";

  function canonicalJson(val) {
    if (val === null || typeof val !== "object") {
      return JSON.stringify(val);
    }
    if (Array.isArray(val)) {
      return "[" + val.map((item) => canonicalJson(item)).join(",") + "]";
    }
    const keys = Object.keys(val).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(val[k])).join(",") + "}";
  }

  function bytesToHex(buf) {
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function bytesToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sha256Hex(str) {
    const data = new TextEncoder().encode(str);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return bytesToHex(digest);
  }

  async function getOrCreateKeypair() {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      const saved = stored && stored[STORAGE_KEY];
      if (saved && saved.publicKeyB64 && saved.privateKeyPkcs8B64) {
        try {
          const privateKey = await crypto.subtle.importKey(
            "pkcs8",
            base64ToBytes(saved.privateKeyPkcs8B64),
            { name: "Ed25519" },
            false,
            ["sign"]
          );
          return { privateKey, publicKeyB64: saved.publicKeyB64 };
        } catch (_e) {
          // Fall through to regenerate
        }
      }
    }

    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const pubRaw = await crypto.subtle.exportKey("raw", kp.publicKey);
    const privPkcs8 = await crypto.subtle.exportKey("pkcs8", kp.privateKey);
    const publicKeyB64 = bytesToBase64(pubRaw);
    const privateKeyPkcs8B64 = bytesToBase64(privPkcs8);

    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({
        [STORAGE_KEY]: { publicKeyB64, privateKeyPkcs8B64 }
      });
    }
    return { privateKey: kp.privateKey, publicKeyB64 };
  }

  class ReceiptBuilder {
    constructor(goal = "") {
      this.goal = String(goal || "");
      this.createdAt = new Date().toISOString();
      this.events = [];
    }

    async addEvent({
      action,
      targetRole = "",
      targetName = "",
      verification = "verified",
      policyDecision = "allow",
      providerCalls = [],
      details = {},
      timestamp = null
    }) {
      const prevHash = this.events.length ? this.events[this.events.length - 1].event_hash : GENESIS_HASH;
      const body = {
        index: this.events.length,
        timestamp: timestamp || new Date().toISOString(),
        action: String(action || ""),
        target_role: String(targetRole || ""),
        target_name: String(targetName || ""),
        verification: String(verification || ""),
        policy_decision: String(policyDecision || ""),
        provider_calls: Array.isArray(providerCalls) ? providerCalls : [],
        details: details || {},
        prev_hash: prevHash
      };
      const eventHash = await sha256Hex(canonicalJson(body));
      const ev = { ...body, event_hash: eventHash };
      this.events.push(ev);
      return ev;
    }

    async finalize() {
      if (!this.events.length) {
        await this.addEvent({ action: "run_complete", verification: "verified", policyDecision: "allow" });
      }
      const finalHash = this.events[this.events.length - 1].event_hash;
      const { privateKey, publicKeyB64 } = await getOrCreateKeypair();
      const sigBuf = await crypto.subtle.sign(
        { name: "Ed25519" },
        privateKey,
        new TextEncoder().encode(finalHash)
      );
      return {
        version: "1.0",
        algorithm: "Ed25519",
        hash_algorithm: "SHA-256",
        goal: this.goal,
        created_at: this.createdAt,
        public_key: publicKeyB64,
        final_hash: finalHash,
        signature: bytesToBase64(sigBuf),
        events: this.events.slice()
      };
    }
  }

  root.WebxReceipt = { ReceiptBuilder, canonicalJson, sha256Hex, GENESIS_HASH };
})(typeof self !== "undefined" ? self : window);

/* Webx Zero-Trust Encrypted Personal Vault (AES-256-GCM + PBKDF2-SHA256 via WebCrypto). */
(function (root) {
  "use strict";

  const PBKDF2_ITERATIONS = 100000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;

  function createDemoVault() {
    return {
      active_persona: "Student / Hackathon",
      personas: {
        "Student / Hackathon": {
          full_name: "Aarav Sharma",
          first_name: "Aarav",
          last_name: "Sharma",
          email: "aarav.student@iitb.ac.in",
          phone: "+91 98765 43210",
          organization: "IIT Bombay",
          role: "CS Undergrad & Hackathon Builder",
          city: "Mumbai",
          postal_code: "400076",
          country: "India",
          website: "https://aarav.dev",
          github: "https://github.com/aarav-builds",
          linkedin: "https://linkedin.com/in/aarav-sharma",
          projects: "Built Webx, a local-first privacy & accessibility browser agent with Ed25519 receipts.",
          highlights: "Won Smart India Hackathon; shipped 4 open-source developer tools.",
          bio_notes: "Passionate about local AI, browser security, and accessible tools.",
        },
        "Job Seeker": {
          full_name: "Aarav Sharma",
          first_name: "Aarav",
          last_name: "Sharma",
          email: "aarav.sharma.eng@example.com",
          phone: "+91 98201 11223",
          organization: "WebX Labs",
          role: "Senior Systems Engineer",
          city: "Bengaluru",
          postal_code: "560001",
          country: "India",
          website: "https://aarav.dev",
          github: "https://github.com/aarav-builds",
          linkedin: "https://linkedin.com/in/aarav-sharma",
          projects: "Architected low-latency Python & TypeScript browser automation pipelines.",
          highlights: "5+ years in distributed systems, security, and ML inference.",
          bio_notes: "Seeking backend or AI systems engineering roles.",
        },
        Shopping: {
          full_name: "Aarav Sharma",
          first_name: "Aarav",
          last_name: "Sharma",
          email: "aarav.orders@example.com",
          phone: "+91 98765 43210",
          organization: "",
          role: "",
          city: "Mumbai",
          postal_code: "400076",
          country: "India",
          website: "",
          github: "",
          linkedin: "",
          projects: "",
          highlights: "",
          bio_notes: "Standard shipping address.",
        },
      },
      ledger: [],
    };
  }

  function bytesToB64(bytes) {
    let bin = "";
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(String(b64 || ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function deriveAesKey(passphrase, salt, iterations = PBKDF2_ITERATIONS) {
    const pass = String(passphrase || "");
    if (!pass) throw new Error("Passphrase must not be empty.");
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(pass),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations,
        hash: "SHA-256",
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function encryptVault(vaultData, passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
    const plaintext = new TextEncoder().encode(JSON.stringify(vaultData || {}));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
    return {
      v: 1,
      kdf: "PBKDF2-SHA256",
      iterations: PBKDF2_ITERATIONS,
      salt_b64: bytesToB64(salt),
      iv_b64: bytesToB64(iv),
      ct_b64: bytesToB64(ct),
    };
  }

  async function decryptVault(envelope, passphrase) {
    if (!envelope || !envelope.salt_b64 || !envelope.iv_b64 || !envelope.ct_b64) {
      throw new Error("Invalid encrypted vault envelope.");
    }
    const salt = b64ToBytes(envelope.salt_b64);
    const iv = b64ToBytes(envelope.iv_b64);
    const ct = b64ToBytes(envelope.ct_b64);
    const iterations = Number(envelope.iterations || PBKDF2_ITERATIONS);
    const key = await deriveAesKey(passphrase, salt, iterations);
    try {
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
      const parsed = JSON.parse(new TextDecoder().decode(pt));
      if (!parsed || typeof parsed !== "object") throw new Error("Invalid vault payload.");
      return parsed;
    } catch (_err) {
      throw new Error("Wrong passphrase or corrupted vault.");
    }
  }

  function draftCustomResponse(prompt, personaFields) {
    const p = String(prompt || "").replace(/\s+/g, " ").trim().toLowerCase();
    const f = personaFields || {};
    const role = String(f.role || "").trim();
    const org = String(f.organization || "").trim();
    const projects = String(f.projects || "").trim();
    const highlights = String(f.highlights || "").trim();
    const bio = String(f.bio_notes || "").trim();

    const parts = [];
    if (role && org) parts.push(`I am a ${role} at ${org}.`);
    else if (role) parts.push(`I work as a ${role}.`);
    if (projects && (p.includes("project") || p.includes("built") || !parts.length)) {
      parts.push(projects.endsWith(".") ? projects : `${projects}.`);
    }
    if (highlights) {
      parts.push(highlights.endsWith(".") ? highlights : `${highlights}.`);
    } else if (bio && parts.length < 2) {
      parts.push(bio.endsWith(".") ? bio : `${bio}.`);
    }
    if (!parts.length) {
      return "Add projects or bio notes to your active Vault persona for a grounded draft.";
    }
    return parts.slice(0, 3).join(" ");
  }

  root.WebxVault = {
    PBKDF2_ITERATIONS,
    createDemoVault,
    encryptVault,
    decryptVault,
    draftCustomResponse,
  };
})(typeof self !== "undefined" ? self : window);

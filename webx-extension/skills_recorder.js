/* Webx Teach-It-Once Skills Recorder & Parameterization Helpers (Step 6). */
(function (root) {
  "use strict";

  const IRREVERSIBLE_RE = /\b(submit|place\s+order|pay|purchase|delete|remove\s+account|send)\b/i;
  const PLACEHOLDER_RE = /^\{\{vault\.([a-z0-9_]+)\}\}$/;

  function parameterizeValue(value, personaFields, isSensitive = false) {
    if (isSensitive) return { value: null, skippedSensitive: true };
    const raw = String(value == null ? "" : value);
    if (!raw || !personaFields) return { value: raw, skippedSensitive: false };

    const norm = raw.trim().toLowerCase();
    const digits = raw.replace(/\D/g, "");
    const priority = [
      "email", "phone", "github", "linkedin", "website",
      "full_name", "first_name", "last_name", "organization",
      "role", "postal_code", "city", "country",
    ];
    const keys = [...priority, ...Object.keys(personaFields).filter((k) => !priority.includes(k))];
    for (const key of keys) {
      const pv = String(personaFields[key] || "").trim();
      if (!pv) continue;
      if (norm === pv.toLowerCase()) {
        return { value: `{{vault.${key}}}`, skippedSensitive: false };
      }
      if (key === "phone" && digits.length >= 7 && digits === pv.replace(/\D/g, "")) {
        return { value: "{{vault.phone}}", skippedSensitive: false };
      }
    }
    return { value: raw, skippedSensitive: false };
  }

  function resolveStepValue(step, personaFields, allowedFields = null) {
    if (!step || step.skippedSensitive || step.skipped_sensitive) {
      return { value: null, vaultField: null };
    }
    const raw = step.value;
    if (raw == null) return { value: null, vaultField: null };
    const s = String(raw);
    const m = s.match(PLACEHOLDER_RE);
    if (!m) return { value: s, vaultField: null };
    const fieldName = m[1];
    if (Array.isArray(allowedFields) && !allowedFields.includes(fieldName)) {
      return { value: null, vaultField: fieldName };
    }
    return { value: String((personaFields && personaFields[fieldName]) || ""), vaultField: fieldName };
  }

  function isIrreversibleStep(step) {
    if (!step || step.action !== "click") return false;
    const fp = step.fingerprint || {};
    const hay = [step.label, fp.text, fp.name, fp.attrs && fp.attrs.type].filter(Boolean).join(" ");
    return IRREVERSIBLE_RE.test(hay);
  }

  root.WebxSkills = {
    parameterizeValue,
    resolveStepValue,
    isIrreversibleStep,
  };
})(typeof self !== "undefined" ? self : window);

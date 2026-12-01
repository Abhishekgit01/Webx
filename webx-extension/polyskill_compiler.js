/* PolySkill Demo Compiler — maps recorded demonstrations onto abstract blueprints,
 * generates teach-back text, and exports Claude-Code-style SKILL.md folders. */
(function (root) {
  "use strict";

  if (root.__polySkillCompiler) return;

  const BLUEPRINTS = {
    shopping_search_sort_open: {
      skillKey: "cheapest_under",
      abstract: ["search(item)", "sort('price_asc')", "open_result(price<=budget)"],
      words: ["search", "sort", "price", "low", "high", "cheapest", "budget", "shop", "buy"],
    },
    video_search_play: {
      skillKey: "video_search_play",
      abstract: ["search(query)", "play_first()"],
      words: ["video", "watch", "play", "youtube", "channel", "episode"],
    },
    form_fill: {
      skillKey: "form_fill",
      abstract: ["fill_fields(values)", "review_before_submit()"],
      words: ["form", "email", "address", "name", "phone", "submit", "register", "apply"],
    },
  };

  function isAsc(arr) {
    return Array.isArray(arr) && arr.length >= 2 && arr.every((v, i) => i === 0 || arr[i - 1] <= v);
  }

  function compileDemo(events, opts = {}) {
    const evs = Array.isArray(events) ? events : [];
    const narration = String(opts.narration || "").trim();
    const site = String(opts.site || "unknown");

    // Score blueprints by intent words + observed actions/effects
    const textBlob = [
      narration,
      site,
      String(opts.startUrl || ""),
      ...evs.map((e) => `${e.kind} ${e.url || ""} ${(e.target && e.target.name) || ""} ${(e.target && e.target.option) || ""} ${e.value || ""}`),
    ].join(" ").toLowerCase();

    const scores = {};
    for (const [bpName, bp] of Object.entries(BLUEPRINTS)) {
      let s = 0;
      for (const w of bp.words) if (textBlob.includes(w)) s += 1;
      if (bpName === "shopping_search_sort_open") {
        if (evs.some((e) => e.kind === "input")) s += 2;
        if (evs.some((e) => (e.target && (e.target.option || e.target.role === "combobox" || e.target.role === "listbox")))) s += 2;
        if (evs.some((e) => e.after && isAsc(e.after.prices))) s += 3;
        if (evs.some((e) => e.kind === "click" && e.target && e.target.role === "link")) s += 2;
      } else if (bpName === "video_search_play") {
        if (/youtube\.com|\/watch\b|ytd-/.test(textBlob)) s += 4;
        if (evs.some((e) => e.kind === "navigate" && /\/watch\b/.test(String(e.url || "")))) s += 4;
      } else if (bpName === "form_fill") {
        const distinctInputs = new Set(evs.filter((e) => e.kind === "input" && e.target).map((e) => e.target.name || "")).size;
        if (distinctInputs >= 2) s += 4;
      }
      scores[bpName] = s;
    }

    const topEntry = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    const topScore = topEntry ? topEntry[1] : 0;
    let blueprint = topEntry ? topEntry[0] : "custom_workflow";
    let bpMeta = BLUEPRINTS[blueprint];

    if (topScore < 5 || opts.preferCustom) {
      blueprint = "custom_workflow";
      const customSteps = [];
      const customParams = {};
      let inputCount = 0;
      const summaryParts = [];
      for (const ev of evs) {
        if (ev.kind === "input" && ev.target && ev.value !== undefined) {
          inputCount += 1;
          const pk = `input_${inputCount}`;
          customParams[pk] = String(ev.value);
          customSteps.push({ kind: "type", paramKey: pk, value: String(ev.value), target: ev.target });
          summaryParts.push(`type '${ev.value}' into ${ev.target.name || "input"}`);
        } else if (ev.kind === "click" && ev.target) {
          customSteps.push({ kind: "click", target: ev.target });
          summaryParts.push(`click '${ev.target.name || ev.target.role}'`);
        } else if (ev.kind === "submit" && ev.target) {
          customSteps.push({ kind: "submit", target: ev.target });
          summaryParts.push("submit form");
        }
      }
      const hostSlug = site.split(":")[0].replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "site";
      const shortId = Math.random().toString(36).slice(2, 6);
      const customName = opts.name && opts.name !== "custom_demo" ? String(opts.name) : `custom-${hostSlug}-${shortId}`;
      const teachBack = `On ${site}: ${summaryParts.slice(0, 4).join(", then ")} (${customSteps.length} steps)`;
      const skill = {
        id: `${customName}_${Date.now()}`,
        name: customName,
        blueprint: "custom_workflow",
        skillKey: "custom_workflow",
        abstract: customSteps.map((s) => (s.kind === "type" ? `type(${s.target.name || s.paramKey}, {{${s.paramKey}}})` : `${s.kind}(${s.target.name || s.target.role})`)),
        customSteps,
        params: customParams,
        manifest: {
          id: customName,
          allowedDomains: [site.split(":")[0]],
          allowedActions: ["type", "click", "submit", "read_snapshot", "dismiss_consent"],
          piiFields: [],
          consequentialActions: ["buy", "pay", "purchase", "checkout", "place order", "delete", "remove", "login"],
        },
        site,
        startUrl: String(opts.startUrl || ""),
        origin: String(opts.origin || ""),
        adapter: {},
        narration,
        teachBack,
        createdAt: new Date().toISOString(),
      };
      skill.bundle = exportSkillMdBundle(skill);
      return skill;
    }

    // Extract parameterized values (preferring searchbox/textbox over combobox)
    const inputs = evs.filter((e) => e.kind === "input" && e.value && e.target && (e.target.role === "searchbox" || e.target.role === "textbox"));
    const lastInput = inputs[inputs.length - 1];
    const item = lastInput ? String(lastInput.value).trim() : "headphones";

    let budget = 5000;
    const budgetMatch = narration.match(/(?:under|below|max|budget)\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*)/i);
    if (budgetMatch) {
      budget = Number(budgetMatch[1].replace(/,/g, ""));
    }

    const formFields = [];
    const seenFields = new Set();
    for (let idx = inputs.length - 1; idx >= 0; idx -= 1) {
      const ev = inputs[idx];
      const fname = String((ev.target && ev.target.name) || "").trim();
      if (!fname || seenFields.has(fname.toLowerCase())) continue;
      seenFields.add(fname.toLowerCase());
      formFields.unshift({ name: fname, role: ev.target.role || "textbox", value: String(ev.value || "") });
    }

    // Build initial site adapter from recorded semantic targets
    const adapter = {};
    if (lastInput && lastInput.target) {
      const submitClick = evs.find((e) => e.ts >= lastInput.ts && e.kind === "click" && e.target && e.target.role === "button");
      adapter.search = {
        type: { role: lastInput.target.role, name: lastInput.target.name },
        submit: submitClick ? { role: submitClick.target.role, name: submitClick.target.name } : { key: "Enter" },
      };
    }
    const sortEv = evs.find((e) => (e.kind === "change" && e.target && e.target.option) || (e.kind === "click" && e.after && isAsc(e.after.prices) && !isAsc(e.before && e.before.prices)));
    if (sortEv && sortEv.target) {
      adapter.sort = {
        role: sortEv.target.role,
        name: sortEv.target.name,
        ...(sortEv.target.option != null ? { option: sortEv.target.option } : {}),
      };
    }

    const skill = {
      id: `demo-${blueprint}_${Date.now()}`,
      name: blueprint.replace(/_/g, "-"),
      blueprint,
      skillKey: bpMeta.skillKey,
      abstract: bpMeta.abstract,
      params: blueprint === "shopping_search_sort_open"
        ? { item, budget }
        : (blueprint === "video_search_play" ? { query: item } : { fields: formFields }),
      site,
      startUrl: String(opts.startUrl || ""),
      origin: String(opts.origin || ""),
      adapter,
      narration,
      createdAt: new Date().toISOString(),
    };
    skill.teachBack = generateTeachBack(skill);
    skill.bundle = exportSkillMdBundle(skill);
    return skill;
  }

  function generateTeachBack(skill) {
    const p = skill.params || {};
    if (skill.blueprint === "shopping_search_sort_open") {
      return `You search '${p.item || "item"}', sort by price low to high, and open the cheapest item under ₹${p.budget || 5000}. Right?`;
    }
    if (skill.blueprint === "video_search_play") {
      return `You search '${p.query || "video"}' and open the first matching video. Right?`;
    }
    return `You fill the form fields and pause for review before submitting. Right?`;
  }

  function exportSkillMdBundle(skill) {
    const skillMd = [
      "---",
      `name: ${skill.name}`,
      `description: ${skill.teachBack || generateTeachBack(skill)}`,
      "---",
      "",
      `# ${skill.name}`,
      "",
      "## Abstract Steps",
      ...skill.abstract.map((s, i) => `${i + 1}. \`${s}\``),
      "",
      "## Parameters",
      "```json",
      JSON.stringify(skill.params, null, 2),
      "```",
      "",
      "## Replay",
      "Execute `scripts/replay.json` with `PolySkill.run`.",
      "",
    ].join("\n");

    const replayJson = JSON.stringify({
      skillKey: skill.skillKey,
      blueprint: skill.blueprint,
      abstract: skill.abstract,
      params: skill.params,
      adapters: { [skill.site]: skill.adapter },
    }, null, 2);

    return {
      "SKILL.md": skillMd,
      "scripts/replay.json": replayJson,
    };
  }

  root.__polySkillCompiler = {
    compileDemo,
    generateTeachBack,
    exportSkillMdBundle,
    BLUEPRINTS,
  };
})(typeof window !== "undefined" ? window : globalThis);

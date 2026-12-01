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

    if (!narration || topScore < 5 || opts.preferCustom) {
      blueprint = "custom_workflow";
      const customSteps = [];
      const customParams = {};
      let inputCount = 0;
      const summaryParts = [];
      for (let i = 0; i < evs.length; i += 1) {
        const ev = evs[i];
        const nextEv = evs[i + 1];
        const act = ev.action || ev.kind;
        if (act === "navigate") continue;
        const expectedUrlChange = Boolean(
          (nextEv && nextEv.kind === "navigate") ||
          (ev.after && ev.before && ev.after.url && ev.before.url && ev.after.url !== ev.before.url)
        );
        const t = ev.target || {};
        if (t.tag === "form" || t.nameAttr === "crid" || t.nameAttr === "sprefix" || t.type === "hidden") continue;
        const tLabel = t.name || t.text || t.ariaLabel || t.placeholder || t.id || t.role || "control";
        if ((act === "type" || act === "input") && ev.target && ev.value !== undefined) {
          const prevStep = customSteps[customSteps.length - 1];
          const pt = prevStep && prevStep.target;
          const sameTarget = pt && (
            (pt.id && t.id && pt.id === t.id) ||
            (pt.nameAttr && t.nameAttr && pt.nameAttr === t.nameAttr) ||
            (pt.placeholder && t.placeholder && pt.placeholder === t.placeholder) ||
            (pt.name && t.name && pt.name === t.name)
          );
          if (prevStep && prevStep.op === "custom_type" && sameTarget) {
            customParams[prevStep.paramKey] = String(ev.value);
            prevStep.value = String(ev.value);
            prevStep.label = `Type "${String(ev.value).slice(0, 30)}" into ${tLabel}`;
            prevStep.expectedUrlChange = prevStep.expectedUrlChange || expectedUrlChange;
            summaryParts[summaryParts.length - 1] = `${customSteps.length}. Type "${String(ev.value).slice(0, 30)}"`;
            continue;
          }
          inputCount += 1;
          const pk = `input_${inputCount}`;
          customParams[pk] = String(ev.value);
          const label = `Type "${String(ev.value).slice(0, 30)}" into ${tLabel}`;
          customSteps.push({ op: "custom_type", kind: "type", label, paramKey: pk, value: String(ev.value), target: ev.target, expectedUrlChange });
          summaryParts.push(`${customSteps.length}. Type "${String(ev.value).slice(0, 30)}"`);
        } else if ((act === "select" || act === "change") && ev.target) {
          const val = String(ev.value || ev.optionText || t.option || "");
          const label = `Select "${ev.optionText || val}" in ${tLabel}`;
          customSteps.push({ op: "custom_select", kind: "select", label, value: val, optionText: ev.optionText || t.option || "", target: ev.target, expectedUrlChange });
          summaryParts.push(`${customSteps.length}. Select "${ev.optionText || val}"`);
        } else if (act === "click" && ev.target) {
          const label = `Click "${tLabel}"`;
          customSteps.push({ op: "custom_click", kind: "click", label, target: ev.target, expectedUrlChange });
          summaryParts.push(`${customSteps.length}. Click "${tLabel}"`);
        } else if ((act === "submit" || act === "key") && ev.target) {
          const prevStep = customSteps[customSteps.length - 1];
          if (prevStep && (prevStep.op === "custom_submit" || (prevStep.op === "custom_click" && Math.abs((ev.ts || 0) - (evs[i - 1]?.ts || 0)) < 1000))) {
            continue;
          }
          const label = `Submit "${tLabel}"`;
          customSteps.push({ op: "custom_submit", kind: "submit", label, target: ev.target, expectedUrlChange });
          summaryParts.push(`${customSteps.length}. Submit "${tLabel}"`);
        }
      }
      const hostOnly = site.split(":")[0] || "site";
      const hostSlug = hostOnly.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "site";
      const tsShort = Date.now().toString(36).slice(-5);
      const customName = opts.name && opts.name !== "custom_demo" ? String(opts.name) : `custom-${hostSlug}-${tsShort}`;
      const firstActionLabel = customSteps[0] ? customSteps[0].label : "Workflow";
      const title = `Custom: ${hostOnly} — ${firstActionLabel}`.slice(0, 72);
      const teachBack = summaryParts.length ? `On ${site}: ${summaryParts.join(" -> ")}` : `On ${site} (${customSteps.length} steps)`;
      const skill = {
        id: `custom-${hostSlug}-${tsShort}`,
        name: customName,
        title,
        blueprint: "custom_workflow",
        skillKey: "custom_workflow",
        abstract: customSteps.map((s) => (s.op === "custom_type" ? `custom_type(${s.target.name || s.paramKey}, {{${s.paramKey}}})` : `${s.op}(${s.target.name || s.target.role})`)),
        steps: customSteps,
        customSteps,
        params: customParams,
        manifest: {
          id: customName,
          allowedDomains: [hostOnly],
          allowedActions: ["custom_click", "custom_type", "custom_select", "custom_submit", "type", "click", "select", "submit", "read_snapshot", "dismiss_consent"],
          piiFields: [],
          consequentialActions: ["checkout", "pay", "buy", "delete", "purchase", "order", "place order", "buy now", "remove", "login"],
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

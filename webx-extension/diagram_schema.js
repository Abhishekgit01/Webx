/* Webx Shared Narrated Diagram Schema & Deterministic Validator.
 * Mirrors webx/diagram_schema.py and webx/data/diagram_schema.json.
 * Zero innerHTML / outerHTML / eval.
 */
(function (root) {
  "use strict";

  const VALID_TYPES = new Set(["workflow", "sequence", "lifecycle", "dataflow"]);
  const VALID_LANGS = new Set(["en", "kn", "hi", "ta", "te", "ml", "mr", "bn"]);
  const VALID_KINDS = new Set(["start", "step", "decision", "gate", "danger", "end", "actor", "store"]);
  const VALID_EDGE_STYLES = new Set(["normal", "async", "blocked"]);
  const VALID_VOICES = new Set(["juno", "mira"]);

  const MAX_NODES = 9;
  const MAX_EDGES = 14;
  const MAX_NARRATION = 8;
  const MAX_NODE_LABEL = 28;
  const MAX_EDGE_LABEL = 20;

  function cleanStr(val) {
    return String(val === undefined || val === null ? "" : val).replace(/\s+/g, " ").trim();
  }

  function hasMarkup(val) {
    return /[<>]/.test(String(val || ""));
  }

  function validateDiagram(payload) {
    const errors = [];
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, errors: ["Diagram payload must be a JSON object."], cleaned: null };
    }

    const dType = cleanStr(payload.type).toLowerCase();
    if (!VALID_TYPES.has(dType)) {
      errors.push(`Invalid diagram type '${dType}'; expected workflow|sequence|lifecycle|dataflow.`);
    }

    let title = cleanStr(payload.title);
    if (!title) errors.push("Diagram title is required.");
    else if (hasMarkup(title)) errors.push("Diagram title contains forbidden HTML/markup characters.");
    if (title.length > 80) title = title.slice(0, 80).trim();

    let lang = cleanStr(payload.lang || "en").toLowerCase();
    if (!VALID_LANGS.has(lang)) lang = "en";

    let rawNodes = payload.nodes;
    if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
      errors.push("Diagram must contain at least 1 node.");
      rawNodes = [];
    } else if (rawNodes.length > MAX_NODES) {
      errors.push(`Too many nodes (${rawNodes.length} > ${MAX_NODES}).`);
    }

    const cleanedNodes = [];
    const nodeIds = new Set();
    rawNodes.forEach((n, idx) => {
      if (!n || typeof n !== "object" || Array.isArray(n)) {
        errors.push(`Node at index ${idx} must be an object.`);
        return;
      }
      const nid = cleanStr(n.id);
      const label = cleanStr(n.label);
      const kind = cleanStr(n.kind || "step").toLowerCase();
      const lane = cleanStr(n.lane);
      const quote = cleanStr(n.quote);

      if (!nid) {
        errors.push(`Node at index ${idx} is missing 'id'.`);
        return;
      }
      if (hasMarkup(nid) || hasMarkup(label) || hasMarkup(lane) || hasMarkup(quote)) {
        errors.push(`Node '${nid}' contains forbidden HTML/markup characters.`);
      }
      if (nodeIds.has(nid)) {
        errors.push(`Duplicate node id '${nid}'.`);
      }
      nodeIds.add(nid);

      if (!label) errors.push(`Node '${nid}' is missing 'label'.`);
      else if (label.length > MAX_NODE_LABEL) errors.push(`Node '${nid}' label exceeds ${MAX_NODE_LABEL} chars (${label.length}).`);

      if (!VALID_KINDS.has(kind)) errors.push(`Node '${nid}' has invalid kind '${kind}'.`);

      const obj = { id: nid, label, kind };
      if (lane) obj.lane = lane.slice(0, 28);
      if (quote) obj.quote = quote.slice(0, 220);
      cleanedNodes.push(obj);
    });

    let rawEdges = payload.edges === undefined || payload.edges === null ? [] : payload.edges;
    if (!Array.isArray(rawEdges)) {
      errors.push("'edges' must be a list.");
      rawEdges = [];
    } else if (rawEdges.length > MAX_EDGES) {
      errors.push(`Too many edges (${rawEdges.length} > ${MAX_EDGES}).`);
    }

    const cleanedEdges = [];
    const edgeKeys = new Set();
    rawEdges.forEach((e, idx) => {
      if (!e || typeof e !== "object" || Array.isArray(e)) {
        errors.push(`Edge at index ${idx} must be an object.`);
        return;
      }
      const src = cleanStr(e.from);
      const dst = cleanStr(e.to);
      const elabel = cleanStr(e.label);
      const style = cleanStr(e.style || "normal").toLowerCase();

      if (hasMarkup(src) || hasMarkup(dst) || hasMarkup(elabel)) {
        errors.push(`Edge ${idx} contains forbidden HTML/markup characters.`);
      }
      if (!nodeIds.has(src)) errors.push(`Edge ${idx} 'from' node '${src}' does not exist.`);
      if (!nodeIds.has(dst)) errors.push(`Edge ${idx} 'to' node '${dst}' does not exist.`);
      if (elabel.length > MAX_EDGE_LABEL) errors.push(`Edge ${idx} label exceeds ${MAX_EDGE_LABEL} chars (${elabel.length}).`);
      if (!VALID_EDGE_STYLES.has(style)) errors.push(`Edge ${idx} has invalid style '${style}'.`);

      edgeKeys.add(`${src}->${dst}`);
      const eObj = { from: src, to: dst, style };
      if (elabel) eObj.label = elabel;
      cleanedEdges.push(eObj);
    });

    if (dType === "lifecycle" && cleanedNodes.length >= 2) {
      const adj = new Map(cleanedNodes.map((n) => [n.id, new Set()]));
      for (const e of cleanedEdges) {
        if (adj.has(e.from) && adj.has(e.to)) {
          adj.get(e.from).add(e.to);
          adj.get(e.to).add(e.from);
        }
      }
      const visited = new Set();
      const stack = [cleanedNodes[0].id];
      while (stack.length) {
        const cur = stack.pop();
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const nxt of adj.get(cur) || []) stack.push(nxt);
      }
      if (visited.size !== cleanedNodes.length) {
        errors.push("Lifecycle diagram must be a connected path across all nodes.");
      }
    }

    let rawNarration = payload.narration;
    if (!Array.isArray(rawNarration) || rawNarration.length === 0) {
      errors.push("Diagram must include at least 1 narration line.");
      rawNarration = [];
    } else if (rawNarration.length > MAX_NARRATION) {
      errors.push(`Too many narration lines (${rawNarration.length} > ${MAX_NARRATION}).`);
    }

    const cleanedNarration = [];
    rawNarration.forEach((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push(`Narration line ${idx} must be an object.`);
        return;
      }
      const voice = cleanStr(item.voice || (idx % 2 === 0 ? "juno" : "mira")).toLowerCase();
      const text = cleanStr(item.text);
      const fNodes = Array.isArray(item.focus_nodes) ? item.focus_nodes : [];
      const fEdges = Array.isArray(item.focus_edges) ? item.focus_edges : [];

      if (!VALID_VOICES.has(voice)) errors.push(`Narration line ${idx} has invalid voice '${voice}'.`);
      if (!text) errors.push(`Narration line ${idx} has empty text.`);
      else if (hasMarkup(text)) errors.push(`Narration line ${idx} contains forbidden HTML/markup characters.`);

      if (!Array.isArray(item.focus_nodes)) errors.push(`Narration line ${idx} 'focus_nodes' must be a list.`);
      const cleanFNodes = [];
      for (const fn of fNodes) {
        const fns = cleanStr(fn);
        if (!nodeIds.has(fns)) errors.push(`Narration line ${idx} references unknown focus_node '${fns}'.`);
        else cleanFNodes.push(fns);
      }

      const cleanFEdges = [];
      for (const fe of fEdges) {
        if (typeof fe === "number" && Number.isInteger(fe)) {
          if (fe >= 0 && fe < cleanedEdges.length) cleanFEdges.push(fe);
          else errors.push(`Narration line ${idx} references out-of-range focus_edge ${fe}.`);
        } else {
          const fes = cleanStr(fe);
          if (edgeKeys.has(fes)) cleanFEdges.push(fes);
          else errors.push(`Narration line ${idx} references unknown focus_edge '${fes}'.`);
        }
      }

      cleanedNarration.push({
        voice,
        text: text.slice(0, 320),
        focus_nodes: cleanFNodes,
        focus_edges: cleanFEdges,
      });
    });

    if (errors.length) {
      return { ok: false, errors, cleaned: null };
    }

    return {
      ok: true,
      errors: [],
      cleaned: {
        type: dType,
        title,
        lang,
        nodes: cleanedNodes,
        edges: cleanedEdges,
        narration: cleanedNarration,
      },
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { validateDiagram };
  }
  root.__webxDiagramSchema = { validateDiagram };
})(typeof window !== "undefined" ? window : globalThis);

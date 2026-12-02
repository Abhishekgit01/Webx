/* High-DPI Canvas Analytics Charts with Hover Crosshair Tooltips */

const SUBSYSTEM_COLORS = {
  bridge: "#38bdf8",
  polyskill: "#10b981",
  deep_research: "#2dd4bf",
  comments: "#f59e0b",
  policygate: "#f43f5e",
  lenses: "#60a5fa",
  ollama: "#a3e635",
};

const SUBSYSTEM_LABELS = {
  bridge: "Bridge API",
  polyskill: "PolySkill",
  deep_research: "Deep Research",
  comments: "Comment AI",
  policygate: "PolicyGate",
  lenses: "Webx Lenses",
  ollama: "Ollama",
};

function setupHiDpi(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 380;
  const h = canvas.clientHeight || 190;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawGrid(ctx, padL, padT, plotW, plotH, rows = 4) {
  ctx.strokeStyle = "rgba(148, 163, 184, 0.1)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= rows; i += 1) {
    const y = padT + (plotH / rows) * i;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }
}

export function createChartsController({ trafficCanvas, latencyCanvas, histCanvas, donutCanvas, donutLegendEl, tooltipEl }) {
  let latestSnap = null;
  let trafficHoverIdx = -1;
  let latencyHoverIdx = -1;
  let donutHoverKey = null;

  function showTip(clientX, clientY, text) {
    if (!tooltipEl) return;
    tooltipEl.hidden = false;
    tooltipEl.textContent = text;
    tooltipEl.style.left = `${Math.min(window.innerWidth - 240, clientX + 12)}px`;
    tooltipEl.style.top = `${Math.max(8, clientY - 32)}px`;
  }
  function hideTip() {
    if (tooltipEl) tooltipEl.hidden = true;
  }

  function renderTraffic() {
    if (!trafficCanvas) return;
    const { ctx, w, h } = setupHiDpi(trafficCanvas);
    ctx.clearRect(0, 0, w, h);
    const series = (latestSnap && latestSnap.trafficSeries) || [];
    const padL = 34, padR = 12, padT = 14, padB = 24;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);
    drawGrid(ctx, padL, padT, plotW, plotH, 4);

    if (!series.length) return;
    const maxY = Math.max(4, ...series.map((b) => Number(b.total || b.count || 0)));
    ctx.fillStyle = "#64748b";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(String(maxY), 4, padT + 8);
    ctx.fillText("0", 4, padT + plotH);

    const pts = series.map((b, i) => ({
      x: padL + (series.length === 1 ? plotW : (i / (series.length - 1)) * plotW),
      y: padT + plotH - (Number(b.total || b.count || 0) / maxY) * plotH,
      errH: (Number(b.errors || 0) / maxY) * plotH,
      b,
    }));

    // Smooth cubic-bezier area for requests
    ctx.beginPath();
    ctx.moveTo(pts[0].x, padT + plotH);
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i += 1) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      ctx.bezierCurveTo(mx, pts[i].y, mx, pts[i + 1].y, pts[i + 1].x, pts[i + 1].y);
    }
    ctx.lineTo(pts[pts.length - 1].x, padT + plotH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, "rgba(16, 185, 129, 0.34)");
    grad.addColorStop(1, "rgba(16, 185, 129, 0.02)");
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i += 1) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      ctx.bezierCurveTo(mx, pts[i].y, mx, pts[i + 1].y, pts[i + 1].x, pts[i + 1].y);
    }
    ctx.strokeStyle = "#10b981";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Overlaid crimson error bars
    const barW = Math.max(4, plotW / series.length * 0.45);
    for (const p of pts) {
      if (p.errH > 0) {
        ctx.fillStyle = "rgba(244, 63, 94, 0.82)";
        ctx.fillRect(p.x - barW / 2, padT + plotH - p.errH, barW, p.errH);
      }
    }

    if (trafficHoverIdx >= 0 && trafficHoverIdx < pts.length) {
      const hp = pts[trafficHoverIdx];
      ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hp.x, padT);
      ctx.lineTo(hp.x, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#10b981";
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = "#64748b";
    ctx.fillText(series[0].label || "", padL, h - 6);
    ctx.fillText(series[series.length - 1].label || "", w - 58, h - 6);
  }

  function renderLatency() {
    if (!latencyCanvas) return;
    const { ctx, w, h } = setupHiDpi(latencyCanvas);
    ctx.clearRect(0, 0, w, h);
    const series = (latestSnap && latestSnap.latencySeries) || [];
    const padL = 40, padR = 12, padT = 14, padB = 24;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);
    drawGrid(ctx, padL, padT, plotW, plotH, 4);

    if (!series.length) {
      ctx.fillStyle = "#64748b";
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillText("Waiting for request latency samples…", padL + 10, padT + plotH / 2);
      return;
    }

    const maxLat = Math.max(50, ...series.map((s) => Math.max(Number(s.latencyMs || 0), Number(s.p95Ms || 0))));
    ctx.fillStyle = "#64748b";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`${Math.round(maxLat)}ms`, 2, padT + 8);
    ctx.fillText("0ms", 2, padT + plotH);

    const pts = series.map((s, i) => ({
      x: padL + (series.length === 1 ? plotW * 0.5 : (i / (series.length - 1)) * plotW),
      yLat: padT + plotH - (Number(s.latencyMs || 0) / maxLat) * plotH,
      yAvg: padT + plotH - (Number(s.avgMs || 0) / maxLat) * plotH,
      yP95: padT + plotH - (Number(s.p95Ms || 0) / maxLat) * plotH,
      s,
    }));

    // Translucent band between Avg and P95
    ctx.beginPath();
    pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.yP95) : ctx.lineTo(p.x, p.yP95)));
    for (let i = pts.length - 1; i >= 0; i -= 1) ctx.lineTo(pts[i].x, pts[i].yAvg);
    ctx.closePath();
    ctx.fillStyle = "rgba(245, 158, 11, 0.12)";
    ctx.fill();

    // P95 dashed amber line
    ctx.beginPath();
    pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.yP95) : ctx.lineTo(p.x, p.yP95)));
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Avg cyan line
    ctx.beginPath();
    pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.yAvg) : ctx.lineTo(p.x, p.yAvg)));
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Per-request scatter dots
    pts.forEach((p, idx) => {
      ctx.fillStyle = p.s.ok ? "#10b981" : "#f43f5e";
      ctx.beginPath();
      ctx.arc(p.x, p.yLat, idx === latencyHoverIdx ? 5 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function renderHistogram() {
    if (!histCanvas) return;
    const { ctx, w, h } = setupHiDpi(histCanvas);
    ctx.clearRect(0, 0, w, h);
    const buckets = (latestSnap && latestSnap.latencyBuckets) || {};
    const keys = ["<50ms", "50-250ms", "250ms-1s", "1s-5s", ">5s"];
    const colors = ["#10b981", "#38bdf8", "#f59e0b", "#fb923c", "#f43f5e"];
    const total = keys.reduce((n, k) => n + Number(buckets[k] || 0), 0);
    const maxB = Math.max(1, ...keys.map((k) => Number(buckets[k] || 0)));

    const padL = 74, padR = 68, padT = 12, rowH = Math.floor((h - 24) / keys.length);
    ctx.font = "11px ui-monospace, monospace";
    keys.forEach((k, i) => {
      const cnt = Number(buckets[k] || 0);
      const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
      const y = padT + i * rowH;
      const barMaxW = Math.max(20, w - padL - padR);
      const barW = cnt > 0 ? Math.max(4, (cnt / maxB) * barMaxW) : 0;

      ctx.fillStyle = "#94a3b8";
      ctx.fillText(k, 8, y + 16);

      ctx.fillStyle = "rgba(148, 163, 184, 0.08)";
      ctx.fillRect(padL, y + 5, barMaxW, 14);

      if (barW > 0) {
        ctx.fillStyle = colors[i];
        ctx.fillRect(padL, y + 5, barW, 14);
      }

      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(`${cnt} (${pct}%)`, padL + barMaxW + 8, y + 16);
    });
  }

  function renderDonut() {
    if (!donutCanvas) return;
    const { ctx, w, h } = setupHiDpi(donutCanvas);
    ctx.clearRect(0, 0, w, h);
    const sc = (latestSnap && latestSnap.subsystemCounts) || {};
    const entries = Object.entries(sc)
      .map(([k, v]) => ({ key: k, count: Number((v && v.count) || 0), errors: Number((v && v.errors) || 0) }))
      .filter((e) => e.count > 0);
    const total = entries.reduce((n, e) => n + e.count, 0);

    const cx = w / 2, cy = h / 2;
    const radius = Math.min(w, h) * 0.38;
    const innerR = radius * 0.62;

    if (!total) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
      ctx.lineWidth = radius - innerR;
      ctx.beginPath();
      ctx.arc(cx, cy, (radius + innerR) / 2, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      let start = -Math.PI / 2;
      entries.forEach((e) => {
        const sweep = (e.count / total) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, start, start + sweep);
        ctx.arc(cx, cy, innerR, start + sweep, start, true);
        ctx.closePath();
        ctx.fillStyle = SUBSYSTEM_COLORS[e.key] || "#38bdf8";
        ctx.globalAlpha = donutHoverKey && donutHoverKey !== e.key ? 0.35 : 0.95;
        ctx.fill();
        ctx.globalAlpha = 1;
        start += sweep;
      });
    }

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "bold 18px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(String(total), cx, cy + 4);
    ctx.fillStyle = "#64748b";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText("TOTAL", cx, cy + 18);
    ctx.textAlign = "left";

    if (donutLegendEl) {
      while (donutLegendEl.firstChild) donutLegendEl.removeChild(donutLegendEl.firstChild);
      const showList = entries.length ? entries : Object.keys(SUBSYSTEM_LABELS).map((k) => ({ key: k, count: 0, errors: 0 }));
      showList.forEach((e) => {
        const row = document.createElement("div");
        row.className = "legend-item";
        const dot = document.createElement("span");
        dot.className = "legend-dot";
        dot.style.background = SUBSYSTEM_COLORS[e.key] || "#38bdf8";
        const lbl = document.createElement("span");
        lbl.textContent = `${SUBSYSTEM_LABELS[e.key] || e.key}: ${e.count}${e.errors ? ` (${e.errors} err)` : ""}`;
        row.append(dot, lbl);
        row.addEventListener("mouseenter", () => { donutHoverKey = e.key; renderDonut(); });
        row.addEventListener("mouseleave", () => { donutHoverKey = null; renderDonut(); });
        donutLegendEl.appendChild(row);
      });
    }
  }

  if (trafficCanvas) {
    trafficCanvas.addEventListener("pointermove", (ev) => {
      const series = (latestSnap && latestSnap.trafficSeries) || [];
      if (!series.length) return;
      const rect = trafficCanvas.getBoundingClientRect();
      const relX = Math.max(0, Math.min(1, (ev.clientX - rect.left - 34) / Math.max(1, rect.width - 46)));
      const idx = Math.round(relX * (series.length - 1));
      trafficHoverIdx = idx;
      const b = series[idx];
      if (b) showTip(ev.clientX, ev.clientY, `${b.label} UTC · ${b.total || b.count || 0} req · ${b.errors || 0} err`);
      renderTraffic();
    });
    trafficCanvas.addEventListener("pointerleave", () => { trafficHoverIdx = -1; hideTip(); renderTraffic(); });
  }

  if (latencyCanvas) {
    latencyCanvas.addEventListener("pointermove", (ev) => {
      const series = (latestSnap && latestSnap.latencySeries) || [];
      if (!series.length) return;
      const rect = latencyCanvas.getBoundingClientRect();
      const relX = Math.max(0, Math.min(1, (ev.clientX - rect.left - 40) / Math.max(1, rect.width - 52)));
      const idx = Math.round(relX * (series.length - 1));
      latencyHoverIdx = idx;
      const s = series[idx];
      if (s) showTip(ev.clientX, ev.clientY, `${s.action} · ${s.latencyMs}ms (Avg ${s.avgMs}ms · P95 ${s.p95Ms}ms)`);
      renderLatency();
    });
    latencyCanvas.addEventListener("pointerleave", () => { latencyHoverIdx = -1; hideTip(); renderLatency(); });
  }

  function update(snap) {
    latestSnap = snap;
    renderTraffic();
    renderLatency();
    renderHistogram();
    renderDonut();
  }

  window.addEventListener("resize", () => { if (latestSnap) update(latestSnap); });
  return { update };
}

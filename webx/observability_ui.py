"""Standalone dark technical/telemetry Observability Dashboard HTML (zero external CDNs)."""

from __future__ import annotations


def render_observability_html() -> str:
    return """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Webx Observability</title>
  <style>
    :root {
      --bg: #0b0f14;
      --surface: #11161d;
      --surface-2: #161d26;
      --border: #232d3b;
      --text: #e6edf3;
      --muted: #8b949e;
      --emerald: #10b981;
      --emerald-bg: rgba(16, 185, 129, 0.14);
      --amber: #f59e0b;
      --amber-bg: rgba(245, 158, 11, 0.14);
      --rose: #f43f5e;
      --rose-bg: rgba(244, 63, 94, 0.14);
      --blue: #38bdf8;
      --blue-bg: rgba(56, 189, 248, 0.14);
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.45;
    }
    .shell {
      max-width: 1280px;
      margin: 0 auto;
      padding: 18px 20px 36px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-bottom: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand h1 {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .live-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 700;
      background: var(--emerald-bg);
      color: var(--emerald);
      border: 1px solid rgba(16, 185, 129, 0.35);
    }
    .live-pill.polling {
      background: var(--amber-bg);
      color: var(--amber);
      border-color: rgba(245, 158, 11, 0.35);
    }
    .pulse-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
      animation: pulse 1.8s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.82); }
    }
    .meta-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 14px;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
    }
    .meta-strip a {
      color: var(--blue);
      text-decoration: none;
      padding: 3px 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-2);
    }
    .meta-strip a:hover { border-color: var(--blue); }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    @media (max-width: 960px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 560px) {
      .kpi-grid { grid-template-columns: 1fr; }
    }
    .kpi-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 132px;
    }
    .kpi-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      font-weight: 600;
    }
    .kpi-main {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin: 6px 0 4px;
    }
    .kpi-value {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 26px;
      font-weight: 700;
      color: var(--text);
    }
    .kpi-sub {
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      color: var(--muted);
    }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      font-family: var(--mono);
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      font-weight: 700;
    }
    .badge-ok { background: var(--emerald-bg); color: var(--emerald); }
    .badge-warn { background: var(--amber-bg); color: var(--amber); }
    .badge-err { background: var(--rose-bg); color: var(--rose); }
    .badge-info { background: var(--blue-bg); color: var(--blue); }
    .spark {
      width: 100%;
      height: 34px;
      margin-top: 8px;
      display: block;
    }
    .device-list {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .device-chip {
      font-family: var(--mono);
      font-size: 10px;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text);
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-bottom: 16px;
      overflow: hidden;
    }
    .panel-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 16px;
      border-bottom: 1px solid var(--border);
      background: var(--surface-2);
    }
    .panel-head h2 {
      margin: 0;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.01em;
    }
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .filter-btn {
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 3px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .filter-btn.active {
      color: var(--text);
      border-color: var(--blue);
      background: var(--blue-bg);
    }
    .table-wrap {
      overflow-x: auto;
      max-height: 340px;
      overflow-y: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      text-align: left;
      padding: 8px 14px;
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }
    th {
      position: sticky;
      top: 0;
      background: var(--surface);
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-weight: 600;
    }
    td.mono { font-family: var(--mono); font-size: 12px; }
    td.err-cell {
      max-width: 280px;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--rose);
      font-family: var(--mono);
      font-size: 11px;
    }
    .empty-row td {
      text-align: center;
      color: var(--muted);
      padding: 24px 14px;
      font-style: italic;
    }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <h1>Webx Observability</h1>
        <span id="live-pill" class="live-pill"><span class="pulse-dot"></span><span id="live-label">LIVE (SSE)</span></span>
      </div>
      <div class="meta-strip">
        <span>Host: <strong id="meta-host">127.0.0.1:8766</strong></span>
        <span>Uptime: <strong id="meta-uptime">0s</strong></span>
        <a href="/api/observability/metrics" target="_blank" rel="noopener">JSON Snapshot</a>
        <a href="/metrics" target="_blank" rel="noopener">Prometheus /metrics</a>
      </div>
    </header>

    <section class="kpi-grid" aria-label="Primary Telemetry KPIs">
      <article class="kpi-card">
        <div class="kpi-label">Request Traffic</div>
        <div class="kpi-main">
          <span class="kpi-value" id="kpi-rpm">0</span>
          <span class="badge badge-info">req/min</span>
        </div>
        <div class="kpi-sub">Total recorded: <strong id="kpi-total">0</strong></div>
        <svg id="spark-rpm" class="spark" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">Error Monitoring</div>
        <div class="kpi-main">
          <span class="kpi-value" id="kpi-failed">0</span>
          <span id="kpi-err-badge" class="badge badge-ok">0.00%</span>
        </div>
        <div class="kpi-sub">HTTP &gt;= 400 or failed action</div>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">Latency</div>
        <div class="kpi-main">
          <span class="kpi-value" id="kpi-avg-lat">0 ms</span>
          <span id="kpi-p95-badge" class="badge badge-info">P95: 0 ms</span>
        </div>
        <div class="kpi-sub" id="kpi-lat-sub">P50: 0 ms · Max: 0 ms</div>
        <svg id="spark-lat" class="spark" viewBox="0 0 240 34" preserveAspectRatio="none"></svg>
      </article>

      <article class="kpi-card">
        <div class="kpi-label">Active Users / Devices</div>
        <div class="kpi-main">
          <span class="kpi-value" id="kpi-devices">0</span>
          <span class="badge badge-ok">5m window</span>
        </div>
        <div class="kpi-sub">Distinct client IDs seen</div>
        <div id="device-list" class="device-list"></div>
      </article>
    </section>

    <section class="panel" aria-label="Endpoint and Action Performance">
      <div class="panel-head">
        <h2>Endpoint &amp; Action Performance</h2>
        <span class="kpi-sub" id="route-count-label">0 routes</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Route / Action</th>
              <th>Source</th>
              <th>Requests</th>
              <th>Errors</th>
              <th>Avg ms</th>
              <th>P95 ms</th>
              <th>Last Status</th>
            </tr>
          </thead>
          <tbody id="routes-tbody">
            <tr class="empty-row"><td colspan="7">Waiting for real bridge requests or extension actions…</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel" aria-label="Live Activity Stream">
      <div class="panel-head">
        <h2>Live Activity Stream</h2>
        <div class="filters" role="group" aria-label="Event filters">
          <button class="filter-btn active" type="button" data-filter="all">All</button>
          <button class="filter-btn" type="button" data-filter="errors">Errors Only</button>
          <button class="filter-btn" type="button" data-filter="bridge">Bridge</button>
          <button class="filter-btn" type="button" data-filter="extension">Extension</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time (UTC)</th>
              <th>Source</th>
              <th>Method</th>
              <th>Action / Route</th>
              <th>Status</th>
              <th>Latency</th>
              <th>Device</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody id="events-tbody">
            <tr class="empty-row"><td colspan="8">No activity recorded yet.</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    (function () {
      "use strict";
      var activeFilter = "all";
      var lastSnapshot = null;
      var pollTimer = null;

      var $ = function (id) { return document.getElementById(id); };
      $("meta-host").textContent = window.location.host || "127.0.0.1:8766";

      function clearNode(el) {
        while (el && el.firstChild) el.removeChild(el.firstChild);
      }

      function formatUptime(sec) {
        var s = Math.floor(Number(sec || 0));
        if (s < 60) return s + "s";
        var m = Math.floor(s / 60);
        if (m < 60) return m + "m " + (s % 60) + "s";
        var h = Math.floor(m / 60);
        return h + "h " + (m % 60) + "m";
      }

      function renderSparkline(svgEl, values, strokeColor) {
        clearNode(svgEl);
        if (!svgEl || !values || !values.length) return;
        var w = 240, h = 34, pad = 3;
        var maxV = Math.max.apply(null, values.concat([1]));
        var pts = values.map(function (v, i) {
          var x = values.length === 1 ? w : (i / (values.length - 1)) * w;
          var y = h - pad - ((v / maxV) * (h - pad * 2));
          return x.toFixed(1) + "," + y.toFixed(1);
        }).join(" ");
        var poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
        poly.setAttribute("fill", "none");
        poly.setAttribute("stroke", strokeColor);
        poly.setAttribute("stroke-width", "1.8");
        poly.setAttribute("points", pts);
        svgEl.appendChild(poly);
      }

      function makeBadge(text, cls) {
        var span = document.createElement("span");
        span.className = "badge " + cls;
        span.textContent = text;
        return span;
      }

      function renderSnapshot(snap) {
        if (!snap) return;
        lastSnapshot = snap;
        $("meta-uptime").textContent = formatUptime(snap.uptimeSec);
        $("kpi-rpm").textContent = String(snap.requestsPerMin || 0);
        $("kpi-total").textContent = String(snap.totalRequests || 0);
        $("kpi-failed").textContent = String(snap.failedRequests || 0);

        var errPct = Number(snap.errorRatePct || 0);
        var errBadge = $("kpi-err-badge");
        errBadge.textContent = errPct.toFixed(2) + "%";
        errBadge.className = "badge " + (errPct === 0 ? "badge-ok" : (errPct < 10 ? "badge-warn" : "badge-err"));

        $("kpi-avg-lat").textContent = Number(snap.avgLatencyMs || 0).toFixed(1) + " ms";
        $("kpi-p95-badge").textContent = "P95: " + Number(snap.p95LatencyMs || 0).toFixed(1) + " ms";
        $("kpi-lat-sub").textContent = "P50: " + Number(snap.p50LatencyMs || 0).toFixed(1) + " ms · Max: " + Number(snap.maxLatencyMs || 0).toFixed(1) + " ms";

        $("kpi-devices").textContent = String(snap.activeDevicesCount || 0);
        var devBox = $("device-list");
        clearNode(devBox);
        (snap.activeDevices || []).slice(0, 6).forEach(function (d) {
          var chip = document.createElement("span");
          chip.className = "device-chip";
          chip.textContent = (d.deviceLabel || d.clientId) + " (" + d.requestCount + ")";
          chip.title = d.clientId;
          devBox.appendChild(chip);
        });

        renderSparkline($("spark-rpm"), (snap.trafficSeries || []).map(function (b) { return b.count || 0; }), "#38bdf8");
        renderSparkline($("spark-lat"), (snap.latencySeries || []).map(function (b) { return b.latencyMs || 0; }), "#10b981");

        var routes = snap.routeStats || [];
        $("route-count-label").textContent = routes.length + (routes.length === 1 ? " route" : " routes");
        var rTbody = $("routes-tbody");
        clearNode(rTbody);
        if (!routes.length) {
          var emptyR = document.createElement("tr");
          emptyR.className = "empty-row";
          var tdR = document.createElement("td");
          tdR.colSpan = 7;
          tdR.textContent = "Waiting for real bridge requests or extension actions…";
          emptyR.appendChild(tdR);
          rTbody.appendChild(emptyR);
        } else {
          routes.forEach(function (r) {
            var tr = document.createElement("tr");
            var c1 = document.createElement("td"); c1.className = "mono"; c1.textContent = r.key;
            var c2 = document.createElement("td"); c2.appendChild(makeBadge(r.source, r.source === "extension" ? "badge-info" : "badge-ok"));
            var c3 = document.createElement("td"); c3.className = "mono"; c3.textContent = String(r.count);
            var c4 = document.createElement("td"); c4.className = "mono"; c4.textContent = String(r.errors);
            var c5 = document.createElement("td"); c5.className = "mono"; c5.textContent = Number(r.avgMs || 0).toFixed(1);
            var c6 = document.createElement("td"); c6.className = "mono"; c6.textContent = Number(r.p95Ms || 0).toFixed(1);
            var c7 = document.createElement("td"); c7.appendChild(makeBadge(String(r.lastStatus), r.lastOk ? "badge-ok" : "badge-err"));
            tr.append(c1, c2, c3, c4, c5, c6, c7);
            rTbody.appendChild(tr);
          });
        }

        renderEventsTable();
      }

      function renderEventsTable() {
        var evs = (lastSnapshot && lastSnapshot.recentEvents) || [];
        var filtered = evs.filter(function (e) {
          if (activeFilter === "errors") return !e.ok;
          if (activeFilter === "bridge") return e.source === "bridge";
          if (activeFilter === "extension") return e.source === "extension";
          return true;
        });
        var eTbody = $("events-tbody");
        clearNode(eTbody);
        if (!filtered.length) {
          var emptyE = document.createElement("tr");
          emptyE.className = "empty-row";
          var tdE = document.createElement("td");
          tdE.colSpan = 8;
          tdE.textContent = evs.length ? "No matching events for current filter." : "No activity recorded yet.";
          emptyE.appendChild(tdE);
          eTbody.appendChild(emptyE);
          return;
        }
        filtered.forEach(function (e) {
          var tr = document.createElement("tr");
          var c1 = document.createElement("td"); c1.className = "mono"; c1.textContent = e.isoTime || "";
          var c2 = document.createElement("td"); c2.appendChild(makeBadge(e.source, e.source === "extension" ? "badge-info" : "badge-ok"));
          var c3 = document.createElement("td"); c3.className = "mono"; c3.textContent = e.method || "GET";
          var c4 = document.createElement("td"); c4.className = "mono"; c4.textContent = e.action || e.route || "/";
          var c5 = document.createElement("td"); c5.appendChild(makeBadge(e.ok ? String(e.statusCode || 200) : String(e.statusCode || "ERR"), e.ok ? "badge-ok" : "badge-err"));
          var c6 = document.createElement("td"); c6.className = "mono"; c6.textContent = Number(e.latencyMs || 0).toFixed(1) + " ms";
          var c7 = document.createElement("td"); c7.className = "mono"; c7.textContent = e.deviceLabel || e.clientId || "local";
          var c8 = document.createElement("td"); c8.className = "err-cell"; c8.textContent = e.errorDetail || "";
          tr.append(c1, c2, c3, c4, c5, c6, c7, c8);
          eTbody.appendChild(tr);
        });
      }

      document.querySelectorAll(".filter-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
          activeFilter = btn.getAttribute("data-filter") || "all";
          document.querySelectorAll(".filter-btn").forEach(function (b) {
            b.classList.toggle("active", b === btn);
          });
          renderEventsTable();
        });
      });

      function fetchSnapshot() {
        fetch("/api/observability/metrics", { cache: "no-store" })
          .then(function (r) { return r.json(); })
          .then(renderSnapshot)
          .catch(function () {});
      }

      function setLiveMode(isSse) {
        var pill = $("live-pill");
        var lbl = $("live-label");
        if (isSse) {
          pill.classList.remove("polling");
          lbl.textContent = "LIVE (SSE)";
        } else {
          pill.classList.add("polling");
          lbl.textContent = "POLLING (2s)";
        }
      }

      function startPolling() {
        setLiveMode(false);
        if (!pollTimer) pollTimer = setInterval(fetchSnapshot, 2000);
      }

      function stopPolling() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      }

      fetchSnapshot();
      if (typeof EventSource !== "undefined") {
        var es = new EventSource("/api/observability/stream");
        es.onopen = function () { setLiveMode(true); stopPolling(); };
        es.onmessage = function (ev) {
          try { renderSnapshot(JSON.parse(ev.data)); } catch (_e) {}
        };
        es.onerror = function () { startPolling(); };
      } else {
        startPolling();
      }
    })();
  </script>
</body>
</html>
"""

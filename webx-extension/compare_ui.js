/* Webx Smart Cross-Website Compare Tabs Modal (Closed Shadow DOM, Zero innerHTML/eval). */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxCompareUi) return;

  const STYLES = `
    :host { all: initial; }
    .cmp-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(2, 6, 23, 0.58);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      font-family: "Webx Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #f8fafc;
    }
    .cmp-modal {
      width: min(880px, calc(100vw - 32px));
      max-height: 82vh;
      overflow-y: auto;
      border-radius: 18px;
      background: rgba(15, 23, 42, 0.96);
      border: 1px solid rgba(52, 211, 153, 0.32);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      box-sizing: border-box;
    }
    .cmp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      padding-bottom: 10px;
    }
    .cmp-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: #ecfdf5;
    }
    .cmp-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .cmp-btn {
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: rgba(30, 41, 59, 0.9);
      color: #f8fafc;
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .cmp-btn:hover { background: rgba(51, 65, 85, 0.95); }
    .cmp-btn.primary {
      background: #059669;
      border-color: #10b981;
      color: #ffffff;
    }
    .cmp-btn.primary:hover { background: #10b981; }
    .cmp-tabs-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .cmp-tab-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.65);
      color: #cbd5e1;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .cmp-tab-pill.active {
      border-color: rgba(16, 185, 129, 0.65);
      background: rgba(6, 78, 59, 0.45);
      color: #ecfdf5;
    }
    .cmp-tune-box {
      background: rgba(30, 41, 59, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 12px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .cmp-question {
      margin: 0;
      font-size: 12px;
      color: #a7f3d0;
      font-weight: 600;
    }
    .cmp-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .cmp-chip {
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(15, 23, 42, 0.7);
      color: #e2e8f0;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .cmp-chip.active {
      background: #059669;
      border-color: #10b981;
      color: #ffffff;
    }
    .cmp-pref-row {
      display: flex;
      gap: 8px;
    }
    .cmp-pref-input {
      flex: 1;
      min-width: 0;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: rgba(15, 23, 42, 0.85);
      color: #f8fafc;
      padding: 7px 10px;
      font-size: 12px;
      outline: none;
    }
    .cmp-pref-input:focus { border-color: #10b981; }
    .cmp-podium {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 12px;
    }
    .cmp-card {
      border-radius: 14px;
      border: 1px solid rgba(148, 163, 184, 0.22);
      background: rgba(30, 41, 59, 0.55);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .cmp-card.winner {
      border: 1.5px solid #10b981;
      background: linear-gradient(160deg, rgba(6, 78, 59, 0.42), rgba(15, 23, 42, 0.9));
      box-shadow: 0 0 24px rgba(16, 185, 129, 0.16);
    }
    .cmp-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cmp-badge {
      font-size: 11px;
      font-weight: 700;
      color: #6ee7b7;
    }
    .cmp-score {
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.2);
      border: 1px solid rgba(52, 211, 153, 0.45);
      color: #a7f3d0;
      font-size: 11px;
      font-weight: 800;
    }
    .cmp-site {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(148, 163, 184, 0.16);
      color: #e2e8f0;
      font-size: 10px;
      font-weight: 700;
      align-self: flex-start;
    }
    .cmp-prod-title {
      margin: 0;
      font-size: 13px;
      font-weight: 700;
      color: #f8fafc;
      line-height: 1.35;
    }
    .cmp-price-row {
      display: flex;
      align-items: baseline;
      gap: 10px;
      font-size: 13px;
    }
    .cmp-price {
      font-size: 16px;
      font-weight: 800;
      color: #34d399;
    }
    .cmp-rating {
      font-size: 12px;
      color: #cbd5e1;
    }
    .cmp-bullets {
      margin: 0;
      padding-left: 16px;
      font-size: 12px;
      color: #e2e8f0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .cmp-tradeoff {
      font-size: 11px;
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.1);
      border-left: 2.5px solid #f59e0b;
      padding: 4px 8px;
      border-radius: 4px;
    }
    .cmp-best-for {
      font-size: 11px;
      color: #94a3b8;
      font-style: italic;
    }
    .cmp-runners {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .cmp-runner-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 10px;
      background: rgba(30, 41, 59, 0.45);
      border: 1px solid rgba(148, 163, 184, 0.16);
      font-size: 12px;
    }
    .cmp-matrix-details {
      border: 1px solid rgba(148, 163, 184, 0.2);
      border-radius: 12px;
      padding: 8px 12px;
      background: rgba(15, 23, 42, 0.65);
    }
    .cmp-matrix-summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 700;
      color: #cbd5e1;
    }
    .cmp-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
      font-size: 11px;
    }
    .cmp-table th, .cmp-table td {
      padding: 6px 8px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.12);
      text-align: left;
    }
    .cmp-table th { color: #94a3b8; font-weight: 700; }
    .cmp-cell-win {
      color: #34d399;
      font-weight: 700;
      background: rgba(16, 185, 129, 0.08);
      border-radius: 4px;
    }
  `;

  let hostEl = null;
  let shadow = null;
  let backdropEl = null;
  let currentPriority = "best_overall";
  let currentPref = "";
  let selectedTabIds = null;
  let keyBound = false;

  function close() {
    if (hostEl && hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
    hostEl = null;
    shadow = null;
    backdropEl = null;
    return true;
  }

  function ensureHost() {
    if (hostEl && hostEl.isConnected && shadow && backdropEl) return backdropEl;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-webx-compare-host", "true");
    hostEl.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;";
    shadow = hostEl.attachShadow({ mode: "closed" });

    const styleEl = document.createElement("style");
    styleEl.textContent = STYLES;
    shadow.appendChild(styleEl);

    backdropEl = document.createElement("div");
    backdropEl.className = "cmp-backdrop";
    backdropEl.addEventListener("click", (e) => {
      if (e.target === backdropEl) close();
    });
    shadow.appendChild(backdropEl);
    (document.documentElement || document.body).appendChild(hostEl);

    if (!keyBound) {
      keyBound = true;
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && hostEl && hostEl.isConnected) close();
      }, true);
    }
    return backdropEl;
  }

  function sendMsg(type, payload) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage({ __webx: true, type, payload: payload || {} }, (res) => resolve(res || null));
      } catch (_e) {
        resolve(null);
      }
    });
  }

  function renderData(data) {
    const backdrop = ensureHost();
    backdrop.textContent = "";

    const modal = document.createElement("section");
    modal.className = "cmp-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", "Webx Smart Tab Comparison");

    const rankings = Array.isArray(data && data.rankings) ? data.rankings : [];
    const candidates = Array.isArray(data && data.tabCandidates) ? data.tabCandidates : [];
    const sites = Array.from(new Set(rankings.map((r) => r.site).filter(Boolean)));
    const cat = (data && data.detected_category) || "Products";

    // 1. Header
    const header = document.createElement("div");
    header.className = "cmp-header";
    const hTitle = document.createElement("h2");
    hTitle.className = "cmp-title";
    hTitle.textContent = `Comparing ${rankings.length} ${cat}${sites.length ? ` across ${sites.join(" & ")}` : ""}`;
    header.appendChild(hTitle);

    const hActions = document.createElement("div");
    hActions.className = "cmp-header-actions";
    const speakBtn = document.createElement("button");
    speakBtn.type = "button";
    speakBtn.className = "cmp-btn primary";
    speakBtn.textContent = (global.__webxI18n && global.__webxI18n.t("speak_verdict")) || "🔊 Speak Verdict";
    speakBtn.addEventListener("click", () => {
      const verdict = (data && data.verdict_spoken) || (rankings[0] ? `${rankings[0].site} wins at ${rankings[0].score} out of 100.` : "");
      if (verdict) sendMsg("voice:speak", { text: verdict, voice: "Juno" });
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "cmp-btn";
    closeBtn.textContent = "Close (Esc)";
    closeBtn.addEventListener("click", close);
    hActions.appendChild(speakBtn);
    hActions.appendChild(closeBtn);
    header.appendChild(hActions);
    modal.appendChild(header);

    // 2. Explicit Tab Consent Strip (@tab pills)
    if (candidates.length > 0) {
      const strip = document.createElement("div");
      strip.className = "cmp-tabs-strip";
      const lbl = document.createElement("span");
      lbl.style.cssText = "font-size:11px;color:#94a3b8;font-weight:600;margin-right:4px;";
      lbl.textContent = "Tabs:";
      strip.appendChild(lbl);

      for (const c of candidates) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = c.selected ? "cmp-tab-pill active" : "cmp-tab-pill";
        pill.textContent = `${c.selected ? "✓ " : "+ "}@${c.site} · ${String(c.title || "").slice(0, 22)}`;
        pill.addEventListener("click", async () => {
          const nextIds = candidates
            .filter((x) => (x.tabId === c.tabId ? !x.selected : x.selected))
            .map((x) => x.tabId);
          selectedTabIds = nextIds;
          const updated = await sendMsg("tabs:smartCompare", {
            selectedTabIds: nextIds,
            priority: currentPriority,
            custom_preference: currentPref,
          });
          if (updated) renderData(updated);
        });
        strip.appendChild(pill);
      }
      modal.appendChild(strip);
    }

    // 3. Interactive "Ask / Tune Priority" Bar
    const tuneBox = document.createElement("div");
    tuneBox.className = "cmp-tune-box";
    const qEl = document.createElement("p");
    qEl.className = "cmp-question";
    qEl.textContent = (data && data.follow_up_question) || "What matters most for this buy?";
    tuneBox.appendChild(qEl);

    const chipsRow = document.createElement("div");
    chipsRow.className = "cmp-chips";
    const chips = Array.isArray(data && data.suggested_chips) ? data.suggested_chips : [
      { id: "best_overall", label: "Best Overall" },
      { id: "best_value", label: "Best Value" },
      { id: "top_rated", label: "Top Rated" },
      { id: "lowest_cost", label: "Lowest Cost" },
    ];
    for (const ch of chips) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = ch.id === currentPriority ? "cmp-chip active" : "cmp-chip";
      btn.textContent = ch.label;
      btn.addEventListener("click", async () => {
        currentPriority = ch.id;
        const updated = await sendMsg("tabs:smartCompare", {
          selectedTabIds,
          priority: currentPriority,
          custom_preference: currentPref,
        });
        if (updated) renderData(updated);
      });
      chipsRow.appendChild(btn);
    }
    tuneBox.appendChild(chipsRow);

    const prefRow = document.createElement("div");
    prefRow.className = "cmp-pref-row";
    const prefInput = document.createElement("input");
    prefInput.type = "text";
    prefInput.className = "cmp-pref-input";
    prefInput.placeholder = "e.g., under ₹25k, 5-star energy, front load, long warranty...";
    prefInput.value = currentPref;
    const rerankBtn = document.createElement("button");
    rerankBtn.type = "button";
    rerankBtn.className = "cmp-btn primary";
    rerankBtn.textContent = (global.__webxI18n && global.__webxI18n.t("re_rank")) || "Re-Rank";
    const triggerRerank = async () => {
      currentPref = prefInput.value.trim();
      const updated = await sendMsg("tabs:smartCompare", {
        selectedTabIds,
        priority: currentPriority,
        custom_preference: currentPref,
      });
      if (updated) renderData(updated);
    };
    rerankBtn.addEventListener("click", triggerRerank);
    prefInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); triggerRerank(); }
    });
    prefRow.appendChild(prefInput);
    prefRow.appendChild(rerankBtn);
    tuneBox.appendChild(prefRow);
    modal.appendChild(tuneBox);

    // 4. Podium Cards (#1 & #2)
    const podium = document.createElement("div");
    podium.className = "cmp-podium";
    for (const item of rankings.slice(0, 2)) {
      const card = document.createElement("article");
      card.className = item.rank === 1 ? "cmp-card winner" : "cmp-card";

      const top = document.createElement("div");
      top.className = "cmp-card-top";
      const badge = document.createElement("span");
      badge.className = "cmp-badge";
      badge.textContent = item.badge || `#${item.rank}`;
      const score = document.createElement("span");
      score.className = "cmp-score";
      score.textContent = `${item.score}/100`;
      top.appendChild(badge);
      top.appendChild(score);
      card.appendChild(top);

      const site = document.createElement("span");
      site.className = "cmp-site";
      site.textContent = item.site || "Web";
      card.appendChild(site);

      const title = document.createElement("h3");
      title.className = "cmp-prod-title";
      title.textContent = item.title || "Product";
      card.appendChild(title);

      const priceRow = document.createElement("div");
      priceRow.className = "cmp-price-row";
      const priceEl = document.createElement("span");
      priceEl.className = "cmp-price";
      priceEl.textContent = item.price || "—";
      const ratEl = document.createElement("span");
      ratEl.className = "cmp-rating";
      ratEl.textContent = item.rating ? `★ ${item.rating}/5 (${Number(item.review_count || 0).toLocaleString()})` : "no rating on card";
      priceRow.appendChild(priceEl);
      priceRow.appendChild(ratEl);
      card.appendChild(priceRow);

      const ul = document.createElement("ul");
      ul.className = "cmp-bullets";
      for (const b of item.why_it_wins || []) {
        const li = document.createElement("li");
        li.textContent = b;
        ul.appendChild(li);
      }
      card.appendChild(ul);

      if (item.tradeoffs) {
        const tr = document.createElement("div");
        tr.className = "cmp-tradeoff";
        tr.textContent = `Watch out: ${item.tradeoffs}`;
        card.appendChild(tr);
      }

      if (item.best_for) {
        const bf = document.createElement("div");
        bf.className = "cmp-best-for";
        bf.textContent = item.best_for;
        card.appendChild(bf);
      }

      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = item.rank === 1 ? "cmp-btn primary" : "cmp-btn";
      jumpBtn.style.alignSelf = "flex-start";
      jumpBtn.textContent = (global.__webxI18n && global.__webxI18n.t("jump_to_tab")) || "Jump to Tab →";
      jumpBtn.addEventListener("click", () => sendMsg("tabs:jumpTo", { tabId: item.tabId }));
      card.appendChild(jumpBtn);

      podium.appendChild(card);
    }
    modal.appendChild(podium);

    // 5. Ranked Table (Rank, Product, Price, Rating (reviews), Score) with column winners marked
    if (rankings.length > 0) {
      const colWin = (data && data.column_winners) || {};
      const rTbl = document.createElement("table");
      rTbl.className = "cmp-table";
      const rHead = document.createElement("thead");
      const rhRow = document.createElement("tr");
      for (const hTxt of ["Rank", "Product", "Price", "Rating (reviews)", "Score"]) {
        const th = document.createElement("th");
        th.textContent = hTxt;
        rhRow.appendChild(th);
      }
      rHead.appendChild(rhRow);
      rTbl.appendChild(rHead);

      const rBody = document.createElement("tbody");
      for (const item of rankings.slice(0, 8)) {
        const tr = document.createElement("tr");
        const tdRank = document.createElement("td");
        tdRank.textContent = `#${item.rank}`;
        const tdProd = document.createElement("td");
        tdProd.textContent = `[${item.site}] ${String(item.title || "").slice(0, 44)}`;
        const tdPrice = document.createElement("td");
        tdPrice.textContent = item.price || "—";
        if (colWin.price !== undefined && item.tabId === colWin.price) {
          tdPrice.className = "cmp-cell-win";
          tdPrice.textContent = `★ ${tdPrice.textContent}`;
        }
        const tdRat = document.createElement("td");
        tdRat.textContent = item.rating
          ? `${Number(item.rating).toFixed(1)} (${Number(item.review_count || 0).toLocaleString()})`
          : "no rating on card";
        if (colWin.rating !== undefined && item.tabId === colWin.rating) {
          tdRat.className = "cmp-cell-win";
          tdRat.textContent = `★ ${tdRat.textContent}`;
        }
        const tdScore = document.createElement("td");
        tdScore.textContent = `${item.score}/100`;
        if (colWin.score !== undefined && item.tabId === colWin.score) {
          tdScore.className = "cmp-cell-win";
          tdScore.textContent = `★ ${tdScore.textContent}`;
        }
        tr.appendChild(tdRank);
        tr.appendChild(tdProd);
        tr.appendChild(tdPrice);
        tr.appendChild(tdRat);
        tr.appendChild(tdScore);
        rBody.appendChild(tr);
      }
      rTbl.appendChild(rBody);
      modal.appendChild(rTbl);
    }

    // 5b. Excluded items with explicit reasons (never silently dropped)
    const excluded = Array.isArray(data && data.excluded) ? data.excluded : [];
    if (excluded.length > 0) {
      const exDet = document.createElement("details");
      exDet.className = "cmp-matrix-details";
      const exSum = document.createElement("summary");
      exSum.className = "cmp-matrix-summary";
      exSum.textContent = `Excluded (${excluded.length}) — click for reasons`;
      exDet.appendChild(exSum);
      for (const ex of excluded) {
        const row = document.createElement("div");
        row.style.cssText = "font-size:12px;color:#cbd5e1;padding:4px 0;";
        row.textContent = `• ${String(ex.title || "").slice(0, 52)} (${ex.price || "—"}): ${ex.reason}`;
        exDet.appendChild(row);
      }
      modal.appendChild(exDet);
    }

    // 5c. Optional "Check top 3 deeply" toggle (off by default, asks before opening tabs)
    if (rankings.length > 0) {
      const deepRow = document.createElement("div");
      deepRow.style.cssText = "display:flex;align-items:center;gap:10px;flex-wrap:wrap;";
      const deepBtn = document.createElement("button");
      deepBtn.type = "button";
      deepBtn.className = "cmp-btn";
      deepBtn.textContent = "Check top 3 deeply";
      deepBtn.addEventListener("click", async () => {
        const urls = rankings.slice(0, 3).map((r) => r.url).filter(Boolean);
        if (!urls.length) return;
        const ok = global.confirm ? global.confirm(`Open top ${urls.length} product pages in background tabs to read specs/warranty/returns?`) : false;
        if (!ok) return;
        deepBtn.disabled = true;
        deepBtn.textContent = "Checking top 3…";
        await sendMsg("search:deepCheckTop3", { urls });
        deepBtn.textContent = "Deep check complete ✓";
      });
      deepRow.appendChild(deepBtn);
      modal.appendChild(deepRow);
    }

    // 6. Collapsible Spec Matrix
    const matrix = Array.isArray(data && data.spec_matrix) ? data.spec_matrix : [];
    if (matrix.length > 0 && rankings.length > 0) {
      const det = document.createElement("details");
      det.className = "cmp-matrix-details";
      const sum = document.createElement("summary");
      sum.className = "cmp-matrix-summary";
      sum.textContent = "Side-by-Side Spec Matrix";
      det.appendChild(sum);

      const tbl = document.createElement("table");
      tbl.className = "cmp-table";
      const thead = document.createElement("thead");
      const hRow = document.createElement("tr");
      const th0 = document.createElement("th");
      th0.textContent = "Spec";
      hRow.appendChild(th0);
      for (const r of rankings.slice(0, 5)) {
        const th = document.createElement("th");
        th.textContent = `#${r.rank} ${r.site}`;
        hRow.appendChild(th);
      }
      thead.appendChild(hRow);
      tbl.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (const mRow of matrix) {
        const tr = document.createElement("tr");
        const tdLbl = document.createElement("td");
        tdLbl.textContent = mRow.label;
        tr.appendChild(tdLbl);
        const byTid = new Map((mRow.values || []).map((v) => [String(v.tabId), v]));
        for (const r of rankings.slice(0, 5)) {
          const td = document.createElement("td");
          const cell = byTid.get(String(r.tabId));
          td.textContent = cell ? cell.value : "—";
          if (cell && cell.is_winner) td.className = "cmp-cell-win";
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      det.appendChild(tbl);
      modal.appendChild(det);
    }

    backdrop.appendChild(modal);
  }

  async function open(opts = {}) {
    currentPriority = String(opts.priority || "best_overall");
    currentPref = String(opts.custom_preference || "");
    selectedTabIds = null;
    ensureHost();
    backdropEl.textContent = "";
    const loading = document.createElement("div");
    loading.className = "cmp-modal";
    loading.textContent = "Comparing open tabs & extracting specs…";
    backdropEl.appendChild(loading);

    const data = await sendMsg("tabs:smartCompare", {
      priority: currentPriority,
      custom_preference: currentPref,
    });
    if (data && data.ok) {
      renderData(data);
    } else {
      close();
    }
    return data;
  }

  window.__webxCompareUi = {
    open,
    renderData,
    close,
    isOpen: () => Boolean(hostEl && hostEl.isConnected),
  };
})();

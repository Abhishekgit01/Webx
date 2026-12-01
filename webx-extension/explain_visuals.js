/* Webx Cinema Spotlight & Karaoke Storyboard Dock (Closed Shadow DOM, Zero innerHTML/eval). */
(() => {
  "use strict";
  if (window.top !== window) return;
  if (window.__webxExplainVisuals) return;

  const STYLES = `
    :host { all: initial; }
    .cin-dock {
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%);
      z-index: 2147483647;
      width: min(720px, calc(100vw - 24px));
      border-radius: 18px;
      background: rgba(15, 23, 42, 0.94);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border: 1px solid rgba(52, 211, 153, 0.42);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
      padding: 12px 14px;
      color: #f8fafc;
      font-family: "Webx Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      gap: 9px;
      box-sizing: border-box;
    }
    .cin-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cin-storyboard {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      flex: 1;
    }
    .cin-beat-pill {
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.78);
      color: #cbd5e1;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .cin-beat-pill.active {
      background: #059669;
      border-color: #34d399;
      color: #ffffff;
    }
    .cin-wave-wrap {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .cin-eq {
      display: inline-flex;
      align-items: flex-end;
      gap: 2px;
      height: 16px;
    }
    .cin-eq-bar {
      width: 3px;
      height: 5px;
      border-radius: 2px;
      background: #34d399;
      transition: height 60ms linear;
    }
    .cin-eq.playing .cin-eq-bar {
      animation: cinWave 0.65s ease-in-out infinite alternate;
    }
    .cin-eq.playing .cin-eq-bar:nth-child(2) { animation-delay: 0.1s; }
    .cin-eq.playing .cin-eq-bar:nth-child(3) { animation-delay: 0.2s; }
    .cin-eq.playing .cin-eq-bar:nth-child(4) { animation-delay: 0.3s; }
    .cin-eq.playing .cin-eq-bar:nth-child(5) { animation-delay: 0.15s; }
    .cin-eq.playing .cin-eq-bar:nth-child(6) { animation-delay: 0.25s; }
    .cin-eq.playing .cin-eq-bar:nth-child(7) { animation-delay: 0.05s; }
    @keyframes cinWave {
      0% { height: 4px; opacity: 0.6; }
      100% { height: 15px; opacity: 1; }
    }
    .cin-provider {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(52, 211, 153, 0.35);
      color: #a7f3d0;
    }
    .cin-caption {
      font-size: 14px;
      line-height: 1.5;
      color: #94a3b8;
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .cin-word {
      transition: color 80ms ease;
    }
    .cin-word.spoken {
      color: #ecfdf5;
    }
    .cin-word.active {
      color: #34d399;
      font-weight: 700;
    }
    .cin-facts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .cin-fact-chip {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      background: rgba(8, 145, 178, 0.18);
      border: 1px solid rgba(34, 211, 238, 0.35);
      color: #a5f3fc;
    }
    .cin-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      border-top: 1px solid rgba(148, 163, 184, 0.16);
      padding-top: 8px;
    }
    .cin-btn-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .cin-btn {
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: rgba(30, 41, 59, 0.85);
      color: #f8fafc;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .cin-btn:hover { background: rgba(51, 65, 85, 0.95); }
    .cin-btn.primary {
      background: #059669;
      border-color: #10b981;
      color: #ffffff;
    }
  `;

  let hostEl = null;
  let shadow = null;
  let dockEl = null;
  let speechGenerationId = 0;
  let activeAudio = null;
  let karaokeRaf = 0;
  let paused = false;
  let currentBeats = [];
  let currentLang = "en";
  let currentIdx = 0;
  let wordSpans = [];
  let onLangSwitchCb = null;
  let keyBound = false;
  const prefetchCache = new Map();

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

  function stopAudioOnly() {
    if (karaokeRaf) {
      cancelAnimationFrame(karaokeRaf);
      karaokeRaf = 0;
    }
    if (activeAudio) {
      try { activeAudio.pause(); activeAudio.currentTime = 0; } catch (_e) { }
      activeAudio = null;
    }
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch (_e) { }
  }

  function stop() {
    speechGenerationId += 1;
    paused = false;
    stopAudioOnly();
    prefetchCache.clear();
    sendMsg("voice:stopAll", {});
    if (window.__webxLensCanvas) window.__webxLensCanvas.clear();
    if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    hostEl = null;
    shadow = null;
    dockEl = null;
    return true;
  }

  function ensureDock() {
    if (hostEl && hostEl.isConnected && shadow && dockEl) return dockEl;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-webx-cinema-host", "true");
    hostEl.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    shadow = hostEl.attachShadow({ mode: "closed" });

    const styleEl = document.createElement("style");
    styleEl.textContent = STYLES;
    shadow.appendChild(styleEl);

    dockEl = document.createElement("section");
    dockEl.className = "cin-dock";
    dockEl.setAttribute("role", "region");
    dockEl.setAttribute("aria-label", "Webx Cinema Spotlight");
    shadow.appendChild(dockEl);

    (document.documentElement || document.body).appendChild(hostEl);
    if (!keyBound) {
      keyBound = true;
      window.addEventListener("keydown", (e) => {
        if ((e.key === "Escape" || (e.shiftKey && (e.key === "PageUp" || e.code === "PageUp"))) && hostEl && hostEl.isConnected) {
          stop();
        }
      }, true);
    }
    return dockEl;
  }

  function findTargetBlock(beat, idx) {
    const blocks = Array.from(document.querySelectorAll("h1, h2, h3, p, li, tr, blockquote")).filter((el) => {
      if (el.closest("[data-webx-lens-host],[data-webx-host],[data-webx-cinema-host],[data-webx-compare-host]")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 12 && String(el.textContent || "").trim().length >= 16;
    });
    if (!blocks.length) return null;

    const quote = String((beat && beat.anchor_quote) || "").trim().toLowerCase();
    if (quote && quote.length >= 6) {
      const exact = blocks.find((b) => String(b.textContent || "").toLowerCase().includes(quote));
      if (exact) return exact;
      const qWords = quote.split(/\s+/).filter((w) => w.length >= 4);
      let best = null;
      let bestScore = 0;
      for (const b of blocks) {
        const bt = String(b.textContent || "").toLowerCase();
        let sc = 0;
        for (const w of qWords) if (bt.includes(w)) sc += 1;
        if (sc > bestScore) { bestScore = sc; best = b; }
      }
      if (best && bestScore >= 2) return best;
    }

    const highlights = Array.isArray(beat && beat.highlights) ? beat.highlights : [];
    for (const h of highlights) {
      const hw = String(h || "").toLowerCase();
      if (hw.length >= 3) {
        const hit = blocks.find((b) => String(b.textContent || "").toLowerCase().includes(hw));
        if (hit) return hit;
      }
    }

    return blocks[Math.min(idx, blocks.length - 1)] || blocks[0];
  }

  function highlightSpotlight(beat, idx) {
    const target = findTargetBlock(beat, idx);
    if (!target || !window.__webxLensCanvas || typeof window.__webxLensCanvas.drawSpotlight !== "function") return;
    const r = target.getBoundingClientRect();
    const vh = window.innerHeight || 720;
    if (r.top < 72 || r.bottom > vh - 190) {
      try { target.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_e) { }
    }
    window.__webxLensCanvas.drawSpotlight(target, {
      step: idx + 1,
      total: currentBeats.length,
      label: beat.label || `Beat ${idx + 1}`,
    });
  }

  function updateKaraoke(progress01) {
    if (!wordSpans.length) return;
    const activeIdx = Math.min(wordSpans.length - 1, Math.floor(Math.max(0, Math.min(0.999, progress01)) * wordSpans.length));
    for (let i = 0; i < wordSpans.length; i += 1) {
      const sp = wordSpans[i];
      sp.classList.toggle("spoken", i < activeIdx);
      sp.classList.toggle("active", i === activeIdx);
    }
  }

  function renderDock(providerLabel) {
    const dock = ensureDock();
    dock.textContent = "";
    const beat = currentBeats[currentIdx] || { step: 1, label: "Overview", spoken: "", highlights: [] };

    // Top Storyboard + Waveform + Provider Badge
    const top = document.createElement("div");
    top.className = "cin-top";
    const sb = document.createElement("div");
    sb.className = "cin-storyboard";
    currentBeats.forEach((b, i) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = i === currentIdx ? "cin-beat-pill active" : "cin-beat-pill";
      pill.textContent = `${i + 1}. ${b.label || `Beat ${i + 1}`}`;
      pill.addEventListener("click", () => playBeat(i));
      sb.appendChild(pill);
    });
    top.appendChild(sb);

    const waveWrap = document.createElement("div");
    waveWrap.className = "cin-wave-wrap";
    const eq = document.createElement("div");
    eq.className = paused ? "cin-eq" : "cin-eq playing";
    for (let k = 0; k < 7; k += 1) {
      const bar = document.createElement("span");
      bar.className = "cin-eq-bar";
      eq.appendChild(bar);
    }
    const badge = document.createElement("span");
    badge.className = "cin-provider";
    badge.textContent = `${providerLabel || "Local Woof"} · ${currentLang === "kn" ? "ಕನ್ನಡ" : "EN"}`;
    waveWrap.appendChild(eq);
    waveWrap.appendChild(badge);
    top.appendChild(waveWrap);
    dock.appendChild(top);

    // Karaoke Caption
    const cap = document.createElement("div");
    cap.className = "cin-caption";
    const words = String(beat.spoken || "").split(/\s+/).filter(Boolean);
    wordSpans = words.map((w) => {
      const sp = document.createElement("span");
      sp.className = "cin-word";
      sp.textContent = w;
      cap.appendChild(sp);
      return sp;
    });
    dock.appendChild(cap);

    // Key-Fact Chips
    if (Array.isArray(beat.highlights) && beat.highlights.length > 0) {
      const facts = document.createElement("div");
      facts.className = "cin-facts";
      for (const h of beat.highlights) {
        const fc = document.createElement("span");
        fc.className = "cin-fact-chip";
        fc.textContent = String(h);
        facts.appendChild(fc);
      }
      dock.appendChild(facts);
    }

    // Controls
    const ctrl = document.createElement("div");
    ctrl.className = "cin-controls";

    const leftGrp = document.createElement("div");
    leftGrp.className = "cin-btn-group";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "cin-btn";
    prevBtn.textContent = "◀ Prev";
    prevBtn.disabled = currentIdx <= 0;
    prevBtn.addEventListener("click", () => { if (currentIdx > 0) playBeat(currentIdx - 1); });

    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "cin-btn primary";
    pauseBtn.textContent = paused ? "▶ Resume" : "⏸ Pause";
    pauseBtn.addEventListener("click", () => {
      paused = !paused;
      pauseBtn.textContent = paused ? "▶ Resume" : "⏸ Pause";
      eq.className = paused ? "cin-eq" : "cin-eq playing";
      if (activeAudio) {
        if (paused) activeAudio.pause();
        else activeAudio.play().catch(() => { });
      }
    });

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "cin-btn";
    nextBtn.textContent = "Next ▶";
    nextBtn.disabled = currentIdx >= currentBeats.length - 1;
    nextBtn.addEventListener("click", () => { if (currentIdx < currentBeats.length - 1) playBeat(currentIdx + 1); });

    leftGrp.appendChild(prevBtn);
    leftGrp.appendChild(pauseBtn);
    leftGrp.appendChild(nextBtn);
    ctrl.appendChild(leftGrp);

    const rightGrp = document.createElement("div");
    rightGrp.className = "cin-btn-group";
    const langBtn = document.createElement("button");
    langBtn.type = "button";
    langBtn.className = "cin-btn";
    const meta = global.__webxI18n && typeof global.__webxI18n.getMeta === "function"
      ? global.__webxI18n.getMeta(currentLang)
      : { badge: currentLang.toUpperCase() };
    langBtn.textContent = meta.badge;
    langBtn.addEventListener("click", () => {
      const nextLang = currentLang !== "en" ? "en" : "kn";
      if (typeof onLangSwitchCb === "function") onLangSwitchCb(nextLang);
    });

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "cin-btn";
    stopBtn.textContent = (global.__webxI18n && global.__webxI18n.t("stop_esc")) || "✕ Stop (Esc)";
    stopBtn.addEventListener("click", stop);

    rightGrp.appendChild(langBtn);
    if (global.__webxNarratedDiagram && typeof global.__webxNarratedDiagram.hasProcessStructure === "function" && global.__webxNarratedDiagram.hasProcessStructure()) {
      const diagBtn = document.createElement("button");
      diagBtn.type = "button";
      diagBtn.className = "cin-btn";
      diagBtn.textContent = (global.__webxI18n && global.__webxI18n.t("diagram_toggle")) || "Diagram";
      diagBtn.addEventListener("click", () => {
        stop();
        global.__webxNarratedDiagram.openFromPage("explain", { lang: currentLang });
      });
      rightGrp.appendChild(diagBtn);
    }
    rightGrp.appendChild(stopBtn);
    ctrl.appendChild(rightGrp);
    dock.appendChild(ctrl);
  }

  async function fetchBeatAudio(text) {
    if (!text) return null;
    if (prefetchCache.has(text)) return prefetchCache.get(text);
    const res = await sendMsg("voice:synthesize", { text, voice: "Juno", lang: currentLang });
    if (res && res.ok && res.audioBase64) {
      const item = { src: `data:${res.mimeType || "audio/wav"};base64,${res.audioBase64}`, mimeType: res.mimeType || "audio/wav" };
      prefetchCache.set(text, item);
      return item;
    }
    return null;
  }

  async function playBeat(idx) {
    if (idx < 0 || idx >= currentBeats.length) {
      stop();
      return;
    }
    const myGen = ++speechGenerationId;
    paused = false;
    stopAudioOnly();

    currentIdx = idx;
    const beat = currentBeats[idx];
    renderDock(currentLang !== "en" ? "ElevenLabs" : "Local Woof");
    highlightSpotlight(beat, idx);

    const ttsRes = await sendMsg("voice:synthesize", { text: beat.spoken, voice: "Juno", lang: currentLang });
    if (myGen !== speechGenerationId) return;

    if (ttsRes && ttsRes.playedOffscreen) {
      renderDock("ElevenLabs");
      const estMs = Math.max(2600, String(beat.spoken || "").length * 65);
      const t0 = performance.now();
      let advanced = false;
      const advance = () => {
        if (advanced || myGen !== speechGenerationId) return;
        advanced = true;
        if (idx + 1 < currentBeats.length) playBeat(idx + 1);
        else stop();
      };
      const onEndedMsg = (msg) => {
        if (msg && msg.__webx && msg.type === "webx:offscreen_ended") {
          try { chrome.runtime.onMessage.removeListener(onEndedMsg); } catch (_e) { }
          advance();
        }
      };
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener(onEndedMsg);
      }
      const tickTimer = (now) => {
        if (myGen !== speechGenerationId || advanced) return;
        const p = Math.min(1, (now - t0) / estMs);
        updateKaraoke(p);
        if (p < 1) karaokeRaf = requestAnimationFrame(tickTimer);
      };
      karaokeRaf = requestAnimationFrame(tickTimer);
      setTimeout(() => {
        try { chrome.runtime.onMessage.removeListener(onEndedMsg); } catch (_e) { }
        advance();
      }, estMs + 1800);
      return;
    }

    if (ttsRes && ttsRes.ok && ttsRes.audioBase64) {
      const audio = new Audio(`data:${ttsRes.mimeType || "audio/wav"};base64,${ttsRes.audioBase64}`);
      audio.crossOrigin = "anonymous";
      audio.playbackRate = ttsRes.mimeType === "audio/mpeg" ? 1.0 : 1.12;
      activeAudio = audio;
      renderDock(ttsRes.mimeType === "audio/mpeg" ? "ElevenLabs" : "Local Woof");

      const tickKaraoke = () => {
        if (myGen !== speechGenerationId || activeAudio !== audio) return;
        if (audio.duration > 0) updateKaraoke(audio.currentTime / audio.duration);
        karaokeRaf = requestAnimationFrame(tickKaraoke);
      };
      karaokeRaf = requestAnimationFrame(tickKaraoke);

      audio.addEventListener("ended", () => {
        if (myGen !== speechGenerationId) return;
        updateKaraoke(1);
        if (idx + 1 < currentBeats.length) playBeat(idx + 1);
        else stop();
      }, { once: true });
      audio.play().catch(() => { });
      return;
    }

    // Fallback: timer-driven karaoke + optional speechSynthesis
    const estMs = Math.max(2500, String(beat.spoken || "").length * 55);
    const t0 = performance.now();
    const tickTimer = (now) => {
      if (myGen !== speechGenerationId) return;
      const p = Math.min(1, (now - t0) / estMs);
      updateKaraoke(p);
      if (p < 1) karaokeRaf = requestAnimationFrame(tickTimer);
    };
    karaokeRaf = requestAnimationFrame(tickTimer);
    if ("speechSynthesis" in window && beat.spoken) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(beat.spoken);
        u.rate = 1.18;
        u.lang = (typeof window !== "undefined" && window.__webxI18n && typeof window.__webxI18n.bcp47For === "function")
          ? window.__webxI18n.bcp47For(currentLang)
          : (currentLang === "kn" ? "kn-IN" : "en-US");
        u.onend = () => {
          if (myGen !== speechGenerationId) return;
          if (idx + 1 < currentBeats.length) playBeat(idx + 1);
          else stop();
        };
        window.speechSynthesis.speak(u);
      } catch (_e) { }
    }
  }

  function start(opts = {}) {
    const beats = Array.isArray(opts.beats) ? opts.beats : [];
    if (!beats.length) return false;
    stop();
    currentBeats = beats;
    const i18nV = typeof window !== "undefined" ? window.__webxI18n : null;
    currentLang = i18nV && typeof i18nV.normalizeLang === "function"
      ? i18nV.normalizeLang(opts.lang)
      : String(opts.lang || "en").toLowerCase().split("-", 1)[0];
    onLangSwitchCb = typeof opts.onLangSwitch === "function" ? opts.onLangSwitch : null;
    playBeat(0);
    return true;
  }

  window.__webxExplainVisuals = {
    start,
    playBeat,
    stop,
    getStatus: () => ({
      active: Boolean(hostEl && hostEl.isConnected),
      shadowOpen: hostEl ? Boolean(hostEl.shadowRoot) : null,
      beatIndex: currentIdx,
      beatCount: currentBeats.length,
      lang: currentLang,
    }),
  };
})();

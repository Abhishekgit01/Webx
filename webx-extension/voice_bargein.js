/* Live Hands-Free Voice Barge-In via WebAudio AnalyserNode + Local Whisper /stt.
 * Zero cloud streaming. Fail-soft if microphone permission is denied.
 */
(function (global) {
  "use strict";

  function createController({ onBargeInStart, onTranscript, onStatus } = {}) {
    let active = false;
    let stream = null;
    let audioCtx = null;
    let rafId = 0;
    let speechMs = 0;
    let lastTs = 0;
    let capturing = false;

    async function captureUtteranceAndRoute() {
      if (!stream || capturing) return;
      capturing = true;
      if (onStatus) onStatus("Listening…");
      if (onBargeInStart) onBargeInStart();
      try {
        const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
        const rec = new MediaRecorder(stream, { mimeType: mime });
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        const blob = await new Promise((resolve) => {
          rec.onstop = () => resolve(new Blob(chunks, { type: mime }));
          rec.start();
          setTimeout(() => { if (rec.state !== "inactive") rec.stop(); }, 3200);
        });
        if (blob && blob.size > 400) {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 15000);
          try {
            const res = await fetch("http://127.0.0.1:8766/stt", {
              method: "POST",
              headers: { "Content-Type": blob.type || "audio/webm" },
              body: blob,
              signal: ctrl.signal,
            });
            if (res.ok) {
              const data = await res.json().catch(() => null);
              const txt = String((data && data.text) || "").trim();
              if (txt && onTranscript) onTranscript(txt);
            }
          } finally {
            clearTimeout(timer);
          }
        }
      } catch (_e) {
      } finally {
        capturing = false;
        speechMs = 0;
        if (onStatus) onStatus(active ? "Barge-in armed" : "");
      }
    }

    async function start() {
      if (active) return true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (onStatus) onStatus("Mic unavailable");
        return false;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const Ctx = global.AudioContext || global.webkitAudioContext;
        audioCtx = new Ctx();
        const src = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        active = true;
        speechMs = 0;
        lastTs = performance.now();
        if (onStatus) onStatus("Barge-in armed");

        const tick = (now) => {
          if (!active) return;
          const dt = Math.max(0, now - lastTs);
          lastTs = now;
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          if (rms > 0.045) speechMs += dt;
          else speechMs = Math.max(0, speechMs - dt * 0.5);

          if (speechMs > 280 && !capturing) {
            captureUtteranceAndRoute();
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
        return true;
      } catch (_e) {
        if (onStatus) onStatus("Mic permission denied");
        stop();
        return false;
      }
    }

    function stop() {
      active = false;
      speechMs = 0;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      if (audioCtx) {
        audioCtx.close().catch(() => { });
        audioCtx = null;
      }
      if (onStatus) onStatus("");
    }

    return { start, stop, isActive: () => active };
  }

  global.WebxVoiceBargeIn = { createController };
})(typeof window !== "undefined" ? window : globalThis);

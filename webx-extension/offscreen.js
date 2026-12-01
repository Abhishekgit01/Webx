/* Webx Offscreen Audio Player (MV3 CSP-free playback for strict-CSP sites like GitHub). */
(() => {
  "use strict";
  let currentAudio = null;
  let audioQueue = [];
  let playEpoch = 0;

  function stopAudio() {
    playEpoch += 1;
    audioQueue = [];
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch (_e) { }
      currentAudio = null;
    }
  }

  function startAudioItem(src, playbackRate, epoch) {
    const audio = new Audio(src);
    audio.playbackRate = Number(playbackRate || 1.14);
    currentAudio = audio;
    audio.addEventListener("ended", () => {
      if (currentAudio === audio) currentAudio = null;
      if (epoch !== playEpoch) return;
      if (audioQueue.length > 0) {
        const next = audioQueue.shift();
        startAudioItem(next.src, next.playbackRate, epoch).catch(() => { });
        return;
      }
      chrome.runtime.sendMessage({ __webx: true, type: "offscreen:ended" }).catch(() => { });
    }, { once: true });
    audio.addEventListener("error", () => {
      if (currentAudio === audio) currentAudio = null;
      if (epoch === playEpoch && audioQueue.length > 0) {
        const next = audioQueue.shift();
        startAudioItem(next.src, next.playbackRate, epoch).catch(() => { });
      }
    }, { once: true });
    return audio.play();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.__webxOffscreen) return false;
    if (msg.type === "offscreen:stopAudio") {
      stopAudio();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "offscreen:playAudio") {
      stopAudio();
      const src = msg.src || "";
      if (!src) {
        sendResponse({ ok: false, error: "No audio src" });
        return false;
      }
      const epoch = playEpoch;
      startAudioItem(src, Number(msg.playbackRate || 1.12), epoch).then(
        () => sendResponse({ ok: true, epoch }),
        (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
      );
      return true;
    }
    if (msg.type === "offscreen:queueAudio") {
      const src = msg.src || "";
      if (!src || (msg.epoch !== undefined && msg.epoch !== playEpoch)) {
        sendResponse({ ok: false, stale: true });
        return false;
      }
      const rate = Number(msg.playbackRate || 1.12);
      if (currentAudio) {
        audioQueue.push({ src, playbackRate: rate });
        sendResponse({ ok: true, queued: true });
        return false;
      }
      startAudioItem(src, rate, playEpoch).then(
        () => sendResponse({ ok: true, queued: false }),
        (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
      );
      return true;
    }
    return false;
  });
})();

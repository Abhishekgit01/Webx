/* Webx Offscreen Audio Player (MV3 CSP-free playback for strict-CSP sites like GitHub). */
(() => {
  "use strict";
  let currentAudio = null;

  function stopAudio() {
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch (_e) { }
      currentAudio = null;
    }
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
      const audio = new Audio(src);
      audio.playbackRate = Number(msg.playbackRate || 1.05);
      currentAudio = audio;
      audio.addEventListener("ended", () => {
        if (currentAudio === audio) currentAudio = null;
        chrome.runtime.sendMessage({ __webx: true, type: "offscreen:ended" }).catch(() => { });
      }, { once: true });
      audio.addEventListener("error", () => {
        if (currentAudio === audio) currentAudio = null;
      }, { once: true });
      audio.play().then(
        () => sendResponse({ ok: true }),
        (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
      );
      return true;
    }
    return false;
  });
})();

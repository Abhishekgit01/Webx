(() => {
  "use strict";
  const btn = document.getElementById("enable-mic-btn");
  const status = document.getElementById("status");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      if (status) status.textContent = "Microphone enabled! Closing this tab…";
      setTimeout(() => window.close(), 500);
    } catch (err) {
      btn.disabled = false;
      if (status) status.textContent = `Permission not granted (${err && err.message ? err.message : "denied"}). Try again.`;
    }
  });
})();

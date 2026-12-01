(() => {
  const form = document.getElementById("autopilot-test-form");
  const confirmation = document.getElementById("autopilot-confirmation");
  if (!form || !confirmation) return;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    form.hidden = true;
    confirmation.hidden = false;
    confirmation.focus?.();
  });
})();

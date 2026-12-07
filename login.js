(() => {
  "use strict";

  const tabs = document.querySelectorAll("[data-auth-mode]");
  const form = document.getElementById("auth-form");
  const nameGroup = document.getElementById("name-group");
  const nameInput = document.getElementById("auth-name");
  const emailInput = document.getElementById("auth-email");
  const passwordInput = document.getElementById("auth-password");
  const errorEl = document.getElementById("auth-error");
  const submitBtn = document.getElementById("auth-submit");
  const serverHint = document.getElementById("server-hint");

  let mode = "login";

  if (!window.location.protocol.startsWith("http")) {
    serverHint.classList.remove("hidden");
  } else if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.classList.remove("hidden");
  }

  function clearError() {
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }

  function setMode(nextMode) {
    mode = nextMode;
    const isRegister = mode === "register";
    tabs.forEach((t) => {
      const active = t.dataset.authMode === mode;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    nameGroup.classList.toggle("hidden", !isRegister);
    nameInput.required = isRegister;
    passwordInput.autocomplete = isRegister ? "new-password" : "current-password";
    submitBtn.textContent = isRegister ? "Create Account" : "Sign In";
    clearError();
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => setMode(tab.dataset.authMode));
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError();

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (mode === "register" && !name) {
      showError("Please enter your full name.");
      return;
    }
    if (!email) {
      showError("Please enter your email address.");
      return;
    }
    if (password.length < 6) {
      showError("Password must be at least 6 characters.");
      return;
    }

    if (!window.location.protocol.startsWith("http")) {
      showError("Run `npm start` and open http://localhost:3000 to sign in.");
      return;
    }

    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = mode === "register" ? "Creating account…" : "Signing in…";

    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body = mode === "register" ? { name, email, password } : { email, password };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        showError(data.error || "Authentication failed. Please try again.");
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
        return;
      }

      window.location.assign("/");
    } catch {
      showError("Could not reach the server. Make sure `npm start` is running.");
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });
})();

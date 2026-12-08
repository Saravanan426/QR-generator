(() => {
  "use strict";

  const TOKEN_KEY = "mobile_qr_token_v1";
  const apiBase = String((window.APP_CONFIG && window.APP_CONFIG.apiBaseUrl) || "").replace(/\/+$/, "");
  const isCapacitor = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const isHttp = window.location.protocol.startsWith("http");

  const tabs = document.querySelectorAll("[data-auth-mode]");
  const form = document.getElementById("auth-form");
  const nameGroup = document.getElementById("name-group");
  const nameInput = document.getElementById("auth-name");
  const emailInput = document.getElementById("auth-email");
  const passwordInput = document.getElementById("auth-password");
  const errorEl = document.getElementById("auth-error");
  const submitBtn = document.getElementById("auth-submit");
  const installBtn = document.getElementById("login-install-btn");
  const serverHint = document.getElementById("server-hint");

  let mode = "login";
  let deferredInstallPrompt = null;

  function apiUrl(path) {
    return `${apiBase}${path}`;
  }

  if (!isHttp && !apiBase) {
    serverHint.classList.remove("hidden");
  } else if (isCapacitor && !apiBase) {
    serverHint.innerHTML =
      "Set <code>apiBaseUrl</code> in <code>config.js</code> to your live backend URL before building the APK.";
    serverHint.classList.remove("hidden");
  } else if (!isCapacitor && isHttp && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // If Capacitor already holds a valid session token, verify and go straight to index.html
  if (isCapacitor && apiBase) {
    const existingToken = localStorage.getItem(TOKEN_KEY);
    if (existingToken) {
      fetch(apiUrl("/api/auth/me"), {
        headers: { Authorization: `Bearer ${existingToken}` },
      })
        .then((res) => {
          if (res.ok) window.location.replace("index.html");
        })
        .catch(() => {});
    }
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

    if (!isHttp && !apiBase) {
      showError("Run `npm start` and open http://localhost:3000 to sign in.");
      return;
    }
    if (isCapacitor && !apiBase) {
      showError("Set apiBaseUrl in config.js to your deployed server URL first.");
      return;
    }

    submitBtn.disabled = true;
    const prevText = submitBtn.textContent;
    submitBtn.textContent = mode === "register" ? "Creating account…" : "Signing in…";

    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body = mode === "register" ? { name, email, password } : { email, password };
      const res = await fetch(apiUrl(endpoint), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        showError(data.error || "Authentication failed. Please try again.");
        submitBtn.disabled = false;
        submitBtn.textContent = prevText;
        return;
      }

      if (data.token) {
        try {
          localStorage.setItem(TOKEN_KEY, data.token);
        } catch {
          // Ignore storage quota errors
        }
      }

      window.location.assign(isCapacitor ? "index.html" : "/");
    } catch {
      showError("Could not reach the server. Check your connection or backend URL.");
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove("hidden");
  });

  installBtn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
  });
})();

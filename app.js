(() => {
  "use strict";

  const tabs = document.querySelectorAll(".tab");
  const countrySelect = document.getElementById("country-code");
  const customCodeInput = document.getElementById("custom-code");
  const phoneInput = document.getElementById("phone-number");
  const messageFields = document.getElementById("message-fields");
  const messageInput = document.getElementById("message-text");
  const vcardFields = document.getElementById("vcard-fields");
  const contactNameInput = document.getElementById("contact-name");
  const contactOrgInput = document.getElementById("contact-org");
  const contactEmailInput = document.getElementById("contact-email");

  const fgColorInput = document.getElementById("fg-color");
  const bgColorInput = document.getElementById("bg-color");
  const qrSizeSelect = document.getElementById("qr-size");
  const ecLevelSelect = document.getElementById("ec-level");

  const canvas = document.getElementById("qr-canvas");
  const placeholder = document.getElementById("qr-placeholder");
  const payloadPreview = document.getElementById("payload-preview");
  const errorMsg = document.getElementById("error-msg");
  const contrastWarning = document.getElementById("contrast-warning");
  const libError = document.getElementById("lib-error");

  const copyBtn = document.getElementById("copy-btn");
  const downloadPngBtn = document.getElementById("download-png");
  const downloadSvgBtn = document.getElementById("download-svg");
  const saveHistoryBtn = document.getElementById("save-history");
  const clearHistoryBtn = document.getElementById("clear-history");
  const historyList = document.getElementById("history-list");
  const historyEmpty = document.getElementById("history-empty");
  const storageModeLabel = document.getElementById("storage-mode");
  const userBar = document.getElementById("user-bar");
  const userLabel = document.getElementById("user-label");
  const logoutBtn = document.getElementById("logout-btn");
  const installBtn = document.getElementById("install-btn");

  const LOCAL_STORAGE_KEY = "mobile_qr_history_v1";
  const TOKEN_KEY = "mobile_qr_token_v1";
  const apiBase = String((window.APP_CONFIG && window.APP_CONFIG.apiBaseUrl) || "").replace(/\/+$/, "");
  const isCapacitor = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const isHttp = window.location.protocol.startsWith("http");

  let activeMode = "tel";
  let lastPayload = "";
  let lastSvgMarkup = "";
  let lastPhone = null;
  let useServerApi = false;
  let deferredInstallPrompt = null;

  function apiUrl(path) {
    return `${apiBase}${path}`;
  }

  function getAuthHeaders(extra = {}) {
    const headers = { ...extra };
    try {
      const token = localStorage.getItem(TOKEN_KEY);
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Ignore storage access errors
    }
    return headers;
  }

  function redirectToLogin() {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Ignore storage access errors
    }
    window.location.replace(isCapacitor ? "login.html" : "/login.html");
  }

  function sanitizePhoneParts() {
    const raw = phoneInput.value.trim();
    if (!raw) {
      return { e164: "", digitsOnly: "", error: "" };
    }

    // If user typed or pasted a full international number starting with '+'
    if (raw.startsWith("+")) {
      const cleaned = "+" + raw.slice(1).replace(/\D/g, "");
      const digitsOnly = cleaned.slice(1);
      if (digitsOnly.length < 6 || digitsOnly.length > 15) {
        return { e164: "", digitsOnly: "", error: "Enter 6 to 15 digits after '+'." };
      }
      return { e164: cleaned, digitsOnly, error: "" };
    }

    let code = countrySelect.value === "custom" ? customCodeInput.value.trim() : countrySelect.value;
    code = code.replace(/[^\d+]/g, "");
    if (code && !code.startsWith("+")) {
      code = "+" + code;
    }

    const localDigits = raw.replace(/\D/g, "");
    const codeDigits = code.replace(/\D/g, "");

    if (!codeDigits) {
      return { e164: "", digitsOnly: "", error: "Enter a valid country code (e.g. +91)." };
    }
    if (localDigits.length < 4) {
      return { e164: "", digitsOnly: "", error: "Enter at least 4 digits for the mobile number." };
    }
    const totalDigits = codeDigits + localDigits;
    if (totalDigits.length > 15) {
      return { e164: "", digitsOnly: "", error: "Phone number cannot exceed 15 digits total." };
    }

    return {
      e164: `+${totalDigits}`,
      digitsOnly: totalDigits,
      error: "",
    };
  }

  function escapeVCard(value) {
    return value
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,");
  }

  function buildPayload(phone) {
    const msg = messageInput.value.trim();

    switch (activeMode) {
      case "tel":
        return `tel:${phone.e164}`;
      case "sms":
        return msg ? `SMSTO:${phone.e164}:${msg}` : `sms:${phone.e164}`;
      case "whatsapp":
        return msg
          ? `https://wa.me/${phone.digitsOnly}?text=${encodeURIComponent(msg)}`
          : `https://wa.me/${phone.digitsOnly}`;
      case "vcard": {
        const name = contactNameInput.value.trim() || phone.e164;
        const org = contactOrgInput.value.trim();
        const email = contactEmailInput.value.trim();
        const lines = [
          "BEGIN:VCARD",
          "VERSION:3.0",
          `FN:${escapeVCard(name)}`,
          `TEL;TYPE=CELL:${phone.e164}`,
        ];
        if (org) lines.push(`ORG:${escapeVCard(org)}`);
        if (email) lines.push(`EMAIL:${escapeVCard(email)}`);
        lines.push("END:VCARD");
        return lines.join("\n");
      }
      default:
        return `tel:${phone.e164}`;
    }
  }

  function hexLuminance(hex) {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  }

  function checkContrast(fg, bg) {
    const l1 = hexLuminance(fg);
    const l2 = hexLuminance(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    contrastWarning.classList.toggle("hidden", ratio >= 3.0);
  }

  function renderQR() {
    const fg = fgColorInput.value;
    const bg = bgColorInput.value;
    checkContrast(fg, bg);

    if (typeof window.qrcode !== "function") {
      libError.classList.remove("hidden");
      return;
    }
    libError.classList.add("hidden");

    const phone = sanitizePhoneParts();
    if (phone.error) {
      errorMsg.textContent = phone.error;
      errorMsg.classList.remove("hidden");
    } else {
      errorMsg.classList.add("hidden");
    }

    if (!phone.e164) {
      clearPreview();
      return;
    }

    const payload = buildPayload(phone);
    lastPayload = payload;
    lastPhone = phone;
    payloadPreview.textContent = payload;

    if (window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs["UTF-8"]) {
      window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];
    }

    const ecLevel = ecLevelSelect.value;
    let qr;
    try {
      qr = window.qrcode(0, ecLevel);
      qr.addData(payload);
      qr.make();
    } catch {
      errorMsg.textContent = "Text is too long for the selected error correction level.";
      errorMsg.classList.remove("hidden");
      clearPreview();
      return;
    }

    const moduleCount = qr.getModuleCount();
    const quietZone = 4;
    const totalModules = moduleCount + quietZone * 2;
    const targetSize = parseInt(qrSizeSelect.value, 10) || 280;
    const cellSize = Math.max(2, Math.floor(targetSize / totalModules));
    const actualSize = totalModules * cellSize;

    canvas.width = actualSize;
    canvas.height = actualSize;

    const ctx = canvas.getContext("2d");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, actualSize, actualSize);

    ctx.fillStyle = fg;
    const rects = [];
    for (let row = 0; row < moduleCount; row++) {
      for (let col = 0; col < moduleCount; col++) {
        if (qr.isDark(row, col)) {
          const x = (col + quietZone) * cellSize;
          const y = (row + quietZone) * cellSize;
          ctx.fillRect(x, y, cellSize, cellSize);
          rects.push(`<rect x="${col + quietZone}" y="${row + quietZone}" width="1" height="1"/>`);
        }
      }
    }

    lastSvgMarkup = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${totalModules}" width="${targetSize}" height="${targetSize}" shape-rendering="crispEdges">`,
      `<rect width="100%" height="100%" fill="${bg}"/>`,
      `<g fill="${fg}">`,
      ...rects,
      "</g>",
      "</svg>",
    ].join("");

    placeholder.classList.add("hidden");
    canvas.classList.remove("hidden");
    copyBtn.disabled = false;
    downloadPngBtn.disabled = false;
    downloadSvgBtn.disabled = false;
    saveHistoryBtn.disabled = false;
  }

  function clearPreview() {
    lastPayload = "";
    lastSvgMarkup = "";
    lastPhone = null;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.classList.add("hidden");
    placeholder.classList.remove("hidden");
    payloadPreview.textContent = "—";
    copyBtn.disabled = true;
    downloadPngBtn.disabled = true;
    downloadSvgBtn.disabled = true;
    saveHistoryBtn.disabled = true;
  }

  function updateModeUI() {
    messageFields.classList.toggle("hidden", activeMode !== "sms" && activeMode !== "whatsapp");
    vcardFields.classList.toggle("hidden", activeMode !== "vcard");
    renderQR();
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      activeMode = tab.dataset.mode;
      updateModeUI();
    });
  });

  countrySelect.addEventListener("change", () => {
    const isCustom = countrySelect.value === "custom";
    customCodeInput.classList.toggle("hidden", !isCustom);
    if (isCustom) customCodeInput.focus();
    renderQR();
  });

  [
    customCodeInput,
    phoneInput,
    messageInput,
    contactNameInput,
    contactOrgInput,
    contactEmailInput,
    fgColorInput,
    bgColorInput,
    qrSizeSelect,
    ecLevelSelect,
  ].forEach((el) => {
    el.addEventListener("input", renderQR);
    el.addEventListener("change", renderQR);
  });

  copyBtn.addEventListener("click", async () => {
    if (!lastPayload) return;
    try {
      await navigator.clipboard.writeText(lastPayload);
      const prev = copyBtn.textContent;
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = prev;
      }, 1400);
    } catch {
      copyBtn.textContent = "Copy failed";
    }
  });

  downloadPngBtn.addEventListener("click", () => {
    if (!lastPayload) return;
    const link = document.createElement("a");
    link.download = `mobile-qr-${activeMode}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  });

  downloadSvgBtn.addEventListener("click", () => {
    if (!lastSvgMarkup) return;
    const blob = new Blob([lastSvgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = `mobile-qr-${activeMode}.svg`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  function readLocalHistory() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeLocalHistory(items) {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(items.slice(0, 50)));
    } catch {
      // Ignore quota errors in private browsing
    }
  }

  function loadHistoryItemIntoForm(item) {
    tabs.forEach((t) => {
      const match = t.dataset.mode === item.mode;
      t.classList.toggle("active", match);
      t.setAttribute("aria-selected", match ? "true" : "false");
    });
    activeMode = item.mode || "tel";
    phoneInput.value = item.phone || "";
    messageInput.value = item.message || "";
    contactNameInput.value = item.name || "";
    contactOrgInput.value = item.org || "";
    contactEmailInput.value = item.email || "";
    updateModeUI();
  }

  function renderHistoryList(items) {
    historyList.innerHTML = "";
    const hasItems = items.length > 0;
    historyEmpty.classList.toggle("hidden", hasItems);
    clearHistoryBtn.disabled = !hasItems;

    items.forEach((item) => {
      const li = document.createElement("li");
      li.className = "history-item";

      const meta = document.createElement("div");
      meta.className = "history-meta";

      const title = document.createElement("div");
      title.className = "history-title";

      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = item.mode || "tel";

      const labelText = document.createElement("span");
      labelText.textContent = item.label || item.phone;

      title.append(badge, labelText);

      const payloadLine = document.createElement("p");
      payloadLine.className = "history-payload";
      payloadLine.textContent = item.payload;

      meta.append(title, payloadLine);

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "btn-link";
      loadBtn.textContent = "Load";
      loadBtn.addEventListener("click", () => loadHistoryItemIntoForm(item));

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-link";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", () => deleteHistoryItem(item.id));

      actions.append(loadBtn, deleteBtn);
      li.append(meta, actions);
      historyList.appendChild(li);
    });
  }

  async function initHistory() {
    if (isCapacitor && !localStorage.getItem(TOKEN_KEY)) {
      redirectToLogin();
      return;
    }

    if (isHttp || apiBase) {
      try {
        const health = await fetch(apiUrl("/api/health"), { credentials: "include" });
        if (health.ok) {
          const healthData = await health.json().catch(() => ({}));
          const meRes = await fetch(apiUrl("/api/auth/me"), {
            headers: getAuthHeaders(),
            credentials: "include",
          });
          if (meRes.status === 401) {
            redirectToLogin();
            return;
          }
          if (meRes.ok) {
            const meData = await meRes.json();
            userLabel.textContent = `${meData.user.name} (${meData.user.email})`;
            userBar.classList.remove("hidden");
          }
          useServerApi = true;
          storageModeLabel.textContent =
            healthData.storage === "mongodb" ? "Saved in MongoDB" : "Saved on Node.js backend";
          const res = await apiFetch("/api/history");
          if (!res || !res.ok) return;
          const data = await res.json();
          renderHistoryList(data.items || []);
          return;
        }
      } catch {
        // Fall back to localStorage
      }
    }

    useServerApi = false;
    storageModeLabel.textContent = "Saved locally in browser";
    renderHistoryList(readLocalHistory());
  }

  async function apiFetch(path, options = {}) {
    const res = await fetch(apiUrl(path), {
      ...options,
      credentials: "include",
      headers: getAuthHeaders(options.headers || {}),
    });
    if (res.status === 401) {
      redirectToLogin();
      return null;
    }
    return res;
  }

  async function saveCurrentToHistory() {
    if (!lastPayload || !lastPhone) return;

    const entry = {
      mode: activeMode,
      phone: lastPhone.e164,
      label: activeMode === "vcard" && contactNameInput.value.trim()
        ? `${contactNameInput.value.trim()} (${lastPhone.e164})`
        : lastPhone.e164,
      payload: lastPayload,
      message: messageInput.value.trim(),
      name: contactNameInput.value.trim(),
      org: contactOrgInput.value.trim(),
      email: contactEmailInput.value.trim(),
    };

    if (useServerApi) {
      const res = await apiFetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
      if (res && res.ok) {
        const data = await res.json();
        renderHistoryList(data.items || []);
      }
    } else {
      const localEntry = {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt: new Date().toISOString(),
      };
      const items = [localEntry, ...readLocalHistory()].slice(0, 50);
      writeLocalHistory(items);
      renderHistoryList(items);
    }

    const prev = saveHistoryBtn.textContent;
    saveHistoryBtn.textContent = "Saved!";
    setTimeout(() => {
      saveHistoryBtn.textContent = prev;
    }, 1200);
  }

  async function deleteHistoryItem(id) {
    if (useServerApi) {
      const res = await apiFetch(`/api/history/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res && res.ok) {
        const data = await res.json();
        renderHistoryList(data.items || []);
      }
      return;
    }

    const items = readLocalHistory().filter((item) => item.id !== id);
    writeLocalHistory(items);
    renderHistoryList(items);
  }

  async function clearAllHistory() {
    if (useServerApi) {
      const res = await apiFetch("/api/history", { method: "DELETE" });
      if (res && res.ok) {
        renderHistoryList([]);
      }
      return;
    }

    writeLocalHistory([]);
    renderHistoryList([]);
  }

  logoutBtn.addEventListener("click", async () => {
    try {
      await fetch(apiUrl("/api/auth/logout"), {
        method: "POST",
        headers: getAuthHeaders(),
        credentials: "include",
      });
    } finally {
      redirectToLogin();
    }
  });

  saveHistoryBtn.addEventListener("click", saveCurrentToHistory);
  clearHistoryBtn.addEventListener("click", clearAllHistory);

  if (!isCapacitor && isHttp && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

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

  customCodeInput.classList.toggle("hidden", countrySelect.value !== "custom");
  renderQR();
  initHistory();
})();

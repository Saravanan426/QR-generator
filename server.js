const express = require("express");
const QRCode = require("qrcode");
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, "data");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const MAX_HISTORY_ITEMS = 50;
const SESSION_COOKIE = "qr_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const VALID_MODES = new Set(["tel", "sms", "whatsapp", "vcard"]);
const VALID_EC_LEVELS = new Set(["L", "M", "Q", "H"]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.use(express.json({ limit: "64kb" }));

// Prevent serving server source, package metadata, or data files as static assets
app.use((req, res, next) => {
  const reqPath = req.path.toLowerCase();
  if (
    reqPath === "/server.js" ||
    reqPath === "/package.json" ||
    reqPath === "/package-lock.json" ||
    reqPath.startsWith("/data") ||
    reqPath.startsWith("/.")
  ) {
    return res.status(404).end();
  }
  return next();
});

// Gate entry pages behind session authentication so login.html opens first
app.get(["/", "/index.html"], async (req, res, next) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.redirect("/login.html");
  }
  return next();
});

app.get("/login.html", async (req, res, next) => {
  const user = await getAuthenticatedUser(req);
  if (user) {
    return res.redirect("/");
  }
  return next();
});

app.use(express.static(__dirname));

/**
 * Normalizes a phone string into E.164 format (+digits) and digits-only form.
 */
function sanitizePhone(rawPhone) {
  const trimmed = String(rawPhone || "").trim();
  if (!trimmed) {
    return { error: "Phone number is required." };
  }

  const digitsOnly = trimmed.replace(/\D/g, "");
  if (digitsOnly.length < 6 || digitsOnly.length > 15) {
    return { error: "Phone number must contain between 6 and 15 digits." };
  }

  return {
    e164: `+${digitsOnly}`,
    digitsOnly,
  };
}

/**
 * Escapes special characters for vCard 3.0 property values.
 */
function escapeVCard(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/**
 * Builds the QR payload string for the requested mode.
 */
function buildQrPayload({ phone, mode = "tel", message = "", name = "", org = "", email = "" }) {
  const normalizedMode = VALID_MODES.has(mode) ? mode : "tel";
  const msg = String(message || "").trim();

  switch (normalizedMode) {
    case "tel":
      return `tel:${phone.e164}`;
    case "sms":
      return msg ? `SMSTO:${phone.e164}:${msg}` : `sms:${phone.e164}`;
    case "whatsapp":
      return msg
        ? `https://wa.me/${phone.digitsOnly}?text=${encodeURIComponent(msg)}`
        : `https://wa.me/${phone.digitsOnly}`;
    case "vcard": {
      const displayName = String(name || "").trim() || phone.e164;
      const orgValue = String(org || "").trim();
      const emailValue = String(email || "").trim();
      const lines = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        `FN:${escapeVCard(displayName)}`,
        `TEL;TYPE=CELL:${phone.e164}`,
      ];
      if (orgValue) lines.push(`ORG:${escapeVCard(orgValue)}`);
      if (emailValue) lines.push(`EMAIL:${escapeVCard(emailValue)}`);
      lines.push("END:VCARD");
      return lines.join("\n");
    }
    default:
      return `tel:${phone.e164}`;
  }
}

/**
 * Parses and clamps QR rendering options.
 */
function normalizeQrOptions(input = {}) {
  const ecLevel = VALID_EC_LEVELS.has(input.ecLevel) ? input.ecLevel : "M";
  const parsedSize = Number.parseInt(input.size, 10);
  const width = Number.isFinite(parsedSize) ? Math.min(1000, Math.max(100, parsedSize)) : 280;
  const dark = HEX_COLOR_RE.test(String(input.fg || "")) ? input.fg : "#111827";
  const light = HEX_COLOR_RE.test(String(input.bg || "")) ? input.bg : "#ffffff";

  return {
    errorCorrectionLevel: ecLevel,
    width,
    margin: 4,
    color: { dark, light },
  };
}

async function readJsonArray(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function writeJsonArray(filePath, items) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(items, null, 2), "utf8");
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function verifyPassword(password, salt, expectedHex) {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function sanitizeUser(user) {
  return { id: user.id, name: user.name, email: user.email };
}

function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`
  );
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const now = Date.now();
  const sessions = (await readJsonArray(SESSIONS_FILE)).filter((s) => s.expiresAt > now);
  sessions.push({ token, userId, expiresAt: now + SESSION_TTL_MS });
  await writeJsonArray(SESSIONS_FILE, sessions);
  setSessionCookie(res, token);
  return token;
}

async function getAuthenticatedUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const now = Date.now();
  const sessions = await readJsonArray(SESSIONS_FILE);
  const session = sessions.find((s) => s.token === token && s.expiresAt > now);
  if (!session) return null;

  const users = await readJsonArray(USERS_FILE);
  const user = users.find((u) => u.id === session.userId);
  return user ? sanitizeUser(user) : null;
}

async function requireAuth(req, res, next) {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    req.user = user;
    return next();
  } catch (err) {
    return res.status(500).json({ error: "Failed to verify session." });
  }
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.post("/api/auth/register", async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim().slice(0, 80);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  if (!name) {
    return res.status(400).json({ error: "Name is required." });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: "Password must be at least 6 characters." });
  }

  try {
    const users = await readJsonArray(USERS_FILE);
    if (users.some((u) => u.email === email)) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    await writeJsonArray(USERS_FILE, users);
    await createSession(res, user.id);

    return res.status(201).json({ user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: "Failed to create account." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const body = req.body || {};
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }

  try {
    const users = await readJsonArray(USERS_FILE);
    const user = users.find((u) => u.email === email);
    if (!user || !verifyPassword(password, user.salt, user.passwordHash)) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    await createSession(res, user.id);
    return res.json({ user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: "Failed to sign in." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  clearSessionCookie(res);

  if (token) {
    try {
      const sessions = await readJsonArray(SESSIONS_FILE);
      await writeJsonArray(
        SESSIONS_FILE,
        sessions.filter((s) => s.token !== token)
      );
    } catch {
      // Cookie is already cleared on the client
    }
  }
  return res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).json({ error: "Not signed in." });
  }
  return res.json({ user });
});

async function handleQrRequest(input, res) {
  const phone = sanitizePhone(input.phone);
  if (phone.error) {
    return res.status(400).json({ error: phone.error });
  }

  const mode = VALID_MODES.has(input.mode) ? input.mode : "tel";
  const payload = buildQrPayload({
    phone,
    mode,
    message: input.message,
    name: input.name,
    org: input.org,
    email: input.email,
  });

  const options = normalizeQrOptions(input);
  const format = String(input.format || "png").toLowerCase();

  try {
    if (format === "svg") {
      const svg = await QRCode.toString(payload, { ...options, type: "svg" });
      return res.type("image/svg+xml").send(svg);
    }
    if (format === "json") {
      const dataUrl = await QRCode.toDataURL(payload, options);
      return res.json({ mode, phone: phone.e164, payload, dataUrl });
    }

    const buffer = await QRCode.toBuffer(payload, options);
    return res.type("image/png").send(buffer);
  } catch (err) {
    return res.status(400).json({ error: err.message || "Could not generate QR code." });
  }
}

app.get("/api/qr", requireAuth, (req, res) => handleQrRequest(req.query, res));
app.post("/api/qr", requireAuth, (req, res) => handleQrRequest(req.body || {}, res));

app.get("/api/history", requireAuth, async (req, res) => {
  try {
    const allItems = await readJsonArray(HISTORY_FILE);
    const items = allItems.filter((item) => item.userId === req.user.id);
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: "Failed to read QR history." });
  }
});

app.post("/api/history", requireAuth, async (req, res) => {
  const body = req.body || {};
  const phone = sanitizePhone(body.phone);
  if (phone.error) {
    return res.status(400).json({ error: phone.error });
  }

  const mode = VALID_MODES.has(body.mode) ? body.mode : "tel";
  const payload = String(body.payload || "").trim() || buildQrPayload({ phone, mode, ...body });
  const label = String(body.label || "").trim().slice(0, 80);

  const entry = {
    id: crypto.randomUUID(),
    userId: req.user.id,
    mode,
    phone: phone.e164,
    label: label || phone.e164,
    payload,
    message: String(body.message || "").slice(0, 500),
    name: String(body.name || "").slice(0, 120),
    org: String(body.org || "").slice(0, 120),
    email: String(body.email || "").slice(0, 120),
    createdAt: new Date().toISOString(),
  };

  try {
    const allItems = await readJsonArray(HISTORY_FILE);
    const userItems = [entry, ...allItems.filter((item) => item.userId === req.user.id)].slice(
      0,
      MAX_HISTORY_ITEMS
    );
    const otherItems = allItems.filter((item) => item.userId !== req.user.id);
    await writeJsonArray(HISTORY_FILE, [...userItems, ...otherItems]);
    res.status(201).json({ item: entry, items: userItems });
  } catch (err) {
    res.status(500).json({ error: "Failed to save QR history." });
  }
});

app.delete("/api/history/:id", requireAuth, async (req, res) => {
  try {
    const allItems = await readJsonArray(HISTORY_FILE);
    const targetExists = allItems.some(
      (item) => item.id === req.params.id && item.userId === req.user.id
    );
    if (!targetExists) {
      return res.status(404).json({ error: "History item not found." });
    }
    const remaining = allItems.filter(
      (item) => !(item.id === req.params.id && item.userId === req.user.id)
    );
    await writeJsonArray(HISTORY_FILE, remaining);
    res.json({ items: remaining.filter((item) => item.userId === req.user.id) });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete history item." });
  }
});

app.delete("/api/history", requireAuth, async (req, res) => {
  try {
    const allItems = await readJsonArray(HISTORY_FILE);
    const remaining = allItems.filter((item) => item.userId !== req.user.id);
    await writeJsonArray(HISTORY_FILE, remaining);
    res.json({ items: [] });
  } catch (err) {
    res.status(500).json({ error: "Failed to clear history." });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`QR Generator backend running at http://localhost:${PORT}`);
  });
}

module.exports = { app, sanitizePhone, buildQrPayload };

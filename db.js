const fs = require("fs/promises");
const path = require("path");
const { MongoClient } = require("mongodb");

const DATA_DIR = path.join(__dirname, "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");

let mongoClient = null;
let mongoDb = null;
let initPromise = null;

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

/**
 * Connects to MongoDB when MONGODB_URI is configured, or falls back to local JSON files.
 */
async function initDb() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const uri = String(process.env.MONGODB_URI || "").trim();
    if (!uri) {
      return { mode: "json" };
    }

    const dbName = String(process.env.MONGODB_DB_NAME || "qr_generator").trim() || "qr_generator";
    const client = new MongoClient(uri);
    await client.connect();
    const db = client.db(dbName);

    await Promise.all([
      db.collection("users").createIndex({ email: 1 }, { unique: true }),
      db.collection("users").createIndex({ id: 1 }, { unique: true }),
      db.collection("sessions").createIndex({ token: 1 }, { unique: true }),
      db.collection("sessions").createIndex({ expiresAtDate: 1 }, { expireAfterSeconds: 0 }),
      db.collection("history").createIndex({ userId: 1, createdAt: -1 }),
    ]);

    mongoClient = client;
    mongoDb = db;
    return { mode: "mongodb", dbName };
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

async function ensureReady() {
  if (!initPromise) {
    await initDb();
  } else {
    await initPromise;
  }
}

function getStorageMode() {
  return mongoDb ? "mongodb" : "json";
}

async function closeDb() {
  if (mongoClient) {
    await mongoClient.close();
  }
  mongoClient = null;
  mongoDb = null;
  initPromise = null;
}

async function findUserByEmail(email) {
  await ensureReady();
  if (mongoDb) {
    return mongoDb.collection("users").findOne({ email }, { projection: { _id: 0 } });
  }
  const users = await readJsonArray(USERS_FILE);
  return users.find((u) => u.email === email) || null;
}

async function findUserById(id) {
  await ensureReady();
  if (mongoDb) {
    return mongoDb.collection("users").findOne({ id }, { projection: { _id: 0 } });
  }
  const users = await readJsonArray(USERS_FILE);
  return users.find((u) => u.id === id) || null;
}

async function createUser(user) {
  await ensureReady();
  if (mongoDb) {
    await mongoDb.collection("users").insertOne({ ...user });
    return user;
  }
  const users = await readJsonArray(USERS_FILE);
  users.push(user);
  await writeJsonArray(USERS_FILE, users);
  return user;
}

async function createSession(session) {
  await ensureReady();
  if (mongoDb) {
    await mongoDb.collection("sessions").insertOne({
      ...session,
      expiresAtDate: new Date(session.expiresAt),
    });
    return session;
  }
  const now = Date.now();
  const sessions = (await readJsonArray(SESSIONS_FILE)).filter((s) => s.expiresAt > now);
  sessions.push(session);
  await writeJsonArray(SESSIONS_FILE, sessions);
  return session;
}

async function findValidSession(token, now = Date.now()) {
  await ensureReady();
  if (mongoDb) {
    return mongoDb
      .collection("sessions")
      .findOne({ token, expiresAt: { $gt: now } }, { projection: { _id: 0 } });
  }
  const sessions = await readJsonArray(SESSIONS_FILE);
  return sessions.find((s) => s.token === token && s.expiresAt > now) || null;
}

async function deleteSession(token) {
  await ensureReady();
  if (mongoDb) {
    await mongoDb.collection("sessions").deleteOne({ token });
    return;
  }
  const sessions = await readJsonArray(SESSIONS_FILE);
  await writeJsonArray(
    SESSIONS_FILE,
    sessions.filter((s) => s.token !== token)
  );
}

async function getUserHistory(userId, limit = 50) {
  await ensureReady();
  if (mongoDb) {
    return mongoDb
      .collection("history")
      .find({ userId }, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  }
  const allItems = await readJsonArray(HISTORY_FILE);
  return allItems.filter((item) => item.userId === userId).slice(0, limit);
}

async function addHistoryItem(entry, maxItems = 50) {
  await ensureReady();
  if (mongoDb) {
    await mongoDb.collection("history").insertOne({ ...entry });
    return getUserHistory(entry.userId, maxItems);
  }
  const allItems = await readJsonArray(HISTORY_FILE);
  const userItems = [entry, ...allItems.filter((item) => item.userId === entry.userId)].slice(
    0,
    maxItems
  );
  const otherItems = allItems.filter((item) => item.userId !== entry.userId);
  await writeJsonArray(HISTORY_FILE, [...userItems, ...otherItems]);
  return userItems;
}

async function deleteHistoryItem(id, userId) {
  await ensureReady();
  if (mongoDb) {
    const result = await mongoDb.collection("history").deleteOne({ id, userId });
    if (result.deletedCount === 0) return { found: false, items: [] };
    const items = await getUserHistory(userId);
    return { found: true, items };
  }
  const allItems = await readJsonArray(HISTORY_FILE);
  const exists = allItems.some((item) => item.id === id && item.userId === userId);
  if (!exists) return { found: false, items: [] };
  const remaining = allItems.filter((item) => !(item.id === id && item.userId === userId));
  await writeJsonArray(HISTORY_FILE, remaining);
  return { found: true, items: remaining.filter((item) => item.userId === userId) };
}

async function clearUserHistory(userId) {
  await ensureReady();
  if (mongoDb) {
    await mongoDb.collection("history").deleteMany({ userId });
    return [];
  }
  const allItems = await readJsonArray(HISTORY_FILE);
  const remaining = allItems.filter((item) => item.userId !== userId);
  await writeJsonArray(HISTORY_FILE, remaining);
  return [];
}

module.exports = {
  initDb,
  getStorageMode,
  closeDb,
  findUserByEmail,
  findUserById,
  createUser,
  createSession,
  findValidSession,
  deleteSession,
  getUserHistory,
  addHistoryItem,
  deleteHistoryItem,
  clearUserHistory,
};

/**
 * User store — accounts for login/signup. Uses MongoDB when connected (sharing
 * the same connection as store.js), otherwise a data/users.json file. Same
 * dual-backend pattern as the queue store.
 */
const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");
const store = require("./store");

const USERS_FILE = path.join(__dirname, "data", "users.json");

let UserModel = null;
function model() {
  if (!UserModel) {
    const schema = new mongoose.Schema(
      {
        email: { type: String, unique: true, required: true, lowercase: true, trim: true },
        name: String,
        role: { type: String, enum: ["patient", "staff"] },
        passwordHash: String,
        createdAt: Number,
      },
      { versionKey: false }
    );
    UserModel = mongoose.models.User || mongoose.model("User", schema);
  }
  return UserModel;
}

function readFile() {
  try {
    if (fs.existsSync(USERS_FILE)) return JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
  } catch (err) {
    console.error("[users] read failed:", err.message);
  }
  return {};
}
function writeFile(all) {
  try {
    const dir = path.dirname(USERS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(USERS_FILE, JSON.stringify(all, null, 2));
  } catch (err) {
    console.error("[users] write failed:", err.message);
  }
}

async function findByEmail(email) {
  const key = String(email || "").toLowerCase().trim();
  if (!key) return null;
  if (store.currentMode() === "mongo") {
    return model().findOne({ email: key }).lean();
  }
  return readFile()[key] || null;
}

async function create(user) {
  const doc = { ...user, email: user.email.toLowerCase().trim(), createdAt: Date.now() };
  if (store.currentMode() === "mongo") {
    const created = await model().create(doc);
    return created.toObject();
  }
  const all = readFile();
  all[doc.email] = doc;
  writeFile(all);
  return doc;
}

module.exports = { findByEmail, create };

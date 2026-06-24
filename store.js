/**
 * Persistence layer — MongoDB (via Mongoose) with a transparent JSON-file fallback.
 * -----------------------------------------------------------------------------
 * The rest of the app keeps ONE authoritative in-memory `state` object (that's
 * what gives us race-free, single-writer concurrency). This module only mirrors
 * that state to durable storage, and reloads it on boot.
 *
 *   - If MONGODB_URI is set  -> reads/writes a single `Queue` document in MongoDB.
 *   - Otherwise              -> reads/writes data/queue.json on disk.
 *
 * Same interface either way: `init(freshState)` and `persist(state)`. Swapping
 * storage never touches the socket layer or the wait-time math.
 */

const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");

const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "queue.json");
const DOC_ID = "default-clinic"; // one clinic == one document

// The keys we persist (kept in sync with server's freshState()).
const STATE_KEYS = [
  "patients",
  "nextToken",
  "nowServing",
  "defaultConsultMin",
  "realDurations",
];

// ---- Mongoose schema: a clinic's whole queue is one document ----------------
const patientSchema = new mongoose.Schema(
  {
    token: Number,
    name: String,
    status: String, // waiting | serving | done | skipped
    createdAt: Number,
    calledAt: Number,
    doneAt: Number,
  },
  { _id: false }
);

const queueSchema = new mongoose.Schema(
  {
    _id: { type: String, default: DOC_ID },
    patients: [patientSchema],
    nextToken: Number,
    nowServing: { type: Number, default: null },
    defaultConsultMin: Number,
    realDurations: [Number],
  },
  { minimize: false, versionKey: false }
);

let QueueModel = null;
let mode = "file";
let persisting = false; // simple in-flight guard so rapid writes don't stack
let pendingState = null;

function pickState(obj) {
  const out = {};
  for (const k of STATE_KEYS) out[k] = obj[k];
  return out;
}

// ---- Public API -------------------------------------------------------------

/**
 * Connect to storage and return the loaded state (or `freshState` if empty).
 * @param {object} freshState a brand-new empty state object
 */
async function init(freshState) {
  const uri = process.env.MONGODB_URI;

  if (uri) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
      QueueModel = mongoose.model("Queue", queueSchema);
      mode = "mongo";

      let doc = await QueueModel.findById(DOC_ID).lean();
      if (!doc) {
        await QueueModel.create({ _id: DOC_ID, ...pickState(freshState) });
        console.log("[store] MongoDB connected — created new queue document.");
        return { ...freshState };
      }
      console.log("[store] MongoDB connected — loaded existing queue.");
      return Object.assign({ ...freshState }, pickState(doc));
    } catch (err) {
      console.error(
        `[store] MongoDB connection failed (${err.message}); falling back to file store.`
      );
      mode = "file";
    }
  } else {
    console.log("[store] No MONGODB_URI set — using JSON file store (data/queue.json).");
  }

  // File mode
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      return Object.assign({ ...freshState }, pickState(parsed));
    }
  } catch (err) {
    console.error("[store] Could not read saved queue, starting fresh:", err.message);
  }
  return { ...freshState };
}

/**
 * Mirror the current in-memory state to durable storage.
 * Fire-and-forget from the caller's view; errors are logged, never thrown.
 */
async function persist(state) {
  const data = pickState(state);

  if (mode === "mongo") {
    // Coalesce bursts: if a write is in flight, remember the latest and let the
    // running write pick it up when it finishes.
    pendingState = data;
    if (persisting) return;
    persisting = true;
    try {
      while (pendingState) {
        const next = pendingState;
        pendingState = null;
        await QueueModel.updateOne({ _id: DOC_ID }, { $set: next }, { upsert: true });
      }
    } catch (err) {
      console.error("[store] MongoDB persist failed:", err.message);
    } finally {
      persisting = false;
    }
    return;
  }

  // File mode
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("[store] Could not persist queue to file:", err.message);
  }
}

function currentMode() {
  return mode;
}

module.exports = { init, persist, currentMode };

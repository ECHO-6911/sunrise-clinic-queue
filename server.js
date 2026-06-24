/**
 * Clinic Queue Manager — server
 * -----------------------------------------------------------------------------
 * One Node process is the single source of truth for the queue. Both screens
 * (receptionist + patient) connect over Socket.IO and receive the full queue
 * state on every change, so they stay in sync with no page refresh.
 *
 * Why one authoritative server:
 *   - Token numbers are handed out by a server-side counter, so two
 *     receptionists adding patients at the same instant can never collide.
 *   - Node's event loop processes socket events one at a time, so "call next"
 *     is effectively atomic — no double-call race even with two devices.
 *
 * State is persisted to data/queue.json after every change so a server restart
 * (or a power cut, which clinics know well) does not lose the day's queue.
 * Swapping this file-store for MongoDB is a drop-in change — see README.
 */

require("dotenv").config();
const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const store = require("./store");
const users = require("./users");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const TOKEN_TTL = "7d";

// How many recent real consultations to average for the wait estimate.
const ROLLING_WINDOW = 5;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
function freshState() {
  return {
    patients: [],          // { token, name, status, createdAt, calledAt, doneAt }
    nextToken: 1,          // server-owned counter — the source of unique tokens
    nowServing: null,      // token currently being seen, or null
    defaultConsultMin: 8,  // receptionist-set fallback used until we have real data
    realDurations: [],     // measured minutes of completed consultations (most recent last)
  };
}

// Authoritative in-memory state. Loaded from the store on startup (see bottom).
let state = freshState();

// ---------------------------------------------------------------------------
// Derived values — the wait estimate, computed from REAL data
// ---------------------------------------------------------------------------

/**
 * Effective average consultation time, in minutes.
 * - If we have completed real consultations, use the mean of the most recent
 *   ROLLING_WINDOW of them. This adapts to how this doctor is actually working
 *   today (a slow morning vs. a fast afternoon).
 * - Until the first consultation finishes, fall back to the receptionist's
 *   configured default so the very first patient still sees a sane number.
 */
function effectiveAvgMin() {
  const recent = state.realDurations.slice(-ROLLING_WINDOW);
  if (recent.length === 0) return state.defaultConsultMin;
  const sum = recent.reduce((a, b) => a + b, 0);
  return sum / recent.length;
}

function waitingPatients() {
  return state.patients
    .filter((p) => p.status === "waiting")
    .sort((a, b) => a.token - b.token);
}

/**
 * Build the public snapshot sent to every connected screen.
 * Each waiting patient gets `aheadCount` (people in front) and `etaMin`
 * (aheadCount * effective average). This is the same object both screens use.
 */
function snapshot() {
  const avg = effectiveAvgMin();
  const waiting = waitingPatients();

  const waitingView = waiting.map((p, i) => ({
    token: p.token,
    name: p.name,
    aheadCount: i,                 // 0 = next to be called
    etaMin: Math.round(i * avg),
  }));

  const serving = state.patients.find((p) => p.token === state.nowServing) || null;

  const skipped = state.patients
    .filter((p) => p.status === "skipped")
    .map((p) => ({ token: p.token, name: p.name }));

  return {
    nowServing: state.nowServing,
    nowServingName: serving ? serving.name : null,
    waiting: waitingView,
    skipped,
    waitingCount: waiting.length,
    avgConsultMin: Math.round(avg * 10) / 10,   // one decimal, for display
    defaultConsultMin: state.defaultConsultMin,
    sampleCount: state.realDurations.length,    // how many real consultations back the estimate
    usingRealData: state.realDurations.length > 0,
    servedToday: state.patients.filter((p) => p.status === "done").length,
    nextToken: state.nextToken,
    updatedAt: Date.now(),
  };
}

function broadcast() {
  store.persist(state); // fire-and-forget; errors handled inside the store
  io.emit("queue:update", snapshot());
}

// ---------------------------------------------------------------------------
// Queue operations (the only ways state changes)
// ---------------------------------------------------------------------------

function addPatient(rawName) {
  const name = String(rawName || "").trim().slice(0, 60) || "Walk-in";
  const patient = {
    token: state.nextToken,
    name,
    status: "waiting",
    createdAt: Date.now(),
    calledAt: null,
    doneAt: null,
  };
  state.patients.push(patient);
  state.nextToken += 1;
  return patient;
}

// Close out whoever is currently being seen, recording how long it really took.
function finishCurrent() {
  if (state.nowServing == null) return;
  const current = state.patients.find((p) => p.token === state.nowServing);
  if (current && current.status === "serving") {
    current.status = "done";
    current.doneAt = Date.now();
    if (current.calledAt) {
      const minutes = (current.doneAt - current.calledAt) / 60000;
      // Guard against absurd values (e.g. clinic left a patient open overnight).
      if (minutes > 0 && minutes < 180) state.realDurations.push(minutes);
    }
  }
  state.nowServing = null;
}

function callNext() {
  finishCurrent();
  const next = waitingPatients()[0];
  if (!next) return null;          // nobody waiting — current is simply finished
  next.status = "serving";
  next.calledAt = Date.now();
  state.nowServing = next.token;
  return next;
}

// No-show: drop the current patient WITHOUT recording a consultation time,
// so a skipped patient never pollutes the real-data average.
function skipCurrent() {
  if (state.nowServing == null) return;
  const current = state.patients.find((p) => p.token === state.nowServing);
  if (current && current.status === "serving") {
    current.status = "skipped";
    current.doneAt = Date.now();
  }
  state.nowServing = null;
}

// Give a no-show a fresh token at the back of the queue (they came back).
function recall(token) {
  const p = state.patients.find((x) => x.token === Number(token));
  if (p && p.status === "skipped") {
    p.status = "waiting";
    p.token = state.nextToken;     // back of the line, new number
    state.nextToken += 1;
    p.calledAt = null;
    p.doneAt = null;
  }
}

// ---------------------------------------------------------------------------
// HTTP + sockets
// ---------------------------------------------------------------------------
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) =>
  res.json({ ok: true, storage: store.currentMode(), ...snapshot() })
);

// ---------------------------------------------------------------------------
// Auth: signup / login / me
// ---------------------------------------------------------------------------
function signToken(user) {
  return jwt.sign(
    { id: String(user._id || user.email), email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: TOKEN_TTL }
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.post("/api/signup", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim().slice(0, 60);
    const email = String(req.body.email || "").toLowerCase().trim();
    const password = String(req.body.password || "");
    const role = req.body.role === "staff" ? "staff" : "patient";

    if (!name) return res.status(400).json({ error: "Name is required." });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email." });
    if (password.length < 4) return res.status(400).json({ error: "Password must be at least 4 characters." });

    if (await users.findByEmail(email))
      return res.status(409).json({ error: "An account with this email already exists." });

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await users.create({ name, email, role, passwordHash });
    return res.json({ token: signToken(user), user: { name: user.name, email: user.email, role: user.role } });
  } catch (err) {
    console.error("[signup]", err.message);
    return res.status(500).json({ error: "Could not create account." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const email = String(req.body.email || "").toLowerCase().trim();
    const password = String(req.body.password || "");
    const user = await users.findByEmail(email);
    if (!user) return res.status(401).json({ error: "Invalid email or password." });

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: "Invalid email or password." });

    return res.json({ token: signToken(user), user: { name: user.name, email: user.email, role: user.role } });
  } catch (err) {
    console.error("[login]", err.message);
    return res.status(500).json({ error: "Could not log in." });
  }
});

app.get("/api/me", (req, res) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    res.json({ name: payload.name, email: payload.email, role: payload.role });
  } catch {
    res.status(401).json({ error: "Not authenticated." });
  }
});

// ---------------------------------------------------------------------------
// Sockets — every connection must present a valid token; queue-changing
// commands additionally require the "staff" role.
// ---------------------------------------------------------------------------
io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  try {
    socket.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    next(new Error("unauthorized"));
  }
});

// Wrap a handler so only staff can run it; patients are silently ignored.
function staffOnly(socket, handler) {
  return (...args) => {
    if (!socket.user || socket.user.role !== "staff") return;
    handler(...args);
  };
}

io.on("connection", (socket) => {
  // New screen gets the current truth immediately.
  socket.emit("queue:update", snapshot());

  socket.on("patient:add", staffOnly(socket, (payload, ack) => {
    const p = addPatient(payload && payload.name);
    broadcast();
    if (typeof ack === "function") ack({ ok: true, token: p.token });
  }));

  socket.on("queue:callNext", staffOnly(socket, () => {
    callNext();
    broadcast();
  }));

  socket.on("queue:skip", staffOnly(socket, () => {
    skipCurrent();
    broadcast();
  }));

  socket.on("queue:recall", staffOnly(socket, (payload) => {
    recall(payload && payload.token);
    broadcast();
  }));

  socket.on("config:avgTime", staffOnly(socket, (payload) => {
    const v = Number(payload && payload.minutes);
    if (Number.isFinite(v) && v > 0 && v <= 120) {
      state.defaultConsultMin = Math.round(v);
      broadcast();
    }
  }));

  // Demo helper — clears the board for a fresh run.
  socket.on("queue:reset", staffOnly(socket, () => {
    state = freshState();
    broadcast();
  }));
});

// Load persisted state from the store, then start serving.
(async () => {
  state = await store.init(freshState());
  server.listen(PORT, () => {
    console.log(`Clinic Queue Manager running (storage: ${store.currentMode()}):`);
    console.log(`  Receptionist : http://localhost:${PORT}/receptionist.html`);
    console.log(`  Patient view : http://localhost:${PORT}/patient.html`);
  });
})();

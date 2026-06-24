# 🏥 Clinic Queue Manager

A live digital token-queue for a neighbourhood clinic. One screen for the
**receptionist** (control the queue), one for the **waiting room / patient phone**
(see your turn). Both stay in sync in real time over WebSockets — no refresh, ever.

Built to replace the paper token slips and shouting that 76% of India's 1.5M
clinics still run on.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ECHO-6911/sunrise-clinic-queue)

> One-click deploy uses [`render.yaml`](render.yaml): a free web service with WebSocket
> support. It runs out of the box on the built-in file store; set `MONGODB_URI` in the
> Render dashboard to switch to MongoDB Atlas.

---

## The three questions, answered

| # | Question | How this build answers it |
|---|----------|---------------------------|
| 1 | **Add a patient + assign a token in under 10s?** | One text field. Type a name (or nothing) and press **Enter** → token is auto-assigned by the server, field re-focuses for the next patient. Typically ~3 seconds. `Ctrl/Cmd+Enter` calls the next token from anywhere. |
| 2 | **Patient screen updates live, no refresh?** | Yes. Every state change is broadcast over Socket.IO (`queue:update`) to all connected screens. The patient view re-renders instantly when "Call next" is clicked. |
| 3 | **Wait time from real data, not hardcoded?** | Yes. The server timestamps when each patient is *called* and *finished*, and averages the **last 5 real consultations** to compute ETAs. The receptionist's "average time" is only a *fallback* used until the first real consultation completes. |

**The one-sentence demo moment:**
> *"Watch — I click **Call Next** here at the desk, and every patient's phone in the waiting room updates the 'Now Serving' number and their personal wait time at the same instant, with no one touching anything."*

---

## Run it

```bash
npm install
npm start
```

Then open <http://localhost:3000/> — a single **login / sign-up** screen.

1. **Sign up** and pick your role: **Staff** or **Patient**.
2. You're routed automatically — Staff → reception desk, Patient → waiting room.
3. Open a second browser (or a phone) and sign up as the other role to see both
   screens sync live. To demo on real phones, point them at `http://<your-LAN-ip>:3000/`.

### Accounts & roles

| Role | Lands on | Can do |
|------|----------|--------|
| **Staff** | Reception desk | Add patients, call next, skip/recall, set avg time |
| **Patient** | Waiting room | View now-serving, track own token & ETA (read-only) |

- Passwords are hashed with **bcrypt**; sessions use a **JWT** (stored client-side, sent on every socket connection).
- **Role is enforced on the server**: the socket layer rejects connections without a valid token, and queue-changing commands (`call next`, `add`, etc.) are ignored unless the caller's token says `role: staff`. A patient can't drive the queue even by crafting socket events — verified in `npm run test:auth`.

### With MongoDB (recommended for evaluation)

The app uses **MongoDB** when a connection string is provided, and otherwise falls
back to a local JSON file so it always runs with zero setup.

```bash
cp .env.example .env
# edit .env and set MONGODB_URI to a local mongod or a free MongoDB Atlas cluster
npm start
```

On boot the log prints which store is active: `storage: mongo` or `storage: file`.
You can also check `GET /health`.

### Tests

```bash
npm run test:mongo   # boots an in-memory MongoDB, proves persistence survives a restart
npm run test:flow    # scripted socket flow: add → call next → real-data ETA kicks in
npm run test:auth    # signup/login + role enforcement (patient cannot drive the queue)
```

---

## How the wait estimate works (real data)

```
effectiveAvg = average of the last 5 COMPLETED real consultations
             ↳ fallback: receptionist's configured default, until 1 consultation finishes

patientETA(p) = (number of people ahead of p) × effectiveAvg
```

- A consultation's real duration = `finishedAt − calledAt`, captured automatically
  when the receptionist clicks **Call Next** (which closes out the current patient
  and opens the next).
- **No-shows do not pollute the average** — skipping a patient records no duration.
- The estimate *adapts during the day*: a slow morning pushes ETAs up, a fast
  afternoon pulls them down. Both screens show how many real samples back the number,
  so the figure is honest, not a guess.

---

## Project structure

```
server.js              Single source of truth: queue state, auth routes, socket events, wait math
store.js               Persistence: MongoDB (Mongoose) with JSON-file fallback — queue
users.js               Persistence for user accounts — same dual-backend pattern
public/
  index.html / auth.js Login + sign-up (role: staff or patient) — the entry point
  guard.js             Per-page auth guard + logout (shared)
  receptionist.html/js Desk control: add, call next, skip/recall, set avg time (staff only)
  patient.html/js      Waiting-room view: now serving, your token, tokens ahead, ETA
  style.css            Shared styling
data/                  Auto-saved state in file mode: queue.json + users.json (gitignored)
docs/
  socket-events.md     Socket event diagram + sequence flows
  thought-process.md   Design rationale: concurrency, edge cases, trade-offs
test-flow.js           Socket flow: add → call next → real-data ETA
test-mongo.js          MongoDB persistence across a restart
test-auth.js           Signup/login + role enforcement
```

---

## Tech & data

- **Express** serves the static screens; **Socket.IO** handles the live two-way sync.
- **MongoDB (via Mongoose)** is the primary store — see [store.js](store.js) for the
  `Queue` schema. The authoritative queue is held in memory (single-writer = no races)
  and mirrored to MongoDB after every change; on boot the state is reloaded from the DB.
- **JSON-file fallback**: if no `MONGODB_URI` is set, the same interface writes
  `data/queue.json` instead, so the prototype runs anywhere with zero setup. The storage
  layer is fully isolated in `store.js` — the socket layer and wait-time math never
  change between the two backends.

See [docs/socket-events.md](docs/socket-events.md) and
[docs/thought-process.md](docs/thought-process.md) for the event diagram and the
concurrency / edge-case reasoning.

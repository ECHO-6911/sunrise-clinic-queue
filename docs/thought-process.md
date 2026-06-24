# Thought Process Sheet

## The problem, restated
A clinic queue has exactly one physical reality at any instant: one person is being
seen, a known set of people are waiting, in a known order. The failure mode of paper
tokens isn't the paper — it's that the *waiting room can't see that reality*, and the
*receptionist holds it in her head*. So the design goal is a **single shared source of
truth** that every screen reads from live.

That one decision drives everything below.

---

## Why a single authoritative server (concurrency)

The queue state lives in **one Node process**. Screens send commands; they never own
state. This makes the hard cases easy:

- **Two receptionists, two devices, "Call Next" at the same moment.**
  Node's event loop processes socket events **one at a time**. The first `callNext`
  fully runs (finish current → pick next → broadcast) before the second begins. The
  second then correctly finds the *new* current patient and advances again. No patient
  is ever served twice or skipped by a race — without any locks, because there is no
  shared-memory parallelism to race over.

- **Two patients registered simultaneously → duplicate token?**
  Impossible. Tokens come from a single server-side counter (`nextToken++`) executed
  inside one event handler. Token uniqueness is guaranteed by construction, not by a
  database unique-index we hope holds.

- **A screen reconnects after the phone slept / wifi dropped.**
  On every `connection` the server immediately emits the full current snapshot, so a
  reconnecting screen is correct within one round-trip. Clients are stateless renderers
  — there is no partial state to reconcile.

- **Idempotent rendering.** Every change broadcasts the *entire* snapshot, not a diff.
  A dropped or out-of-order message can't desync a client, because the next snapshot
  overwrites everything. This trades a few extra bytes for correctness — the right
  trade for a clinic where a wrong "now serving" number means a real person misses
  their turn.

---

## Why the wait time is real, not hardcoded

A hardcoded "15 min" is a lie the moment the doctor has a slow patient. So:

1. When `Call Next` is clicked, the server records the **actual** duration of the
   patient just finished: `finishedAt − calledAt`.
2. The estimate uses the **mean of the last 5 real consultations** — a rolling window,
   so it adapts to *today's* pace (a slow morning vs. a brisk afternoon), not a global
   average that never reflects the room you're in.
3. `patientETA = peopleAhead × effectiveAvg`.
4. Until the first consultation completes, it falls back to the receptionist's
   configured default — so even patient #1 sees a sane number, clearly labelled as the
   clinic's typical time rather than measured data.

Both screens surface **how many real samples** back the figure (`usingRealData`,
`sampleCount`), so the estimate is honest about its own confidence.

**Deliberately excluded from the average:** no-shows. A skipped patient records *no*
duration — otherwise a 2-second "patient didn't show" would crater the average and make
every ETA wrong.

---

## Edge cases considered

| Case | Handling |
|------|----------|
| **No-show / patient not in room** | "Skip" marks them `skipped` (no duration recorded) and moves on. |
| **No-show comes back later** | "Recall" chip re-adds them at the **back** with a fresh token — fair to those who waited. |
| **Call Next with empty queue** | Current patient is simply finished; `nowServing` becomes null. No crash, no phantom token. |
| **Empty patient name** | Defaults to "Walk-in" so a token is never blocked on data entry. Name capped at 60 chars. |
| **Absurd consultation duration** (clinic left a record open overnight) | Durations outside `0 < x < 180 min` are discarded so one bad sample can't poison the average. |
| **Server restart / power cut** | State is mirrored to `data/queue.json` after every change and reloaded on boot — the day's queue survives. |
| **XSS via patient name** | All names are HTML-escaped before rendering on both screens. |
| **Bad config input** | `avgTime` only accepts `0 < minutes ≤ 120`; ignored otherwise. |
| **Late-joining / refreshed patient phone** | Gets the full snapshot on connect; token remembered in `localStorage` so their personal ETA reappears after a reload. |
| **A patient tries to act as staff** | Role is decided at sign-up and baked into a signed JWT. The socket layer verifies the token on connect and wraps every queue-changing event in `staffOnly()` — a patient (even crafting raw socket events) is silently ignored. Enforced server-side, not just hidden in the UI; covered by `test:auth`. |
| **Stolen/expired token** | Tokens expire (7d) and are re-verified against the server on each page load (`/api/me`); an invalid token clears local state and bounces to login. |
| **Duplicate sign-up email** | Rejected with 409; emails are normalised (lower-cased, trimmed) before lookup. |

---

## Trade-offs I made on purpose

- **In-memory authority + MongoDB for durability (with a file fallback).** The live
  queue is held in memory because that single-writer model is exactly what makes the
  concurrency guarantees above hold without locks. MongoDB (via Mongoose, see
  `store.js`) is the system of record: every change is mirrored to a `Queue` document
  and reloaded on boot, verified by `npm run test:mongo` (writes, restarts, and confirms
  the queue comes back intact). When no `MONGODB_URI` is configured the *same* store
  interface writes a JSON file instead, so the prototype still runs with zero setup. The
  storage layer is the only thing that knows which backend is in use — the socket layer
  and wait-time math are identical either way.

- **Full-snapshot broadcasts over granular events.** Slightly more bandwidth, dramatically
  simpler correctness. At clinic scale (tens of patients, a handful of screens) bandwidth
  is irrelevant; a desynced waiting room is not.

- **Rolling window of 5, not a full-day mean.** Recent consultations predict the next one
  better than the whole day's history, and it self-corrects quickly when the doctor's pace
  changes.

## What I'd add next
- Per-doctor queues (multi-room clinics) — the snapshot already namespaces cleanly.
- SMS "you're next" alert at `aheadCount ≤ 1`.
- A doctor dashboard view (read-only `now serving` + average pace, the metric they lack today).

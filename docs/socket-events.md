# Socket Event Diagram

All real-time sync runs through **one** authoritative server. Clients **emit
commands**; the server mutates state, persists it, and **broadcasts one snapshot**
(`queue:update`) to every connected screen. Clients never talk to each other and
never compute shared state locally — they only render what the server sends.

---

## 1. Connection topology

```
   ┌────────────────────┐                         ┌────────────────────┐
   │  Receptionist screen│                         │  Patient screen(s) │
   │  (desktop / tablet) │                         │ (phones, TV, tabs) │
   └─────────┬──────────┘                          └──────────┬─────────┘
             │  emits commands                                │ emits (read-only:
             │  (add / callNext / skip /                      │  none, just listens)
             │   recall / config / reset)                     │
             ▼                                                ▼
        ┌───────────────────────────────────────────────────────────┐
        │                  Node + Socket.IO server                   │
        │   • owns token counter & queue state (single truth)        │
        │   • computes wait time from real consultation durations    │
        │   • persists to MongoDB (or JSON file) after every change   │
        └───────────────────────────────┬───────────────────────────┘
                                         │  io.emit("queue:update", snapshot)
                         ┌───────────────┴───────────────┐
                         ▼                                ▼
                 every receptionist                every patient
                 screen re-renders                 screen re-renders
```

---

## 2. Authentication

Before any of the events below, the user logs in over HTTP and the socket connects
**with that token**:

```
POST /api/signup {name,email,password,role}  ─┐
POST /api/login  {email,password}             ─┴─► { token (JWT), user:{name,email,role} }

io(BASE, { auth: { token } })   ── handshake ──►  io.use() verifies JWT
                                                  • invalid/absent  → connection refused
                                                  • valid           → socket.user = {role,…}
```

Queue-changing events are wrapped in `staffOnly(...)`: if `socket.user.role !== "staff"`
the command is silently ignored. Patients connect fine and receive every `queue:update`,
but cannot mutate the queue — enforced on the server, not just hidden in the UI.

## 3. Events

### Client → Server (commands)

| Event | Payload | Sent by | Effect |
|-------|---------|---------|--------|
| `patient:add` | `{ name }` + ack cb | Receptionist | Assigns next token, adds to waiting list. Ack returns `{ ok, token }`. |
| `queue:callNext` | – | Receptionist | Finishes current patient (records real duration), serves next waiting token. |
| `queue:skip` | – | Receptionist | Marks current patient a no-show (no duration recorded). |
| `queue:recall` | `{ token }` | Receptionist | Returns a no-show to the back of the queue with a fresh token. |
| `config:avgTime` | `{ minutes }` | Receptionist | Sets the fallback average consultation time. |
| `queue:reset` | – | Receptionist | Clears the board (demo helper). |

### Server → Client (broadcast)

| Event | Payload | Sent to | When |
|-------|---------|---------|------|
| `queue:update` | full `snapshot` | **all** screens | On connect, and after **every** state change. |

### `snapshot` shape

```jsonc
{
  "nowServing": 5,                // token being seen, or null
  "nowServingName": "Asha",
  "waiting": [                    // sorted, each with derived fields
    { "token": 6, "name": "Ravi",  "aheadCount": 0, "etaMin": 0 },
    { "token": 7, "name": "Meena", "aheadCount": 1, "etaMin": 8 }
  ],
  "skipped": [ { "token": 4, "name": "Sunil" } ],
  "waitingCount": 2,
  "avgConsultMin": 8.0,           // effective average actually used for ETAs
  "defaultConsultMin": 8,         // receptionist fallback
  "sampleCount": 3,               // real consultations behind the estimate
  "usingRealData": true,          // false until first consultation finishes
  "servedToday": 12,
  "nextToken": 8,
  "updatedAt": 1718900000000
}
```

---

## 4. Sequence — the headline flow ("Call Next")

```
Receptionist          Server                         Patient screen(s)
     │                   │                                  │
     │  queue:callNext   │                                  │
     │ ─────────────────►│                                  │
     │                   │ finishCurrent():                 │
     │                   │   record (now − calledAt) as     │
     │                   │   a REAL consultation duration   │
     │                   │ pick next waiting token,         │
     │                   │   mark it "serving"              │
     │                   │ recompute effectiveAvg + ETAs    │
     │                   │ saveState()                      │
     │                   │                                  │
     │  queue:update     │  queue:update (same snapshot)    │
     │ ◄─────────────────┼─────────────────────────────────►│
     │ desk re-renders   │                       phones re-render:
     │                   │                       "Now Serving" + each ETA
```

## 5. Sequence — add a patient

```
Receptionist          Server                         Patient screen(s)
     │  patient:add {name}                              │
     │ ─────────────────►│ token = nextToken++          │
     │                   │ push to waiting, saveState()  │
     │  ack {ok, token}  │                               │
     │ ◄─────────────────│                               │
     │                   │  queue:update                 │
     │ ◄─────────────────┼──────────────────────────────►│
     │ shows "✓ → T-N"   │                    queue count + list update
```

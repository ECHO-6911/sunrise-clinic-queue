/* Verifies auth + role enforcement: staff can drive the queue, patients cannot. */
const { io } = require("socket.io-client");
const BASE = "http://localhost:3000";

const post = async (url, body) => {
  const r = await fetch(BASE + url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = Math.random().toString(36).slice(2, 8);

function connect(token) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token }, reconnection: false });
    s.on("connect", () => resolve(s));
    s.on("connect_error", (e) => reject(e));
  });
}
const snapshot = (s) => new Promise((r) => s.once("queue:update", r));
const health = async () => (await fetch(BASE + "/health")).json();
async function waitFor(pred, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred(await health())) return true; await wait(50); }
  return false;
}

let pass = true;
const check = (label, cond) => { console.log(`${cond ? "✅" : "❌"} ${label}`); if (!cond) pass = false; };

(async () => {
  // 1. Signup both roles
  const staff = await post("/api/signup", { name: "Desk", email: `staff_${rnd}@c.com`, password: "1234", role: "staff" });
  const patient = await post("/api/signup", { name: "Asha", email: `pat_${rnd}@c.com`, password: "1234", role: "patient" });
  check("staff signup returns token + role=staff", staff.status === 200 && staff.body.user.role === "staff");
  check("patient signup returns token + role=patient", patient.status === 200 && patient.body.user.role === "patient");

  // 2. Duplicate email rejected
  const dup = await post("/api/signup", { name: "X", email: `staff_${rnd}@c.com`, password: "1234", role: "staff" });
  check("duplicate email rejected (409)", dup.status === 409);

  // 3. Wrong password rejected
  const bad = await post("/api/login", { email: `staff_${rnd}@c.com`, password: "wrong" });
  check("wrong password rejected (401)", bad.status === 401);

  // 4. Good login works
  const good = await post("/api/login", { email: `staff_${rnd}@c.com`, password: "1234" });
  check("correct login works", good.status === 200 && good.body.token);

  // 5. Socket without token is refused
  let refused = false;
  try { await connect("garbage"); } catch { refused = true; }
  check("socket rejects invalid token", refused);

  // 6. Staff can drive the queue
  const sStaff = await connect(staff.body.token);
  sStaff.emit("queue:reset");
  await waitFor((h) => h.waitingCount === 0 && h.nowServing === null);
  sStaff.emit("patient:add", { name: "Walk-in" });
  check("staff add patient works", await waitFor((h) => h.waitingCount === 1));

  // 7. Patient is connected but CANNOT change the queue
  const sPatient = await connect(patient.body.token);
  sPatient.emit("queue:callNext");      // should be ignored
  sPatient.emit("patient:add", { name: "Hacker" });
  await wait(300);
  const h = await health();
  check("patient CANNOT call next / add (queue unchanged)", h.waitingCount === 1 && h.nowServing === null);

  // 8. Staff call next works AND the patient socket receives the live update
  const patientGotUpdate = snapshot(sPatient); // listener attached BEFORE staff acts
  sStaff.emit("queue:callNext");
  const pSnap = await patientGotUpdate;
  check("patient receives live update when staff acts", pSnap.nowServing !== null);

  sStaff.emit("queue:reset");
  await waitFor((h) => h.nowServing === null);
  sStaff.close(); sPatient.close();
  console.log(pass ? "\n✅ ALL AUTH CHECKS PASSED" : "\n❌ SOME CHECKS FAILED");
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

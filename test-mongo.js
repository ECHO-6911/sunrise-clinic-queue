/* Verifies the real MongoDB path: server persists to Mongo and reloads on restart. */
const { MongoMemoryServer } = require("mongodb-memory-server");
const { spawn } = require("child_process");
const { io } = require("socket.io-client");

const PORT = 3100;
const BASE = `http://localhost:${PORT}`;

function startServer(uri) {
  const child = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, MONGODB_URI: uri, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve) => {
    child.stdout.on("data", (d) => {
      const s = d.toString();
      process.stdout.write("  [srv] " + s);
      if (s.includes("running")) resolve(child);
    });
    child.stderr.on("data", (d) => process.stdout.write("  [srv-err] " + d));
  });
}

const health = async () => (await fetch(`${BASE}/health`)).json();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  console.log("In-memory MongoDB at", uri, "\n");

  // --- Boot 1: write some queue activity ---
  let srv = await startServer(uri);
  let h = await health();
  console.log(`Boot1 storage=${h.storage} (expect mongo)`);

  const c = io(BASE);
  await new Promise((r) => c.on("connect", r));
  c.emit("queue:reset");
  await wait(100);
  for (const name of ["Asha", "Ravi", "Meena"]) c.emit("patient:add", { name });
  await wait(200);
  c.emit("queue:callNext");      // serve Asha
  await wait(300);
  c.emit("queue:callNext");      // finish Asha (real duration recorded), serve Ravi
  await wait(400);
  h = await health();
  console.log(`Boot1 after activity: serving=${h.nowServing} waiting=${h.waitingCount} served=${h.servedToday} usingRealData=${h.usingRealData}(${h.sampleCount}) nextToken=${h.nextToken}`);
  c.close();

  // --- Restart: state must come back from MongoDB ---
  srv.kill();
  await wait(800);
  srv = await startServer(uri);
  const h2 = await health();
  console.log(`Boot2 (reloaded): serving=${h2.nowServing} waiting=${h2.waitingCount} served=${h2.servedToday} usingRealData=${h2.usingRealData}(${h2.sampleCount}) nextToken=${h2.nextToken}`);

  const persisted =
    h2.storage === "mongo" &&
    h2.nextToken === h.nextToken &&
    h2.servedToday === h.servedToday &&
    h2.waitingCount === h.waitingCount;
  console.log(persisted ? "\n✅ PASS — MongoDB persistence survived restart." : "\n❌ FAIL — state did not reload correctly.");

  srv.kill();
  await mongo.stop();
  process.exit(persisted ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

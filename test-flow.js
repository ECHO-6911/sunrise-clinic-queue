/* Quick end-to-end check of the socket flow + real-data wait estimate. */
const { io } = require("socket.io-client");
const c = io("http://localhost:3000");

let step = 0;
function log(s) {
  console.log(
    `serving=${s.nowServing} waiting=${s.waitingCount} ` +
    `avg=${s.avgConsultMin}min real=${s.usingRealData}(${s.sampleCount}) ` +
    `nextETA=${s.waiting[0] ? s.waiting[0].etaMin : "-"}`
  );
}

c.on("connect", () => {
  c.emit("queue:reset");
  c.emit("config:avgTime", { minutes: 10 });
  c.emit("patient:add", { name: "Asha" });
  c.emit("patient:add", { name: "Ravi" });
  c.emit("patient:add", { name: "Meena" });
  setTimeout(() => c.emit("queue:callNext"), 200);   // start serving Asha (token 1)
  // Finish Asha after ~1.2s -> records a real ~0.02 min consultation, calls Ravi
  setTimeout(() => c.emit("queue:callNext"), 1400);
  setTimeout(() => { console.log("DONE"); c.close(); process.exit(0); }, 1900);
});

c.on("queue:update", (s) => { console.log(`[update ${step++}]`); log(s); });

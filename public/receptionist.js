/* Receptionist screen — sends commands, renders the live queue. */
const socket = io({ auth: { token: window.AUTH_TOKEN } });

const $ = (id) => document.getElementById(id);
const conn = $("conn");

socket.on("connect", () => { conn.textContent = "live"; conn.className = "conn online"; });
socket.on("disconnect", () => { conn.textContent = "offline"; conn.className = "conn offline"; });
socket.on("connect_error", (e) => {
  if (e.message === "unauthorized") { localStorage.clear(); location.replace("/"); }
});

// --- Add patient: Enter or button. Field re-focuses instantly for the next one.
$("addForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("nameInput");
  const name = input.value.trim();
  socket.emit("patient:add", { name }, (res) => {
    if (res && res.ok) {
      $("lastAdded").textContent = `Added ${name || "Walk-in"} as No. ${res.token}.`;
    }
  });
  input.value = "";
  input.focus();
});

$("callNext").addEventListener("click", () => socket.emit("queue:callNext"));
$("skip").addEventListener("click", () => {
  if (confirm("Mark the current patient as a no-show and move on?")) {
    socket.emit("queue:skip");
  }
});
$("setAvg").addEventListener("click", () => {
  const minutes = Number($("avgInput").value);
  if (minutes > 0) socket.emit("config:avgTime", { minutes });
});
$("reset").addEventListener("click", () => {
  if (confirm("Clear the whole queue? (demo reset)")) socket.emit("queue:reset");
});

// Keyboard shortcut: Ctrl/Cmd + Enter = call next, from anywhere on the page.
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    socket.emit("queue:callNext");
  }
});

let avgInputTouched = false;
$("avgInput").addEventListener("input", () => { avgInputTouched = true; });

// --- Render whatever the server tells us is true.
socket.on("queue:update", (s) => {
  $("serving").innerHTML = s.nowServing
    ? `<span class="eyebrow">No.</span><span class="token-big">${s.nowServing}</span><span class="serving-name">${esc(s.nowServingName)}</span>`
    : `<span class="muted">No one with the doctor yet</span>`;

  $("waitingCount").textContent = s.waitingCount;
  $("avgStat").textContent = s.avgConsultMin;
  $("servedStat").textContent = s.servedToday;

  if (!avgInputTouched) $("avgInput").value = s.defaultConsultMin;

  $("avgState").textContent = s.usingRealData
    ? `Live estimate: ${s.avgConsultMin} min, from the last ${s.sampleCount} real consultation${s.sampleCount === 1 ? "" : "s"}.`
    : `No consultations finished yet — using your default of ${s.defaultConsultMin} min.`;

  const list = $("queueList");
  list.innerHTML = "";
  if (s.waiting.length === 0) {
    list.innerHTML = `<li class="empty">No one is waiting right now.</li>`;
  } else {
    s.waiting.forEach((p) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="tok">No. ${p.token}</span>` +
        `<span class="nm">${esc(p.name)}</span>` +
        `<span class="eta">${p.aheadCount === 0 ? "up next" : "about " + p.etaMin + " min"}</span>`;
      if (p.aheadCount === 0) li.classList.add("up-next");
      list.appendChild(li);
    });
  }

  // No-show recall chips
  const wrap = $("skippedWrap");
  const sk = $("skippedList");
  sk.innerHTML = "";
  if (s.skipped && s.skipped.length) {
    wrap.classList.remove("hidden");
    s.skipped.forEach((p) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.textContent = `No. ${p.token} · ${p.name}`;
      b.onclick = () => socket.emit("queue:recall", { token: p.token });
      sk.appendChild(b);
    });
  } else {
    wrap.classList.add("hidden");
  }
});

function esc(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

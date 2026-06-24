/* Patient waiting-room screen — read-only, live. */
const socket = io({ auth: { token: window.AUTH_TOKEN } });
const $ = (id) => document.getElementById(id);
const conn = $("conn");

socket.on("connect", () => { conn.textContent = "live"; conn.className = "conn online"; });
socket.on("disconnect", () => { conn.textContent = "offline"; conn.className = "conn offline"; });
socket.on("connect_error", (e) => {
  if (e.message === "unauthorized") { localStorage.clear(); location.replace("/"); }
});

// Remember the patient's token across live updates (and page reloads).
let myToken = Number(localStorage.getItem("myToken")) || null;
if (myToken) $("myToken").value = myToken;

$("myToken").addEventListener("input", (e) => {
  myToken = Number(e.target.value) || null;
  if (myToken) localStorage.setItem("myToken", String(myToken));
  else localStorage.removeItem("myToken");
  render(lastState);
});

let lastState = null;
socket.on("queue:update", (s) => { lastState = s; render(s); });

function render(s) {
  if (!s) return;

  $("nowServing").textContent = s.nowServing ? s.nowServing : "—";
  $("nowName").textContent = s.nowServingName ? esc(s.nowServingName) : "Waiting to begin";
  $("waitingCount").textContent = s.waitingCount;
  $("avgStat").textContent = s.avgConsultMin;

  $("avgNote").textContent = s.usingRealData
    ? `Based on the last ${s.sampleCount} visit${s.sampleCount === 1 ? "" : "s"} today, so it stays accurate.`
    : `Based on the clinic's usual ${s.defaultConsultMin} minutes per patient.`;

  // Personal status — calm, plain language
  const me = s.waiting.find((p) => p.token === myToken);
  const status = $("myStatus");
  if (!myToken) {
    status.className = "my-status";
    status.textContent = "Enter your token number and we'll keep you posted.";
  } else if (s.nowServing === myToken) {
    status.className = "my-status its-you";
    status.textContent = "It's your turn — please go in.";
  } else if (me) {
    status.className = "my-status waiting";
    const ahead = me.aheadCount === 0
      ? "You're next."
      : `<b>${me.aheadCount}</b> ${me.aheadCount === 1 ? "person is" : "people are"} ahead of you.`;
    const eta = me.etaMin === 0 ? "Any moment now." : `About <b>${me.etaMin} minutes</b> to go.`;
    status.innerHTML = `You're No. <b>${myToken}</b>. ${ahead} ${eta}`;
  } else {
    status.className = "my-status done";
    status.textContent = `We don't see No. ${myToken} in line — you may have been seen already, or it isn't added yet.`;
  }

  // Coming up
  const list = $("queueList");
  list.innerHTML = "";
  if (s.waiting.length === 0) {
    list.innerHTML = `<li class="empty">No one is waiting right now.</li>`;
  } else {
    s.waiting.slice(0, 12).forEach((p) => {
      const li = document.createElement("li");
      const right = p.aheadCount === 0 ? "up next" : "about " + p.etaMin + " min";
      li.innerHTML = `<span class="tok">No. ${p.token}</span><span class="eta">${right}</span>`;
      if (p.token === myToken) li.classList.add("mine");
      if (p.aheadCount === 0) li.classList.add("up-next");
      list.appendChild(li);
    });
  }
}

function esc(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

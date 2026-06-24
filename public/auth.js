/* Login / signup. On success: store token + role, route to the right screen. */

// Already logged in? Skip straight to the right screen.
(function bounce() {
  const token = localStorage.getItem("token");
  const role = localStorage.getItem("role");
  if (token && role) location.replace(role === "staff" ? "receptionist.html" : "patient.html");
})();

const $ = (id) => document.getElementById(id);
const err = $("authError");

function showError(msg) { err.textContent = msg || ""; }

function routeFor(role) {
  return role === "staff" ? "receptionist.html" : "patient.html";
}

function onAuthSuccess(data) {
  localStorage.setItem("token", data.token);
  localStorage.setItem("role", data.user.role);
  localStorage.setItem("name", data.user.name);
  location.href = routeFor(data.user.role);
}

// --- Tab switching ---
$("tabLogin").addEventListener("click", () => switchTab("login"));
$("tabSignup").addEventListener("click", () => switchTab("signup"));
function switchTab(which) {
  showError("");
  const login = which === "login";
  $("tabLogin").classList.toggle("active", login);
  $("tabSignup").classList.toggle("active", !login);
  $("loginForm").classList.toggle("hidden", !login);
  $("signupForm").classList.toggle("hidden", login);
}

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  try {
    const data = await post("/api/login", {
      email: $("loginEmail").value,
      password: $("loginPassword").value,
    });
    onAuthSuccess(data);
  } catch (e) { showError(e.message); }
});

$("signupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  try {
    const role = document.querySelector('input[name="role"]:checked').value;
    const data = await post("/api/signup", {
      name: $("signupName").value,
      email: $("signupEmail").value,
      password: $("signupPassword").value,
      role,
    });
    onAuthSuccess(data);
  } catch (e) { showError(e.message); }
});

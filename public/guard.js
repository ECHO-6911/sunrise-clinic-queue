/* Page guard — runs before the page scripts. Verifies the token and (optionally)
   the required role, set via <body data-role="staff">. Exposes window.AUTH_TOKEN. */
(function () {
  const token = localStorage.getItem("token");
  const role = localStorage.getItem("role");
  if (!token) { location.replace("/"); return; }

  window.AUTH_TOKEN = token;

  const required = document.body.dataset.role; // "staff" or "" (any logged-in user)
  if (required && role !== required) {
    // Logged in but wrong screen — send them to their own.
    location.replace(role === "staff" ? "receptionist.html" : "patient.html");
    return;
  }

  // Verify with the server in the background; bounce on expired/invalid token.
  fetch("/api/me", { headers: { Authorization: "Bearer " + token } })
    .then((r) => { if (!r.ok) throw 0; return r.json(); })
    .then((me) => { window.AUTH_USER = me; })
    .catch(() => { localStorage.clear(); location.replace("/"); });
})();

function logout() {
  localStorage.clear();
  location.replace("/");
}

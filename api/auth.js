// Username + password accounts (no email codes needed).
// POST { action: "signup", username, email, password }: creates the account and signs it in.
// POST { action: "login", login, password }: login is a username or an email. Returns a session for the browser.
// POST { action: "claim", username } (signed in): gives an older email-code account a username.
// Usernames live in Redis ("un:<lowercase name>" -> { id, email }), so no database change is needed.
const L = require("./_lib");
const SB = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY || "", KEY = process.env.SUPABASE_SERVICE_KEY || "";
const admin = { apikey: KEY, Authorization: "Bearer " + KEY, "content-type": "application/json" };
const UN = /^[a-z0-9_.]{3,20}$/;
const hits = new Map();

async function session(email, password) {
  const r = await fetch(SB + "/auth/v1/token?grant_type=password", { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.access_token ? { access_token: j.access_token, refresh_token: j.refresh_token } : null;
}
async function reserve(name, val) { return (await L.rd("SET", "un:" + name, JSON.stringify(val), "NX")) === "OK"; }

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0], now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (arr.length >= 25) return res.status(429).json({ error: "Too many tries. Wait a few minutes and try again." });
  arr.push(now); hits.set(ip, arr);
  const b = req.body || {}, action = String(b.action || "");
  const username = String(b.username || "").trim().toLowerCase();
  try {
    if (action === "signup") {
      const email = String(b.email || "").trim().toLowerCase(), password = String(b.password || "");
      if (!UN.test(username)) return res.status(400).json({ error: "Usernames are 3 to 20 letters, numbers, dots or underscores." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email." });
      if (password.length < 8) return res.status(400).json({ error: "Use a password with at least 8 characters." });
      if (!(await reserve(username, { pending: 1 }))) return res.status(409).json({ error: "That username is taken. Try another." });
      const r = await fetch(SB + "/auth/v1/admin/users", { method: "POST", headers: admin,
        body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { username, pw: 1 } }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.id) {
        await L.rd("DEL", "un:" + username).catch(() => {});
        const exists = /already|registered|exists/i.test(JSON.stringify(j));
        return res.status(exists ? 409 : 400).json({ error: exists ? "An account with that email already exists. Sign in, or use Forgot password." : "Couldn’t create the account. " + ((j.msg || j.message || "") + "").slice(0, 120) });
      }
      await L.rd("SET", "un:" + username, JSON.stringify({ id: j.id, email }));
      const s = await session(email, password);
      return res.json({ ok: true, session: s });
    }
    if (action === "login") {
      const login = String(b.login || "").trim().toLowerCase(), password = String(b.password || "");
      if (!login || !password) return res.status(400).json({ error: "Enter your username and password." });
      let email = login;
      if (!login.includes("@")) {
        const v = await L.rd("GET", "un:" + login).catch(() => null);
        const u = v ? JSON.parse(v) : null;
        if (!u || !u.email) return res.status(401).json({ error: "Wrong username or password." });
        email = u.email;
      }
      const s = await session(email, password);
      if (!s) return res.status(401).json({ error: "Wrong username or password. If you used to sign in with an email code, tap Forgot password." });
      return res.json({ ok: true, session: s });
    }
    if (action === "claim") {
      const u = await L.getUser(req);
      if (!u) return res.status(401).json({ error: "Sign in first." });
      if (!UN.test(username)) return res.status(400).json({ error: "Usernames are 3 to 20 letters, numbers, dots or underscores." });
      const cur = await L.rd("GET", "un:" + username).catch(() => null);
      if (cur && JSON.parse(cur).id !== u.id) return res.status(409).json({ error: "That username is taken. Try another." });
      if (!cur && !(await reserve(username, { id: u.id, email: u.email }))) return res.status(409).json({ error: "That username is taken. Try another." });
      await fetch(SB + "/auth/v1/admin/users/" + u.id, { method: "PUT", headers: admin, body: JSON.stringify({ user_metadata: { username } }) }).catch(() => {});
      return res.json({ ok: true, username });
    }
    res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    console.error("auth failed:", e.message);
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
};

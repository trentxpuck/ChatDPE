// Email + password accounts (no email codes needed).
// POST { action: "signup", first, last, email, password }: creates the account (no verification email) and signs it in.
// Signing in happens in the browser with Supabase (email + password).
const L = require("./_lib");
const SB = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY || "", KEY = process.env.SUPABASE_SERVICE_KEY || "";
const admin = { apikey: KEY, Authorization: "Bearer " + KEY, "content-type": "application/json" };
const hits = new Map();
const nm = v => String(v || "").replace(/[<>\r\n]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0], now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (arr.length >= 15) return res.status(429).json({ error: "Too many tries. Wait a few minutes and try again." });
  arr.push(now); hits.set(ip, arr);
  const b = req.body || {};
  if (b.action !== "signup") return res.status(400).json({ error: "Unknown action" });
  try {
    const first = nm(b.first), last = nm(b.last), email = String(b.email || "").trim().toLowerCase(), password = String(b.password || "");
    if (!first || !last) return res.status(400).json({ error: "Enter your first and last name." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email." });
    if (password.length < 8) return res.status(400).json({ error: "Use a password with at least 8 characters." });
    const r = await fetch(SB + "/auth/v1/admin/users", { method: "POST", headers: admin,
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { first, last, pw: 1 } }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id) {
      const exists = /already|registered|exists/i.test(JSON.stringify(j));
      return res.status(exists ? 409 : 400).json({ error: exists ? "An account with that email already exists. Sign in, or tap Forgot password." : "Couldn’t create the account. Try again." });
    }
    const t = await fetch(SB + "/auth/v1/token?grant_type=password", { method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    const s = await t.json().catch(() => ({}));
    res.json({ ok: true, name: first + " " + last, session: s.access_token ? { access_token: s.access_token, refresh_token: s.refresh_token } : null });
  } catch (e) {
    console.error("signup failed:", e.message);
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
};

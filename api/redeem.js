const { fulfill } = require("./_lib");
// POST: checks an access code when a guest taps Apply, so they know right away if it works.
const hits = new Map();
const check = async (req, res) => {
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0], now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (arr.length >= 20) return res.status(429).json({ error: "Too many tries. Wait a few minutes." });
  arr.push(now); hits.set(ip, arr);
  const L = require("./_lib"), code = String((req.body || {}).code || "").trim();
  if (!code) return res.status(400).json({ error: "Enter a code first." });
  if (L.isMaster(code)) return res.json({ ok: true, master: true, ready: true });
  try {
    const n = await L.credits(code);
    if (n == null) return res.status(404).json({ error: "That code isn’t valid. Check it and try again." });
    res.json({ ok: true, credits: n, ready: await L.readyCode(code) });
  } catch (e) { res.status(503).json({ error: "Couldn’t check right now. Try again in a moment." }); }
};
// GET: turns a finished Stripe checkout into an access code.
module.exports = async (req, res) => {
  if (req.method === "POST") return check(req, res);
  if (!process.env.STRIPE_SECRET_KEY || !process.env.CODE_SECRET) return res.status(500).json({ error: "Setup isn’t finished yet." });
  try {
    const f = await fulfill(String(req.query.session_id || ""));
    if (!f.paid) return res.status(402).json({ error: "Payment not found yet. Wait a few seconds and refresh." });
    res.json({ code: f.code, credits: f.credits, per: f.per, email: f.email, ready: f.ready, tier: f.tier, interviews: f.interviews });
  } catch (e) { res.status(502).json({ error: "Something went wrong. Refresh this page to try again. You won’t be charged twice." }); }
};

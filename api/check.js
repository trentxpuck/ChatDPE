// Checks an access code when a guest taps Apply, so they know right away if it works.
const hits = new Map();
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0], now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (arr.length >= 20) return res.status(429).json({ error: "Too many tries. Wait a few minutes." });
  arr.push(now); hits.set(ip, arr);
  const L = require("./_lib"), code = String((req.body || {}).code || "").trim();
  if (!code) return res.status(400).json({ error: "Enter a code first." });
  if (L.isMaster(code)) return res.json({ ok: true, master: true });
  try {
    const n = await L.credits(code);
    if (n == null) return res.status(404).json({ error: "That code isn’t valid. Check it and try again." });
    res.json({ ok: true, credits: n });
  } catch (e) { res.status(503).json({ error: "Couldn’t check right now. Try again in a moment." }); }
};

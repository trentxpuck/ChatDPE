const hits = new Map();
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  if (!process.env.BUG_FORM_URL) return res.status(501).json({ error: "Bug reports aren’t set up yet." });
  const { message, email, context, hp } = req.body || {};
  if (hp) return res.json({ ok: true });
  const msg = String(message || "").trim().slice(0, 3000);
  if (msg.length < 5) return res.status(400).json({ error: "Please describe the problem." });
  const ip = String(req.headers["x-forwarded-for"] || "x").split(",")[0], now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 3600000);
  if (arr.length >= 5) return res.status(429).json({ error: "Too many reports. Try again later." });
  arr.push(now); hits.set(ip, arr);
  try {
    const r = await fetch(process.env.BUG_FORM_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        _subject: "Chat DPE bug report",
        message: msg,
        email: String(email || "").slice(0, 200) || undefined,
        context: String(JSON.stringify(context || {}, null, 2)).slice(0, 6000)
      })
    });
    if (!r.ok) return res.status(502).json({ error: "Couldn’t send. Try again." });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: "Couldn’t send. Try again." }); }
};

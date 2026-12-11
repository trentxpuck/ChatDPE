const { fulfill } = require("./_lib");
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  const ev = req.body || {};
  if (ev.type !== "checkout.session.completed" && ev.type !== "checkout.session.async_payment_succeeded") return res.json({ ok: true });
  try {
    await fulfill(ev.data && ev.data.object && ev.data.object.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: "retry" }); }
};

const { fulfill } = require("./_lib");
module.exports = async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.CODE_SECRET) return res.status(500).json({ error: "Setup isn’t finished yet." });
  try {
    const f = await fulfill(String(req.query.session_id || ""));
    if (!f.paid) return res.status(402).json({ error: "Payment not found yet. Wait a few seconds and refresh." });
    res.json({ code: f.code, credits: f.credits, per: f.per, email: f.email });
  } catch (e) { res.status(502).json({ error: "Something went wrong. Refresh this page to try again. You won’t be charged twice." }); }
};

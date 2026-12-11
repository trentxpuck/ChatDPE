const { make } = require("./_lib");
module.exports = async (req, res) => {
  const sid = String(req.query.session_id || "");
  if (!/^cs_[A-Za-z0-9_]+$/.test(sid) || !process.env.STRIPE_SECRET_KEY || !process.env.CODE_SECRET) return res.status(400).json({ error: "Bad request" });
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions/" + sid, { headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY } });
    const s = await r.json();
    if (!r.ok || s.payment_status !== "paid") return res.status(402).json({ error: "Payment not found yet. Wait a few seconds and refresh." });
    const days = +process.env.PASS_DAYS || 30;
    const code = make(s.created + days * 86400, s.id);
    const email = s.customer_details && s.customer_details.email;
    if (req.query.mail === "1" && email && process.env.RESEND_API_KEY && process.env.RESEND_FROM) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" },
        body: JSON.stringify({ from: process.env.RESEND_FROM, to: email, subject: "Your Chat DPE access code",
          text: `Thanks for your purchase!\n\nYour access code: ${code}\n\nGood for ${days} days. Open Chat DPE, paste the code on the home screen, and start your mock oral.\n\nStudy tool only. Always verify with your CFI.` })
      }).catch(() => {});
    }
    res.json({ code, days, email: email || null });
  } catch (e) { res.status(502).json({ error: "Something went wrong. Refresh to try again." }); }
};

module.exports = async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_PRICE_ID) return res.status(501).json({ error: "Purchases aren’t open yet." });
  const origin = "https://" + req.headers.host;
  const body = new URLSearchParams({
    mode: "payment",
    "line_items[0][price]": process.env.STRIPE_PRICE_ID,
    "line_items[0][quantity]": "1",
    success_url: origin + "/success.html?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + "/"
  });
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY, "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: "Checkout error" });
    res.json({ url: j.url });
  } catch (e) { res.status(502).json({ error: "Checkout error" }); }
};

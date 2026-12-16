const { FMT, norm } = require("./_lib");
// Three products: Pro ($19, 250 questions), Pro Plus ($49, 250 questions plus the Ready features and 2 mock interviews)
// and Interview Prep ($29, 5 mock airline interviews).
// Prices live here (in cents), so changing a price is a one-line edit. Env vars can override them.
const TIERS = {
  pro: { cents: +process.env.PRO_CENTS || 1900, name: "ChatDPE Pro: 250 oral questions", desc: "250 questions that never expire, progress tracking, CFI sharing, the full written bank, Instrument and Commercial, and the Tough examiner." },
  ready: { cents: +process.env.READY_CENTS || 4900, name: "ChatDPE Pro Plus", desc: "Everything in Pro (250 questions) plus a full mock checkride, cross-country scenario, weak-area drill, PDF debrief, a checkride countdown plan and 2 airline mock interviews." },
  interview: { cents: +process.env.INTERVIEW_CENTS || 2900, name: "ChatDPE Interview Prep: 5 mock interviews", desc: "5 full voice mock airline interviews (HR and technical) with a scored debrief after each one. Packs stack and never expire." }
};
// Stripe Managed Payments needs a product tax code. Reuse the one on the original product (STRIPE_PRICE_ID),
// or STRIPE_TAX_CODE, falling back to Stripe's general electronically supplied services code.
let TAX = process.env.STRIPE_TAX_CODE || null;
async function taxCode() {
  if (TAX) return TAX;
  try {
    if (process.env.STRIPE_PRICE_ID) {
      const r = await fetch("https://api.stripe.com/v1/prices/" + encodeURIComponent(process.env.STRIPE_PRICE_ID) + "?expand[]=product", { headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY } });
      const j = await r.json(); const tc = j && j.product && j.product.tax_code;
      TAX = typeof tc === "string" ? tc : tc && tc.id ? tc.id : null;
    }
  } catch (e) {}
  return TAX || "txcd_10000000";
}
module.exports = async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.status(501).json({ error: "Purchases aren’t open yet." });
  const b = req.body || {}, t = TIERS[b.tier] ? b.tier : "pro", T = TIERS[t];
  const origin = "https://" + req.headers.host;
  const p = new URLSearchParams({
    mode: "payment",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(T.cents),
    "line_items[0][price_data][product_data][name]": T.name,
    "line_items[0][price_data][product_data][description]": T.desc,
    "line_items[0][price_data][product_data][tax_code]": await taxCode(),
    "line_items[0][quantity]": "1",
    "metadata[tier]": t,
    allow_promotion_codes: "true",
    success_url: origin + "/success.html?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + (t === "interview" ? "/interview.html" : "/")
  });
  const existing = norm(b.code);
  if (FMT.test(existing)) p.set("metadata[code]", existing);
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY, "content-type": "application/x-www-form-urlencoded" },
      body: p
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: "Checkout error: " + ((j.error && j.error.message) || r.status) });
    res.json({ url: j.url });
  } catch (e) { res.status(502).json({ error: "Checkout error" }); }
};

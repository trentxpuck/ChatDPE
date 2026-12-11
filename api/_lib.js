const c = require("crypto");
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const PER = +process.env.CREDITS_PER_PURCHASE || 250;
const FMT = /^DPE-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;

async function rd(...cmd) {
  if (!URL_ || !TOKEN) throw new Error("db_not_configured");
  const r = await fetch(URL_, { method: "POST", headers: { Authorization: "Bearer " + TOKEN, "content-type": "application/json" }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || "db_error");
  return j.result;
}
const norm = code => String(code || "").trim().toUpperCase();
const derive = sid => {
  const h = c.createHmac("sha256", process.env.CODE_SECRET || "x").update(sid).digest("hex").slice(0, 12).toUpperCase();
  return `DPE-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
};
const isMaster = code => !!process.env.ACCESS_CODE && String(code || "").trim() === process.env.ACCESS_CODE;
const credits = async code => {
  code = norm(code);
  if (!FMT.test(code)) return null;
  const v = await rd("GET", "c:" + code);
  return v == null ? null : parseInt(v, 10);
};
const use = async code => {
  code = norm(code);
  const n = await rd("DECR", "c:" + code);
  if (n < 0) { await rd("INCR", "c:" + code); return -1; }
  return n;
};
const refund = code => rd("INCR", "c:" + norm(code)).catch(() => {});
const canUse = async code => {
  if (isMaster(code)) return true;
  try { return (await credits(code)) > 0; } catch (e) { return false; }
};

async function fulfill(sid) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(String(sid))) throw new Error("bad_session");
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions/" + sid, { headers: { Authorization: "Bearer " + process.env.STRIPE_SECRET_KEY } });
  const s = await r.json();
  if (!r.ok) throw new Error("stripe_error");
  if (s.payment_status !== "paid") return { paid: false };
  let code = norm(s.metadata && s.metadata.code);
  if (!(FMT.test(code) && (await credits(code)) != null)) code = derive(s.id);
  const first = await rd("SET", "done:" + s.id, "1", "NX");
  let added = false;
  if (first === "OK") {
    try { await rd("INCRBY", "c:" + code, String(PER)); added = true; }
    catch (e) { await rd("DEL", "done:" + s.id).catch(() => {}); throw e; }
  }
  const email = (s.customer_details && s.customer_details.email) || null;
  if (added && email && process.env.RESEND_API_KEY && process.env.RESEND_FROM) {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.RESEND_FROM, to: email, subject: "Your Chat DPE access code",
        text: `Thanks for your purchase!\n\nYour access code: ${code}\n\n${PER} questions were added. Open Chat DPE, paste the code on the home screen, and start your mock oral. When you run out, buy more with the same code and they stack.\n\nStudy tool only. Always verify with your CFI.` })
    }).catch(() => {});
  }
  return { paid: true, code, credits: await credits(code), per: PER, email, added };
}
module.exports = { rd, norm, derive, isMaster, credits, use, refund, canUse, fulfill, FMT, PER };

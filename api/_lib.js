const c = require("crypto");
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const PER = +process.env.CREDITS_PER_PURCHASE || 250;
// Mock airline interviews: 5 in the Interview Prep pack, 2 included with Pro Plus. Stored on the code in Redis "iv:<code>".
const IV_PER = +process.env.INTERVIEWS_PER_PACK || 5, IV_READY = +process.env.INTERVIEWS_WITH_PLUS || 2;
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
  const tier = s.metadata && ["ready", "interview"].includes(s.metadata.tier) ? s.metadata.tier : "pro";
  if (first === "OK") {
    try {
      if (tier === "interview") { await rd("INCRBY", "iv:" + code, String(IV_PER)); await rd("SADD", "ivsessions", s.id); await rd("SET", "c:" + code, "0", "NX"); }
      else { await rd("INCRBY", "c:" + code, String(PER)); if (tier === "ready") { await rd("SET", "rdy:" + code, "1"); await rd("INCRBY", "iv:" + code, String(IV_READY)); } }
      added = true;
    }
    catch (e) { await rd("DEL", "done:" + s.id).catch(() => {}); throw e; }
  }
  const email = (s.customer_details && s.customer_details.email) || null;
  if (added && email && process.env.RESEND_API_KEY && process.env.RESEND_FROM) {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.RESEND_FROM, reply_to: process.env.SUPPORT_EMAIL || "support@chatdpe.io", to: email, subject: "Your Chat DPE access code",
        text: tier === "interview"
          ? `Thanks for your purchase!\n\n${IV_PER} mock airline interviews were added to your ChatDPE account (code ${code}). Open chatdpe.io/interview.html while signed in to start one. Packs stack, so buy more anytime.\n\nPractice tool only. Not affiliated with any airline.`
          : `Thanks for your purchase!\n\nYour access code: ${code}\n\n${PER} questions were added${tier === "ready" ? ", and Pro Plus is unlocked (mock checkride, cross-country scenario, weak-area drill, PDF debrief, countdown plan and " + IV_READY + " airline mock interviews)" : ""}. Open Chat DPE, paste the code on the home screen, and start your mock oral. When you run out, buy more with the same code and they stack.\n\nStudy tool only.` })
    }).catch(() => {});
  }
  if (added && sbOn()) {
    try {
      const owner = await sb("profiles?select=id&code=eq." + encodeURIComponent(code));
      await sb("purchases", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates" },
        body: { session_id: s.id, user_id: owner && owner[0] ? owner[0].id : null, code, email, amount: s.amount_total || null } });
    } catch (e) { console.error("purchase log failed", e.message); }
  }
  let interviews = 0; try { interviews = parseInt(await rd("GET", "iv:" + code), 10) || 0; } catch (e) {}
  return { paid: true, tier, interviews, code, credits: await credits(code), per: PER, email, added, ready: tier === "ready" || (await readyCode(code)) };
}

// ---- Supabase (accounts). All database access happens here on the server with the secret key;
// the browser only uses Supabase to log in.
const SB = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_ANON = process.env.SUPABASE_ANON_KEY || "", SB_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const sbOn = () => !!(SB && SB_ANON && SB_KEY);
const sbHeaders = (extra) => Object.assign({ apikey: SB_KEY, "content-type": "application/json" },
  /^eyJ/.test(SB_KEY) || /^sb_secret_/.test(SB_KEY) ? { Authorization: "Bearer " + SB_KEY } : {}, extra || {});
async function sb(path, opts = {}) {
  if (!sbOn()) throw new Error("accounts_not_configured");
  const r = await fetch(SB + "/rest/v1/" + path, { method: opts.method || "GET", headers: sbHeaders(opts.headers), body: opts.body ? JSON.stringify(opts.body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error("db " + r.status + " " + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}
const userCache = new Map();
// Turns the login token the browser sends into a user ({ id, email }), or null.
async function getUser(req) {
  const h = String(req.headers.authorization || "");
  if (!sbOn() || !/^Bearer .{20,}/.test(h)) return null;
  const tok = h.slice(7), hit = userCache.get(tok);
  if (hit && hit.t > Date.now()) return hit.u;
  try {
    const r = await fetch(SB + "/auth/v1/user", { headers: { apikey: SB_ANON, Authorization: "Bearer " + tok } });
    if (!r.ok) return null;
    const j = await r.json(), u = j && j.id ? { id: j.id, email: String(j.email || "").toLowerCase() } : null;
    if (userCache.size > 500) userCache.clear();
    userCache.set(tok, { u, t: Date.now() + 120000 });
    return u;
  } catch (e) { return null; }
}
// Special titles shown next to a rank (like "👑 CEO"). The real rank and progress still show too.
// Stored in Redis (hash "badges": email -> title) and managed from the admin page. The first ones are seeded once.
const SEED_BADGES = { "trentxpuck@gmail.com": "👑 CEO", "jackkhodarahmi@icloud.com": "⭐ Day 1", "tlaf15@gmail.com": "🦅 EAGLE DRIVER", "ndaigle117@gmail.com": "🌱 ROOTS" };
let BCACHE = null, BTIME = 0;
async function badgeMap(fresh) {
  if (!fresh && BCACHE && Date.now() - BTIME < 30000) return BCACHE;
  try {
    if ((await rd("SET", "badges_seeded", "1", "NX")) === "OK") await rd("HSET", "badges", ...Object.entries(SEED_BADGES).flat());
    const arr = (await rd("HGETALL", "badges")) || [], m = {};
    for (let k = 0; k < arr.length; k += 2) m[String(arr[k]).toLowerCase()] = arr[k + 1];
    BCACHE = m; BTIME = Date.now(); return m;
  } catch (e) { return BCACHE || SEED_BADGES; }
}
const badgeFor = async email => (await badgeMap())[String(email || "").toLowerCase()] || null;
async function setBadge(email, text) {
  email = String(email || "").trim().toLowerCase(); text = String(text || "").replace(/[<>\r\n]/g, "").trim().slice(0, 24);
  if (text) await rd("HSET", "badges", email, text); else await rd("HDEL", "badges", email);
  return badgeMap(true);
}
const isAdmin = u => !!(u && u.email && process.env.ADMIN_EMAIL && process.env.ADMIN_EMAIL.toLowerCase().split(",").map(x => x.trim()).includes(u.email));
// The owner's signed-in account (ADMIN_EMAIL) gets master access automatically, no code needed.
const ownerReq = async req => { try { return isAdmin(await getUser(req)); } catch (e) { return false; } };
// PRO voice sample: a short-lived signed pass that lets a free user's reply use the paid voice.
// The pass is good for 3 minutes and only for as many characters as that one reply has, so it can't be reused
// to voice other text.
// kind "basic" = the free voice pass (cheaper standard voice), no kind = PRO voice.
const proSig = (exp, max, kind) => c.createHmac("sha256", process.env.CODE_SECRET || "x").update("pro:" + exp + ":" + max + (kind ? ":" + kind : "")).digest("hex").slice(0, 32);
const proToken = (max, kind) => { const exp = Date.now() + 180000; max = Math.max(1, Math.min(2000, max | 0)); kind = kind === "basic" ? "basic" : ""; return exp + "." + max + "." + proSig(exp, max, kind) + (kind ? "." + kind : ""); };
// Returns false, or the kind of voice the pass allows ("pro" or "basic").
const proOk = async (t, chars) => {
  const [exp, max, sig, k] = String(t || "").split("."), kind = k === "basic" ? "basic" : "";
  if (!exp || !max || !sig || +exp < Date.now() || sig !== proSig(exp, max, kind)) return false;
  try { const used = await rd("INCRBY", "pt:" + sig, String(chars)); if (used <= chars) await rd("EXPIRE", "pt:" + sig, "300"); return used <= 2 * +max + 50 ? kind || "pro" : false; } // 2x: replay or a browser asking twice
  catch (e) { return false; }
};
// Pro Plus: a one-time upgrade, stored on the access code (Redis "rdy:<code>"). The owner always has it.
const readyCode = async code => { const c = norm(code); if (isMaster(c)) return true; if (!FMT.test(c)) return false; try { return (await rd("GET", "rdy:" + c)) === "1"; } catch (e) { return false; } };
const readyUser = async u => {
  if (!u) return false; if (isAdmin(u)) return true;
  try { const p = await sb("profiles?select=code&id=eq." + u.id), code = p && p[0] && p[0].code; return code ? await readyCode(code) : false; } catch (e) { return false; }
};
// Comped Pro: the owner can switch Pro on for any account from the admin page, free.
// Stored in Redis "comp:<user id>" as JSON { note, at, until }. An end date makes the key expire on its own.
// Comped accounts get every Pro feature and unlimited questions (no questions are used up). Pro Plus stays its own switch.
const compInfo = async id => { if (!id) return null; try { const v = await rd("GET", "comp:" + id); return v ? JSON.parse(v) : null; } catch (e) { return null; } };
const compOn = async u => !!(u && u.id && await compInfo(u.id));
const compReq = async req => { try { return await compOn(await getUser(req)); } catch (e) { return false; } };
// Pro = the owner, comped by the owner, questions left on the account, or bought a pack at least once.
const paidUser = async u => {
  if (!u) return false;
  if (isAdmin(u)) return true;
  if (await compOn(u)) return true;
  try {
    const p = await sb("profiles?select=code&id=eq." + u.id), code = p && p[0] && p[0].code;
    if (code && (await credits(code)) > 0) return true;
    // An Interview Prep pack alone doesn't make an account Pro.
    const b = await sb("purchases?select=session_id&limit=20&user_id=eq." + u.id);
    if (!b || !b.length) return false;
    const iv = await rd("SMISMEMBER", "ivsessions", ...b.map(x => x.session_id)).catch(() => []);
    return b.some((x, i) => !(iv && iv[i]));
  } catch (e) { return false; }
};
// Splits an examiner turn into the feedback on the last answer and the new question it asks.
const splitQ = t => {
  const s = (String(t || "").replace(/\[\[SCORE:[^\]]*\]\]/g, "").trim().match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || []).map(x => x.trim()).filter(Boolean);
  let k = -1; s.forEach((x, i) => { if (x.includes("?")) k = i; });
  if (k < 0) return { fb: s.join(" "), q: "" };
  const a = Math.max(0, k - 1) === 0 && k > 0 ? 1 : Math.max(0, k - 1);
  return { fb: s.slice(0, a).join(" "), q: s.slice(a, k + 1).join(" ") };
};
module.exports = { IV_PER, IV_READY, compInfo, compOn, compReq, badgeFor, badgeMap, setBadge, readyCode, readyUser, splitQ, paidUser, ownerReq, proToken, proOk, sb, sbOn, getUser, isAdmin, rd, norm, derive, isMaster, credits, use, refund, canUse, fulfill, FMT, PER };

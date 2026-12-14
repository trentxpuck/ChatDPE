// Friends: two students who both agree can see each other's rank, readiness and ACS area bars.
// Everything lives in Redis, so no database change is needed:
//   frc:<user id> -> friend code (FR-XXXXX)   frc2:<code> -> user id
//   fr:<user id>  set of friend ids           frq:<user id> set of ids asking to be friends
// GET ?cert=private: my friend code, friend requests, and each friend's progress.
// POST { action, ... }:
//   add { code }      send a request by friend code (if they already asked you, you become friends)
//   accept { id }     accept a request        decline { id }   ignore a request
//   remove { id }     stop being friends (both sides)
const L = require("./_lib");
const P = require("./progress");
const crypto = require("crypto");
const CERTS = ["private", "instrument", "commercial"];
const MAX = 100;
const cleanId = x => String(x || "").replace(/[^a-f0-9-]/gi, "").slice(0, 40);
const shortName = n => {
  const w = String(n || "").replace(/,.*$/, "").trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "Student";
  return w.length > 1 ? w[0] + " " + w[w.length - 1][0].toUpperCase() + "." : w[0];
};

async function myCode(id) {
  const have = await L.rd("GET", "frc:" + id);
  if (have) return have;
  for (let i = 0; i < 8; i++) {
    const code = "FR-" + Array.from(crypto.randomBytes(5)).map(b => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
    if ((await L.rd("SET", "frc2:" + code, id, "NX")) === "OK") { await L.rd("SET", "frc:" + id, code); return code; }
  }
  throw new Error("could not make a friend code");
}
const profiles = ids => !ids.length ? Promise.resolve([]) :
  L.sb("profiles?select=id,display_name,email,avatar&id=in.(" + ids.join(",") + ")")
    .catch(() => L.sb("profiles?select=id,display_name,email&id=in.(" + ids.join(",") + ")"));

module.exports = async (req, res) => {
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in to add friends." });
  try {
    if (req.method === "POST") {
      const b = req.body || {}, a = b.action;
      if (a === "add") {
        const code = String(b.code || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").replace(/^(?!FR-)/, "FR-").slice(0, 12);
        const them = await L.rd("GET", "frc2:" + code);
        if (!them) return res.status(404).json({ error: "No one has that friend code. Check it and try again." });
        if (them === u.id) return res.status(400).json({ error: "That's your own friend code." });
        if (await L.rd("SISMEMBER", "fr:" + u.id, them)) return res.json({ status: "friends" });
        if ((await L.rd("SCARD", "fr:" + u.id)) >= MAX) return res.status(400).json({ error: "You've hit the " + MAX + " friend limit." });
        if (await L.rd("SISMEMBER", "frq:" + u.id, them)) { // they already asked you
          await Promise.all([L.rd("SADD", "fr:" + u.id, them), L.rd("SADD", "fr:" + them, u.id), L.rd("SREM", "frq:" + u.id, them)]);
          return res.json({ status: "friends" });
        }
        if ((await L.rd("SCARD", "frq:" + them)) >= 200) return res.status(400).json({ error: "They have too many requests waiting. Try again later." });
        await L.rd("SADD", "frq:" + them, u.id);
        return res.json({ status: "sent" });
      }
      const id = cleanId(b.id);
      if (!id) return res.status(400).json({ error: "Missing friend." });
      if (a === "accept") {
        if (!(await L.rd("SISMEMBER", "frq:" + u.id, id))) return res.status(400).json({ error: "That request is gone." });
        await Promise.all([L.rd("SADD", "fr:" + u.id, id), L.rd("SADD", "fr:" + id, u.id), L.rd("SREM", "frq:" + u.id, id), L.rd("SREM", "frq:" + id, u.id)]);
        return res.json({ ok: true });
      }
      if (a === "decline") { await L.rd("SREM", "frq:" + u.id, id); return res.json({ ok: true }); }
      if (a === "remove") { await Promise.all([L.rd("SREM", "fr:" + u.id, id), L.rd("SREM", "fr:" + id, u.id)]); return res.json({ ok: true }); }
      return res.status(400).json({ error: "Unknown action" });
    }
    const cert = CERTS.includes(req.query && req.query.cert) ? req.query.cert : "private";
    const [code, fIds, qIds] = await Promise.all([myCode(u.id), L.rd("SMEMBERS", "fr:" + u.id), L.rd("SMEMBERS", "frq:" + u.id)]);
    const ids = (fIds || []).map(cleanId).filter(Boolean), rq = (qIds || []).map(cleanId).filter(Boolean);
    const [fp, qp, rows, BM] = await Promise.all([profiles(ids), profiles(rq),
      ids.length ? P.rowsFor("user_id=in.(" + ids.join(",") + ")&" + P.certFilter(cert)) : [], L.badgeMap()]);
    const byUser = {};
    for (const r of rows) (byUser[r.user_id] = byUser[r.user_id] || []).push(r);
    const weekAgo = Date.now() - 7 * 864e5;
    const friends = fp.map(p => {
      const mine = byUser[p.id] || [], c = P.compute(mine);
      return { id: p.id, name: shortName(p.display_name), badge: BM[String(p.email || "").toLowerCase()] || null, avatar: p.avatar || null,
        rank: c.rank, next: c.next && c.next.name, readiness: c.readiness, score: Math.round(c.areas.reduce((s, a) => s + a.points, 0)),
        answered: c.total, thisWeek: mine.filter(r => new Date(r.created_at) > weekAgo).length, lastActive: mine[0] ? mine[0].created_at : null,
        areas: c.areas.map(a => ({ name: a.name, pct: a.pct, acc: a.acc, answered: a.answered, ready: a.ready })) };
    }).sort((a, b) => b.score - a.score || b.readiness - a.readiness);
    const requests = qp.map(p => ({ id: p.id, name: shortName(p.display_name), avatar: p.avatar || null }));
    res.json({ cert, code, friends, requests });
  } catch (e) {
    console.error("friends failed:", e.message);
    res.status(500).json({ error: "Couldn’t load your friends. Try again." });
  }
};

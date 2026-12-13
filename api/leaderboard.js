// Leaderboard: students who share progress with the same CFI see each other's rank and score.
// GET ?cert=private: one board per CFI the signed-in student shares with (or the CFI's own board).
// POST { hide: true|false }: leave or rejoin the leaderboard. Hidden students don't show up for anyone else.
// The hide flag lives in Redis ("lbh:<user id>") so no database change is needed.
const L = require("./_lib");
const P = require("./progress");
const RANKS = ["Iron", "Bronze", "Silver", "Gold", "Platinum", "Diamond"];
const CERTS = ["private", "instrument", "commercial"];

// "Jake Smith" -> "Jake S." so students see a name, not a full identity or email.
const shortName = n => {
  const w = String(n || "").replace(/,.*$/, "").trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "Student";
  return w.length > 1 ? w[0] + " " + w[w.length - 1][0].toUpperCase() + "." : w[0];
};

module.exports = async (req, res) => {
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in first." });
  try {
    if (req.method === "POST") {
      const hide = !!(req.body || {}).hide;
      if (hide) await L.rd("SET", "lbh:" + u.id, "1"); else await L.rd("DEL", "lbh:" + u.id);
      return res.json({ hidden: hide });
    }
    const cert = CERTS.includes(req.query.cert) ? req.query.cert : "private";
    const me = (await L.sb("profiles?select=id,display_name,is_cfi&id=eq." + u.id))[0] || {};
    const mine = await L.sb("cfi_links?select=cfi_id&student_id=eq." + u.id);
    const cfiIds = [...new Set([...(me.is_cfi ? [u.id] : []), ...mine.map(l => l.cfi_id)])].slice(0, 5);
    const selfHidden = (await L.rd("GET", "lbh:" + u.id).catch(() => null)) === "1";
    if (!cfiIds.length) return res.json({ cert, hidden: selfHidden, boards: [] });

    const links = await L.sb("cfi_links?select=cfi_id,student_id&cfi_id=in.(" + cfiIds.join(",") + ")");
    const studentIds = [...new Set(links.map(l => l.student_id))];
    const [cfis, profs, rows, flags] = await Promise.all([
      L.sb("profiles?select=id,display_name,email&id=in.(" + cfiIds.join(",") + ")"),
      studentIds.length ? L.sb("profiles?select=id,display_name,email,avatar&id=in.(" + studentIds.join(",") + ")")
        .catch(() => L.sb("profiles?select=id,display_name,email&id=in.(" + studentIds.join(",") + ")")) : [],
      studentIds.length ? P.rowsFor("user_id=in.(" + studentIds.join(",") + ")") : [],
      studentIds.length ? L.rd("MGET", ...studentIds.map(id => "lbh:" + id)).catch(() => []) : []
    ]);
    const BM = await L.badgeMap();
    const hidden = new Set(studentIds.filter((id, i) => flags[i] === "1"));
    const byUser = {};
    for (const r of rows) if ((r.cert || "private") === cert) (byUser[r.user_id] = byUser[r.user_id] || []).push(r);
    const stats = {};
    for (const p of profs) {
      const c = P.compute(byUser[p.id] || []);
      stats[p.id] = { id: p.id, name: shortName(p.display_name), badge: BM[String(p.email || "").toLowerCase()] || null, avatar: p.avatar || null, rank: c.rank, ri: RANKS.indexOf(c.rank),
        readiness: c.readiness, score: Math.round(c.areas.reduce((s, a) => s + a.points, 0)), answered: c.total };
    }
    const boards = cfiIds.map(cid => {
      const cfi = cfis.find(c => c.id === cid) || {};
      const ids = links.filter(l => l.cfi_id === cid).map(l => l.student_id);
      const list = ids.map(id => stats[id]).filter(s => s && s.answered > 0 && (!hidden.has(s.id) || s.id === u.id))
        .sort((a, b) => b.ri - a.ri || b.score - a.score || b.readiness - a.readiness);
      let pos = 0;
      const entries = list.map(s => {
        const off = hidden.has(s.id);
        if (!off) pos++;
        return { pos: off ? null : pos, name: s.name, badge: s.badge, avatar: s.avatar, rank: s.rank, readiness: s.readiness, score: s.score, answered: s.answered, me: s.id === u.id, hidden: off };
      });
      return { cfi: cid === u.id ? "Your students" : (cfi.display_name || "Your CFI"), own: cid === u.id, entries,
        hiddenCount: ids.filter(id => hidden.has(id) && id !== u.id).length };
    });
    res.json({ cert, hidden: selfHidden, boards });
  } catch (e) {
    console.error("leaderboard failed:", e.message);
    res.status(500).json({ error: "Couldn’t load the leaderboard. Try again." });
  }
};

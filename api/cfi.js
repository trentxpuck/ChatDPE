// CFI Hub: a CFI sees every student who chose to share their progress with them.
// GET: students with rank, readiness, weak areas and recent missed questions.
// POST { action: "become" }: turn this account into a CFI account and get a CFI code to give students.
// POST { action: "remove", student }: stop seeing a student.
const L = require("./_lib");
const P = require("./progress");
const crypto = require("crypto");
const CERTS = { private: "Private Pilot", instrument: "Instrument Rating", commercial: "Commercial Pilot" };

// Written test prep summary for one student: practice test scores, accuracy by topic, recently missed questions.
const WBANK = (() => { try { return require("./_written/private.json"); } catch (e) { return null; } })();
function writtenSummary(rows) {
  if (!rows.length || !WBANK) return null;
  const tests = [], latest = {}, byArea = {};
  for (const r of rows) { // newest first
    if (r.area === "test") { tests.push({ when: r.created_at, score: r.answer, pass: r.result === "correct" }); continue; }
    const id = String(r.question || "").split("|")[0];
    const a = byArea[r.area] = byArea[r.area] || []; if (a.length < 20) a.push(r.result === "correct" ? 1 : 0);
    if (id && !(id in latest)) latest[id] = r;
  }
  const byId = Object.fromEntries(WBANK.items.map(q => [q.id, q]));
  const areas = WBANK.areas.map(a => { const v = byArea[a.key] || []; return { name: a.name, answered: v.length, acc: v.length ? Math.round(100 * v.reduce((s, x) => s + x, 0) / v.length) : null }; });
  const missed = Object.entries(latest).filter(([, r]) => r.result !== "correct").slice(0, 15).map(([id, r]) => {
    const q = byId[id]; return { when: r.created_at, area: (WBANK.areas.find(a => a.key === r.area) || { name: r.area }).name,
      question: q ? q.q : String(r.question).split("|").slice(1).join("|"), answer: r.answer, correct: q ? q.c[q.a] : null };
  });
  return { test: WBANK.name, tests: tests.slice(0, 10), areas, missed, answered: Object.keys(latest).length, total: WBANK.items.length };
}
module.exports = async (req, res) => {
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in first." });
  try {
    const me = (await L.sb("profiles?select=id,display_name,is_cfi,cfi_code&id=eq." + u.id))[0];
    if (!me) return res.status(400).json({ error: "Open ChatDPE once to finish setting up your account." });
    const body = req.body || {};
    if (req.method === "POST" && body.action === "become") {
      if (me.is_cfi && me.cfi_code) return res.json({ cfiCode: me.cfi_code });
      for (let i = 0; i < 6; i++) {
        const code = "CFI-" + Array.from(crypto.randomBytes(5)).map(b => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
        try {
          await L.sb("profiles?id=eq." + u.id, { method: "PATCH", body: { is_cfi: true, cfi_code: code, display_name: me.display_name || (typeof body.name === "string" ? body.name.slice(0, 60) : null) } });
          return res.json({ cfiCode: code });
        } catch (e) { if (!/duplicate|23505/.test(e.message)) throw e; }
      }
      throw new Error("could not make a unique CFI code");
    }
    if (!me.is_cfi) return res.status(403).json({ error: "This account isn’t set up as a CFI yet." });
    if (req.method === "POST" && body.action === "remove") {
      await L.sb("cfi_links?cfi_id=eq." + u.id + "&student_id=eq." + encodeURIComponent(String(body.student || "").slice(0, 40)), { method: "DELETE" });
      return res.json({ ok: true });
    }
    const links = await L.sb("cfi_links?select=student_id,created_at&cfi_id=eq." + u.id);
    if (!links.length) return res.json({ cfiCode: me.cfi_code, name: me.display_name || "", students: [] });
    const ids = links.map(l => l.student_id);
    const [profs, rows] = await Promise.all([
      L.sb("profiles?select=id,email,display_name,last_seen,avatar&id=in.(" + ids.join(",") + ")").catch(() => L.sb("profiles?select=id,email,display_name,last_seen&id=in.(" + ids.join(",") + ")")),
      P.rowsFor("user_id=in.(" + ids.join(",") + ")")
    ]);
    const BM = await L.badgeMap();
    const byUser = {}, wrByUser = {};
    for (const r of rows) { if (r.cert === "comms") continue; const m = String(r.cert || "").startsWith("wr-") ? wrByUser : byUser; (m[r.user_id] = m[r.user_id] || []).push(r); }
    const weekAgo = Date.now() - 7 * 864e5;
    const students = profs.map(p => {
      const mine = byUser[p.id] || [];
      // The certificate they've practiced most recently is the one we show first.
      const certs = {};
      for (const r of mine) { const c = r.cert || "private"; (certs[c] = certs[c] || []).push(r); }
      const order = Object.keys(certs).sort((a, b) => new Date(certs[b][0].created_at) - new Date(certs[a][0].created_at));
      const byCert = {};
      const extra = rows.filter(r => r.user_id === p.id && (r.cert === "comms" || String(r.cert || "").startsWith("wr-")));
      for (const c of order) byCert[c] = { label: CERTS[c] || c, ...P.compute(certs[c].concat(P.forCert(extra, c))) };
      const missed = mine.filter(r => r.result !== "correct" && r.question).slice(0, 25).map(r => ({
        when: r.created_at, cert: CERTS[r.cert] || r.cert, area: (P.AREAS.find(a => a[0] === P.bucket(r.area)) || [0, r.area])[1],
        result: r.result, question: r.question, answer: r.answer }));
      const wr0 = (wrByUser[p.id] || [])[0], or0 = mine[0];
      const lastActive = [or0 && or0.created_at, wr0 && wr0.created_at].filter(Boolean).sort().pop() || p.last_seen;
      const written = writtenSummary(wrByUser[p.id] || []);
      return { written, id: p.id, name: p.display_name || "", badge: BM[String(p.email || "").toLowerCase()] || null, email: p.email, avatar: p.avatar || null, linkedAt: (links.find(l => l.student_id === p.id) || {}).created_at,
        lastActive, thisWeek: mine.filter(r => new Date(r.created_at) > weekAgo).length, total: mine.length,
        mainCert: order[0] || null, byCert, missed };
    }).sort((a, b) => new Date(b.lastActive || 0) - new Date(a.lastActive || 0));
    res.json({ cfiCode: me.cfi_code, name: me.display_name || "", students });
  } catch (e) {
    console.error("cfi failed:", e.message);
    res.status(500).json({ error: "Couldn’t load the CFI Hub. Try again." });
  }
};

// Written test prep (FAA knowledge test). Serves the question bank.
// Pro (paid account, paid access code, or the owner) gets every question; everyone else gets a free sample per area.
const L = require("./_lib");
const BANKS = { private: () => require("./_written/private.json") };
const FREE_PER_AREA = 3;

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).end();
  const b = req.body || {}, cert = String(b.cert || "private");
  if (!BANKS[cert]) return res.status(404).json({ error: "That written test isn't available yet." });
  const bank = BANKS[cert]();
  // Signed-in students: written answers are saved to their account (the same answers table as the oral,
  // under cert "wr-<test>"), so progress follows them across devices and shows up in their CFI's Hub.
  if (b.action === "save" || b.action === "load") {
    const u = L.sbOn() && req.headers.authorization ? await L.getUser(req) : null;
    if (!u) return res.status(401).json({ error: "Sign in to save written progress." });
    const wc = "wr-" + cert;
    try {
      if (b.action === "save") {
        const byId = Object.fromEntries(bank.items.map(q => [q.id, q]));
        const rows = (Array.isArray(b.answers) ? b.answers : []).slice(0, 80).map(a => {
          const q = byId[a.id]; if (!q || !(a.picked >= 0 && a.picked <= 2)) return null;
          return { user_id: u.id, cert: wc, area: q.area, result: a.picked === q.a ? "correct" : "wrong", question: q.id + "|" + q.q, answer: q.c[a.picked] };
        }).filter(Boolean);
        const t = b.test;
        if (t && t.total > 0) rows.push({ user_id: u.id, cert: wc, area: "test", result: t.pct >= bank.pass ? "correct" : "wrong",
          question: "Practice test", answer: Math.max(0, Math.min(100, t.pct | 0)) + "% (" + (t.right | 0) + "/" + (t.total | 0) + ")" });
        if (rows.length) await L.sb("answers", { method: "POST", body: rows });
        return res.json({ ok: true, saved: rows.length });
      }
      const rows = await L.sb("answers?select=area,result,question,answer,created_at&user_id=eq." + u.id + "&cert=eq." + wc + "&order=created_at.desc&limit=5000");
      const latest = {}, tests = [];
      for (const r of rows) {
        if (r.area === "test") { tests.push({ pct: parseInt(r.answer, 10) || 0, date: Date.parse(r.created_at) }); continue; }
        const id = String(r.question || "").split("|")[0];
        if (id && !(id in latest)) latest[id] = r.result;
      }
      return res.json({ missed: Object.keys(latest).filter(id => latest[id] !== "correct"), seen: Object.keys(latest), tests: tests.slice(0, 20).reverse() });
    } catch (e) { console.error("written " + b.action + " failed:", e.message); return res.status(500).json({ error: "Couldn't sync written progress." }); }
  }
  let pro = false;
  try {
    const code = String(b.code || "").trim();
    pro = L.isMaster(code) || ((await L.credits(code).catch(() => null)) || 0) > 0;
    if (!pro && L.sbOn() && req.headers.authorization) pro = await L.paidUser(await L.getUser(req));
  } catch (e) {}
  const per = {};
  const items = pro ? bank.items : bank.items.filter(q => (per[q.area] = (per[q.area] || 0) + 1) <= FREE_PER_AREA);
  const counts = {};
  for (const q of bank.items) counts[q.area] = (counts[q.area] || 0) + 1;
  res.setHeader("cache-control", "private, no-store");
  res.json({ pro, name: bank.name, test: bank.test, questions: bank.questions, minutes: bank.minutes, pass: bank.pass,
    areas: bank.areas.map(a => ({ ...a, total: counts[a.key] || 0 })), total: bank.items.length, items });
};

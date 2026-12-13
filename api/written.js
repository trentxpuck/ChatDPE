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

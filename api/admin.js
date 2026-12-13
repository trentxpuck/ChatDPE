// Data for the admin page. Only the email(s) in the ADMIN_EMAIL setting can use it.
const L = require("./_lib");

module.exports = async (req, res) => {
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in first." });
  if (!L.isAdmin(u)) return res.status(403).json({ error: "This page is for the Chat DPE owner only." });
  try {
    if (req.method === "POST") {
      const b = req.body || {};
      if (b.action !== "badge" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email || "").trim())) return res.status(400).json({ error: "Enter a valid email." });
      return res.json({ badges: await L.setBadge(b.email, b.badge) });
    }
    const [users, purchases] = await Promise.all([
      L.sb("admin_users?select=*&order=last_seen.desc.nullslast&limit=1000"),
      L.sb("purchases?select=*&order=created_at.desc&limit=200")
    ]);
    const codes = users.map(x => x.code).filter(Boolean);
    let left = [];
    if (codes.length) left = await L.rd("MGET", ...codes.map(c => "c:" + c)).catch(() => []);
    const map = {}; codes.forEach((c, i) => map[c] = left[i] == null ? null : parseInt(left[i], 10));
    users.forEach(x => x.credits = x.code ? map[x.code] : null);
    res.json({ users, purchases, badges: await L.badgeMap(true) });
  } catch (e) {
    console.error("admin failed:", e.message);
    res.status(500).json({ error: "Couldn’t load data: " + e.message });
  }
};

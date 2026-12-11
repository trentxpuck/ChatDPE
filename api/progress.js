// A signed-in student's progress: one score per ACS area (from recent answers) and a rank.
const L = require("./_lib");

// The areas the bars show, in ACS order. The examiner tags answers with these keys;
// the keyword lists also sort older free-form tags.
const AREAS = [
  ["regs", "Regulations and documents", /reg|document|certif|airworth|maint|inspect|logbook|currency|privilege|limitation|91\.|61\./],
  ["weather", "Weather", /weather|wx|metar|taf|front|icing|thunder|fog|cloud|wind|pirep|sigmet|airmet/],
  ["performance", "Performance and weight and balance", /perform|weight|balance|w&b|density|takeoff dist|landing dist|cg/],
  ["airspace", "Airspace", /airspace|class [a-g]|tfr|special use|moa|restricted|vfr min/],
  ["navigation", "Navigation and flight planning", /nav|cross.?country|flight plan|chart|vor|gps|pilotage|dead reckon/],
  ["systems", "Aircraft systems", /system|engine|electric|fuel|vacuum|pitot|static|gear|prop|instrument|avionic|carb/],
  ["airport", "Airport operations", /airport|runway|taxi|sign|light|atc|radio|communic|wake|traffic pattern/],
  ["aeromedical", "Aeromedical and ADM", /aeromed|medical factor|hypox|adm|risk|human|decision|imsafe|fatigue|alcohol|spatial|illusion/],
  ["emergency", "Emergency procedures", /emergenc|engine fail|fire|lost|forced landing|malfunction/]
];
const RANKS = [
  [0, "Student Pilot"], [20, "Solo"], [40, "Cross Country"], [60, "Checkride Prep"], [80, "Checkride Ready"]
];
const RECENT = 10; // bars use each area's last 10 answers, so improvement shows up fast
const FULL = 5;    // an area needs 5 answers before it counts fully toward rank

const bucket = a => {
  a = String(a || "").toLowerCase();
  for (const [k, , re] of AREAS) if (a === k || re.test(a)) return k;
  return null;
};

module.exports = async (req, res) => {
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in to see your progress." });
  const cert = String((req.query && req.query.cert) || "private").replace(/[^a-z]/g, "").slice(0, 20) || "private";
  try {
    const rows = await L.sb("answers?select=area,result,created_at&user_id=eq." + u.id + "&cert=eq." + cert + "&order=created_at.desc&limit=1000");
    const by = {};
    for (const r of rows) { const k = bucket(r.area); if (k) (by[k] = by[k] || []).push(r.result); }
    let sum = 0;
    const areas = AREAS.map(([key, name]) => {
      const all = by[key] || [], recent = all.slice(0, RECENT);
      const score = recent.length ? recent.reduce((s, x) => s + (x === "correct" ? 1 : x === "partial" ? 0.5 : 0), 0) / recent.length : null;
      const pct = score == null ? null : Math.round(score * 100);
      sum += (score || 0) * Math.min(1, all.length / FULL);
      return { key, name, pct, answered: all.length };
    });
    let readiness = Math.round((sum / AREAS.length) * 100);
    // "Checkride Ready" also needs every area at 70% or better with enough answers.
    const allSolid = areas.every(a => a.pct != null && a.pct >= 70 && a.answered >= FULL);
    if (!allSolid) readiness = Math.min(readiness, 79);
    let rank = RANKS[0][1], next = RANKS[1];
    RANKS.forEach((r, i) => { if (readiness >= r[0]) { rank = r[1]; next = RANKS[i + 1] || null; } });
    const weakest = areas.filter(a => a.answered).sort((a, b) => a.pct - b.pct)[0] || null;
    const untried = areas.filter(a => !a.answered).map(a => a.name);
    res.json({ cert, readiness, rank, next: next && { name: next[1], at: next[0] }, areas, weakest, untried, total: rows.length });
  } catch (e) {
    console.error("progress failed:", e.message);
    res.status(500).json({ error: "Couldn’t load your progress." });
  }
};
module.exports.AREAS = AREAS;

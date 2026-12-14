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
const RANKS = ["Iron", "Bronze", "Silver", "Gold", "Platinum", "Diamond"];
// Points every area needs to reach each rank (Bronze, Silver, Gold, Platinum, Diamond). Each step needs more than the last.
const NEED = [0, 9, 18, 30, 45, 65];
// Points per answer, by examiner difficulty. Partial answers earn part; wrong answers cost a point (never below 0).
const PTS = { friendly: 1, standard: 2, tough: 3 };
const PARTIAL = 0.4, WRONG = -1;
// Written and comms count toward the same rank, but less than the oral: written is multiple choice and easy to grind.
// Points per answer: [correct, partial, wrong].
const SRC_PTS = { written: [0.25, 0, -0.25], comms: [1, 0.4, -0.5] };
const src = r => { const c = String(r.cert || ""); return c.startsWith("wr-") ? "written" : c === "comms" ? "comms" : "oral"; };
// The rows that count toward one checkride's rank: its oral, its written test, and all comms practice.
const forCert = (rows, cert) => rows.filter(r => { const c = r.cert || "private"; return c === cert || c === "wr-" + cert || c === "comms"; });
const certFilter = cert => "cert=in.(" + cert + ",wr-" + cert + ",comms)";
const RANKUP = 0.75; // a bar at 75% means that area is ready for the next rank
const RECENT = 10; // accuracy uses each area's last 10 answers, so improvement shows up fast

const bucket = a => {
  a = String(a || "").toLowerCase();
  for (const [k, , re] of AREAS) if (a === k || re.test(a)) return k;
  return null;
};

// Turn graded answers (newest first) into per-area points, rank, progress to the next rank, and accuracy.
function compute(rows) {
  rows = rows.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const by = {};
  for (const r of rows) { const k = bucket(r.area); if (k) (by[k] = by[k] || []).push(r); }
  const pts = {};
  for (const [key] of AREAS) {
    let p = 0;
    for (const r of (by[key] || []).slice().reverse()) { // oldest first
      const s = SRC_PTS[src(r)], base = PTS[r.level] || PTS.standard;
      const d = s ? s[r.result === "correct" ? 0 : r.result === "partial" ? 1 : 2] : r.result === "correct" ? base : r.result === "partial" ? base * PARTIAL : WRONG;
      p = Math.max(0, p + d);
    }
    pts[key] = Math.round(p * 10) / 10;
  }
  // Rank = the highest rank whose points every area has reached.
  let ri = 0;
  for (let i = 1; i < RANKS.length; i++) if (AREAS.every(([k]) => pts[k] >= NEED[i])) ri = i; else break;
  const ni = Math.min(ri + 1, RANKS.length - 1), need = NEED[ni], full = need / RANKUP;
  const areas = AREAS.map(([key, name]) => {
    const list = by[key] || [], recent = list.slice(0, RECENT);
    const acc = recent.length ? Math.round(100 * recent.reduce((s, r) => s + (r.result === "correct" ? 1 : r.result === "partial" ? 0.5 : 0), 0) / recent.length) : null;
    const pct = Math.min(100, Math.round(100 * pts[key] / full));
    return { key, name, pct, points: pts[key], need, acc, answered: list.length, ready: pts[key] >= need };
  });
  const maxed = ri === RANKS.length - 1;
  const readiness = maxed ? 100 : Math.round(100 * areas.reduce((s, a) => s + Math.min(1, a.points / need), 0) / areas.length);
  // Separate stats for each kind of practice (accuracy on the last 50 answers of each).
  const sources = {};
  for (const k of ["oral", "written", "comms"]) {
    const list = rows.filter(r => src(r) === k && bucket(r.area)), recent = list.slice(0, 50);
    sources[k] = { answered: list.length, acc: recent.length ? Math.round(100 * recent.reduce((s, r) => s + (r.result === "correct" ? 1 : r.result === "partial" ? 0.5 : 0), 0) / recent.length) : null,
      last: list[0] ? list[0].created_at : null };
  }
  const tried = areas.filter(a => a.answered).sort((a, b) => a.acc - b.acc);
  return {
    rank: RANKS[ri], next: maxed ? null : { name: RANKS[ni], need }, readiness, maxed,
    left: areas.filter(a => !a.ready).map(a => a.name), areas,
    weakest: tried[0] || null, weak: tried.filter(a => a.acc < 70).slice(0, 3),
    untried: areas.filter(a => !a.answered).map(a => a.name), total: rows.length, perAnswer: PTS, sources, srcPts: SRC_PTS
  };
}

// Graded answers for one or more students. Falls back if the database doesn't have the difficulty column yet.
async function rowsFor(filter, extra = "") {
  try { return await L.sb("answers?select=user_id,cert,area,result,level,question,answer,created_at&" + filter + "&order=created_at.desc&limit=10000" + extra); }
  catch (e) { return await L.sb("answers?select=user_id,cert,area,result,question,answer,created_at&" + filter + "&order=created_at.desc&limit=10000" + extra); }
}

module.exports = async (req, res) => {
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in to see your progress." });
  // Progress tracking and ranks are Pro. Answers are still saved, so everything shows up the moment they upgrade.
  if (!(await L.paidUser(u))) return res.status(402).json({ locked: true });
  const cert = String((req.query && req.query.cert) || "private").replace(/[^a-z]/g, "").slice(0, 20) || "private";
  try {
    const rows = await rowsFor("user_id=eq." + u.id + "&" + certFilter(cert));
    // Review list: recent questions with the student's answer and the examiner's feedback (from the examiner's next turn).
    const history = [];
    for (let i = 0; i < rows.length && history.length < 150; i++) {
      const r = rows[i];
      if (!r.question || src(r) !== "oral") continue;
      let j = i - 1; while (j >= 0 && src(rows[j]) !== "oral") j--;
      const nx = rows[j], { q } = L.splitQ(r.question);
      if (!q) continue;
      const fb = nx && nx.question && Date.parse(nx.created_at) - Date.parse(r.created_at) < 15 * 60000 ? L.splitQ(nx.question).fb : "";
      history.push({ q, a: r.answer || "", fb, result: r.result, area: (AREAS.find(x => x[0] === bucket(r.area)) || [0, r.area])[1], when: r.created_at });
    }
    res.json({ cert, ...compute(rows), history });
  } catch (e) {
    console.error("progress failed:", e.message);
    res.status(500).json({ error: "Couldn’t load your progress." });
  }
};
module.exports.AREAS = AREAS;
module.exports.compute = compute;
module.exports.rowsFor = rowsFor;
module.exports.bucket = bucket;
module.exports.src = src;
module.exports.forCert = forCert;
module.exports.certFilter = certFilter;

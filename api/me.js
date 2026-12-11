// The signed-in student's account.
// POST: makes sure the account exists, gives it an access code, and moves an old code's questions into it.
// DELETE: deletes the account (required by the App Store once accounts exist).
const L = require("./_lib");

const codeOwner = async code => {
  const r = await L.sb("profiles?select=id&code=eq." + encodeURIComponent(code));
  return r && r[0] ? r[0].id : null;
};

module.exports = async (req, res) => {
  if (!L.sbOn()) return res.status(501).json({ error: "Accounts aren’t set up yet." });
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Please sign in again." });
  try {
    if (req.method === "DELETE") {
      const p = await L.sb("profiles?select=code&id=eq." + u.id);
      if (p && p[0] && p[0].code) await L.rd("DEL", "c:" + p[0].code).catch(() => {});
      const SB = process.env.SUPABASE_URL.replace(/\/$/, ""), K = process.env.SUPABASE_SERVICE_KEY;
      const r = await fetch(SB + "/auth/v1/admin/users/" + u.id, { method: "DELETE", headers: { apikey: K, Authorization: "Bearer " + K } });
      if (!r.ok) throw new Error("delete " + r.status);
      return res.json({ ok: true });
    }
    if (req.method !== "POST") return res.status(405).end();

    let rows = await L.sb("profiles?select=id,email,code&id=eq." + u.id);
    let prof = rows && rows[0];
    const claim = L.norm((req.body || {}).claim);
    const claimOk = L.FMT.test(claim) && (await L.credits(claim)) != null;
    let merged = 0;

    if (!prof) {
      // New account. Reuse the code this device already has (so past purchases carry over), else make a fresh one.
      let code = null;
      if (claimOk && !(await codeOwner(claim))) code = claim;
      if (!code) { code = L.derive("user:" + u.id); await L.rd("SET", "c:" + code, "0", "NX"); }
      await L.sb("profiles", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates" }, body: { id: u.id, email: u.email, code } });
      prof = (await L.sb("profiles?select=id,email,code&id=eq." + u.id))[0];
      if (prof.code === claim) merged = await L.credits(claim);
    } else if (claimOk && claim !== prof.code && !(await codeOwner(claim))) {
      // Existing account plus an old code: move that code's questions into the account.
      const left = parseInt(await L.rd("GETDEL", "c:" + claim), 10) || 0;
      if (left > 0) await L.rd("INCRBY", "c:" + prof.code, String(left));
      merged = left;
    }
    L.sb("profiles?id=eq." + u.id, { method: "PATCH", body: { last_seen: new Date().toISOString(), email: u.email } }).catch(() => {});
    res.json({ email: u.email, code: prof.code, credits: (await L.credits(prof.code)) || 0, merged, admin: L.isAdmin(u) });
  } catch (e) {
    console.error("me failed:", e.message);
    res.status(500).json({ error: "Couldn’t load your account. Try again." });
  }
};

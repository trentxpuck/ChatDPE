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
      if (p && p[0] && p[0].code) { await L.rd("DEL", "c:" + p[0].code).catch(() => {}); await L.rd("DEL", "iv:" + p[0].code).catch(() => {}); }
      // Friends, friend requests, friend code and leaderboard flag live in Redis: remove them too (best effort).
      try {
        const fs = (await L.rd("SMEMBERS", "fr:" + u.id)) || [];
        for (const f of fs) { await L.rd("SREM", "fr:" + f, u.id).catch(() => {}); await L.rd("SREM", "frq:" + f, u.id).catch(() => {}); }
        const fc = await L.rd("GET", "frc:" + u.id).catch(() => null); if (fc) await L.rd("DEL", "frc2:" + fc).catch(() => {});
        for (const k of ["fr:", "frq:", "frc:", "lbh:"]) await L.rd("DEL", k + u.id).catch(() => {});
      } catch (e) { console.error("delete cleanup:", e.message); }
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
      if ((await L.rd("GET", "rdy:" + claim).catch(() => null)) === "1") await L.rd("SET", "rdy:" + prof.code, "1"); // gift codes can carry Pro Plus
      const ivLeft = parseInt(await L.rd("GETDEL", "iv:" + claim).catch(() => 0), 10) || 0; // mock interviews move too
      if (ivLeft > 0) await L.rd("INCRBY", "iv:" + prof.code, String(ivLeft));
      merged = left;
    }
    const body = req.body || {};
    const patch = { last_seen: new Date().toISOString(), email: u.email };
    // Profile picture: a small square JPEG made in the browser (data URL), or null to remove it.
    if (body.avatar === null) patch.avatar = null;
    else if (typeof body.avatar === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(body.avatar) && body.avatar.length < 90000) patch.avatar = body.avatar;
    if (typeof body.name === "string") patch.display_name = body.name.replace(/[<>\r\n]/g, "").trim().slice(0, 60) || null;
    await L.sb("profiles?id=eq." + u.id, { method: "PATCH", body: patch }).catch(async () => {
      delete patch.avatar; await L.sb("profiles?id=eq." + u.id, { method: "PATCH", body: patch }).catch(() => {}); });
    let notice = null;
    // Sharing with a CFI is for paid students: questions left on the account, or bought at least once (and the owner).
    const paid = await L.paidUser(u);
    // Link this student to a CFI by the CFI's code (the student chooses to share their progress).
    if (body.linkCfi && !paid) notice = "CFI sharing is a Pro feature. Upgrade to Pro to unlock it.";
    else if (body.linkCfi) {
      const cc = String(body.linkCfi).toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
      const c = await L.sb("profiles?select=id&is_cfi=eq.true&cfi_code=eq." + encodeURIComponent(cc)).catch(() => []);
      if (!c || !c[0]) notice = "No CFI found with that code. Check it and try again.";
      else if (c[0].id === u.id) notice = "That's your own CFI code.";
      else { await L.sb("cfi_links", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates" }, body: { student_id: u.id, cfi_id: c[0].id } }); notice = "Your progress is now shared with that CFI."; }
    }
    if (body.unlinkCfi) await L.sb("cfi_links?student_id=eq." + u.id + "&cfi_id=eq." + encodeURIComponent(String(body.unlinkCfi).slice(0, 40)), { method: "DELETE" }).catch(() => {});
    // Extra account details (fall back quietly if the database hasn't been updated for the CFI Hub yet).
    let extra = {}, cfis = [];
    try {
      const p2 = (await L.sb("profiles?select=display_name,is_cfi,cfi_code&id=eq." + u.id))[0] || {};
      extra = { name: p2.display_name || "", isCfi: !!p2.is_cfi, cfiCode: p2.cfi_code || null };
      const av = await L.sb("profiles?select=avatar&id=eq." + u.id).catch(() => null);
      extra.avatar = av && av[0] ? av[0].avatar || null : null;
      const links = await L.sb("cfi_links?select=cfi_id&student_id=eq." + u.id);
      if (links.length) {
        const ids = links.map(l => l.cfi_id).join(",");
        cfis = (await L.sb("profiles?select=id,display_name,email&id=in.(" + ids + ")")).map(c => ({ id: c.id, name: c.display_name || c.email }));
      }
    } catch (e) {}
    res.json({ email: u.email, code: prof.code, credits: (await L.credits(prof.code)) || 0, paid, ready: await L.readyCode(prof.code) || L.isAdmin(u), badge: await L.badgeFor(u.email), merged, admin: L.isAdmin(u), comp: await L.compInfo(u.id), ...extra, cfis, notice });
  } catch (e) {
    console.error("me failed:", e.message);
    res.status(500).json({ error: "Couldn’t load your account. Try again." });
  }
};

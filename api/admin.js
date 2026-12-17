// Admin page data and actions. Only the email(s) in the ADMIN_EMAIL setting can use it.
// GET: users (with questions left, Ready, CFI, tag), purchases, tags and gift codes.
// POST { action, ... }:
//   badge { email, badge }        set or remove a tag (empty badge removes it)
//   credits { code, delta }       add or take away questions on an access code
//   ready { code, on }            turn Pro Plus on or off
//   cfi { id, on }                make an account a CFI (gets a CFI code) or remove CFI access
//   resetFree { id }              give back today's 10 free questions
//   comp { id, on, days, note }    give an account Pro for free (days 0 = no end date) or take it away
//   gift { credits, ready, note } make a new access code to give away
//   delete { id }                 delete an account (can't be undone)
const L = require("./_lib");
const crypto = require("crypto");
const SB = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "";
const okCode = c => L.FMT.test(L.norm(c));

module.exports = async (req, res) => {
  const u = await L.getUser(req);
  if (!u) return res.status(401).json({ error: "Sign in first." });
  if (!L.isAdmin(u)) return res.status(403).json({ error: "This page is for the Chat DPE owner only." });
  const b = req.body || {};
  try {
    if (req.method === "POST") {
      const a = b.action;
      if (a === "badge") {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email || "").trim())) return res.status(400).json({ error: "Enter a valid email." });
        return res.json({ badges: await L.setBadge(b.email, b.badge) });
      }
      if (a === "credits") {
        if (!okCode(b.code)) return res.status(400).json({ error: "That account has no access code yet." });
        const code = L.norm(b.code), d = Math.max(-5000, Math.min(5000, parseInt(b.delta, 10) || 0));
        let n = await L.rd("INCRBY", "c:" + code, String(d));
        if (n < 0) { await L.rd("SET", "c:" + code, "0"); n = 0; }
        return res.json({ credits: n });
      }
      if (a === "ready") {
        if (!okCode(b.code)) return res.status(400).json({ error: "That account has no access code yet." });
        if (b.on) await L.rd("SET", "rdy:" + L.norm(b.code), "1"); else await L.rd("DEL", "rdy:" + L.norm(b.code));
        return res.json({ ready: !!b.on });
      }
      if (a === "cfi") {
        const id = String(b.id || "").replace(/[^a-f0-9-]/gi, "");
        if (!id) return res.status(400).json({ error: "Missing account." });
        if (!b.on) { await L.sb("profiles?id=eq." + id, { method: "PATCH", body: { is_cfi: false } }); return res.json({ isCfi: false }); }
        const cur = (await L.sb("profiles?select=cfi_code&id=eq." + id))[0] || {};
        if (cur.cfi_code) { await L.sb("profiles?id=eq." + id, { method: "PATCH", body: { is_cfi: true } }); return res.json({ isCfi: true, cfiCode: cur.cfi_code }); }
        for (let i = 0; i < 6; i++) {
          const code = "CFI-" + Array.from(crypto.randomBytes(5)).map(x => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 32]).join("");
          try { await L.sb("profiles?id=eq." + id, { method: "PATCH", body: { is_cfi: true, cfi_code: code } }); return res.json({ isCfi: true, cfiCode: code }); }
          catch (e) { if (!/duplicate|23505/.test(e.message)) throw e; }
        }
        throw new Error("could not make a CFI code");
      }
      if (a === "comp") {
        const id = String(b.id || "").replace(/[^a-f0-9-]/gi, "");
        if (!id) return res.status(400).json({ error: "That user has no account yet." });
        if (!b.on) { await L.rd("DEL", "comp:" + id); return res.json({ comp: null }); }
        const days = Math.max(0, Math.min(3650, parseInt(b.days, 10) || 0));
        const c = { note: String(b.note || "").replace(/[<>\r\n]/g, "").trim().slice(0, 60), at: new Date().toISOString(), until: days ? new Date(Date.now() + days * 86400000).toISOString() : null };
        if (days) await L.rd("SET", "comp:" + id, JSON.stringify(c), "EX", String(days * 86400)); else await L.rd("SET", "comp:" + id, JSON.stringify(c));
        return res.json({ comp: c });
      }
      if (a === "resetFree") {
        const id = String(b.id || "").replace(/[^a-f0-9-]/gi, "");
        await L.rd("DEL", "t:u:" + id + ":" + new Date().toISOString().slice(0, 10));
        return res.json({ ok: true });
      }
      if (a === "gift") {
        const credits = Math.max(0, Math.min(5000, parseInt(b.credits, 10) || 0));
        if (!credits && !b.ready) return res.status(400).json({ error: "Give it some questions or Pro Plus." });
        const code = L.derive("gift:" + crypto.randomBytes(12).toString("hex"));
        await L.rd("SET", "c:" + code, String(credits));
        if (b.ready) await L.rd("SET", "rdy:" + code, "1");
        const g = { code, credits, ready: !!b.ready, note: String(b.note || "").replace(/[<>\r\n]/g, "").slice(0, 60), at: new Date().toISOString() };
        await L.rd("LPUSH", "gifts", JSON.stringify(g)); await L.rd("LTRIM", "gifts", "0", "49");
        return res.json({ gift: g });
      }
      if (a === "delete") {
        const id = String(b.id || "").replace(/[^a-f0-9-]/gi, "");
        if (!id) return res.status(400).json({ error: "Missing account." });
        if (id === u.id) return res.status(400).json({ error: "You can't delete your own owner account here." });
        const r = await fetch(SB + "/auth/v1/admin/users/" + id, { method: "DELETE", headers: { apikey: KEY, Authorization: "Bearer " + KEY } });
        if (!r.ok) throw new Error("delete " + r.status);
        return res.json({ ok: true });
      }
      return res.status(400).json({ error: "Unknown action" });
    }
    const [users, purchases, profs, giftsRaw] = await Promise.all([
      L.sb("admin_users?select=*&order=last_seen.desc.nullslast&limit=1000"),
      L.sb("purchases?select=*&order=created_at.desc&limit=200"),
      L.sb("profiles?select=id,email,display_name,is_cfi,cfi_code&limit=2000").catch(() => []),
      L.rd("LRANGE", "gifts", "0", "49").catch(() => [])
    ]);
    const codes = users.map(x => x.code).filter(Boolean);
    let left = [], rdy = [];
    if (codes.length) [left, rdy] = await Promise.all([L.rd("MGET", ...codes.map(c => "c:" + c)).catch(() => []), L.rd("MGET", ...codes.map(c => "rdy:" + c)).catch(() => [])]);
    const map = {}, rmap = {}; codes.forEach((c, i) => { map[c] = left[i] == null ? null : parseInt(left[i], 10); rmap[c] = rdy[i] === "1"; });
    const byEmail = {}; for (const p of profs) byEmail[String(p.email || "").toLowerCase()] = p;
    users.forEach(x => {
      x.credits = x.code ? map[x.code] : null; x.ready = x.code ? rmap[x.code] : false;
      const p = byEmail[String(x.email || "").toLowerCase()] || {};
      x.id = x.id || p.id || null; x.name = p.display_name || ""; x.isCfi = !!p.is_cfi; x.cfiCode = p.cfi_code || null;
    });
    const ids = users.map(x => x.id).filter(Boolean);
    if (ids.length) {
      const cv = await L.rd("MGET", ...ids.map(id => "comp:" + id)).catch(() => []), cm = {};
      ids.forEach((id, i) => { try { cm[id] = cv[i] ? JSON.parse(cv[i]) : null; } catch (e) { cm[id] = null; } });
      users.forEach(x => { x.comp = x.id ? cm[x.id] || null : null; });
    }
    const gifts = (Array.isArray(giftsRaw) ? giftsRaw : []).map(s => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean);
    if (gifts.length) { const gl = await L.rd("MGET", ...gifts.map(g => "c:" + g.code)).catch(() => []); gifts.forEach((g, i) => g.left = gl[i] == null ? null : parseInt(gl[i], 10)); }
    res.json({ users, purchases, badges: await L.badgeMap(true), gifts });
  } catch (e) {
    console.error("admin failed:", e.message);
    res.status(500).json({ error: "Couldn’t do that: " + e.message });
  }
};

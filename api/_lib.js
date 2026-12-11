const c = require("crypto");
const sig = (e, n) => c.createHmac("sha256", process.env.CODE_SECRET || "x").update(e + "-" + n).digest("hex").slice(0, 12);
exports.make = (exp, sid) => { const e = exp.toString(36), n = sid.slice(-6).toLowerCase(); return `DPE-${e}-${n}-${sig(e, n)}`; };
exports.valid = code => {
  code = String(code || "").trim();
  if (process.env.ACCESS_CODE && code === process.env.ACCESS_CODE) return true;
  const m = /^DPE-([0-9a-z]+)-([0-9a-z]{6})-([0-9a-f]{12})$/.exec(code);
  if (!m || !process.env.CODE_SECRET) return false;
  return c.timingSafeEqual(Buffer.from(sig(m[1], m[2])), Buffer.from(m[3])) && parseInt(m[1], 36) > Date.now() / 1000;
};

module.exports = async (req, res) => {
  const { code, audio, mime, cms, ivs } = req.body || {};
  const L = require("./_lib");
  if (!process.env.OPENAI_API_KEY || !((await L.canUse(code)) || (await L.ownerReq(req)) || (await L.compReq(req)) ||
    (cms && await L.rd("GET", "cms:" + String(cms).replace(/[^a-f0-9]/g, "").slice(0, 32)).catch(() => null)) ||
    (ivs && await L.rd("GET", "ivs:" + String(ivs).replace(/[^a-f0-9]/g, "").slice(0, 32)).catch(() => null))))
    return res.status(501).json({ error: "Voice input needs the access code" });
  if (!audio || audio.length > 4400000) return res.status(400).json({ error: "Recording too long" });
  try {
    // gpt-transcribe replaces whisper-1 (which shuts down Feb 26, 2027); whisper-1 stays as a backup until then.
    const tx = model => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from(audio, "base64")], { type: mime || "audio/webm" }), "a." + (/wav/.test(mime) ? "wav" : /mp4/.test(mime) ? "mp4" : "webm"));
      fd.append("model", model);
      fd.append("language", "en");
      return fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY }, body: fd });
    };
    let r = await tx(process.env.STT_MODEL || "gpt-transcribe");
    if (!r.ok) r = await tx("whisper-1");
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: (j.error && j.error.message) || "Transcription failed" });
    res.json({ text: j.text || "" });
  } catch (e) { res.status(502).json({ error: "Transcription failed" }); }
};

module.exports = async (req, res) => {
  const { code, audio, mime } = req.body || {};
  if (!process.env.OPENAI_API_KEY || !process.env.ACCESS_CODE || code !== process.env.ACCESS_CODE)
    return res.status(501).json({ error: "Voice input needs the access code" });
  if (!audio || audio.length > 4000000) return res.status(400).json({ error: "Recording too long" });
  try {
    const fd = new FormData();
    fd.append("file", new Blob([Buffer.from(audio, "base64")], { type: mime || "audio/webm" }), "a." + (/mp4/.test(mime) ? "mp4" : "webm"));
    fd.append("model", "whisper-1");
    fd.append("language", "en");
    fd.append("prompt", "FAA checkride oral exam: ACS, 14 CFR, VFR, IFR, METAR, TAF, Class B airspace, Part 91, AIM.");
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY }, body: fd });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: (j.error && j.error.message) || "Transcription failed" });
    res.json({ text: j.text || "" });
  } catch (e) { res.status(502).json({ error: "Transcription failed" }); }
};

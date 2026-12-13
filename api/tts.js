const oa = (model, input, extra, voice) => fetch("https://api.openai.com/v1/audio/speech", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ model, voice, input, ...extra })
});
module.exports = async (req, res) => {
  const { code, text, voice, pro } = req.body || {};
  const L = require("./_lib");
  const input = String(text || "").slice(0, 1500), fem = voice === "f";
  if (!(await L.canUse(code)) && !(await L.ownerReq(req)) && !(await L.proOk(pro, input.length))) return res.status(501).end();
  try {
    let r = null;
    if (process.env.ELEVENLABS_API_KEY) {
      const v = fem ? (process.env.ELEVENLABS_VOICE_ID_FEMALE || "21m00Tcm4TlvPq8HBhaH") : (process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB");
      r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + v, {
        method: "POST",
        headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text: input, model_id: "eleven_turbo_v2_5", voice_settings: { stability: 0.5, similarity_boost: 0.75 } })
      });
    }
    if ((!r || !r.ok) && process.env.OPENAI_API_KEY) {
      const m = process.env.TTS_MODEL || "tts-1", vo = fem ? "nova" : "onyx";
      r = await oa(m, input, m.includes("4o") ? { instructions: "Speak like a calm, experienced FAA examiner: natural conversational pace, slight warmth, no theatrics." } : {}, vo);
      if (!r.ok && m !== "tts-1") r = await oa("tts-1", input, {}, vo);
    }
    if (!r || !r.ok) return res.status(502).end();
    res.setHeader("content-type", "audio/mpeg");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(502).end(); }
};

const oa = (model, input, extra) => fetch("https://api.openai.com/v1/audio/speech", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ model, voice: "onyx", input, ...extra })
});
module.exports = async (req, res) => {
  const { code, text } = req.body || {};
  if (!process.env.ACCESS_CODE || code !== process.env.ACCESS_CODE) return res.status(501).end();
  const input = String(text || "").slice(0, 1500);
  try {
    let r = null;
    if (process.env.ELEVENLABS_API_KEY) {
      const v = process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB";
      r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + v, {
        method: "POST",
        headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text: input, model_id: "eleven_turbo_v2_5", voice_settings: { stability: 0.5, similarity_boost: 0.75 } })
      });
    }
    if ((!r || !r.ok) && process.env.OPENAI_API_KEY) {
      r = await oa("gpt-4o-mini-tts", input, { instructions: "Speak like a calm, experienced FAA examiner: natural conversational pace, slight warmth, no theatrics." });
      if (!r.ok) r = await oa("tts-1", input, {});
    }
    if (!r || !r.ok) return res.status(502).end();
    res.setHeader("content-type", "audio/mpeg");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.status(502).end(); }
};

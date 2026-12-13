const { Readable } = require("stream");
const oa = (model, input, extra, voice, fmt) => fetch("https://api.openai.com/v1/audio/speech", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ model, voice, input, response_format: fmt, ...extra })
});
// GET (with a short-lived voice pass from /api/chat) lets the browser play the audio while it's still being made,
// so the examiner starts talking right away. POST (with the access code) is the older fallback.
module.exports = async (req, res) => {
  const get = req.method === "GET", b = get ? req.query || {} : req.body || {};
  const { code, text, voice } = b, pro = get ? b.t : b.pro, pcm = b.fmt === "pcm";
  const L = require("./_lib");
  const input = String(text || "").slice(0, 1500), fem = voice === "f";
  if (!input) return res.status(400).end();
  const full = !get && ((await L.canUse(code)) || (await L.ownerReq(req)));
  const ok = full || (await L.proOk(pro, input.length));
  if (!ok) return res.status(501).end();
  const basic = !full && ok === "basic"; // free voice: standard OpenAI voice, never ElevenLabs
  try {
    let r = null;
    if (process.env.ELEVENLABS_API_KEY && !basic) {
      const v = fem ? (process.env.ELEVENLABS_VOICE_ID_FEMALE || "21m00Tcm4TlvPq8HBhaH") : (process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB");
      r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + v + "/stream" + (pcm ? "?output_format=pcm_24000" : ""), {
        method: "POST",
        headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text: input, model_id: "eleven_turbo_v2_5", voice_settings: { stability: 0.5, similarity_boost: 0.75 } })
      }).catch(() => null);
    }
    if ((!r || !r.ok) && process.env.OPENAI_API_KEY) {
      // pcm = raw audio the browser can start playing on the very first bytes (no file to finish first).
      // Everyone gets the newer model with OpenAI's best voices (cedar / marin). tts-1 is only a backup.
      const m = process.env.TTS_MODEL || "gpt-4o-mini-tts", vo = fem ? "nova" : "onyx", f = pcm ? "pcm" : "mp3";
      const vo4 = fem ? process.env.TTS_VOICE_FEMALE || "marin" : process.env.TTS_VOICE || "cedar";
      const fast = pcm ? { speed: 1.15 } : {}; // the mp3 player speeds itself up instead
      r = await oa(m, input, m.includes("4o") ? { instructions: "Speak like a calm, experienced FAA examiner: natural conversational pace, a little brisk, slight warmth, no theatrics." } : fast, m.includes("4o") ? vo4 : vo, f);
      if (!r.ok && m !== "tts-1") r = await oa("tts-1", input, fast, vo, f);
    }
    if (!r || !r.ok || !r.body) return res.status(502).end();
    res.setHeader("content-type", pcm ? "audio/pcm" : "audio/mpeg");
    res.setHeader("cache-control", "no-store");
    Readable.fromWeb(r.body).on("error", () => res.end()).pipe(res);
  } catch (e) { if (!res.headersSent) res.status(502).end(); else res.end(); }
};

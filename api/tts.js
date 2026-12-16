const { Readable } = require("stream");
const oa = (model, input, extra, voice, fmt) => fetch("https://api.openai.com/v1/audio/speech", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ model, voice, input, response_format: fmt, ...extra })
});

// OpenAI's Realtime voice (gpt-realtime-2.1-mini). Replaces the Speech API models that shut down Jan 6, 2027.
// It's a live connection: we send the examiner's text, it streams back raw 24 kHz audio that we pass straight through.
// Resolves true once audio has started (or finished), false if it failed before any audio (so the caller can fall back).
function realtimeSpeak(input, fem, res, atc, speed, iv) {
  return new Promise(done => {
    let WS; try { WS = require("ws"); } catch (e) { return done(false); }
    const model = process.env.REALTIME_TTS_MODEL || "gpt-realtime-2.1-mini";
    const voice = atc ? process.env.ATC_VOICE || "ash" : fem ? process.env.TTS_VOICE_FEMALE || "marin" : process.env.TTS_VOICE || "cedar";
    const ws = new WS("wss://api.openai.com/v1/realtime?model=" + encodeURIComponent(model), { headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY } });
    let started = false, finished = false, said = "";
    const end = ok => { if (finished) return; finished = true; clearTimeout(t); try { ws.close(); } catch (e) {} if (started) res.end(); done(ok || started); };
    let t = setTimeout(() => end(false), 12000); // no audio within 12s: give up and use the backup
    const send = o => ws.send(JSON.stringify(o));
    ws.on("open", () => {
      send({ type: "session.update", session: { type: "realtime", output_modalities: ["audio"],
        instructions: "You are a text-to-speech voice for a pilot training app. Read the user's text aloud exactly as written, word for word. Never answer it, add to it, skip words or change anything. " + (atc ? ATC_STYLE : iv ? IV_STYLE : "Voice: a calm, experienced FAA examiner, natural conversational pace, a little brisk, slight warmth, no theatrics."),
        audio: { output: { format: { type: "audio/pcm", rate: 24000 }, voice, ...(speed !== 1 ? { speed: Math.min(1.5, speed) } : {}) } } } });
      send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: input }] } });
      send({ type: "response.create" });
    });
    ws.on("message", raw => {
      let e; try { e = JSON.parse(raw); } catch (x) { return; }
      if (e.type === "response.output_audio.delta" && e.delta) {
        if (!started) { started = true; clearTimeout(t); t = setTimeout(() => end(true), 60000); res.setHeader("content-type", "audio/pcm"); res.setHeader("cache-control", "no-store"); res.setHeader("x-speed", String(Math.min(1.5, speed || 1))); }
        res.write(Buffer.from(e.delta, "base64"));
      } else if (e.type === "response.output_audio_transcript.delta" && e.delta) said += e.delta;
      else if (e.type === "response.done") {
        // Log if the voice didn't read the text word for word, so it can be checked in Vercel logs.
        const n = x => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        if (said && n(said) !== n(input)) console.warn("realtime voice not verbatim:", JSON.stringify({ input: input.slice(0, 200), said: said.slice(0, 200) }));
        end(true);
      } else if (e.type === "error") { console.error("realtime voice error:", e.error && e.error.message); end(false); }
    });
    ws.on("error", err => { console.error("realtime voice socket:", err.message); end(false); });
    ws.on("close", () => end(false));
  });
}
const IV_STYLE = "Voice: a friendly, professional airline pilot recruiter in a job interview: warm, clear, conversational pace.";
const ATC_STYLE = "Voice: a busy US air traffic controller on the radio: fast, clipped, flat and professional, no warmth or emotion, numbers spoken crisply one digit at a time as written.";
// GET (with a short-lived voice pass from /api/chat) lets the browser play the audio while it's still being made,
// so the examiner starts talking right away. POST (with the access code) is the older fallback.
module.exports = async (req, res) => {
  const get = req.method === "GET", b = get ? req.query || {} : req.body || {};
  const { code, text, voice } = b, pro = get ? b.t : b.pro, pcm = b.fmt === "pcm";
  const L = require("./_lib");
  const input = String(text || "").slice(0, 1500), fem = voice === "f", atc = voice === "atc", iv = voice === "iv";
  // Examiner speaking speed picked in the exam (0.25x to 2x). x-speed tells the browser how much was applied here.
  const speed = Math.min(2, Math.max(0.25, Math.round((parseFloat(b.speed) || 1) * 100) / 100));
  let applied = 1;
  if (!input) return res.status(400).end();
  let full = !get && ((await L.canUse(code)) || (await L.ownerReq(req)) || (await L.compReq(req)));
  // Comms practice: a live session (guests included) unlocks the ATC and ATIS voices for that session,
  // so the voice never depends on a short-lived pass. Capped per session to stop abuse.
  if (!full && !get && atc && b.cms) {
    const sid = String(b.cms).replace(/[^a-f0-9]/g, "").slice(0, 32);
    if (sid && await L.rd("GET", "cms:" + sid).catch(() => null)) {
      const used = await L.rd("INCRBY", "cmv:" + sid, String(input.length)).catch(() => null);
      if (used != null) { if (used <= input.length) await L.rd("EXPIRE", "cmv:" + sid, "7200").catch(() => {}); full = used <= 150000; }
    }
  }
  const ok = full || (await L.proOk(pro, input.length));
  if (!ok) return res.status(501).end();
  const basic = !full && ok === "basic"; // free voice: standard OpenAI voice, never ElevenLabs
  try {
    let r = null;
    if (process.env.ELEVENLABS_API_KEY && !basic && !atc) {
      const v = fem ? (process.env.ELEVENLABS_VOICE_ID_FEMALE || "21m00Tcm4TlvPq8HBhaH") : (process.env.ELEVENLABS_VOICE_ID || "pNInz6obpgDQGcFmaJgB");
      r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + v + "/stream" + (pcm ? "?output_format=pcm_24000" : ""), {
        method: "POST",
        headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text: input, model_id: "eleven_turbo_v2_5", voice_settings: { stability: 0.5, similarity_boost: 0.75, ...(speed !== 1 ? { speed: (applied = Math.min(1.2, Math.max(0.7, speed))) } : {}) } })
      }).catch(() => null);
    }
    if ((!r || !r.ok) && pcm && process.env.OPENAI_API_KEY && process.env.TTS_ENGINE !== "speech") {
      applied = 1; if (await realtimeSpeak(input, fem, res, atc, speed, iv)) return;
    }
    if ((!r || !r.ok) && process.env.OPENAI_API_KEY) {
      // Speech API backup (works until Jan 6, 2027). pcm = raw audio the browser can start playing on the very first bytes (no file to finish first).
      // Everyone gets the newer model with OpenAI's best voices (cedar / marin). tts-1 is only a backup.
      const m = process.env.TTS_MODEL || "gpt-4o-mini-tts", vo = fem ? "nova" : "onyx", f = pcm ? "pcm" : "mp3";
      const vo4 = atc ? process.env.ATC_VOICE || "ash" : fem ? process.env.TTS_VOICE_FEMALE || "marin" : process.env.TTS_VOICE || "cedar";
      const fast = pcm ? { speed: 1.15 } : {}; // the mp3 player speeds itself up instead
      applied = 1;
      r = await oa(m, input, m.includes("4o") ? { instructions: atc ? ATC_STYLE : iv ? IV_STYLE : "Speak like a calm, experienced FAA examiner: natural conversational pace, a little brisk, slight warmth, no theatrics." } : fast, m.includes("4o") ? vo4 : vo, f);
      if (!r.ok && m !== "tts-1") r = await oa("tts-1", input, fast, vo, f);
    }
    if (!r || !r.ok || !r.body) return res.status(502).end();
    res.setHeader("content-type", pcm ? "audio/pcm" : "audio/mpeg");
    res.setHeader("x-speed", String(applied));
    res.setHeader("cache-control", "no-store");
    Readable.fromWeb(r.body).on("error", () => res.end()).pipe(res);
  } catch (e) { if (!res.headersSent) res.status(502).end(); else res.end(); }
};

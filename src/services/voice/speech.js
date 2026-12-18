// Speech for the voice assistant: hearing (speech to text) and speaking (text to speech).
//
// Providers (chosen in this order, see README "Voice assistant"):
//  - Sarvam AI (SARVAM_API_KEY): built for Indian languages. Hearing with saaras (detects the language itself,
//    handles Telugu, Hindi, Tamil, Kannada and English mixed in one sentence), speaking with bulbul in 11 Indian
//    languages. About Rs 0.49 per minute heard and Rs 2-3 per 1,000 characters spoken (Dec 2026 price list).
//  - OpenAI gpt-4o-mini-transcribe (OPENAI_API_KEY, already used by the app): hearing only, as the fallback. Tested
//    on Telugu, Hindi and English (also soft, slow, paused and noisy speech) it writes each in its own script;
//    whisper-1 wrote Telugu in Hindi letters and cannot be told the language is Telugu. The language is then read
//    from the script. OpenAI's speech voice has no Telugu, so it is not used for speaking.
//  - The browser: when no server voice is set up, the app speaks with the phone's or computer's own voices.
// VOICE_STT_PROVIDER / VOICE_TTS_PROVIDER (sarvam | openai | browser) force a choice.
const { normalizeLang, LANGS, detectScript } = require('../../utils/voiceLang');

const SARVAM = 'https://api.sarvam.ai';
const sarvamKey = () => process.env.SARVAM_API_KEY || '';
const openaiKey = () => process.env.OPENAI_API_KEY || '';

function sttProvider() {
  const forced = String(process.env.VOICE_STT_PROVIDER || '').toLowerCase();
  if (forced === 'sarvam' && sarvamKey()) return 'sarvam';
  if (forced === 'openai' && openaiKey()) return 'openai';
  if (sarvamKey()) return 'sarvam';
  if (openaiKey()) return 'openai';
  return null;
}

function ttsProvider() {
  const forced = String(process.env.VOICE_TTS_PROVIDER || '').toLowerCase();
  if (forced === 'browser') return 'browser';
  if (sarvamKey()) return 'sarvam';
  return 'browser';
}

function fail(message, status = 502) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

/** Words the recogniser should spell right: people, companies, departments, vendors. */
const hintText = (hints) => (Array.isArray(hints) ? hints : []).map((h) => String(h || '').trim()).filter(Boolean).slice(0, 60);

async function sarvamHear(buffer, { mime, filename, lang, hints }) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), filename);
  form.append('model', process.env.SARVAM_STT_MODEL || 'saaras:v4');
  form.append('mode', 'codemix'); // English words inside Telugu / Hindi sentences stay in English letters
  form.append('language_code', lang && LANGS[lang] ? LANGS[lang].bcp : 'unknown');
  const terms = hintText(hints);
  if (terms.length) form.append('keyterms', JSON.stringify(terms.slice(0, 50)));
  const res = await fetch(`${SARVAM}/speech-to-text`, {
    method: 'POST', headers: { 'api-subscription-key': sarvamKey() }, body: form, signal: AbortSignal.timeout(25000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Older accounts may not have codemix or keyterms: try once with the plain request.
    if (res.status === 400 && (terms.length || form.get('mode'))) {
      const plain = new FormData();
      plain.append('file', new Blob([buffer], { type: mime }), filename);
      plain.append('language_code', lang && LANGS[lang] ? LANGS[lang].bcp : 'unknown');
      const again = await fetch(`${SARVAM}/speech-to-text`, { method: 'POST', headers: { 'api-subscription-key': sarvamKey() }, body: plain, signal: AbortSignal.timeout(25000) });
      const d2 = await again.json().catch(() => ({}));
      if (again.ok) return { text: String(d2.transcript || '').trim(), lang: normalizeLang(d2.language_code), provider: 'sarvam' };
    }
    throw fail(data?.error?.message || data?.message || 'The voice could not be heard just now');
  }
  return { text: String(data.transcript || '').trim(), lang: normalizeLang(data.language_code), provider: 'sarvam' };
}

// The words given to the recogniser as a hint. On silence or noise these models may give the hint back as if it was
// said; such an answer is dropped (see echoOfHint), so nothing is ever done from words nobody spoke.
const hintPrompt = (terms) => `Names: ${terms.join(', ')}`.slice(0, 600);

function echoOfHint(text, prompt) {
  const t = String(text || '').toLowerCase();
  if (!t) return false;
  if (/^\s*context\s*:|###|^\s*names\s*:/i.test(t)) return true;
  const words = t.match(/[\p{L}\p{N}]+/gu) || [];
  if (words.length < 3) return false;
  const hint = new Set((String(prompt || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
  const inHint = words.filter((w) => hint.has(w)).length;
  return inHint / words.length > 0.7;
}

async function openaiTranscribe(buffer, { mime, filename, hints }, model) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), filename);
  form.append('model', model);
  const terms = hintText(hints);
  const prompt = terms.length ? hintPrompt(terms) : '';
  if (prompt) form.append('prompt', prompt);
  form.append('response_format', model === 'whisper-1' ? 'verbose_json' : 'json');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', headers: { Authorization: `Bearer ${openaiKey()}` }, body: form, signal: AbortSignal.timeout(25000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(fail(data?.error?.message || 'The voice could not be heard just now'), { upstream: res.status });
  let text = String(data.text || '').trim();
  if (echoOfHint(text, prompt)) text = '';
  // The language comes from the script written (the model writes each language in its own script).
  const script = text ? detectScript(text) : null;
  return { text, lang: normalizeLang(script) || normalizeLang(data.language) || null, provider: 'openai' };
}

async function openaiHear(buffer, opts) {
  const model = process.env.OPENAI_VOICE_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe';
  try {
    return await openaiTranscribe(buffer, opts, model);
  } catch (err) {
    // A model this account cannot use, or a format it refuses: the older model once more.
    if (model !== 'whisper-1' && (err.upstream === 400 || err.upstream === 403 || err.upstream === 404)) {
      console.warn('[voice] transcribe model refused, using whisper-1:', err.message);
      return openaiTranscribe(buffer, opts, 'whisper-1');
    }
    throw err;
  }
}

// Sarvam out of credits or refusing the key: skip it for a while instead of waiting for it on every sentence.
let sarvamResting = 0;

/**
 * Speech to text. `lang` is the person's chosen language (null = detect). Returns { text, lang, provider }.
 * With Sarvam, a failure falls back to OpenAI when both are set up.
 */
async function hear(buffer, { mime = 'audio/webm', filename = 'speech.webm', lang = null, hints = [] } = {}) {
  const provider = sttProvider();
  if (!provider) throw fail('Voice is not switched on yet. Ask the owner to add a speech key on the server.', 503);
  const opts = { mime, filename, lang, hints };
  if (provider === 'sarvam' && !(openaiKey() && Date.now() < sarvamResting)) {
    try {
      return await sarvamHear(buffer, opts);
    } catch (err) {
      if (!openaiKey()) throw err;
      if (/credit|quota|limit|unauthori[sz]ed|forbidden|invalid.*key|subscription/i.test(err.message)) sarvamResting = Date.now() + 15 * 60000;
      console.warn('[voice] Sarvam could not transcribe, using OpenAI:', err.message);
    }
  }
  return openaiHear(buffer, opts);
}

// Sarvam voices (bulbul:v3). One calm voice for everyone unless VOICE_SPEAKER says otherwise.
const DEFAULT_SPEAKER = 'priya';

/** Splits text into pieces of at most `max` characters at sentence ends. */
function chunks(text, max = 1200) {
  const out = [];
  let cur = '';
  for (const part of String(text).split(/(?<=[.!?।॥\n])\s+/)) {
    if ((cur + ' ' + part).trim().length > max && cur) { out.push(cur.trim()); cur = ''; }
    if (part.length > max) {
      for (let i = 0; i < part.length; i += max) out.push(part.slice(i, i + max));
    } else {
      cur = `${cur} ${part}`;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function sarvamSpeak(text, lang, rate) {
  const code = LANGS[lang] ? LANGS[lang].bcp : 'en-IN';
  const pieces = chunks(text, 1200).slice(0, 4);
  const buffers = [];
  for (const piece of pieces) {
    const res = await fetch(`${SARVAM}/text-to-speech`, {
      method: 'POST',
      headers: { 'api-subscription-key': sarvamKey(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: piece,
        target_language_code: code,
        language_code: code,
        model: process.env.SARVAM_TTS_MODEL || 'bulbul:v3',
        speaker: process.env.VOICE_SPEAKER || DEFAULT_SPEAKER,
        pace: Math.min(1.5, Math.max(0.6, Number(rate) || 1)),
        output_audio_codec: 'mp3',
        speech_sample_rate: 24000,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(data?.error?.message || data?.message || 'The answer could not be spoken');
    buffers.push(Buffer.from((data.audios || []).join(''), 'base64'));
  }
  return { audio: Buffer.concat(buffers), mime: 'audio/mpeg' };
}

/**
 * Text to speech. Returns { audio: Buffer, mime } or null when the app should use the device's own voice.
 * Never throws: a voice that fails is replaced by the device's voice.
 */
async function speak(text, lang, { rate = 1 } = {}) {
  const words = String(text || '').trim();
  if (!words || ttsProvider() !== 'sarvam') return null;
  try {
    return await sarvamSpeak(words, lang, rate);
  } catch (err) {
    console.warn('[voice] speech could not be made, the device will speak:', err.message);
    return null;
  }
}

function status() {
  return { listen: sttProvider(), speak: ttsProvider() };
}

module.exports = { hear, speak, status, chunks, sttProvider, ttsProvider, echoOfHint };

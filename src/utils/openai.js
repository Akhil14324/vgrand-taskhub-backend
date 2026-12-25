// The only AI provider the app uses is OpenAI (GPT). Set OPENAI_API_KEY on the server; without it every AI
// feature answers 503 and the app hides the buttons. Optional: OPENAI_MODEL (default gpt-4o-mini) and
// OPENAI_TRANSCRIBE_MODEL (default whisper-1). Drive knowledge (services/knowledge) adds embed() with
// OPENAI_EMBED_MODEL (default text-embedding-3-small) and a usage sink: a call made with a `purpose` is reported
// (model, tokens in/out) so the real spend can be logged. OPENAI_BASE_URL is for the local fixture check only.

const configured = () => !!process.env.OPENAI_API_KEY;
const MODEL = () => process.env.OPENAI_MODEL || 'gpt-4o-mini';
const TRANSCRIBE_MODEL = () => process.env.OPENAI_TRANSCRIBE_MODEL || 'whisper-1';
const EMBED_MODEL = () => process.env.OPENAI_EMBED_MODEL || 'text-embedding-3-small';
const VISION_MODEL = () => process.env.OPENAI_VISION_MODEL || MODEL();
const API = (path) => `${String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')}${path}`;

let usageSink = null;
/** Where reported usage goes: fn({ kind: 'chat' | 'vision' | 'embed', model, tokensIn, tokensOut, purpose }). */
function setUsageSink(fn) { usageSink = fn; }
function report(kind, model, usage, purpose) {
  if (!usageSink || !usage) return;
  try { usageSink({ kind, model, tokensIn: usage.prompt_tokens ?? usage.total_tokens ?? 0, tokensOut: usage.completion_tokens ?? 0, purpose }); } catch { /* logging never breaks an answer */ }
}

function upstream(message) {
  const err = new Error(message);
  err.status = 502;
  return err;
}

function notConfigured() {
  const err = new Error('AI is not switched on yet. Ask the owner to add the OpenAI key on the server.');
  err.status = 503;
  return err;
}

/** One chat completion that must answer with a JSON object. Returns the parsed object. */
async function chatJSON({ system, user, temperature = 0.2, maxTokens = 1500, purpose }) {
  if (!configured()) throw notConfigured();
  const res = await fetch(API('/chat/completions'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL(),
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The AI could not answer');
  report('chat', MODEL(), data.usage, purpose);
  try {
    return JSON.parse(data.choices?.[0]?.message?.content || '{}');
  } catch {
    throw upstream('The AI answered in a form the app could not read');
  }
}

/** One chat turn that may call tools. Returns the assistant message ({ content, tool_calls }). */
async function chatTools({ messages, tools, temperature = 0.2, maxTokens = 1200, purpose }) {
  if (!configured()) throw notConfigured();
  const res = await fetch(API('/chat/completions'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL(), temperature, max_tokens: maxTokens, messages, tools, tool_choice: 'auto' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The AI could not answer');
  report('chat', MODEL(), data.usage, purpose);
  return data.choices?.[0]?.message || { content: '' };
}

/** Like chatJSON but with a picture (a data: URL) next to the text. */
async function visionJSON({ system, user, imageUrl, maxTokens = 1500, purpose }) {
  if (!configured()) throw notConfigured();
  const res = await fetch(API('/chat/completions'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: VISION_MODEL(),
      temperature: 0.2,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: imageUrl, detail: 'auto' } }] },
      ],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The AI could not read that picture');
  report('vision', VISION_MODEL(), data.usage, purpose);
  try { return JSON.parse(data.choices?.[0]?.message?.content || '{}'); } catch { throw upstream('The AI answered in a form the app could not read'); }
}

/** Like visionJSON but with a PDF (a data:application/pdf;base64 URL) as file input, for scans and photos of quotes. */
async function fileJSON({ system, user, fileName = 'document.pdf', fileDataUrl, maxTokens = 8000, purpose }) {
  if (!configured()) throw notConfigured();
  const res = await fetch(API('/chat/completions'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: VISION_MODEL(),
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: user }, { type: 'file', file: { filename: fileName, file_data: fileDataUrl } }] },
      ],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The AI could not read that document');
  report('vision', VISION_MODEL(), data.usage, purpose);
  try { return JSON.parse(data.choices?.[0]?.message?.content || '{}'); } catch { throw upstream('The AI answered in a form the app could not read'); }
}

/** Embeddings for a list of texts (one batch). Returns an array of number arrays, in order. */
async function embed(texts, { purpose = 'embed' } = {}) {
  if (!configured()) throw notConfigured();
  const res = await fetch(API('/embeddings'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODEL(), input: texts }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The AI could not index that text');
  report('embed', EMBED_MODEL(), data.usage, purpose);
  const rows = (data.data || []).slice().sort((a, b) => a.index - b.index);
  if (rows.length !== texts.length) throw upstream('The AI returned the wrong number of embeddings');
  return rows.map((r) => r.embedding);
}

/** Speech to text for one audio file (webm, mp4, m4a, wav ... up to 25 MB). Returns the text. */
// `prompt` is a spelling hint for the transcriber: the names of people, companies and places it will hear.
async function transcribe(buffer, filename = 'audio.webm', mime = 'audio/webm', { prompt } = {}) {
  if (!configured()) throw notConfigured();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), filename);
  form.append('model', TRANSCRIBE_MODEL());
  if (prompt) form.append('prompt', String(prompt).slice(0, 800));
  const res = await fetch(API('/audio/transcriptions'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw upstream(data.error?.message || 'The recording could not be turned into text');
  return String(data.text || '').trim();
}

module.exports = { configured, chatJSON, chatTools, visionJSON, fileJSON, embed, transcribe, setUsageSink };

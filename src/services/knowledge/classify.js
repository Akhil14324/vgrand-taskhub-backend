/** One cheap classification per file version: what kind of document it is, who it is from, its date and a short summary. */
const { chatJSON } = require('../../utils/openai');

const KINDS = ['quotation', 'floor_plan', 'boq', 'report', 'agreement', 'photo', 'sheet', 'document', 'other'];
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** What the model said, made safe to store. */
function cleanClassification(raw = {}) {
  const kind = KINDS.includes(String(raw.kind || '').toLowerCase()) ? String(raw.kind).toLowerCase() : 'other';
  const amounts = (Array.isArray(raw.amounts) ? raw.amounts : []).map((a) => String(a).slice(0, 80)).filter(Boolean).slice(0, 12);
  return {
    kind,
    vendor: raw.vendor ? String(raw.vendor).trim().slice(0, 120) || null : null,
    doc_date: isDay(raw.doc_date) ? raw.doc_date : null,
    summary: raw.summary ? String(raw.summary).trim().slice(0, 1200) : null,
    amounts,
  };
}

async function classify({ name, path, text }) {
  const raw = await chatJSON({
    system: 'You label documents of a company building a hospital in India. Answer with a JSON object only: '
      + `{"kind": one of ${KINDS.join(' | ')}, "vendor": "the company or person the document is from or about, or null", `
      + '"doc_date": "YYYY-MM-DD of the document (its own date, not today), or null", '
      + '"summary": "one paragraph (at most 70 words) of what it is and the main numbers, copied exactly as written", '
      + '"amounts": ["the key amounts exactly as written, with currency and whether GST is included, at most 8"]}. '
      + 'Never invent a vendor, date or amount: use null or leave the list empty when the text does not say.',
    user: `File name: ${name}\nFolder: ${path || ''}\n\nStart of the text:\n${String(text || '').slice(0, 2000)}`,
    maxTokens: 500,
    purpose: 'classify',
  });
  return cleanClassification(raw);
}

module.exports = { classify, cleanClassification, KINDS, isDay };

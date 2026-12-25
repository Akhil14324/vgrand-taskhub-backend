/**
 * Quotes and decisions on a task (migration 112), pure so they can be tested. The mobile app shows them in the
 * Quotes and Decisions tabs of a work category (components/departments/QuotesTab.jsx, DecisionsTab.jsx).
 */
const { validDate } = require('./workflowInfo');

const QUOTE_STATUSES = ['awaited', 'received', 'shortlisted', 'selected', 'rejected', 'expired'];
// Statuses a person may set directly; "selected" goes through the select route (it also records the vendor).
const SETTABLE = ['awaited', 'received', 'shortlisted', 'rejected', 'expired'];
const STATUS_LABELS = {
  awaited: 'Awaited', received: 'Received', shortlisted: 'Shortlisted', selected: 'Selected', rejected: 'Rejected', expired: 'Expired',
};

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const longText = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const id = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : null; };

/** "Rs 7,57,088 incl GST" -> { rupees: 757088, gst: true }. Lakh and crore words are read; anything unclear gives null. */
function parseAmount(s) {
  if (typeof s !== 'string') return { rupees: null, gst: null };
  const t = s.toLowerCase();
  const gst = /(incl|including|with)\.?\s*gst/.test(t) ? true : /(excl|excluding|before|\+)\s*\.?\s*gst|before gst|\+ ?gst/.test(t) ? false : null;
  const m = t.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(crore|cr|lakh|lakhs|lac|l)?\b/);
  if (!m) return { rupees: null, gst };
  const base = parseFloat(m[1]);
  const mult = { crore: 1e7, cr: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, l: 1e5 }[m[2]] || 1;
  const rupees = Math.round(base * mult * 100) / 100;
  return { rupees: Number.isFinite(rupees) ? rupees : null, gst };
}

/**
 * Merge a change into a quote. Only keys present in `input` change. Returns { value } or { error }.
 * `value` holds column values (snake_case, ready for SQL). Status "selected" is refused here.
 */
function cleanQuote(input, prev = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Send the quote details' };
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const out = { ...(prev || {}) };
  if (has('vendor_name')) out.vendor_name = text(input.vendor_name, 160);
  if (has('title')) out.title = text(input.title, 300);
  if (has('vendor_id')) out.vendor_id = input.vendor_id ? id(input.vendor_id) : null;
  if (has('amount_text')) {
    out.amount_text = text(input.amount_text, 200) || null;
    if (!has('amount_rupees')) {
      const a = parseAmount(out.amount_text || '');
      out.amount_rupees = a.rupees;
      if (!has('gst_included')) out.gst_included = a.gst;
    }
  }
  if (has('amount_rupees')) {
    if (input.amount_rupees === null || input.amount_rupees === '') out.amount_rupees = null;
    else {
      const n = Number(input.amount_rupees);
      if (!Number.isFinite(n) || n < 0 || n > 1e13) return { error: 'The amount does not look right' };
      out.amount_rupees = Math.round(n * 100) / 100;
    }
  }
  if (has('gst_included')) out.gst_included = input.gst_included === null || input.gst_included === '' ? null : !!input.gst_included;
  for (const k of ['quote_date', 'valid_until', 'follow_up']) {
    if (!has(k)) continue;
    if (!input[k]) out[k] = null;
    else if (!validDate(input[k])) return { error: 'Use a real date (YYYY-MM-DD)' };
    else out[k] = input[k];
  }
  if (has('quote_date_text')) out.quote_date_text = text(input.quote_date_text, 60) || null;
  if (has('in_bank_report')) out.in_bank_report = !!input.in_bank_report;
  if (has('next_step')) out.next_step = longText(input.next_step, 1000) || null;
  if (has('notes')) out.notes = longText(input.notes, 4000) || null;
  if (has('source')) out.source = text(input.source, 200) || null;
  if (has('owner_id')) out.owner_id = input.owner_id ? id(input.owner_id) : null;
  if (has('status')) {
    if (!SETTABLE.includes(input.status)) return { error: input.status === 'selected' ? 'Use "Select this vendor" to select a quote' : 'Pick a status from the list' };
    if (prev?.status === 'selected' && input.status !== 'selected') return { error: 'Unselect the quote first' };
    out.status = input.status;
  }
  if (!out.vendor_name && !out.vendor_id) return { error: 'Say which vendor quoted' };
  if (!out.title) return { error: 'Say what is quoted' };
  return { value: out };
}

const DECISION_STATUSES = ['open', 'decided', 'reopened'];

/** A new decision: a question and two or more (or no) options. Returns { value } or { error }. */
function cleanDecision(input) {
  if (!input || typeof input !== 'object') return { error: 'Send the question' };
  const question = longText(input.question, 500);
  if (!question) return { error: 'Write the question to decide' };
  const raw = Array.isArray(input.options) ? input.options : [];
  const options = [...new Set(raw.map((o) => text(o, 200)).filter(Boolean))].slice(0, 12);
  return { value: { question, options } };
}

/** Deciding needs an answer (one of the options when it has any) and a reason. Returns { value } or { error }. */
function cleanChoice(input, decision) {
  const chosen = text(input?.chosen, 200);
  const reason = longText(input?.reason, 1000);
  if (!chosen) return { error: 'Pick an answer' };
  const options = Array.isArray(decision?.options) ? decision.options : [];
  if (options.length && !options.includes(chosen)) return { error: 'Pick one of the options' };
  if (!reason) return { error: 'Write the reason for the answer' };
  return { value: { chosen, reason } };
}

/** How many open decisions and how many quotes of each state a list of rows holds (for the cards and header chips). */
function summarize(quotes = [], decisions = []) {
  const q = { received: 0, awaited: 0, shortlisted: 0, selected: 0, rejected: 0, expired: 0, total: quotes.length };
  for (const x of quotes) if (q[x.status] !== undefined) q[x.status] += 1;
  return { quotes: q, open_decisions: decisions.filter((d) => d.status !== 'decided').length, decisions: decisions.length };
}

module.exports = { QUOTE_STATUSES, SETTABLE, STATUS_LABELS, DECISION_STATUSES, parseAmount, cleanQuote, cleanDecision, cleanChoice, summarize };

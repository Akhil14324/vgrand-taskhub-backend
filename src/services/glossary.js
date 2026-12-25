'use strict';
// Short forms (FSSAI, PESO, FS, wd ...) with their full form and a plain meaning, kept in glossary_terms (migration 117).
// findTerms(text, terms) is pure and has the same rules as the app's own (utils/glossary.js there), so a term lights up the same
// way on the server (assistant answers, the daily brief) and on screen:
//   whole words only; a key written in capitals (FSSAI, NOC, O2) must match in capitals, a key with lower-case letters
//   (Float, wd, Casualty) matches in any case; single letters never match on their own; the longest key wins;
//   task codes (C12.07) and milestone codes (M1 to M6) are found through the "Task code" and "M1-M6" terms.
const db = require('../db');
const { isLeader } = require('../utils/org');

const httpError = (status, message) => Object.assign(new Error(message), { statusCode: status });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
const CODE = /^[ACFPSD]\d{1,2}(\.\d{2})?$/;
const MILESTONE = /^M[1-6]$/;

function compile(terms) {
  const keys = new Map(); const byAbbr = new Map();
  for (const t of terms || []) {
    if (!t || !t.abbr) continue;
    byAbbr.set(t.abbr, t);
    for (const k of [t.abbr, ...(t.aliases || [])]) {
      const key = String(k || '').trim();
      if (key.length < 2 || /^[A-Z]\d*-[A-Z]\d+$/.test(key) || key === 'M1-M6') continue;
      if (!keys.has(key.toLowerCase())) keys.set(key.toLowerCase(), { key, term: t, strict: key === key.toUpperCase() && /[A-Z]/.test(key) });
    }
  }
  const list = [...keys.values()].sort((a, b) => b.key.length - a.key.length);
  const re = list.length ? `(^|[^A-Za-z0-9])(${list.map((e) => esc(e.key)).join('|')})(?![A-Za-z0-9])` : null;
  return { re, lookup: new Map(list.map((e) => [e.key.toLowerCase(), e])), byAbbr };
}

/** [{ abbr, text, start, end }] for every short form found in the text, in order, none overlapping. */
function findTerms(text, terms) {
  const s = String(text ?? '');
  const g = Array.isArray(terms) ? compile(terms) : terms;
  if (!s || !g) return [];
  const hits = [];
  if (g.re) {
    const re = new RegExp(g.re, 'gi'); let m;
    while ((m = re.exec(s))) {
      const start = m.index + m[1].length; const word = m[2]; const e = g.lookup.get(word.toLowerCase());
      if (e && (!e.strict || word === e.key)) hits.push({ abbr: e.term.abbr, text: word, start, end: start + word.length });
      if (re.lastIndex === m.index) re.lastIndex += 1;
    }
  }
  const codes = /(^|[^A-Za-z0-9.])([ACFPSD]\d{1,2}(?:\.\d{2})?|M[1-6])(?![A-Za-z0-9]|\.\d)/g; let c;
  while ((c = codes.exec(s))) {
    const start = c.index + c[1].length; const word = c[2];
    const term = CODE.test(word) ? g.byAbbr.get('Task code') : MILESTONE.test(word) ? g.byAbbr.get('M1-M6') : null;
    if (term && !hits.some((h) => start < h.end && start + word.length > h.start)) hits.push({ abbr: term.abbr, text: word, start, end: start + word.length });
  }
  return hits.sort((a, b) => a.start - b.start);
}

// ------------------------------------------------------------------------------------------------------------ the table
let cache = null; let cacheAt = 0;
const TTL_MS = 5 * 60 * 1000; // it changes rarely
const clearCache = () => { cache = null; };

async function allTerms() {
  if (cache && Date.now() - cacheAt < TTL_MS) return cache;
  cache = (await db.query('SELECT id, abbr, full_form, meaning, aliases, business_id FROM glossary_terms ORDER BY LOWER(abbr)')).rows;
  cacheAt = Date.now();
  return cache;
}

/** Leadership and department editors (of any business) may add and change terms. */
const mayEdit = (actor) => isLeader(actor) || !!actor.can?.('manage_businesses') || !!(actor.editorOf && actor.editorOf.size);

function clean(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.abbr !== undefined) { out.abbr = String(body.abbr || '').trim().slice(0, 40); if (!out.abbr) throw httpError(400, 'Write the short form'); }
  if (!partial || body.full_form !== undefined) { out.full_form = String(body.full_form || '').trim().slice(0, 300); if (!out.full_form) throw httpError(400, 'Write what it stands for'); }
  if (body.meaning !== undefined) out.meaning = String(body.meaning || '').trim().slice(0, 600);
  if (body.aliases !== undefined) out.aliases = (Array.isArray(body.aliases) ? body.aliases : String(body.aliases || '').split('|')).map((a) => String(a).trim().slice(0, 40)).filter(Boolean).slice(0, 12);
  return out;
}

async function list(actor) {
  const rows = await allTerms();
  return { terms: rows, can_edit: mayEdit(actor) };
}
async function create(actor, body) {
  if (!mayEdit(actor)) throw httpError(403, 'Only leadership and department editors can add short forms');
  const t = clean(body);
  try {
    const row = (await db.query(`INSERT INTO glossary_terms (abbr, full_form, meaning, aliases) VALUES ($1, $2, $3, $4) RETURNING id, abbr, full_form, meaning, aliases, business_id`,
      [t.abbr, t.full_form, t.meaning || '', t.aliases || []])).rows[0];
    clearCache(); return row;
  } catch (err) { if (err.code === '23505') throw httpError(409, `${t.abbr} is already in the list`); throw err; }
}
async function update(actor, id, body) {
  if (!mayEdit(actor)) throw httpError(403, 'Only leadership and department editors can change short forms');
  const t = clean(body, { partial: true });
  const keys = Object.keys(t); if (!keys.length) return { ok: true };
  try {
    const row = (await db.query(`UPDATE glossary_terms SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING id, abbr, full_form, meaning, aliases, business_id`, [id, ...keys.map((k) => t[k])])).rows[0];
    if (!row) throw httpError(404, 'Not found');
    clearCache(); return row;
  } catch (err) { if (err.code === '23505') throw httpError(409, 'That short form is already in the list'); throw err; }
}
async function remove(actor, id) {
  if (!mayEdit(actor)) throw httpError(403, 'Only leadership and department editors can remove short forms');
  const n = (await db.query('DELETE FROM glossary_terms WHERE id = $1', [id])).rowCount;
  if (!n) throw httpError(404, 'Not found');
  clearCache(); return { ok: true };
}

module.exports = { findTerms, compile, allTerms, list, create, update, remove, mayEdit, clearCache };

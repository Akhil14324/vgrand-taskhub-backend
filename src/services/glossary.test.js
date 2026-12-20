const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { findTerms, compile } = require('./glossary');

// The real list: data/glossary.csv (what migration 117 seeds), read here with a tiny splitter that handles its quotes.
function readCsv() {
  const text = fs.readFileSync(path.join(__dirname, '../../data/glossary.csv'), 'utf8');
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); cur = ''; if (row.some(Boolean)) rows.push(row); row = []; } else if (c !== '\r') cur += c;
  }
  return rows.slice(1).map((r) => ({ abbr: r[0], full_form: r[1], meaning: r[2], aliases: (r[3] || '').split('|').filter(Boolean) }));
}
const terms = readCsv();
const g = compile(terms);
const found = (t) => findTerms(t, g).map((h) => h.text);

test('the list has the 119 short forms of the review', () => assert.equal(terms.length, 119));
test('PESO licence for oxygen storage', () => assert.deepEqual(found('PESO licence for oxygen storage'), ['PESO']));
test('Fire NOC (final)', () => assert.deepEqual(found('Fire NOC (final)'), ['NOC']));
test('AERB layout', () => assert.deepEqual(found('AERB layout'), ['AERB']));
test('FS link', () => assert.deepEqual(found('FS link'), ['FS']));
test('C12.07 waits for M1', () => assert.deepEqual(found('C12.07 waits for M1'), ['C12.07', 'M1']));
test('capital keys need capitals; lower-case keys match in any case', () => {
  assert.deepEqual(found('the noc and Float'), ['Float']);
  assert.deepEqual(found('casualty and ER'), ['casualty', 'ER']);
});
test('single letters and parts of words are never terms', () => {
  assert.deepEqual(found('A new plan for Ottawa'), []);
  assert.deepEqual(found('OTHER, SOFT, ITEM'), []);
});
test('the longest key wins and an alias finds its term', () => {
  const t = findTerms('DPR loan and DPR, also Aarogyasri', g);
  assert.deepEqual(t.map((h) => [h.text, h.abbr]), [['DPR loan', 'DPR loan'], ['DPR', 'DPR'], ['Aarogyasri', 'NTR Vaidya Seva']]);
});
test('no terms, no hits', () => assert.deepEqual(findTerms('PESO', []), []));

const test = require('node:test');
const assert = require('node:assert/strict');
const { chunkSegments, chunkPrefix, estimateTokens } = require('./chunk');

const prefix = chunkPrefix({ name: 'Bharath quote.pdf', path: 'Hospital Related / Quotes', vendor: 'Bharath', date: '2026-11-02' });

test('every chunk starts with the File / Folder / Vendor / Date line', () => {
  assert.equal(prefix, 'File: Bharath quote.pdf | Folder: Hospital Related / Quotes | Vendor: Bharath | Date: 2026-11-02');
  const chunks = chunkSegments([{ text: 'Oxygen pipeline, 40 outlets.', meta: { page: 1 } }], { prefix });
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].text.startsWith(`${prefix}\n`));
  assert.deepEqual(chunks[0].meta, { page: 1 });
});

test('a long table is cut between rows, never inside one, and each part repeats the header', () => {
  const rows = Array.from({ length: 400 }, (_, i) => `| Item ${i + 1} | Medical gas outlet type ${i + 1} with brass fittings | ${i * 1000 + 757088} |`);
  const text = ['Sheet: BOQ (rows 1-401)', '| Item | Description | Amount |', '| --- | --- | --- |', ...rows].join('\n');
  const chunks = chunkSegments([{ text, meta: { sheet: 'BOQ' } }], { prefix, maxTokens: 800 });
  assert.ok(chunks.length > 1);
  const seen = [];
  for (const c of chunks) {
    assert.ok(estimateTokens(c.text) <= 850, 'chunks stay near the budget');
    const lines = c.text.split('\n').slice(1);
    const tableLines = lines.filter((l) => l.startsWith('|'));
    assert.ok(tableLines.length >= 3 && tableLines[0] === '| Item | Description | Amount |' && tableLines[1] === '| --- | --- | --- |', 'header repeated');
    for (const l of tableLines.slice(2)) { assert.match(l, /^\| Item \d+ \| Medical gas outlet type \d+ with brass fittings \| \d+ \|$/, 'row whole'); seen.push(l); }
    assert.deepEqual(c.meta, { sheet: 'BOQ' });
  }
  assert.equal(seen.length, 400, 'every row appears exactly once');
  assert.equal(new Set(seen).size, 400);
});

test('prose is split near 800 tokens with about 100 tokens of overlap', () => {
  const para = (n) => `Paragraph ${n}. ${'The vendor confirms delivery within six weeks of the purchase order. '.repeat(8)}`.trim();
  const text = Array.from({ length: 40 }, (_, i) => para(i + 1)).join('\n');
  const chunks = chunkSegments([{ text, meta: {} }], { prefix });
  assert.ok(chunks.length >= 4);
  for (let i = 1; i < chunks.length; i += 1) {
    const firstLine = chunks[i].text.split('\n')[1];
    assert.ok(chunks[i - 1].text.endsWith(firstLine), 'a chunk begins with the end of the previous one');
    assert.ok(firstLine.length <= 420, 'the overlap is about 100 tokens');
  }
});

test('a single line longer than the budget is cut at a sentence, not mid-word', () => {
  const long = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} says something exact.`).join(' ');
  const chunks = chunkSegments([{ text: long, meta: {} }], { prefix });
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.match(c.text.split('\n')[1], /\.$/);
});

test('chunks never cross a segment, so page and sheet stay true', () => {
  const chunks = chunkSegments([{ text: 'Page one text', meta: { page: 1 } }, { text: 'Page two text', meta: { page: 2 } }], { prefix });
  assert.deepEqual(chunks.map((c) => c.meta.page), [1, 2]);
});

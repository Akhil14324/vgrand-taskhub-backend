const test = require('node:test');
const assert = require('node:assert/strict');
const { methodFor, skipReason, htmlToText, withTableRules, readPdf } = require('./extract');
const { cleanClassification } = require('./classify');
const { knowledgeConfig, costOf, DEFAULT_FOLDERS } = require('./config');
const { dayFrom, partOf } = require('./tools');

test('files are read by type, Google Docs / Sheets / Slides included; anything else is skipped with a reason', () => {
  assert.equal(methodFor({ name: 'q.pdf', mime_type: 'application/pdf' }), 'pdf');
  assert.equal(methodFor({ name: 'boq.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx');
  assert.equal(methodFor({ name: 'a.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'docx');
  assert.equal(methodFor({ name: 'IMG_1.JPG', mime_type: 'image/jpeg' }), 'image');
  assert.equal(methodFor({ name: 'n.md', mime_type: 'text/markdown' }), 'text');
  assert.equal(methodFor({ name: 'x', mime_type: 'application/vnd.google-apps.document' }), 'gdoc');
  assert.equal(methodFor({ name: 'x', mime_type: 'application/vnd.google-apps.spreadsheet' }), 'gsheet');
  assert.equal(methodFor({ name: 'x', mime_type: 'application/vnd.google-apps.presentation' }), 'gslides');
  assert.equal(methodFor({ name: 'a.dwg', mime_type: 'application/acad' }), null);
  assert.match(skipReason({ name: 'a.dwg', mime_type: 'application/acad' }, 1e6), /Not a type/);
  assert.match(skipReason({ name: 'big.pdf', mime_type: 'application/pdf', size_bytes: 30 * 1048576 }, 25 * 1048576), /Bigger than 25 MB/);
  assert.equal(skipReason({ name: 'ok.pdf', mime_type: 'application/pdf', size_bytes: 1000 }, 25 * 1048576), null);
});

test('Word tables become Markdown rows with a header rule', () => {
  const text = withTableRules(htmlToText('<p>Quote</p><table><tr><td>Item</td><td>Amount</td></tr><tr><td>Lift</td><td>Rs 12,00,000 + GST</td></tr></table>'));
  assert.equal(text, 'Quote\n\n| Item | Amount |\n| --- | --- |\n| Lift | Rs 12,00,000 + GST |');
});

test('Word cells that hold paragraphs stay on one row', () => {
  assert.equal(withTableRules(htmlToText('<table><tr><td><p>Item</p></td><td><p>Amount</p></td></tr><tr><td><p>Lift</p></td><td><p>Rs 5</p></td></tr></table>')), '| Item | Amount |\n| --- | --- |\n| Lift | Rs 5 |');
});

test('classification is made safe: unknown kinds become other, bad dates are dropped', () => {
  const c = cleanClassification({ kind: 'Quotation', vendor: ' KONE ', doc_date: '2026-13-45', summary: 'x'.repeat(2000), amounts: ['Rs 1', 2] });
  assert.equal(c.kind, 'quotation');
  assert.equal(c.vendor, 'KONE');
  assert.equal(c.doc_date, null);
  assert.equal(c.summary.length, 1200);
  assert.deepEqual(c.amounts, ['Rs 1', '2']);
  assert.equal(cleanClassification({ kind: 'invoice' }).kind, 'other');
});

test('the feature is off without the key and on with it; default folders are the two hospital folders', () => {
  const off = knowledgeConfig({});
  assert.equal(off.enabled, false);
  assert.deepEqual(off.missing, ['GOOGLE_DRIVE_SA_JSON']);
  assert.deepEqual(off.folders, DEFAULT_FOLDERS);
  assert.equal(off.businessMatch, '%health%care%');
  assert.equal(off.syncMinutes, 20);
  assert.equal(off.visionMaxPerRun, 40);
  assert.equal(off.maxFileMb, 25);
  assert.equal(knowledgeConfig({ GOOGLE_DRIVE_SA_JSON: '{}' }).enabled, true);
  assert.equal(knowledgeConfig({ GOOGLE_DRIVE_SA_JSON: '{}', KNOWLEDGE_ENABLED: 'false' }).enabled, false);
  assert.deepEqual(knowledgeConfig({ GOOGLE_DRIVE_SA_JSON: '{}', KNOWLEDGE_FOLDERS: 'a, b' }).folders, ['a', 'b']);
});

test('cost: per 1M tokens, with prices from the environment', () => {
  assert.equal(costOf('embed', 1_000_000, 0, {}), 0.02);
  assert.equal(costOf('chat', 1_000_000, 1_000_000, {}), 0.75);
  assert.equal(costOf('chat', 1_000_000, 0, { OPENAI_PRICE_CHAT_IN: '2.5' }), 2.5);
});

test('list_documents dates and open_document parts', () => {
  assert.equal(dayFrom('30', new Date('2026-12-20T00:00:00Z')), '2026-11-20');
  assert.equal(dayFrom('2026-01-05'), '2026-01-05');
  assert.equal(dayFrom('soon'), null);
  const text = 'a'.repeat(100000);
  assert.equal(partOf(text, 1).parts, 3);
  assert.equal(partOf(text, 3).text.length, 100000 - 2 * 48000);
  assert.equal(partOf(text, 99).part, 3);
});

function tinyPdf(pages) {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}]/Count ${pages.length}>>`];
  pages.forEach((text, i) => {
    const body = text ? `BT /F1 11 Tf 14 TL 40 740 Td ${text.split('\n').map((l) => `(${l}) Tj T*`).join(' ')} ET` : '';
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${4 + i * 2} 0 R/Resources<</Font<</F1 ${3 + pages.length * 2} 0 R>>>>>>`, `<</Length ${body.length}>>\nstream\n${body}\nendstream`);
  });
  objs.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

test('a PDF is read page by page from a Node Buffer (the bundled pdf.js needs a plain Uint8Array on Node 22)', async () => {
  const pages = await readPdf(tinyPdf(['Quotation\nTotal Rs 7,57,088 incl GST', '']));
  assert.equal(pages.length, 2);
  assert.match(pages[0], /Quotation\s+Total Rs 7,57,088 incl GST/);
  assert.equal(pages[1], '');
});

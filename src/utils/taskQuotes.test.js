const test = require('node:test');
const assert = require('node:assert');
const { parseAmount, cleanQuote, cleanDecision, cleanChoice, summarize } = require('./taskQuotes');

test('parseAmount reads rupees, lakh, crore and GST wording', () => {
  assert.deepStrictEqual(parseAmount('Rs 7,57,088 incl GST'), { rupees: 757088, gst: true });
  assert.deepStrictEqual(parseAmount('Rs 60.6 lakh before GST'), { rupees: 6060000, gst: false });
  assert.deepStrictEqual(parseAmount('Rs 1.38 crore incl GST'), { rupees: 13800000, gst: true });
  assert.deepStrictEqual(parseAmount('to be sent'), { rupees: null, gst: null });
});

test('cleanQuote needs a vendor and what is quoted, and keeps what it was given', () => {
  assert.ok(cleanQuote({ title: 'Pipes' }).error);
  assert.ok(cleanQuote({ vendor_name: 'Bharath' }).error);
  const { value } = cleanQuote({ vendor_name: 'Bharath', title: 'Gas pipeline', amount_text: 'Rs 4.5 lakh incl GST', quote_date: '2026-12-01' });
  assert.strictEqual(value.amount_rupees, 450000);
  assert.strictEqual(value.gst_included, true);
  assert.strictEqual(value.status, undefined);
});

test('cleanQuote refuses bad dates and direct selection', () => {
  const base = { vendor_name: 'A', title: 'B' };
  assert.ok(cleanQuote({ ...base, valid_until: '2026-02-30' }).error);
  assert.ok(cleanQuote({ ...base, status: 'selected' }).error);
  assert.ok(cleanQuote({ ...base, status: 'maybe' }).error);
  assert.ok(cleanQuote({ ...base, amount_rupees: -5 }).error);
  assert.strictEqual(cleanQuote({ ...base, status: 'shortlisted' }).value.status, 'shortlisted');
});

test('a selected quote cannot be moved to another status until it is unselected', () => {
  const prev = { vendor_name: 'A', title: 'B', status: 'selected' };
  assert.ok(cleanQuote({ status: 'rejected' }, prev).error);
});

test('cleanDecision keeps unique options; cleanChoice needs an option and a reason', () => {
  assert.ok(cleanDecision({ question: ' ' }).error);
  const { value } = cleanDecision({ question: 'Outlet type?', options: ['British', 'German DIN', 'British', ''] });
  assert.deepStrictEqual(value.options, ['British', 'German DIN']);
  assert.ok(cleanChoice({ chosen: 'French', reason: 'x' }, value).error);
  assert.ok(cleanChoice({ chosen: 'British' }, value).error);
  assert.deepStrictEqual(cleanChoice({ chosen: 'British', reason: 'Standard here' }, value).value, { chosen: 'British', reason: 'Standard here' });
});

test('summarize counts quotes by status and open decisions', () => {
  const s = summarize([{ status: 'received' }, { status: 'awaited' }, { status: 'awaited' }], [{ status: 'open' }, { status: 'decided' }, { status: 'reopened' }]);
  assert.strictEqual(s.quotes.awaited, 2);
  assert.strictEqual(s.quotes.total, 3);
  assert.strictEqual(s.open_decisions, 2);
});

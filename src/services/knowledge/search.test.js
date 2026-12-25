const test = require('node:test');
const assert = require('node:assert/strict');
const { rrf, searchWords, tsQueryText, stripPrefix } = require('./search');
const { accessSql, canSee, visibility } = require('./access');

test('reciprocal rank fusion puts what several lists agree on first', () => {
  const merged = rrf([[10, 20, 30], [30, 10, 40], [50, 30]]);
  assert.deepEqual(merged.map((m) => m.id), [30, 10, 50, 20, 40]);
  assert.ok(merged[0].score > merged[1].score);
  assert.deepEqual(rrf([]), []);
});

test('search words drop filler and keep names, numbers and Telugu', () => {
  assert.deepEqual(searchWords('What did KONE quote for the lifts and does it include a bed lift?'), ['kone', 'quote', 'lifts', 'bed', 'lift']);
  assert.deepEqual(searchWords('G8 బెడ్లు'), ['g8', 'బెడ్లు']);
  assert.equal(tsQueryText(['lifts', 'kone', 'g8']), 'lift:* | kone:* | g8');
});

test('a chunk is shown without its File line', () => {
  assert.equal(stripPrefix('File: a.pdf | Folder: x | Vendor: y | Date: z\nBody text'), 'Body text');
});

test('a person without the hospital business gets no hospital files', () => {
  const hospital = 7;
  const member = { role: 'user', global: null, memberships: new Map([[hospital, 'member']]) };
  const outsider = { role: 'user', global: null, memberships: new Map([[3, 'member']]) };
  const leader = { role: 'admin', global: 3, memberships: new Map() };
  const owner = { role: 'super_admin', global: 0, memberships: new Map() };
  assert.equal(canSee(member, hospital), true);
  assert.equal(canSee(outsider, hospital), false);
  assert.equal(canSee(outsider, null), false);
  assert.equal(canSee(leader, hospital), true);
  assert.equal(canSee(owner, null), true);
  const params = [];
  const sql = accessSql(outsider, params);
  assert.deepEqual(params, [false, [3]]);
  assert.match(sql, /\$1::boolean\) OR f\.business_id = ANY\(\$2::int\[\]\)/);
  assert.deepEqual(visibility(owner), { all: true, ids: [] });
});

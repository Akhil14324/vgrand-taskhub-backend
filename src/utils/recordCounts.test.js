const test = require('node:test');
const assert = require('node:assert');
const { countsFor } = require('./recordCounts');

test('7 and 30 day counts match the rows', () => {
  const row = (day, status, open = 0) => ({ day, status, items: [...Array(open).fill({ done: false }), { done: true }] });
  const rows = [row('2027-03-10', 'sent', 2), row('2027-03-04', 'missed', 1), row('2027-03-03', 'sent'), row('2027-01-01', 'missed')];
  assert.deepEqual(countsFor(rows, '2027-03-10', 7), { sent: 1, missed: 1, not_finished: 3 });
  assert.deepEqual(countsFor(rows, '2027-03-10', 30), { sent: 2, missed: 1, not_finished: 3 });
});

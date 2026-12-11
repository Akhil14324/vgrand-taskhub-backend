const test = require('node:test');
const assert = require('node:assert');
const i = require('./todoInput');

test('parseDate keeps only YYYY-MM-DD', () => {
  assert.strictEqual(i.parseDate('2026-12-05T10:00:00Z'), '2026-12-05');
  assert.strictEqual(i.parseDate('5 Dec'), null);
  assert.strictEqual(i.parseDate(''), null);
});
test('parseTime is HH:MM, 24 hours', () => {
  assert.strictEqual(i.parseTime('7:05'), '07:05');
  assert.strictEqual(i.parseTime('24:00'), null);
  assert.strictEqual(i.parseTime('9'), null);
});
test('parsePriority is 1 to 4, else the fallback; parseDuration is 1 to 14400 minutes or null', () => {
  assert.strictEqual(i.parsePriority(2), 2);
  assert.strictEqual(i.parsePriority(0), 4);
  assert.strictEqual(i.parsePriority('x', 3), 3);
  assert.strictEqual(i.parseDuration('90'), 90);
  assert.strictEqual(i.parseDuration(0), null);
  assert.strictEqual(i.parseDuration(14401), null);
  assert.strictEqual(i.parseDuration(''), null);
});
test('parseOffsets keeps the known reminder offsets, sorted, once each', () => {
  assert.deepStrictEqual(i.parseOffsets([60, 5, 60, 7]), [5, 60]);
  assert.deepStrictEqual(i.parseOffsets('x'), []);
});
test('parseReminder needs both date and time, and falls back to the current values', () => {
  assert.deepStrictEqual(i.parseReminder({ remind_date: '2026-12-01' }), { date: null, time: null, repeat: null });
  assert.deepStrictEqual(i.parseReminder({ remind_date: '2026-12-01', remind_time: '9:00', remind_repeat: 'weekly' }), { date: '2026-12-01', time: '09:00', repeat: 'weekly' });
  assert.deepStrictEqual(i.parseReminder({}, { remind_date: '2026-12-02', remind_time: '08:00', remind_repeat: 'x' }), { date: '2026-12-02', time: '08:00', repeat: 'x' });
  assert.strictEqual(i.parseReminder({ remind_date: '2026-12-01', remind_time: '9:00', remind_repeat: 'yearly' }).repeat, null);
});

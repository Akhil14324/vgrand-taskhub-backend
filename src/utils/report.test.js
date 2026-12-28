const test = require('node:test');
const assert = require('node:assert');
const { cleanReportSettings, nowIn, countsOn, dueNotices } = require('./report');

const on = cleanReportSettings({ enabled: true, start_date: '2026-12-28' });
const at = (date, hhmm) => ({ date, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });

test('defaults are off and junk falls back', () => {
  const s = cleanReportSettings({ enabled: 'yes', lock_time: '25:00', working_days: [], followup_after_days: 99, exempt_user_ids: ['3', 'x', 3] });
  assert.equal(s.enabled, false);
  assert.equal(s.lock_time, '22:00');
  assert.deepEqual(s.working_days, [1, 2, 3, 4, 5, 6]);
  assert.equal(s.followup_after_days, 2);
  assert.deepEqual(s.exempt_user_ids, [3]);
});

test('the clock is read in Asia/Kolkata', () => {
  assert.deepEqual(nowIn(new Date('2026-12-27T19:00:00Z'), 'Asia/Kolkata'), { date: '2026-12-28', minutes: 30 });
});

test('nothing counts while off, before the start date or on Sunday', () => {
  assert.equal(countsOn('2026-12-28', cleanReportSettings({})), false);
  assert.equal(countsOn('2026-12-26', on), false);
  assert.equal(countsOn('2027-01-03', on), false); // Sunday
  assert.equal(countsOn('2027-01-02', on), true); // Saturday
  assert.deepEqual(dueNotices(at('2027-01-03', '22:30'), on), { remind: [], manager: false });
});

test('reminders at 20:00 and 21:15, managers at 22:05', () => {
  const day = '2026-12-28';
  assert.deepEqual(dueNotices(at(day, '19:59'), on).remind, []);
  assert.deepEqual(dueNotices(at(day, '20:00'), on).remind, ['20:00']);
  assert.deepEqual(dueNotices(at(day, '21:15'), on).remind, ['20:00', '21:15']);
  assert.deepEqual(dueNotices(at(day, '22:00'), on), { remind: [], manager: false });
  assert.deepEqual(dueNotices(at(day, '22:05'), on), { remind: [], manager: true });
});

test('the lock: that day from lock_time and every earlier one; later days stay open; nobody reopens', () => {
  const { isLocked, lockedDays, canReopen } = require('./report');
  assert.equal(isLocked('2026-12-28', at('2026-12-28', '21:59'), on), false);
  assert.equal(isLocked('2026-12-28', at('2026-12-28', '22:00'), on), true);
  assert.equal(isLocked('2026-12-27', at('2026-12-28', '09:00'), on), true);
  assert.equal(isLocked('2026-12-29', at('2026-12-28', '23:00'), on), false);
  assert.equal(isLocked('2026-12-28', at('2026-12-28', '21:00'), { ...on, lock_time: '21:00' }), true);
  assert.equal(isLocked('2026-12-27', at('2026-12-28', '09:00'), cleanReportSettings({})), false);
  assert.equal(canReopen(), false);
  assert.deepEqual(lockedDays(at('2027-01-04', '09:00'), on), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});

const test = require('node:test');
const assert = require('node:assert');
const { workingDaysSince } = require('./followup');
const { cleanReportSettings } = require('./report');

const s = cleanReportSettings({});

test('days of silence are counted in working days', () => {
  assert.equal(workingDaysSince('2027-02-01', '2027-02-01', s), 0);
  assert.equal(workingDaysSince('2027-02-01', '2027-02-03', s), 2); // Monday -> Wednesday
  assert.equal(workingDaysSince('2027-02-05', '2027-02-08', s), 2); // Friday -> Monday, Sunday not counted
});

/** "No action" rules (daily accountability). Pure. */
const { isWorkingDay } = require('./report');

/** Working days after `since`, up to and including `today`. */
function workingDaysSince(since, today, s) {
  let n = 0;
  for (const d = new Date(`${since}T00:00:00Z`); n < 60;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const ymd = d.toISOString().slice(0, 10);
    if (ymd > today) break;
    if (isWorkingDay(ymd, s)) n += 1;
  }
  return n;
}

module.exports = { workingDaysSince };

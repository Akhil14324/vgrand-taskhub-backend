const db = require('../db');
const { APP_TIMEZONE } = require('../utils/recurrence');
const { refreshPerson } = require('../services/focusSlots');

/**
 * Each person's top three (migration 109): every 10 minutes between 07:00 and 21:00 the three of everyone with open
 * work given to them is worked out again (services/focusSlots.js). Finishing a task or sending it for review already
 * does this at once for its owner; the job catches what changes with time alone: a start date that arrives, a pause
 * that ends, a vendor follow-up that falls due, yesterday's carried work. Whoever gets a new task in their three is
 * told once a day at most.
 */
const INTERVAL_MS = 10 * 60 * 1000;
const FROM_HOUR = 7;
const TO_HOUR = 21;

async function run({ force = false } = {}) {
  try {
    const hour = (await db.query('SELECT EXTRACT(HOUR FROM NOW() AT TIME ZONE $1)::int AS h', [APP_TIMEZONE])).rows[0].h;
    if (!force && (hour < FROM_HOUR || hour >= TO_HOUR)) return { people: 0, notified: 0 };
    const list = (await db.query(
      `SELECT DISTINCT t.assignee_id AS id
         FROM todos t JOIN users u ON u.id = t.assignee_id AND u.status IS DISTINCT FROM 'inactive'
        WHERE NOT t.is_done
        LIMIT 1000`
    )).rows;
    let notified = 0;
    for (const p of list) {
      const out = await refreshPerson(p.id).catch((err) => {
        console.error('[focusQueue] person', p.id, err.message);
        return { notified: 0 };
      });
      notified += out.notified;
    }
    await db.query("DELETE FROM focus_notices WHERE day < CURRENT_DATE - 7").catch(() => {});
    return { people: list.length, notified };
  } catch (err) {
    console.error('[focusQueue] failed:', err.message);
    return { people: 0, notified: 0 };
  }
}

function scheduleFocusQueue() {
  setTimeout(run, 4 * 60 * 1000);
  setInterval(run, INTERVAL_MS);
}

module.exports = { scheduleFocusQueue, run };

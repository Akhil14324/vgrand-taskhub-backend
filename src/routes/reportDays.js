const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { monitorablePeople } = require('../services/monitor');
const { nowIn } = require('../utils/report');
const { countsFor } = require('../utils/recordCounts');

/**
 * A person's daily record: each day as sent or missed, with what was not finished and why.
 *   GET /api/report-days?user_id&from&to   your own, or someone below you (default: the last 30 days)
 *   -> { person, days: [{ date, status, submitted_at, filled_late, items }], counts: { 7: {...}, 30: {...} } }
 */
const router = express.Router();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

router.get('/', authenticate, async (req, res, next) => {
  try {
    const targetId = parseInt(req.query.user_id, 10) || req.user.id;
    let person = null;
    if (targetId !== req.user.id) {
      const { people } = await monitorablePeople(req.user.id);
      person = people.find((p) => p.id === targetId);
      if (!person) return res.status(404).json({ error: 'You can only see the record of people below you' });
    }
    const today = nowIn().date;
    const to = DATE.test(req.query.to || '') ? req.query.to : today;
    const from = DATE.test(req.query.from || '') ? req.query.from : shift(to, -29);
    if (from > to || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 92 * 86400000) {
      return res.status(400).json({ error: 'Ask for at most three months' });
    }
    const low = from < shift(today, -29) ? from : shift(today, -29);
    const [days, items] = await Promise.all([
      db.query(
        `SELECT day::text AS day, status, submitted_at, filled_late FROM daily_report_days
          WHERE user_id = $1 AND day BETWEEN $2::date AND $3::date ORDER BY day DESC`, [targetId, low, today]),
      db.query(
        `SELECT day::text AS day, todo_id, text, done, reason, next_step, carried_days FROM daily_report_items
          WHERE user_id = $1 AND day BETWEEN $2::date AND $3::date ORDER BY done, id`, [targetId, low, today]),
    ]);
    const rows = days.rows.map((d) => ({ ...d, items: items.rows.filter((i) => i.day === d.day).map(({ day, ...i }) => i) }));
    res.json({
      person: person ? { id: person.id, name: person.name } : null,
      days: rows.filter((r) => r.day >= from && r.day <= to).map(({ day, ...r }) => ({ date: day, ...r })),
      counts: { 7: countsFor(rows, today, 7), 30: countsFor(rows, today, 30) },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

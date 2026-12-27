const db = require('../db');
const { cleanReportSettings } = require('../utils/report');

async function loadReportSettings(q = db) {
  const row = (await q.query('SELECT settings FROM report_settings WHERE id = 1')).rows[0];
  return cleanReportSettings(row?.settings);
}

/**
 * Who must send a report for `day`: active people placed in a business or the organisation. Not the owner or
 * Superadmin logins, the Chairman (org_level 1), the demo business, anyone exempted, or anyone resting that day.
 */
async function requiredPeople(day, settings, q = db) {
  return (await q.query(
    `SELECT u.id, u.name FROM users u
      WHERE u.status <> 'inactive'
        AND LOWER(COALESCE(u.username, '')) NOT IN ('owner', 'superadmin')
        AND u.org_level IS DISTINCT FROM 1
        AND (u.org_level IS NOT NULL OR EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = u.id))
        AND NOT EXISTS (SELECT 1 FROM user_businesses ub JOIN businesses b ON b.id = ub.business_id
                         WHERE ub.user_id = u.id AND b.name = 'TaskHub Demo')
        AND NOT (u.id = ANY($2::int[]))
        AND NOT EXISTS (SELECT 1 FROM streak_rests r WHERE r.user_id = u.id AND r.day = $1::date)
      ORDER BY u.name`,
    [day, settings.exempt_user_ids]
  )).rows;
}

/** Ids of those who have already sent their Timebox for `day`. */
async function sentOn(day, q = db) {
  return new Set((await q.query('SELECT user_id FROM timeboxes WHERE box_date = $1::date AND submitted_at IS NOT NULL', [day])).rows.map((r) => r.user_id));
}

module.exports = { loadReportSettings, requiredPeople, sentOn };

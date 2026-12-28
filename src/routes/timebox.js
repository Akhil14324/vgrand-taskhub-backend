const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { monitorablePeople } = require('../services/monitor');
const { emitToUsers } = require('../utils/notify');
const { cleanBox, statusOf, summarize, editable, sendProblem } = require('../utils/timebox');
const { applyReasons } = require('../utils/unfinished');
const { countsOn, isLocked, nowIn, minutesOf } = require('../utils/report');
const { loadReportSettings, itemsFor, storedItems, saveItems, carryIntoBox, carriedOn } = require('../services/report');
const { logEvent } = require('../services/todoTimeline');
const { plateFor } = require('../services/ownership');
const { cleanReport, SYSTEM_PROMPT } = require('../utils/dayReport');
const { chatJSON } = require('../utils/openai');

/**
 * /api/timebox: the Timebox planner (migration 058). One box per person per day.
 *   GET  /day/:date?user_id=     a box (mine, or a sent one of someone below me)
 *   PUT  /day/:date              { priorities, brain_dump, blocks, reflection }  save my box (not once it is sent)
 *   POST /day/:date/send         send it: locked, and now readable by the people above me
 *   POST /day/:date/move         { to }  correct the day of my whole box (a sent one stays sent), to an empty day in the last week
 *   GET  /days?user_id=&from=&to= the status of each day in a range (the date strip)
 *   GET  /team?date=             everyone below me: who planned, who sent, and the numbers
 * "Above" is the Team monitor's rule (services/monitor.js): leadership sees everyone below them, a business head the
 * people below them in the businesses they head. A box nobody has sent shows only its status, never its contents.
 */
const router = express.Router();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const int = (v) => (Number.isInteger(v) ? v : parseInt(v, 10) || null);

function dateParam(req, res) {
  const d = String(req.params.date || req.query.date || '');
  if (d === 'today' || !d) return nowIn().date;
  if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) { res.status(400).json({ error: 'Use a date like 2026-10-31' }); return null; }
  return d;
}

const loadBox = async (userId, date) => (await db.query('SELECT * FROM timeboxes WHERE user_id = $1 AND box_date = $2::date', [userId, date])).rows[0] || null;

const seenBy = async (boxId) => (await db.query(
  `SELECT v.viewer_id AS id, u.name, u.profile_picture, v.seen_at FROM timebox_views v JOIN users u ON u.id = v.viewer_id
   WHERE v.timebox_id = $1 ORDER BY v.seen_at`, [boxId]
)).rows;

/** The person `targetId` if the viewer sits above them, else null. */
async function below(viewerId, targetId) {
  const { people } = await monitorablePeople(viewerId);
  return people.find((p) => p.id === targetId) || null;
}

/** People who sit above `userId` (who can read their sent box). */
async function above(userId) {
  const rows = (await db.query("SELECT id FROM users WHERE status <> 'inactive' AND id <> $1", [userId])).rows;
  const out = [];
  for (const { id } of rows) {
    const { people } = await monitorablePeople(id);
    if (people.some((p) => p.id === userId)) out.push(id);
  }
  return out;
}

/** Has the daily lock passed for `date`? (Never while accountability is off.) */
const lockedNow = async (date) => isLocked(date, nowIn(), await loadReportSettings());
const LOCKED = 'This day is locked';

function shape(row, date, today, { mine, locked = false }) {
  const empty = { priorities: [], brain_dump: [], blocks: [], reflection: '' };
  const box = row ? { priorities: row.priorities, brain_dump: row.brain_dump, blocks: row.blocks, reflection: row.reflection } : empty;
  return {
    date,
    status: statusOf(row),
    submitted_at: row?.submitted_at || null,
    updated_at: row?.updated_at || null,
    can_edit: mine && editable(date, today, row, { locked }),
    can_send: mine && !sendProblem(date, today, row, { locked }),
    summary: summarize(row),
    box,
    // The people above read the report with the box, once it is sent.
    report: mine || row?.submitted_at ? row?.report || null : null,
  };
}

/**
 * The daily accountability part of the owner's day, when it is on: `needs_reason` while the report is unsent (the
 * unfinished items, with what to pre-fill), `items` once it is sent or locked, `lock_time`, `locked` and, on the day
 * itself, `seconds_to_lock`. Nothing is added while accountability is off.
 */
async function accountability(userId, date, today, row) {
  const settings = await loadReportSettings();
  if (!settings.enabled) return {};
  const now = nowIn();
  const locked = isLocked(date, now, settings);
  const out = {
    lock_time: settings.lock_time,
    locked,
    carried: await carriedOn(userId, date),
    can_edit: editable(date, today, row, { locked }),
    can_send: !sendProblem(date, today, row, { locked }),
  };
  if (date === now.date && !locked) out.seconds_to_lock = (minutesOf(settings.lock_time) - now.minutes) * 60;
  if (row?.submitted_at || locked) return { ...out, items: await storedItems(userId, date), needs_reason: [] };
  if (date > today || !countsOn(date, settings)) return { ...out, needs_reason: [] };
  const items = await itemsFor(userId, date, row);
  return {
    ...out,
    // Today only: what is on their plate, to be picked up or put off with a reason.
    ...(date === now.date ? { plate: await plateFor(userId, date, row) } : {}),
    needs_reason: items.filter((i) => !i.done),
    done_count: items.filter((i) => i.done).length,
    can_send: !sendProblem(date, today, row, { items: items.length }),
  };
}

router.get('/day/:date', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    const today = nowIn().date;
    const targetId = int(req.query.user_id) || req.user.id;
    if (targetId === req.user.id) {
      // The first read of a working day's box brings the last day's unfinished items into it.
      const row = await carryIntoBox(req.user.id, date, await loadBox(req.user.id, date), await loadReportSettings());
      const out = { ...shape(row, date, today, { mine: true }), mine: true, seen_by: row?.submitted_at ? await seenBy(row.id) : [] };
      return res.json({ ...out, ...(await accountability(req.user.id, date, today, row)) });
    }
    const person = await below(req.user.id, targetId);
    if (!person) return res.status(404).json({ error: 'You can only see the timeboxes of people below you' });
    const row = await loadBox(targetId, date);
    const out = shape(row, date, today, { mine: false });
    if (!row?.submitted_at) return res.json({ ...out, mine: false, person, box: null, summary: null });
    await db.query('INSERT INTO timebox_views (timebox_id, viewer_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, req.user.id]);
    res.json({ ...out, mine: false, person, items: await storedItems(targetId, date) });
  } catch (err) {
    next(err);
  }
});

router.put('/day/:date', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    const today = nowIn().date;
    const existing = await loadBox(req.user.id, date);
    if (existing?.submitted_at) return res.status(409).json({ error: 'This timebox was sent, so it cannot be changed' });
    if (await lockedNow(date)) return res.status(409).json({ error: LOCKED });
    if (!editable(date, today, existing)) return res.status(400).json({ error: 'You can plan from yesterday to two weeks ahead' });
    const { box, errors } = cleanBox(req.body || {});
    const row = (await db.query(
      `INSERT INTO timeboxes (user_id, box_date, priorities, brain_dump, blocks, reflection)
       VALUES ($1, $2::date, $3, $4, $5, $6)
       ON CONFLICT (user_id, box_date) DO UPDATE
         SET priorities = EXCLUDED.priorities, brain_dump = EXCLUDED.brain_dump, blocks = EXCLUDED.blocks,
             reflection = EXCLUDED.reflection, updated_at = NOW()
         WHERE timeboxes.submitted_at IS NULL
       RETURNING *`,
      [req.user.id, date, JSON.stringify(box.priorities), JSON.stringify(box.brain_dump), JSON.stringify(box.blocks), box.reflection]
    )).rows[0];
    if (!row) return res.status(409).json({ error: 'This timebox was sent, so it cannot be changed' });
    emitToUsers([req.user.id], 'timebox:changed', { date });
    res.json({ ...shape(row, date, today, { mine: true }), mine: true, seen_by: [], warnings: errors, ...(await accountability(req.user.id, date, today, row)) });
  } catch (err) {
    next(err);
  }
});

// POST /api/timebox/day/:date/own { todo_id, stance: 'own' | 'not_today', note }: "on my plate today" or why not.
router.post('/day/:date/own', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    const settings = await loadReportSettings();
    const now = nowIn();
    if (!countsOn(date, settings) || date !== now.date) return res.status(400).json({ error: 'This is only for today, on a working day' });
    if (isLocked(date, now, settings)) return res.status(409).json({ error: LOCKED });
    const stance = req.body?.stance;
    if (!['own', 'not_today'].includes(stance)) return res.status(400).json({ error: 'Say whether you will do it today' });
    const note = String(req.body?.note || '').trim().slice(0, 1000);
    if (stance === 'not_today' && note.length < 3) return res.status(400).json({ error: 'Say why it is not for today' });
    const box = await loadBox(req.user.id, date);
    if (box?.submitted_at) return res.status(409).json({ error: 'Today\'s report is already sent' });
    const item = (await plateFor(req.user.id, date, box)).find((x) => x.todo_id === int(req.body?.todo_id));
    if (!item) return res.status(404).json({ error: 'That task is not on your plate today' });
    await db.query(
      `INSERT INTO daily_ownership (user_id, day, todo_id, stance, note) VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT (user_id, day, todo_id) DO UPDATE SET stance = EXCLUDED.stance, note = EXCLUDED.note, at = NOW()`,
      [req.user.id, date, item.todo_id, stance, stance === 'own' ? null : note]);
    await logEvent({ todoId: item.todo_id, userId: req.user.id, subjectId: req.user.id, kind: stance === 'own' ? 'owned_today' : 'not_today', note: note || null });
    res.json({ plate: await plateFor(req.user.id, date, box) });
  } catch (err) {
    next(err);
  }
});

router.post('/day/:date/send', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    const today = nowIn().date;
    const existing = await loadBox(req.user.id, date);
    const settings = await loadReportSettings();
    if (isLocked(date, nowIn(), settings)) return res.status(409).json({ error: LOCKED });
    const counts = countsOn(date, settings);
    const found = counts && !existing?.submitted_at && date <= today ? await itemsFor(req.user.id, date, existing) : [];
    const problem = sendProblem(date, today, existing, { items: found.length });
    if (problem) return res.status(400).json({ error: problem });
    const { items, missing } = applyReasons(found, req.body?.reasons);
    if (missing.length) return res.status(400).json({ error: 'Write a reason for each unfinished task', missing });
    const boxId = existing?.id || (await ensureBox(req.user.id, date)).id;
    const row = (await db.query(
      'UPDATE timeboxes SET submitted_at = NOW(), updated_at = NOW() WHERE id = $1 AND submitted_at IS NULL RETURNING *', [boxId]
    )).rows[0];
    if (!row) return res.status(409).json({ error: 'Already sent' });
    if (counts) {
      await saveItems(req.user.id, date, items);
      await db.query(
        `INSERT INTO daily_report_days (user_id, day, status, submitted_at) VALUES ($1, $2::date, 'sent', $3)
         ON CONFLICT (user_id, day) DO UPDATE SET status = 'sent', submitted_at = EXCLUDED.submitted_at`,
        [req.user.id, date, row.submitted_at]
      );
      for (const item of items) {
        if (!item.done && item.todo_id) await logEvent({ todoId: item.todo_id, userId: req.user.id, subjectId: req.user.id, kind: 'not_done', note: item.reason });
      }
    }
    emitToUsers([req.user.id], 'timebox:changed', { date });
    // The people above see it arrive in their Team list (no notification: forty boxes a night would be noise).
    above(req.user.id).then((ids) => emitToUsers(ids, 'timebox:changed', { date, user_id: req.user.id })).catch(() => {});
    res.json({ ...shape(row, date, today, { mine: true }), mine: true, seen_by: [], ...(settings.enabled ? { items: await storedItems(req.user.id, date) } : {}) });
  } catch (err) {
    next(err);
  }
});

// Wrong day: the owner moves a whole box (sent or not) to another day in the past week. Nothing in it changes and a
// sent box stays sent, so this is a correction of the date, not a way to reopen or rewrite a locked day. The target
// day must be empty, so nothing is ever overwritten.
router.post('/day/:date/move', authenticate, async (req, res, next) => {
  try {
    const from = dateParam(req, res);
    if (!from) return;
    const to = String(req.body?.to || '');
    if (!DATE.test(to) || Number.isNaN(Date.parse(`${to}T00:00:00Z`))) return res.status(400).json({ error: 'Pick the day it belongs to' });
    const today = nowIn().date;
    const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${to}T00:00:00Z`)) / 86400000);
    if (to === from) return res.status(400).json({ error: 'That is the same day' });
    if ((await lockedNow(from)) || (await lockedNow(to))) return res.status(409).json({ error: LOCKED });
    if (diff < 0 || diff > 7) return res.status(400).json({ error: 'You can move it to a day in the last 7 days, up to today' });
    const source = await loadBox(req.user.id, from);
    if (!source) return res.status(404).json({ error: 'There is no timebox on that day' });
    const target = await loadBox(req.user.id, to);
    if (target) {
      const empty = !target.submitted_at && !target.report && !target.reflection
        && !(target.blocks || []).length && !(target.priorities || []).length && !(target.brain_dump || []).length;
      if (!empty) return res.status(409).json({ error: 'That day already has a timebox. It is not overwritten.' });
      await db.query('DELETE FROM timeboxes WHERE id = $1', [target.id]);
    }
    const row = (await db.query('UPDATE timeboxes SET box_date = $2::date, updated_at = NOW() WHERE id = $1 RETURNING *', [source.id, to])).rows[0];
    console.log(`[timebox] user ${req.user.id} moved their timebox from ${from} to ${to}${source.submitted_at ? ' (sent)' : ''}`);
    emitToUsers([req.user.id], 'timebox:changed', { date: from });
    emitToUsers([req.user.id], 'timebox:changed', { date: to });
    if (source.submitted_at) above(req.user.id).then((ids) => { emitToUsers(ids, 'timebox:changed', { date: from, user_id: req.user.id }); emitToUsers(ids, 'timebox:changed', { date: to, user_id: req.user.id }); }).catch(() => {});
    res.json({ ...shape(row, to, today, { mine: true }), mine: true, seen_by: row.submitted_at ? await seenBy(row.id) : [] });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// The end-of-day report (migration 065): written by the AI from the day, then edited by its owner.
//   POST /day/:date/report/generate  { notes? }   draft it from the box, the work finished that day and the notes
//   PUT  /day/:date/report           { report }   save the owner's edits
// It stays editable after the timebox is sent: it is the owner's own write-up of the day.
// ---------------------------------------------------------------------------
const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';

/** The row for (user, date), created empty if the day has none yet, so a report can hang on it. */
async function ensureBox(userId, date) {
  await db.query('INSERT INTO timeboxes (user_id, box_date) VALUES ($1, $2::date) ON CONFLICT (user_id, box_date) DO NOTHING', [userId, date]);
  return loadBox(userId, date);
}

/** What the screen needs after a report is saved: it may be what makes the box sendable. */
const reportReply = async (row, date) => {
  const { report, status, can_send } = shape(row, date, nowIn().date, { mine: true, locked: await lockedNow(date) });
  return { report, status, can_send };
};

async function saveReport(boxId, report) {
  return (await db.query('UPDATE timeboxes SET report = $2 WHERE id = $1 RETURNING *', [boxId, JSON.stringify(report)])).rows[0];
}

router.post('/day/:date/report/generate', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    if (await lockedNow(date)) return res.status(409).json({ error: LOCKED });
    const notes = String(req.body?.notes || '').slice(0, 4000);
    const me = (await db.query('SELECT name FROM users WHERE id = $1', [req.user.id])).rows[0];
    const row = await ensureBox(req.user.id, date);
    // Work finished on that day (in the company's timezone) that is theirs or shared with them.
    const [done, people] = await Promise.all([
      db.query(
        `SELECT t.title, LEFT(COALESCE(t.notes, ''), 240) AS notes, b.name AS business, t.duration_minutes
         FROM todos t LEFT JOIN businesses b ON b.id = t.business_id
         WHERE t.is_done AND (t.done_at AT TIME ZONE $3)::date = $2::date
           AND (t.assignee_id = $1 OR EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = $1))
         ORDER BY t.done_at LIMIT 60`,
        [req.user.id, date, TIMEZONE]
      ),
      db.query("SELECT COUNT(*)::int AS n FROM users WHERE status <> 'inactive'"),
    ]);
    const facts = {
      person: me?.name || 'the founder',
      date,
      group_size: people.rows[0].n,
      priorities: (row.priorities || []).map((p) => ({ text: p.text, done: !!p.done })),
      planned_blocks: (row.blocks || []).map((b) => ({ from: b.start, to: b.end, text: b.text, done: b.done })),
      brain_dump: (row.brain_dump || []).map((p) => p.text),
      own_words_about_the_day: row.reflection || '',
      extra_notes_from_the_person: notes,
      tasks_finished_today: done.rows,
    };
    if (!facts.priorities.length && !facts.planned_blocks.length && !done.rows.length && !notes && !facts.own_words_about_the_day) {
      return res.status(400).json({ error: 'There is nothing to write a report from yet. Plan the day, finish a task or type a few notes.' });
    }
    const drafted = await chatJSON({ system: SYSTEM_PROMPT, user: JSON.stringify(facts), temperature: 0.4, maxTokens: 1400 });
    const draft = cleanReport(drafted);
    // A group cannot save time for more people than it has.
    const capped = cleanReport({ ...draft, time_saved: { ...draft.time_saved, people: Math.min(draft.time_saved.people, people.rows[0].n) } });
    const saved = await saveReport(row.id, { ...capped, generated_at: new Date().toISOString() });
    res.json(await reportReply(saved, date));
  } catch (err) {
    next(err);
  }
});

router.put('/day/:date/report', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    if (!req.body?.report || typeof req.body.report !== 'object') return res.status(400).json({ error: 'Send the report to save' });
    if (await lockedNow(date)) return res.status(409).json({ error: LOCKED });
    const row = await ensureBox(req.user.id, date);
    const prev = row.report || {};
    const saved = await saveReport(row.id, { ...cleanReport(req.body.report), generated_at: prev.generated_at || null, edited_at: new Date().toISOString() });
    res.json(await reportReply(saved, date));
  } catch (err) {
    next(err);
  }
});

router.get('/days', authenticate, async (req, res, next) => {
  try {
    const today = nowIn().date;
    const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const from = DATE.test(req.query.from || '') ? req.query.from : shift(today, -13);
    const to = DATE.test(req.query.to || '') ? req.query.to : shift(today, 1);
    if (from > to || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 62 * 86400000) return res.status(400).json({ error: 'Ask for at most two months' });
    const targetId = int(req.query.user_id) || req.user.id;
    if (targetId !== req.user.id && !(await below(req.user.id, targetId))) return res.status(404).json({ error: 'You can only see the timeboxes of people below you' });
    const rows = (await db.query('SELECT * FROM timeboxes WHERE user_id = $1 AND box_date BETWEEN $2::date AND $3::date', [targetId, from, to])).rows;
    const byDate = new Map(rows.map((r) => [r.box_date, r]));
    const missed = new Set((await db.query(
      `SELECT day::text AS day FROM daily_report_days WHERE user_id = $1 AND status = 'missed' AND day BETWEEN $2::date AND $3::date`, [targetId, from, to])).rows.map((r) => r.day));
    const days = [];
    for (let d = from; d <= to; d = shift(d, 1)) {
      const s = summarize(byDate.get(d));
      days.push({ date: d, status: missed.has(d) ? 'missed' : s.status, percent: s.percent });
    }
    res.json({ today, days });
  } catch (err) {
    next(err);
  }
});

router.get('/team', authenticate, async (req, res, next) => {
  try {
    const date = dateParam(req, res);
    if (!date) return;
    const { people } = await monitorablePeople(req.user.id);
    if (!people.length) return res.json({ date, people: [], counts: { sent: 0, planned: 0, none: 0 } });
    const rows = (await db.query('SELECT * FROM timeboxes WHERE box_date = $1::date AND user_id = ANY($2::int[])', [date, people.map((p) => p.id)])).rows;
    const byUser = new Map(rows.map((r) => [r.user_id, r]));
    const missed = new Set((await db.query(
      `SELECT user_id FROM daily_report_days WHERE day = $1::date AND status = 'missed'`, [date])).rows.map((r) => r.user_id));
    const list = people.map((p) => {
      const row = byUser.get(p.id);
      const s = summarize(row);
      // Before it is sent only the status shows; the numbers are part of the contents.
      return {
        id: p.id, name: p.name, profile_picture: p.profile_picture, display_title: p.display_title, businesses: p.businesses, business_ids: p.business_ids,
        status: missed.has(p.id) ? 'missed' : s.status, submitted_at: row?.submitted_at || null,
        summary: row?.submitted_at ? s : null,
        top: row?.submitted_at ? (row.priorities || []).map((x) => x.text) : [],
      };
    });
    const counts = { sent: 0, planned: 0, none: 0, ...(missed.size ? { missed: 0 } : {}) };
    for (const p of list) counts[p.status] += 1;
    res.json({ date, people: list, counts });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

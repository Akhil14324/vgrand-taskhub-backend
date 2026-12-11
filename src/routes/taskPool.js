const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor } = require('../utils/org');
const { configured } = require('../utils/openai');
const { SIZES } = require('../utils/taskPool');
const { isAssignable } = require('../services/todoGovernance');
const svc = require('../services/taskPool');

// /api/pool: the task pool (a backlog that keeps interns at their target number of open tasks) and scheduled
// tasks (a task for someone that appears on their board at a set time). Super admin only (level 0), not a switch anyone can be given.
const router = express.Router();
router.use(authenticate);

router.use(async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    if (!actor || actor.global !== 0) return res.status(403).json({ error: 'Only the super admin can use the task pool' });
    req.actor = actor;
    next();
  } catch (err) {
    next(err);
  }
});

const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const days = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 && n <= 365 ? n : null; };
const clean = (v, n) => sanitizeText(v, n) || '';

/** The fields a pool item and a scheduled task share, checked. Returns { value } or { error }. */
async function taskFields(body, actor) {
  const title = clean(body.title, 500);
  if (!title) return { error: 'What needs to be done?' };
  const businessId = int(body.business_id);
  if (businessId && !(await db.query('SELECT 1 FROM businesses WHERE id = $1', [businessId])).rows.length) return { error: 'Business not found' };
  let boardId = null;
  if (businessId && int(body.board_id)) {
    const board = (await db.query('SELECT id FROM boards WHERE id = $1 AND business_id = $2 AND archived_at IS NULL', [int(body.board_id), businessId])).rows[0];
    if (!board) return { error: 'That board is not in this business' };
    boardId = board.id;
  }
  const priority = [1, 2, 3, 4].includes(Number(body.priority)) ? Number(body.priority) : null;
  return {
    value: {
      title, notes: clean(body.notes, 5000), business_id: businessId, board_id: boardId, priority,
      due_date: date(body.due_date), due_in_days: date(body.due_date) ? null : days(body.due_in_days),
      created_by: actor.id,
    },
  };
}

// GET /api/pool — everything the screen needs in one answer.
router.get('/', async (req, res, next) => {
  try {
    const settings = await svc.getSettings();
    const people = (await db.query(
      `SELECT pp.user_id, u.name, u.username, u.profile_picture, pp.enabled, pp.target_open, pp.skills, pp.notes
       FROM pool_people pp JOIN users u ON u.id = pp.user_id WHERE u.status <> 'inactive' ORDER BY u.name`
    )).rows;
    const { open, proposed } = await svc.loads(people.map((p) => p.user_id));
    const tasks = (await db.query(
      `SELECT pt.*, to_char(pt.due_date, 'YYYY-MM-DD') AS due_date, b.name AS business_name,
              pu.name AS proposed_name, au.name AS assigned_name,
              CASE WHEN pt.status <> 'assigned' THEN NULL
                   WHEN t.id IS NULL THEN 'removed'
                   WHEN t.is_done THEN 'done'
                   WHEN t.assignee_id IS DISTINCT FROM pt.assigned_user_id THEN 'handed_back'
                   ELSE 'open' END AS outcome
       FROM pool_tasks pt
       LEFT JOIN businesses b ON b.id = pt.business_id
       LEFT JOIN users pu ON pu.id = pt.proposed_user_id
       LEFT JOIN users au ON au.id = pt.assigned_user_id
       LEFT JOIN todos t ON t.id = pt.todo_id
       WHERE pt.status IN ('waiting', 'proposed', 'claimed') OR (pt.status = 'assigned' AND pt.assigned_at > NOW() - INTERVAL '60 days')
       ORDER BY pt.status = 'assigned', COALESCE(pt.priority, 9), pt.id DESC LIMIT 300`
    )).rows;
    const scheduled = (await db.query(
      `SELECT s.id, s.title, s.notes, s.business_id, s.board_id, s.priority, to_char(s.due_date, 'YYYY-MM-DD') AS due_date, s.due_in_days,
              s.release_at, s.status, s.todo_id, s.released_at, s.error, s.assignee_id, u.name AS assignee_name, b.name AS business_name
       FROM scheduled_tasks s JOIN users u ON u.id = s.assignee_id LEFT JOIN businesses b ON b.id = s.business_id
       WHERE s.status IN ('scheduled', 'releasing') OR (s.status IN ('released', 'failed') AND COALESCE(s.released_at, s.release_at) > NOW() - INTERVAL '14 days')
       ORDER BY s.status IN ('released', 'failed'), s.release_at LIMIT 300`
    )).rows;
    const record = (await db.query(
      `SELECT COUNT(*)::int AS assigned,
              COUNT(*) FILTER (WHERE t.is_done)::int AS done,
              COUNT(*) FILTER (WHERE t.id IS NOT NULL AND NOT t.is_done AND t.assignee_id IS DISTINCT FROM pt.assigned_user_id)::int AS handed_back,
              COUNT(*) FILTER (WHERE t.id IS NOT NULL AND NOT t.is_done AND t.assignee_id = pt.assigned_user_id)::int AS open
       FROM pool_tasks pt LEFT JOIN todos t ON t.id = pt.todo_id
       WHERE pt.status = 'assigned' AND pt.assigned_method IN ('ai', 'rules') AND pt.assigned_at > NOW() - INTERVAL '60 days'`
    )).rows[0];
    res.json({
      ai: configured(),
      settings,
      people: people.map((p) => ({ ...p, open: open.get(p.user_id) || 0, proposed: proposed.get(p.user_id) || 0 })),
      tasks,
      scheduled,
      record,
    });
  } catch (err) {
    next(err);
  }
});

router.put('/settings', async (req, res, next) => {
  try {
    const mode = req.body.mode === 'auto' ? 'auto' : req.body.mode === 'review' ? 'review' : null;
    await db.query(
      'UPDATE pool_settings SET enabled = COALESCE($1, enabled), mode = COALESCE($2, mode) WHERE id = 1',
      [typeof req.body.enabled === 'boolean' ? req.body.enabled : null, mode]
    );
    res.json(await svc.getSettings());
  } catch (err) {
    next(err);
  }
});

// PUT /api/pool/people/:userId — add someone to the people who are kept topped up, or change their numbers.
router.put('/people/:userId(\\d+)', async (req, res, next) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    const user = (await db.query("SELECT id FROM users WHERE id = $1 AND status <> 'inactive'", [userId])).rows[0];
    if (!user) return res.status(404).json({ error: 'Person not found' });
    const target = Math.max(1, Math.min(30, parseInt(req.body.target_open, 10) || 7));
    await db.query(
      `INSERT INTO pool_people (user_id, enabled, target_open, skills, notes, added_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, target_open = EXCLUDED.target_open,
         skills = EXCLUDED.skills, notes = EXCLUDED.notes`,
      [userId, req.body.enabled !== false, target, clean(req.body.skills, 600), clean(req.body.notes, 600), req.actor.id]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/people/:userId(\\d+)', async (req, res, next) => {
  try {
    await db.query('DELETE FROM pool_people WHERE user_id = $1', [parseInt(req.params.userId, 10)]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/pool/run { dry_run } — look now instead of waiting for the next pass. A dry run changes nothing.
router.post('/run', async (req, res, next) => {
  try {
    res.json(await svc.runFill({ dryRun: req.body.dry_run === true }));
  } catch (err) {
    next(err);
  }
});

router.post('/tasks', async (req, res, next) => {
  try {
    const f = await taskFields(req.body, req.actor);
    if (f.error) return res.status(400).json({ error: f.error });
    const size = SIZES.includes(req.body.size) ? req.body.size : 'medium';
    const row = (await db.query(
      `INSERT INTO pool_tasks (created_by, title, notes, business_id, board_id, priority, size, skills, due_date, due_in_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [f.value.created_by, f.value.title, f.value.notes, f.value.business_id, f.value.board_id, f.value.priority, size,
        clean(req.body.skills, 300), f.value.due_date, f.value.due_in_days]
    )).rows[0];
    res.status(201).json({ id: row.id });
  } catch (err) {
    next(err);
  }
});

// PUT /api/pool/tasks/:id — change a task that has not been handed out yet. Editing clears an earlier failure.
router.put('/tasks/:id(\\d+)', async (req, res, next) => {
  try {
    const f = await taskFields(req.body, req.actor);
    if (f.error) return res.status(400).json({ error: f.error });
    const size = SIZES.includes(req.body.size) ? req.body.size : 'medium';
    const done = await db.query(
      `UPDATE pool_tasks SET title = $2, notes = $3, business_id = $4, board_id = $5, priority = $6, size = $7, skills = $8,
              due_date = $9, due_in_days = $10, fail_count = 0, last_error = NULL, updated_at = NOW()
       WHERE id = $1 AND status IN ('waiting', 'proposed') RETURNING id`,
      [parseInt(req.params.id, 10), f.value.title, f.value.notes, f.value.business_id, f.value.board_id, f.value.priority, size,
        clean(req.body.skills, 300), f.value.due_date, f.value.due_in_days]
    );
    if (!done.rows.length) return res.status(409).json({ error: 'It has already been handed out' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/tasks/:id(\\d+)', async (req, res, next) => {
  try {
    const done = await db.query(
      `UPDATE pool_tasks SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND status IN ('waiting', 'proposed') RETURNING id`,
      [parseInt(req.params.id, 10)]
    );
    if (!done.rows.length) return res.status(409).json({ error: 'It has already been handed out' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/pool/tasks/:id/approve — send it. With no body it goes to the person the pool proposed. A body may carry
// edits (same fields as PUT /tasks/:id) and `user_id` to send it to someone else; edits are saved first.
router.post('/tasks/:id(\\d+)/approve', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const row = (await db.query("SELECT proposed_user_id, proposed_reason, assigned_method FROM pool_tasks WHERE id = $1 AND status = 'proposed'", [id])).rows[0];
    if (!row) return res.status(409).json({ error: 'There is nothing to approve' });
    if (req.body && req.body.title !== undefined) {
      const f = await taskFields(req.body, req.actor);
      if (f.error) return res.status(400).json({ error: f.error });
      const size = SIZES.includes(req.body.size) ? req.body.size : 'medium';
      await db.query(
        `UPDATE pool_tasks SET title = $2, notes = $3, business_id = $4, board_id = $5, priority = $6, size = $7, skills = $8,
                due_date = $9, due_in_days = $10, updated_at = NOW() WHERE id = $1 AND status = 'proposed'`,
        [id, f.value.title, f.value.notes, f.value.business_id, f.value.board_id, f.value.priority, size,
          clean(req.body.skills, 300), f.value.due_date, f.value.due_in_days]
      );
    }
    const target = int(req.body && req.body.user_id) || row.proposed_user_id;
    const changed = target !== row.proposed_user_id;
    const out = await svc.assignItem(id, target, {
      method: changed ? 'hand' : row.assigned_method || 'ai', reason: changed ? null : row.proposed_reason, from: ['proposed'],
    });
    if (!out.ok) return res.status(400).json({ error: out.error });
    res.json({ ok: true, todo_id: out.todo_id });
  } catch (err) {
    next(err);
  }
});

// POST /api/pool/tasks/:id/reject — not that person: back in the backlog, and not proposed to them again.
router.post('/tasks/:id(\\d+)/reject', async (req, res, next) => {
  try {
    const done = await db.query(
      `UPDATE pool_tasks SET status = 'waiting', rejected_users = array_append(rejected_users, proposed_user_id),
              proposed_user_id = NULL, proposed_reason = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'proposed' RETURNING id`, [parseInt(req.params.id, 10)]
    );
    if (!done.rows.length) return res.status(409).json({ error: 'There is nothing to reject' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/pool/tasks/:id/assign { user_id } — hand it to someone yourself.
router.post('/tasks/:id(\\d+)/assign', async (req, res, next) => {
  try {
    const userId = int(req.body.user_id);
    if (!userId) return res.status(400).json({ error: 'Pick a person' });
    const out = await svc.assignItem(parseInt(req.params.id, 10), userId, { method: 'hand', reason: null, from: ['waiting', 'proposed'] });
    if (!out.ok) return res.status(400).json({ error: out.error });
    res.json({ ok: true, todo_id: out.todo_id });
  } catch (err) {
    next(err);
  }
});

// ---- scheduled tasks ------------------------------------------------------------------------------------------

async function scheduledFields(body, actor) {
  const f = await taskFields(body, actor);
  if (f.error) return f;
  const assigneeId = int(body.assignee_id);
  if (!assigneeId) return { error: 'Pick who it is for' };
  const person = (await db.query("SELECT id FROM users WHERE id = $1 AND status <> 'inactive'", [assigneeId])).rows[0];
  if (!person) return { error: 'Person not found' };
  if (f.value.business_id && assigneeId !== actor.id && !(await isAssignable(assigneeId, f.value.business_id))) {
    return { error: 'That person is not part of this business' };
  }
  const at = new Date(body.release_at);
  if (!body.release_at || Number.isNaN(at.getTime())) return { error: 'Pick when it should appear' };
  return { value: { ...f.value, assignee_id: assigneeId, release_at: at } };
}

router.post('/scheduled', async (req, res, next) => {
  try {
    const f = await scheduledFields(req.body, req.actor);
    if (f.error) return res.status(400).json({ error: f.error });
    if (f.value.release_at.getTime() < Date.now() - 60 * 1000) return res.status(400).json({ error: 'That time has already passed' });
    const v = f.value;
    const row = (await db.query(
      `INSERT INTO scheduled_tasks (created_by, assignee_id, title, notes, business_id, board_id, priority, due_date, due_in_days, release_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [v.created_by, v.assignee_id, v.title, v.notes, v.business_id, v.board_id, v.priority, v.due_date, v.due_in_days, v.release_at]
    )).rows[0];
    res.status(201).json({ id: row.id });
  } catch (err) {
    next(err);
  }
});

router.put('/scheduled/:id(\\d+)', async (req, res, next) => {
  try {
    const f = await scheduledFields(req.body, req.actor);
    if (f.error) return res.status(400).json({ error: f.error });
    const v = f.value;
    const done = await db.query(
      `UPDATE scheduled_tasks SET assignee_id = $2, title = $3, notes = $4, business_id = $5, board_id = $6, priority = $7,
              due_date = $8, due_in_days = $9, release_at = $10, status = 'scheduled', error = NULL
       WHERE id = $1 AND status IN ('scheduled', 'failed') RETURNING id`,
      [parseInt(req.params.id, 10), v.assignee_id, v.title, v.notes, v.business_id, v.board_id, v.priority, v.due_date, v.due_in_days, v.release_at]
    );
    if (!done.rows.length) return res.status(409).json({ error: 'It has already appeared' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/scheduled/:id(\\d+)', async (req, res, next) => {
  try {
    const done = await db.query(
      `UPDATE scheduled_tasks SET status = 'cancelled' WHERE id = $1 AND status IN ('scheduled', 'failed') RETURNING id`, [parseInt(req.params.id, 10)]
    );
    if (!done.rows.length) return res.status(409).json({ error: 'It has already appeared' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/scheduled/:id(\\d+)/release', async (req, res, next) => {
  try {
    const out = await svc.releaseScheduled(parseInt(req.params.id, 10), { force: true });
    if (!out.ok) return res.status(400).json({ error: out.error });
    res.json({ ok: true, todo_id: out.todo_id });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

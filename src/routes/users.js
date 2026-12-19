const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { authenticate, requireAdmin, requireSuperAdmin } = require('../middleware/auth');
const { sanitizeText, validatePassword } = require('../middleware/sanitize');
const { USERNAME_PATTERN, USERNAME_RULE, cleanUsername } = require('../utils/mentions');
const { loadActor, actorBestLevel } = require('../utils/org');
const { setMemberships, syncLeaderGroups, deactivateUser } = require('../services/org');
const { notify } = require('../utils/notify');
const { cleanFeatures } = require('../utils/features');
const { cleanBuddy } = require('../utils/buddyProfile');
const { isTableKey, cleanColumnOrder } = require('../utils/columnOrder');
const { cleanSortPrefs } = require('../utils/sortPrefs');
const { cleanGroupFilter, isGroupKey } = require('../utils/groupFilterPrefs');

const router = express.Router();

/** Managing someone requires being strictly more senior than them. */
async function outranks(actorId, targetId) {
  if (Number(actorId) === Number(targetId)) return false;
  const [actor, target] = await Promise.all([loadActor(actorId), loadActor(targetId)]);
  if (!actor || !target) return false;
  return actorBestLevel(actor) < actorBestLevel(target);
}

// GET /api/users/unassigned (admin only)
router.get('/unassigned', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT u.id, u.name, u.username, u.role, u.status, u.created_at
       FROM users u
       WHERE u.role = 'user'
         AND NOT EXISTS (SELECT 1 FROM user_businesses ub WHERE ub.user_id = u.id)
       ORDER BY u.created_at DESC`
    );
    res.json({ users: result.rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/users (admin only) — all users with business info (paginated)
router.get('/', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const offset = (page - 1) * limit;

    const isSuperAdmin = req.user.role === 'super_admin';
    const roleFilter = isSuperAdmin ? '' : "WHERE u.role != 'super_admin'";
    const countFilter = isSuperAdmin ? '' : "WHERE role != 'super_admin'";
    const emailColumn = isSuperAdmin ? 'u.email,' : '';

    const countResult = await db.query(`SELECT COUNT(*) FROM users ${countFilter}`);
    const total = parseInt(countResult.rows[0].count);

    const result = await db.query(
      `SELECT u.id, u.name, u.username, ${emailColumn} u.role, u.status, u.business_id, u.created_at,
              u.org_level, u.title, u.profile_picture,
              COALESCE(
                json_agg(
                  json_build_object('id', b.id, 'name', b.name, 'type', b.type, 'designation', ub.designation)
                ) FILTER (WHERE b.id IS NOT NULL), '[]'
              ) AS businesses
       FROM users u
       LEFT JOIN user_businesses ub ON ub.user_id = u.id
       LEFT JOIN businesses b ON b.id = ub.business_id
       ${roleFilter}
       GROUP BY u.id
       ORDER BY u.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({
      users: result.rows,
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/:id/assign (admin only) — supports single or multiple businesses.
// Keeps each person's designation in businesses they stay in; new ones start as "member".
router.put('/:id/assign', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { business_id, business_ids } = req.body;

    let bizIds = [];
    if (Array.isArray(business_ids)) {
      bizIds = business_ids.map(Number).filter((n) => !isNaN(n) && n > 0);
    } else if (business_id !== undefined && business_id !== null) {
      bizIds = [Number(business_id)].filter((n) => !isNaN(n) && n > 0);
    }
    bizIds = [...new Set(bizIds)];

    const userCheck = await db.query('SELECT id FROM users WHERE id = $1', [id]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (Number(id) !== req.user.id && !(await outranks(req.user.id, id))) {
      return res.status(403).json({ error: 'You can only manage people below you in the hierarchy' });
    }

    let bizNames = [];
    if (bizIds.length) {
      const bizCheck = await db.query('SELECT id, name FROM businesses WHERE id = ANY($1)', [bizIds]);
      if (bizCheck.rows.length !== bizIds.length) {
        return res.status(404).json({ error: 'One or more businesses not found' });
      }
      bizNames = bizCheck.rows.map((r) => r.name);
    }

    const existing = await db.query('SELECT business_id, designation, title FROM user_businesses WHERE user_id = $1', [id]);
    const keep = new Map(existing.rows.map((m) => [m.business_id, m]));
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await setMemberships(client, Number(id), bizIds.map((bid) => keep.get(bid) || { business_id: bid, designation: 'member' }));
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    await notify([Number(id)], {
      type: 'assignment',
      title: 'Your businesses changed',
      body: bizNames.length ? `You are now part of: ${bizNames.join(', ')}` : 'You have been unassigned from all businesses',
      data: {},
    });

    res.json({ user: { id: parseInt(id), business_id: bizIds[0] || null, business_ids: bizIds } });
  } catch (err) {
    next(err);
  }
});
// PUT /api/users/:id/role (super_admin only) — promote/demote user
router.put('/:id/role', authenticate, requireSuperAdmin, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { role } = req.body;

    if (!['admin', 'user'].includes(role)) {
      return res.status(400).json({ error: 'Role must be either "admin" or "user"' });
    }

    // Cannot change own role
    if (parseInt(id) === req.user.id) {
      return res.status(403).json({ error: 'You cannot change your own role' });
    }

    const userCheck = await db.query('SELECT id, role, org_level FROM users WHERE id = $1', [id]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (userCheck.rows[0].role === 'super_admin' || !(await outranks(req.user.id, id))) {
      return res.status(403).json({ error: 'You can only change the role of people below you' });
    }

    // "Admin" maps to the Director tier of the organisation.
    const orgLevel = role === 'admin' ? 3 : null;
    const result = await db.query(
      `UPDATE users SET role = $1, org_level = $2 WHERE id = $3
       RETURNING id, name, username, role, business_id, status, org_level`,
      [role, orgLevel, id]
    );
    await syncLeaderGroups(db, Number(id), role);

    await notify([Number(id)], {
      type: 'assignment',
      title: role === 'admin' ? 'You were promoted to Director' : 'Your role changed',
      body: role === 'admin'
        ? 'You can now see and manage tasks across every business.'
        : 'Your role has been changed to a regular member.',
      data: {},
    });

    res.json({ user: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/:id (admin only — only people below you in the hierarchy)
router.delete('/:id', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const { id } = req.params;

    if (parseInt(id) === req.user.id) {
      return res.status(403).json({ error: 'You cannot delete your own account' });
    }

    const userCheck = await db.query('SELECT id, role, org_level FROM users WHERE id = $1', [id]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (userCheck.rows[0].role === 'super_admin' && !userCheck.rows[0].org_level) {
      return res.status(403).json({ error: 'Cannot delete the system super admin' });
    }
    if (!(await outranks(req.user.id, id))) {
      return res.status(403).json({ error: 'You can only delete people below you in the hierarchy' });
    }

    await deactivateUser(db, parseInt(id, 10));
    res.json({ message: 'User removed. Their work and history are kept.' });
  } catch (err) {
    next(err);
  }
});
// GET /api/users/me/stats (authenticate only)
router.get('/me/stats', authenticate, async (req, res, next) => {
  try {
    if (req.user.role === 'user') {
      const taskStats = await db.query(
        `SELECT
           COUNT(*) AS tasks_created,
           COUNT(*) FILTER (WHERE status = 'done') AS tasks_completed,
           COUNT(*) FILTER (WHERE status = 'todo') AS tasks_pending,
           COUNT(*) FILTER (WHERE status = 'on_hold') AS tasks_on_hold
         FROM todos
         WHERE business_id IS NOT NULL AND (created_by = $1 OR assignee_id = $1)`,
        [req.user.id]
      );
      const warningCount = await db.query(
        'SELECT COUNT(*) AS cnt FROM warnings WHERE user_id = $1',
        [req.user.id]
      );
      const created = parseInt(taskStats.rows[0].tasks_created) || 0;
      const completed = parseInt(taskStats.rows[0].tasks_completed) || 0;
      const completionRate = created > 0 ? Math.round((completed / created) * 100) : 0;
      res.json({
        role: 'user',
        tasks_created: created,
        tasks_completed: completed,
        tasks_pending: parseInt(taskStats.rows[0].tasks_pending) || 0,
        tasks_on_hold: parseInt(taskStats.rows[0].tasks_on_hold) || 0,
        completion_rate: completionRate,
        warnings_count: parseInt(warningCount.rows[0].cnt) || 0,
      });
    } else {
      const [bizRes, userRes, taskRes] = await Promise.all([
        db.query('SELECT COUNT(*) AS cnt FROM businesses'),
        db.query("SELECT COUNT(*) AS cnt FROM users WHERE role != 'super_admin'"),
        db.query('SELECT COUNT(*) AS cnt FROM todos WHERE business_id IS NOT NULL'),
      ]);
      res.json({
        role: req.user.role,
        businesses_count: parseInt(bizRes.rows[0].cnt) || 0,
        total_users: parseInt(userRes.rows[0].cnt) || 0,
        total_tasks: parseInt(taskRes.rows[0].cnt) || 0,
      });
    }
  } catch (err) {
    next(err);
  }
});

// GET /api/users/me/businesses (authenticate only)
router.get('/me/businesses', authenticate, async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT b.id, b.name, b.type
       FROM user_businesses ub
       JOIN businesses b ON ub.business_id = b.id
       WHERE ub.user_id = $1
       ORDER BY b.name`,
      [req.user.id]
    );
    res.json({ businesses: result.rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/me/warnings (authenticate only)
router.get('/me/warnings', authenticate, async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT w.id, t.title AS task_title, w.todo_id, w.message, u.name AS sent_by_name,
              w.created_at, w.is_read
       FROM warnings w
       JOIN todos t ON w.todo_id = t.id
       LEFT JOIN users u ON w.sent_by = u.id
       WHERE w.user_id = $1
       ORDER BY w.created_at DESC
       LIMIT 10`,
      [req.user.id]
    );
    res.json({ warnings: result.rows });
  } catch (err) {
    next(err);
  }
});

// Water, stretch and cat-voice settings (`reminders`). Each value must be one of the listed options; the
// client sends the whole object and the app falls back to its default for anything missing.
const REMINDER_OPTIONS = {
  waterGoal: [4, 6, 8, 10, 12],
  waterEvery: [30, 60, 90, 120],
  waterFrom: [7, 8, 9, 10],
  waterTo: [18, 20, 21, 22],
  stretchEvery: [60, 90, 120, 180],
  stretchFrom: [8, 9, 10],
  stretchTo: [17, 18, 19, 20],
  catMeows: ['never', 'rarely', 'normal', 'often'],
  catVolume: ['soft', 'normal', 'loud'],
};
function cleanReminders(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [key, options] of Object.entries(REMINDER_OPTIONS)) {
    if (options.includes(v[key])) out[key] = v[key];
  }
  return out;
}

// Personal settings an account may keep. Anything else is ignored; each value is checked here.
const PREFERENCE_RULES = {
  theme: (v) => ['system', 'light', 'dark'].includes(v),
  density: (v) => ['comfortable', 'compact'].includes(v),
  textSize: (v) => ['small', 'normal', 'large'].includes(v),
  defaultView: (v) => ['today', 'upcoming', 'inbox'].includes(v),
  startPage: (v) => ['home', 'todos', 'chat'].includes(v),
  viewMode: (v) => ['simple', 'full'].includes(v),
  showCompleted: (v) => typeof v === 'boolean',
  reduceMotion: (v) => typeof v === 'boolean',
  confirmBeforeDelete: (v) => typeof v === 'boolean',
  morningDigest: (v) => typeof v === 'boolean',
  sounds: (v) => typeof v === 'boolean',
  haptics: (v) => typeof v === 'boolean',
  celebrations: (v) => typeof v === 'boolean',
  reminderSound: (v) => typeof v === 'boolean',
  waterReminder: (v) => typeof v === 'boolean',
  features: (v) => cleanFeatures(v) !== null,
  buddy: (v) => cleanBuddy(v) !== null,
  reminders: (v) => cleanReminders(v) !== null,
};

// PUT /api/users/me/preferences — merge a few personal settings; they change the app for this account only
router.put('/me/preferences', authenticate, async (req, res, next) => {
  try {
    const patch = {};
    for (const [key, ok] of Object.entries(PREFERENCE_RULES)) {
      if (req.body[key] !== undefined && ok(req.body[key])) patch[key] = req.body[key];
    }
    if (patch.features) patch.features = cleanFeatures(patch.features);
    if (patch.buddy) patch.buddy = cleanBuddy(patch.buddy);
    if (patch.reminders) patch.reminders = cleanReminders(patch.reminders);
    const result = await db.query(
      `UPDATE users SET preferences = preferences || $1::jsonb WHERE id = $2 RETURNING preferences`,
      [JSON.stringify(patch), req.user.id]
    );
    res.json({ preferences: result.rows[0]?.preferences || {} });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/me/column-orders — the viewer's own column order for each table view they have rearranged
router.get('/me/column-orders', authenticate, async (req, res, next) => {
  try {
    const rows = (await db.query('SELECT table_key, column_order FROM user_column_orders WHERE user_id = $1', [req.user.id])).rows;
    res.json({ orders: Object.fromEntries(rows.map((r) => [r.table_key, r.column_order])) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/me/column-orders/:key { order } — save one table's order; null or [] goes back to the default
router.put('/me/column-orders/:key', authenticate, async (req, res, next) => {
  try {
    const order = cleanColumnOrder(req.body.order);
    if (!isTableKey(req.params.key) || !order) return res.status(400).json({ error: 'That is not a column order' });
    if (!order.length) {
      await db.query('DELETE FROM user_column_orders WHERE user_id = $1 AND table_key = $2', [req.user.id, req.params.key]);
    } else {
      await db.query(
        `INSERT INTO user_column_orders (user_id, table_key, column_order) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (user_id, table_key) DO UPDATE SET column_order = EXCLUDED.column_order, updated_at = NOW()`,
        [req.user.id, req.params.key, JSON.stringify(order)]
      );
    }
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/me/sort-preferences — the viewer's own sorting for each table view they have sorted
router.get('/me/sort-preferences', authenticate, async (req, res, next) => {
  try {
    const rows = (await db.query('SELECT table_key, prefs FROM user_sort_preferences WHERE user_id = $1', [req.user.id])).rows;
    res.json({ preferences: Object.fromEntries(rows.map((r) => [r.table_key, r.prefs])) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/me/sort-preferences/:key { prefs } — save one table's sorting; null or {} goes back to the default
router.put('/me/sort-preferences/:key', authenticate, async (req, res, next) => {
  try {
    const prefs = cleanSortPrefs(req.body.prefs);
    if (!isTableKey(req.params.key) || !prefs) return res.status(400).json({ error: 'That is not a sorting preference' });
    if (!Object.keys(prefs).length) {
      await db.query('DELETE FROM user_sort_preferences WHERE user_id = $1 AND table_key = $2', [req.user.id, req.params.key]);
    } else {
      await db.query(
        `INSERT INTO user_sort_preferences (user_id, table_key, prefs) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (user_id, table_key) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = NOW()`,
        [req.user.id, req.params.key, JSON.stringify(prefs)]
      );
    }
    res.json({ prefs });
  } catch (err) {
    next(err);
  }
});

// GET /api/users/me/group-filters — the viewer's own filter for each board group: { filters: { tableKey: { groupKey } } }
router.get('/me/group-filters', authenticate, async (req, res, next) => {
  try {
    const rows = (await db.query('SELECT table_key, group_key, filter FROM user_group_filters WHERE user_id = $1', [req.user.id])).rows;
    const filters = {};
    for (const r of rows) {
      if (!filters[r.table_key]) filters[r.table_key] = {};
      filters[r.table_key][r.group_key] = r.filter;
    }
    res.json({ filters });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/me/group-filters/:key { group, filter } — save one group's filter; null or nothing set removes it.
// Only a preference of the viewer's: it grants nothing, and the tasks it narrows are the ones they can already see.
router.put('/me/group-filters/:key', authenticate, async (req, res, next) => {
  try {
    const { group } = req.body;
    const filter = cleanGroupFilter(req.body.filter);
    if (!isTableKey(req.params.key) || !isGroupKey(group) || !filter) return res.status(400).json({ error: 'That is not a group filter' });
    if (!filter.rules) {
      await db.query('DELETE FROM user_group_filters WHERE user_id = $1 AND table_key = $2 AND group_key = $3', [req.user.id, req.params.key, group]);
    } else {
      await db.query(
        `INSERT INTO user_group_filters (user_id, table_key, group_key, filter) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (user_id, table_key, group_key) DO UPDATE SET filter = EXCLUDED.filter, updated_at = NOW()`,
        [req.user.id, req.params.key, group, JSON.stringify(filter)]
      );
    }
    res.json({ filter });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/me (authenticate only) — update name and/or username (unique, lowercase)
router.put('/me', authenticate, async (req, res, next) => {
  try {
    const trimmed = sanitizeText(req.body.name, 100);
    if (!trimmed) {
      return res.status(400).json({ error: 'Name is required' });
    }
    let username = null;
    if (req.body.username !== undefined && req.body.username !== null) {
      username = cleanUsername(req.body.username);
      if (!USERNAME_PATTERN.test(username)) {
        return res.status(400).json({ error: USERNAME_RULE });
      }
      const taken = await db.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2', [username, req.user.id]);
      if (taken.rows.length > 0) {
        return res.status(409).json({ error: 'That username is already taken' });
      }
    }
    let result;
    try {
      result = await db.query(
        `UPDATE users SET name = $1, username = COALESCE($3, username), updated_at = NOW() WHERE id = $2
         RETURNING id, name, username, role, business_id, status, created_at`,
        [trimmed, req.user.id, username]
      );
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That username is already taken' });
      throw err;
    }
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    const updatedUser = result.rows[0];
    const bizResult = await db.query(
      'SELECT name AS business_name, type AS business_type FROM businesses WHERE id = $1',
      [updatedUser.business_id]
    );
    if (bizResult.rows.length > 0) {
      updatedUser.business_name = bizResult.rows[0].business_name;
      updatedUser.business_type = bizResult.rows[0].business_type;
    }
    res.json({ user: updatedUser });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/me/password (authenticate only)
router.put('/me/password', authenticate, async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Current password and new password are required' });
    }
    const pwError = validatePassword(new_password);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }
    const userRes = await db.query(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user.id]
    );
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    const valid = await bcrypt.compare(current_password, userRes.rows[0].password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }
    const hash = await bcrypt.hash(new_password, 10);
    await db.query(
      'UPDATE users SET password_hash = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2',
      [hash, req.user.id]
    );
    res.json({ message: 'Password updated successfully' });
  } catch (err) {
    next(err);
  }
});

// PUT /api/users/:id/password (super_admin only) — reset a user's password
router.put('/:id/password', authenticate, requireSuperAdmin, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { new_password } = req.body;

    if (!new_password) {
      return res.status(400).json({ error: 'New password is required' });
    }
    const pwError = validatePassword(new_password);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    const userCheck = await db.query('SELECT id, role FROM users WHERE id = $1', [id]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (!(await outranks(req.user.id, id))) {
      return res.status(403).json({ error: 'You can only reset passwords for people below you' });
    }

    const hash = await bcrypt.hash(new_password, 10);
    await db.query(
      'UPDATE users SET password_hash = $1, must_change_password = TRUE, updated_at = NOW() WHERE id = $2',
      [hash, id]
    );

    res.json({ message: 'Password updated successfully' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

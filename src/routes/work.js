const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor, isLeader, managesBusiness } = require('../utils/org');
const { listTodos } = require('../services/todoQueries');
const { boardsFor } = require('../services/boards');
const { listRecycle, restoreFromRecycle } = require('../services/recycle');

/**
 * Work management (MONDAY_FEATURE_SPEC.md M8):
 *   GET  /api/work/search?q=          items (title, description, comments), boards and people the viewer can see
 *   GET  /api/work/recycle            deleted to-dos the viewer may bring back (last 90 days)
 *   POST /api/work/recycle/:id/restore  bring one back with everything deleted with it
 *
 * The recycle bin reads deleted_rows (migration 054): every row removed from a main table, cascades included,
 * kept as JSON with the transaction it went in. Restoring puts back every row of that transaction that belongs to
 * the to-do (its sub-tasks, people, comments, files, blockers, values), parents first; rows whose id is taken
 * again are skipped, and nothing existing is overwritten.
 */
const router = express.Router();

async function withActor(req, res, next) {
  try {
    req.actor = await loadActor(req.user.id);
    if (!req.actor) return res.status(401).json({ error: 'User not found' });
    next();
  } catch (err) {
    next(err);
  }
}

const like = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

router.get('/search', authenticate, withActor, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 120);
    if (q.length < 2) return res.json({ items: [], boards: [], people: [] });
    const actor = req.actor;
    const [items, boards, people] = await Promise.all([
      listTodos(actor.id, {
        actor,
        where: `(t.title ILIKE $5 OR t.notes ILIKE $5 OR EXISTS (SELECT 1 FROM todo_comments c WHERE c.todo_id = t.id AND c.body ILIKE $5))`,
        params: [like(q)],
        tail: 'ORDER BY t.is_done, t.updated_at DESC LIMIT 30',
      }),
      boardsFor(actor),
      db.query(
        `SELECT id, name, username, profile_picture FROM users
         WHERE status != 'inactive' AND (name ILIKE $1 OR username ILIKE $1) ORDER BY name LIMIT 10`,
        [like(q)]
      ),
    ]);
    const lower = q.toLowerCase();
    res.json({
      items: items.map((t) => ({
        id: t.id, title: t.title, is_done: t.is_done, status: t.status, board_id: t.board_id,
        business_name: t.business_name, due_date: t.due_date, assignee_name: t.assignee_name,
      })),
      boards: boards.filter((b) => b.name.toLowerCase().includes(lower) || (b.business_name || '').toLowerCase().includes(lower))
        .slice(0, 10).map((b) => ({ id: b.id, name: b.name, business_name: b.business_name, scope: b.scope })),
      people: people.rows,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/recycle', authenticate, withActor, async (req, res, next) => {
  try {
    res.json({ items: await listRecycle(req.actor) });
  } catch (err) {
    next(err);
  }
});

router.post('/recycle/:id(\\d+)/restore', authenticate, withActor, async (req, res, next) => {
  try {
    const out = await restoreFromRecycle(req.actor, req.params.id);
    res.status(out.status).json(out.body);
  } catch (err) {
    next(err);
  }
});

module.exports = router;

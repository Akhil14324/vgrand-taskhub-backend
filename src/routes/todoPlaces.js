const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor } = require('../utils/org');
const { getTodoFor } = require('../services/todoQueries');
const { notifyWithActions } = require('../jobs/todoReminders');
const { parsePlace, distanceM } = require('../utils/place');

// "Remind me at a place". Mounted on /api/todos before the to-do router, so "/places" is not read as a to-do id.
// A place belongs to one person on one to-do; nobody else sees it. Where the person is gets checked and not stored.
const router = express.Router();

const COLUMNS = 'p.todo_id, p.lat, p.lon, p.radius_m, p.label, p.set_here, p.fired_at';

async function visibleTodo(req, res) {
  const actor = await loadActor(req.user.id);
  const todo = actor ? await getTodoFor(req.params.id, actor.id, actor) : null;
  if (!todo) res.status(404).json({ error: 'To-do not found' });
  return todo;
}

const fail = (res, err) => {
  console.error('[places]', err.message);
  res.status(500).json({ error: 'Something went wrong' });
};

// The places still waiting for me, for the open app to watch.
router.get('/places', authenticate, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT ${COLUMNS}, t.title FROM todo_places p JOIN todos t ON t.id = p.todo_id
       WHERE p.user_id = $1 AND p.fired_at IS NULL AND t.is_done = FALSE`,
      [req.user.id]
    );
    res.json({ places: result.rows });
  } catch (err) { fail(res, err); }
});

router.get('/:id/place', authenticate, async (req, res) => {
  try {
    const todo = await visibleTodo(req, res);
    if (!todo) return;
    const result = await db.query(`SELECT ${COLUMNS} FROM todo_places p WHERE p.todo_id = $1 AND p.user_id = $2`, [todo.id, req.user.id]);
    res.json({ place: result.rows[0] || null });
  } catch (err) { fail(res, err); }
});

router.put('/:id/place', authenticate, async (req, res) => {
  try {
    const todo = await visibleTodo(req, res);
    if (!todo) return;
    const place = parsePlace(req.body);
    if (!place) return res.status(400).json({ error: 'That is not a place' });
    const result = await db.query(
      `INSERT INTO todo_places AS p (todo_id, user_id, lat, lon, radius_m, label, set_here)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (todo_id, user_id) DO UPDATE
         SET lat = $3, lon = $4, radius_m = $5, label = $6, set_here = $7, fired_at = NULL
       RETURNING ${COLUMNS}`,
      [todo.id, req.user.id, place.lat, place.lon, place.radius, place.label ? sanitizeText(place.label) : null, place.setHere]
    );
    res.json({ place: result.rows[0] });
  } catch (err) { fail(res, err); }
});

router.delete('/:id/place', authenticate, async (req, res) => {
  try {
    await db.query('DELETE FROM todo_places WHERE todo_id = $1 AND user_id = $2', [parseInt(req.params.id, 10) || 0, req.user.id]);
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

// The open app says it is here. The distance is checked again and the UPDATE is the claim, so it rings once.
router.post('/:id/place/arrived', authenticate, async (req, res) => {
  try {
    const todo = await visibleTodo(req, res);
    if (!todo) return;
    const here = parsePlace(req.body);
    if (!here) return res.status(400).json({ error: 'That is not a place' });
    const saved = (await db.query(`SELECT ${COLUMNS} FROM todo_places p WHERE p.todo_id = $1 AND p.user_id = $2`, [todo.id, req.user.id])).rows[0];
    if (!saved || saved.fired_at || todo.is_done || distanceM(saved, here) > saved.radius_m) return res.json({ reminded: false });
    const claimed = await db.query(
      'UPDATE todo_places SET fired_at = NOW() WHERE todo_id = $1 AND user_id = $2 AND fired_at IS NULL RETURNING todo_id',
      [todo.id, req.user.id]
    );
    if (!claimed.rows.length) return res.json({ reminded: false });
    await notifyWithActions([req.user.id], {
      type: 'todo_reminder',
      title: `Reminder · ${saved.label || 'you are here'}`,
      body: todo.title,
      data: { todoId: todo.id, kind: 'place' },
    });
    res.json({ reminded: true });
  } catch (err) { fail(res, err); }
});

module.exports = router;

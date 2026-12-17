const express = require('express');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const goalBoards = require('../services/goalBoards');

/**
 * /api/goal-boards: goal-based department boards (migration 103). The rules are in services/goalBoards.js.
 *   GET    /                                   goals (department and company) with their numbers, the departments, and the
 *                                              tasks: those under a goal and the unfinished business tasks without one
 *   POST   /goals                              { kind?: 'company', title, department_id, owner_id, ends_on, starts_on?,
 *                                                description?, keywords?, parent_id? }
 *   PUT    /goals/:id                          same fields, plus status (active | achieved | dropped)
 *   DELETE /goals/:id                          its tasks stay, back under "Unassigned goal"
 *   POST   /goals/:id/tasks                    { ids }            put existing tasks under the goal
 *   GET    /tasks/:todoId                      one task's goal and the goals it could go under
 *   PUT    /tasks/:todoId                      { goal_id | null }
 *   GET    /restructure/preview                where each unfinished task would go; changes nothing
 *   POST   /restructure/apply                  { items: [{ todo_id, goal_id }] }   the confirmed preview
 *   GET    /restructure/runs                   earlier restructures
 *   POST   /restructure/runs/:id/undo          put back what a restructure changed
 */
const router = express.Router();
const int = (v) => parseInt(v, 10) || null;

router.use(authenticate, async (req, res, next) => {
  try {
    req.actor = await loadActor(req.user.id);
    if (!req.actor) return res.status(401).json({ error: 'User not found' });
    next();
  } catch (err) {
    next(err);
  }
});

const route = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); next(err); }
};

router.get('/', route(async (req, res) => res.json(await goalBoards.board(req.actor))));

router.post('/goals', route(async (req, res) => res.status(201).json({ goal: await goalBoards.createGoal(req.actor, req.body || {}) })));
router.put('/goals/:id(\\d+)', route(async (req, res) => res.json({ goal: await goalBoards.updateGoal(req.actor, int(req.params.id), req.body || {}) })));
router.delete('/goals/:id(\\d+)', route(async (req, res) => res.json(await goalBoards.deleteGoal(req.actor, int(req.params.id)))));
router.post('/goals/:id(\\d+)/tasks', route(async (req, res) => res.json(await goalBoards.setManyGoal(req.actor, req.body?.ids, int(req.params.id)))));

router.get('/tasks/:todoId(\\d+)', route(async (req, res) => {
  const found = await goalBoards.taskGoal(req.actor, int(req.params.todoId));
  if (!found) return res.status(404).json({ error: 'Task not found' });
  res.json(found);
}));
router.put('/tasks/:todoId(\\d+)', route(async (req, res) => {
  res.json(await goalBoards.setTaskGoal(req.actor, int(req.params.todoId), int(req.body?.goal_id)));
}));

router.get('/restructure/preview', route(async (req, res) => res.json(await goalBoards.preview(req.actor))));
router.post('/restructure/apply', route(async (req, res) => res.json(await goalBoards.apply(req.actor, req.body?.items))));
router.get('/restructure/runs', route(async (req, res) => res.json({ runs: await goalBoards.runs(req.actor) })));
router.post('/restructure/runs/:id(\\d+)/undo', route(async (req, res) => res.json(await goalBoards.undo(req.actor, int(req.params.id)))));

module.exports = router;

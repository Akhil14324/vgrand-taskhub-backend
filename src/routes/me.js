const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const { listTodos } = require('../services/todoQueries');
const { todayInAppZone } = require('../utils/recurrence');
const { draftsFor } = require('../services/drafts');
const { readiness, workOrder, nextReason, followUpDue } = require('../utils/workflowInfo');
const { planFor, monitoredSet } = require('../services/plan');

/**
 * /api/me: the person's own day (MONDAY_FEATURE_SPEC.md F-WM-00).
 *   GET /work   My work: overdue, due today, waiting on me (reviews, approvals, blockers on me), next 7 days,
 *               and the count of meeting drafts waiting in the Inbox. Every list is the same decorated to-do
 *               rows as the To-do screen.
 *   GET /plan   The daily plan (utils/prioritize.js): every open task with importance, urgency, readiness, category,
 *               its place in the order and why, who to contact, what it blocks and what finishing it sets off, plus
 *               the sections (first task, do now, yesterday, today, important but not now, upcoming, blocked,
 *               follow-ups). ?person=<id> shows someone the viewer manages (Team monitor rule) or anyone for level 0.
 *   GET /plan/people  Whose plan the viewer may open (themselves first).
 */
const router = express.Router();

router.get('/work', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const today = todayInAppZone();
    const mine = `(t.assignee_id = $5 OR (t.business_id IS NULL AND tm.user_id = $5 AND t.assignee_id IS NULL))`;
    // Everything open that is mine, or whose vendor conversation I coordinate (workflow, migration 104).
    const mineOrCoordinated = `(${mine} OR (t.workflow->>'coordinator_id') = $5::text)`;
    const [open, review, blockedOnMe, drafts] = await Promise.all([
      listTodos(actor.id, {
        actor, personal: true,
        where: `NOT t.is_done AND ${mineOrCoordinated}`,
        params: [actor.id],
        tail: 'ORDER BY LEAST(t.due_date, t.deadline_date) NULLS LAST, t.priority, t.created_at LIMIT 600',
      }),
      // Finished work waiting for my approval, and steps waiting for my "go ahead".
      listTodos(actor.id, {
        actor, personal: true,
        where: `NOT t.is_done AND (t.status = 'in_review' OR (t.step_state = 'awaiting_review' AND EXISTS (
                  SELECT 1 FROM todos p WHERE p.id = t.parent_id AND p.created_by = $5)))`,
        params: [actor.id],
        tail: 'ORDER BY t.updated_at DESC LIMIT 100',
      }),
      // Someone is stuck until I do my part.
      listTodos(actor.id, {
        actor, personal: true,
        where: `NOT t.is_done AND EXISTS (SELECT 1 FROM todo_blockers bl WHERE bl.todo_id = t.id AND bl.resolved_at IS NULL AND bl.blocked_by_user_id = $5)`,
        params: [actor.id],
        tail: 'ORDER BY t.updated_at DESC LIMIT 100',
      }),
      draftsFor(actor.id),
    ]);

    const earliest = (t) => [t.due_date, t.deadline_date].filter(Boolean).sort()[0] || null;
    const yesterday = (await db.query('SELECT ($1::date - 1)::text AS d', [today])).rows[0].d;
    const week = (await db.query('SELECT ($1::date + 7)::text AS d', [today])).rows[0].d;
    const isMine = (t) => t.assignee_id === actor.id || (!t.business_id && !t.assignee_id && t.is_member);
    const own = open.filter(isMine);
    // Blocked work is listed on its own, so every other list is work that can actually go ahead.
    const blocked = own.filter((t) => readiness(t) === 'blocked');
    const free = own.filter((t) => readiness(t) !== 'blocked');
    const overdue = free.filter((t) => earliest(t) && earliest(t) < today);
    const dueToday = free.filter((t) => earliest(t) === today);
    const upcoming = free.filter((t) => earliest(t) && earliest(t) > today && earliest(t) <= week);
    // Unfinished from yesterday: still open, its date untouched (a subset of overdue, shown on its own).
    const fromYesterday = free.filter((t) => earliest(t) === yesterday);
    const critical = free.filter((t) => t.priority <= 2);
    const ready = free.filter((t) => readiness(t) === 'ready');
    const followUps = open.filter((t) => followUpDue(t.workflow, today));
    const awaitingApproval = own.filter((t) => t.status === 'in_review');
    const [first] = workOrder(free.filter((t) => t.status !== 'in_review'), today);
    const next = first ? { todo: first, reason: nextReason(first, today) } : null;
    const waiting = [
      ...review.filter((t) => t.permissions.can_approve || (t.step_state === 'awaiting_review' && t.parent_created_by === actor.id)),
      ...blockedOnMe,
    ].filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i);

    res.json({
      today,
      overdue,
      due_today: dueToday,
      waiting_on_me: waiting,
      upcoming,
      yesterday: fromYesterday,
      critical,
      ready,
      blocked,
      follow_ups: followUps,
      awaiting_approval: awaitingApproval,
      next,
      drafts: { count: drafts.drafts.length, summary: drafts.summary },
      counts: {
        overdue: overdue.length, due_today: dueToday.length, waiting_on_me: waiting.length, upcoming: upcoming.length,
        yesterday: fromYesterday.length, critical: critical.length, ready: ready.length, blocked: blocked.length,
        follow_ups: followUps.length, awaiting_approval: awaitingApproval.length,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/plan', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const personId = req.query.person ? parseInt(req.query.person, 10) : actor.id;
    if (!Number.isInteger(personId) || personId < 1) return res.status(400).json({ error: 'Unknown person' });
    res.json(await planFor(actor, personId));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.get('/plan/people', authenticate, async (req, res, next) => {
  try {
    const actor = await loadActor(req.user.id);
    const { people } = await monitoredSet(actor.id);
    let list = people.map((p) => ({ id: p.id, name: p.name, title: p.display_title || null }));
    if (actor.global === 0 && !list.length) {
      list = (await db.query('SELECT id, name FROM users WHERE id <> $1 ORDER BY name LIMIT 500', [actor.id])).rows;
    }
    res.json({ people: [{ id: actor.id, name: actor.name, self: true }, ...list] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

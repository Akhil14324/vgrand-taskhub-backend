const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { emitToUsers, notify } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { getTodoFor, audienceIds } = require('../services/todoQueries');
const { logEvent } = require('../services/todoTimeline');
const { setDependencies } = require('../services/dependencies');
const { cleanWorkflow, CONTACT_LABELS, CONTACT_STATUSES } = require('../utils/workflowInfo');
const { CHANNELS } = require('../utils/vendorFollowups');
const { mayUseVendor, communications } = require('../services/vendorCentre');
const { todayInAppZone } = require('../utils/recurrence');
const { cleanOverride, MOVE_WORDS } = require('../utils/prioritize');
const { mayReorder, monitoredSet } = require('../services/plan');
const { cleanStop, streakAfter, canGoOn, nextWorkday } = require('../utils/carryForward');
const { loadSettings: loadCarrySettings } = require('../jobs/carryForward');

/**
 * Department workflow on one task (migration 104).
 *   PUT /api/todos/:id/workflow    { contact_name, contact_phone, contact_email, vendor, partners, coordinator_id,
 *                                    contact_status, last_contact, follow_up, next_action, approver_id } (any of them)
 *   PUT /api/todos/:id/depends-on  { ids }: what it waits for. Tasks the person can see in the same business (or
 *                                    their own personal ones), never itself, never a loop.
 *   PUT /api/todos/:id/order       { move: first|up|down|last, reason }: a manager changes where the task sits in its
 *                                    owner's worked-out order (migration 105). DELETE gives it back its own place.
 *   GET  /api/todos/:id/communications  the calls, WhatsApps, emails and meetings logged with its vendor (migration 106)
 *   POST /api/todos/:id/communications  { channel, notes, response, status_after, committed_date, follow_up,
 *                                         meeting_date, meeting_time, next_action, pending, attachment_ids }: log one;
 *                                         the task's workflow moves with it (last contact, status, next follow-up ...)
 *   GET    /api/todos/:id/carry   its carry-forward history (migration 107): where it stopped, when it goes on
 *   POST   /api/todos/:id/carry   { note, next_step, resume_on }: "Stop for today". The person reminded next is the one
 *                                 responsible; it goes on the next working day unless another day is picked
 *   DELETE /api/todos/:id/carry   take back today's stop (work goes on today after all)
 * Readiness (blocked / ready), "Ready to start" messages and downstream counts follow from these by themselves. A
 * vendor's confirmation never finishes or unlocks a task: only finishing (and approving) it does.
 */
const router = express.Router();

async function load(req, res) {
  const actor = await loadActor(req.user.id);
  const todo = await getTodoFor(req.params.id, actor.id, actor);
  if (!todo) {
    res.status(404).json({ error: 'Task not found' });
    return {};
  }
  return { actor, todo };
}

// The person doing it, its coordinator and anyone who may edit it keep the contact details up to date.
const { mayUpdate } = require('../utils/taskAccess');

router.put('/:id(\\d+)/workflow', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res);
    if (!todo) return;
    if (!mayUpdate(todo, actor)) return res.status(403).json({ error: 'Only people on this task can change its contacts' });
    const out = cleanWorkflow(req.body, todo.workflow);
    if (out.error) return res.status(400).json({ error: out.error });
    const picked = await checkVendors(actor, todo, req.body, out.value);
    if (picked.error) return res.status(400).json({ error: picked.error });
    for (const key of ['coordinator_id', 'approver_id']) {
      const id = out.value?.[key];
      if (id && id !== todo.workflow?.[key]) {
        const found = (await db.query(`SELECT 1 FROM users WHERE id = $1 AND status != 'inactive'`, [id])).rows[0];
        if (!found) return res.status(400).json({ error: 'That person was not found' });
      }
    }
    await db.query('UPDATE todos SET workflow = $1, updated_at = NOW() WHERE id = $2', [out.value ? JSON.stringify(out.value) : null, todo.id]);
    await tellNewRoles(actor, todo, todo.workflow || {}, out.value || {});

    // The activity says what moved in the conversation with the vendor, so a manager can see the last communication.
    const before = todo.workflow || {};
    const after = out.value || {};
    if ((before.contact_status || '') !== (after.contact_status || '') && after.contact_status) {
      await logEvent({
        todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'contact',
        from: CONTACT_LABELS[before.contact_status] || null, to: CONTACT_LABELS[after.contact_status],
        note: [after.contact_name || after.vendor, after.next_action ? `Next: ${after.next_action}` : null].filter(Boolean).join(' · ') || null,
      });
    } else if ((before.next_action || '') !== (after.next_action || '') && after.next_action) {
      await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'edited', note: `Next action: ${after.next_action}` });
    }
    emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'workflow' });
    res.json({ workflow: out.value });
  } catch (err) {
    next(err);
  }
});

router.put('/:id(\\d+)/depends-on', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res);
    if (!todo) return;
    if (!todo.permissions?.can_edit) return res.status(403).json({ error: 'You cannot change what this task waits for' });
    if (todo.is_done) return res.status(400).json({ error: 'A finished task waits for nothing' });
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map((x) => parseInt(x, 10)).filter(Boolean))].slice(0, 30);
    // The picks must be tasks this person sees, in the same business (or both personal).
    const allowed = new Set();
    for (const id of ids) {
      const other = await getTodoFor(id, actor.id, actor);
      if (other && (other.business_id || null) === (todo.business_id || null)) allowed.add(id);
    }
    if (ids.some((id) => !allowed.has(id))) return res.status(400).json({ error: 'Pick tasks you can see in the same company' });
    const result = await setDependencies(todo, ids, actor.id, allowed);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const touched = [todo.id, ...(result.moved || [])];
    for (const id of new Set(touched)) emitToUsers(await audienceIds(id), 'todo:changed', { todoId: id, action: 'depends' });
    const fresh = await getTodoFor(todo.id, actor.id, actor);
    res.json({ todo: fresh, moved: result.moved || [] });
  } catch (err) {
    next(err);
  }
});

/**
 * A vendor or contractor picked for a task must be one the person may use, of the task's company (or of no company).
 * The vendor's name is kept next to its id so old screens and lists show it. Mutates `value`.
 */
async function checkVendors(actor, todo, body, value) {
  for (const key of ['vendor_id', 'contractor_id']) {
    if (!Object.prototype.hasOwnProperty.call(body || {}, key)) continue;
    const id = value?.[key];
    if (!id) {
      if (key === 'vendor_id' && value && !Object.prototype.hasOwnProperty.call(body, 'vendor')) delete value.vendor;
      continue;
    }
    const v = (await db.query('SELECT id, name, business_id, created_by, archived_at FROM vendors WHERE id = $1', [id])).rows[0];
    if (!v || v.archived_at || !mayUseVendor(actor, v)) return { error: 'That vendor was not found' };
    if (v.business_id && todo.business_id && v.business_id !== todo.business_id) return { error: 'Pick a vendor of this company' };
    if (key === 'vendor_id') value.vendor = v.name;
  }
  return {};
}

/** A person newly named to talk to the vendor, or to approve, is told once. */
async function tellNewRoles(actor, todo, before, after) {
  const roles = [['coordinator_id', 'You are the contact person', 'Keep in touch with'], ['approver_id', 'You approve this vendor work', 'Approve the work of']];
  for (const [key, title, verb] of roles) {
    const id = after[key];
    if (!id || id === before[key] || id === actor.id) continue;
    await notify([id], {
      type: 'vendor_followup',
      title,
      body: `${actor.name}: ${verb} ${after.vendor || after.contact_name || 'the vendor'} for "${todo.title}".`,
      data: { todoId: todo.id, screen: 'Departments', view: 'vendors', businessId: todo.business_id || null, departmentId: todo.department_id || null },
    });
  }
}

router.get('/:id(\\d+)/communications', authenticate, async (req, res, next) => {
  try {
    const { todo } = await load(req, res);
    if (!todo) return;
    res.json({ communications: await communications([todo.id]) });
  } catch (err) {
    next(err);
  }
});

const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const CHANNEL_WORD = { call: 'Call', whatsapp: 'WhatsApp', email: 'Email', meeting: 'Meeting', site_visit: 'Site visit', other: 'Note' };

router.post('/:id(\\d+)/communications', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res);
    if (!todo) return;
    if (!mayUpdate(todo, actor)) return res.status(403).json({ error: 'Only people on this task can log a call or message' });
    const b = req.body || {};
    if (!CHANNELS.includes(b.channel)) return res.status(400).json({ error: 'Say how you were in touch: call, WhatsApp, email or meeting' });
    const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 4000) : '';
    const response = typeof b.response === 'string' ? b.response.trim().slice(0, 2000) : '';
    if (b.status_after && !CONTACT_STATUSES.includes(b.status_after)) return res.status(400).json({ error: 'Pick a status from the list' });
    if (!notes && !response && !b.status_after) return res.status(400).json({ error: 'Write what was said, or pick the new status' });

    const today = todayInAppZone();
    const prev = todo.workflow || {};
    const before = prev.contact_status || 'not_contacted';
    const status = b.status_after || (before === 'not_contacted' ? 'contacted' : before);
    if (status === 'meeting_scheduled' && !(b.meeting_date || prev.meeting_date)) return res.status(400).json({ error: 'Pick the day of the meeting' });
    const patch = { last_contact: today, contact_status: status };
    if (response) patch.last_response = response;
    for (const k of ['committed_date', 'meeting_date', 'meeting_time', 'next_action', 'pending']) if (has(b, k)) patch[k] = b[k];
    // The follow-up that was due is done by this contact; a new one replaces it.
    if (has(b, 'follow_up')) patch.follow_up = b.follow_up || '';
    else if (prev.follow_up && prev.follow_up <= today) patch.follow_up = '';
    const out = cleanWorkflow(patch, prev);
    if (out.error) return res.status(400).json({ error: out.error });

    const wanted = [...new Set((Array.isArray(b.attachment_ids) ? b.attachment_ids : []).map((x) => parseInt(x, 10)).filter(Boolean))].slice(0, 10);
    const files = wanted.length ? (await db.query('SELECT id FROM todo_attachments WHERE id = ANY($1::int[]) AND todo_id = $2', [wanted, todo.id])).rows.map((r) => r.id) : [];
    if (files.length !== wanted.length) return res.status(400).json({ error: 'A file does not belong to this task' });
    if (files.length) await db.query('UPDATE todo_attachments SET draft = FALSE WHERE id = ANY($1::int[])', [files]).catch(() => {});

    const w = out.value || {};
    // A contact can be about another vendor than the task's own (a vendor that quoted but is not selected yet).
    let talkedTo = w.vendor_id || w.contractor_id || null;
    if (b.vendor_id && parseInt(b.vendor_id, 10) !== talkedTo) {
      const v = (await db.query('SELECT id, name, business_id, created_by FROM vendors WHERE id = $1 AND archived_at IS NULL', [parseInt(b.vendor_id, 10) || 0])).rows[0];
      if (!v || !mayUseVendor(actor, v)) return res.status(400).json({ error: 'That vendor was not found' });
      talkedTo = v.id;
    }
    const row = (await db.query(
      `INSERT INTO vendor_communications (todo_id, vendor_id, channel, status_after, notes, response, committed_date, follow_up, attachment_ids, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [todo.id, talkedTo, b.channel, status, notes || null, response || null,
        has(b, 'committed_date') ? w.committed_date || null : null, w.follow_up || null, files, actor.id]
    )).rows[0];
    await db.query('UPDATE todos SET workflow = $1, updated_at = NOW() WHERE id = $2', [out.value ? JSON.stringify(out.value) : null, todo.id]);
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'contact',
      from: before !== status ? CONTACT_LABELS[before] || null : null, to: CONTACT_LABELS[status],
      note: [w.vendor || w.contact_name ? `${CHANNEL_WORD[b.channel]} with ${w.vendor || w.contact_name}` : CHANNEL_WORD[b.channel], notes || null, response ? `They said: ${response}` : null,
        w.follow_up ? `Next follow-up ${w.follow_up}` : null].filter(Boolean).join(' · ').slice(0, 1000),
    });
    emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'communication' });
    const [communication] = (await communications([todo.id], { limit: 1 })).filter((c) => c.id === row.id);
    res.status(201).json({ communication: communication || { id: row.id }, workflow: out.value });
  } catch (err) {
    next(err);
  }
});

async function loadForOrder(req, res) {
  const { actor, todo } = await load(req, res);
  if (!todo) return {};
  const { ids } = await monitoredSet(actor.id);
  if (!mayReorder(actor, todo, ids)) {
    res.status(403).json({ error: 'Only a manager of this person or business can change the order' });
    return {};
  }
  return { actor, todo };
}

router.put('/:id(\\d+)/order', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await loadForOrder(req, res);
    if (!todo) return;
    const out = cleanOverride(req.body);
    if (out.error) return res.status(400).json({ error: out.error });
    await db.query(
      `INSERT INTO task_order_overrides (todo_id, move, reason, set_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (todo_id) DO UPDATE SET move = $2, reason = $3, set_by = $4, set_at = NOW()`,
      [todo.id, out.value.move, out.value.reason, actor.id]
    );
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'order_changed', to: out.value.move, note: out.value.reason });
    if (todo.assignee_id && todo.assignee_id !== actor.id) {
      await notify([todo.assignee_id], {
        type: 'todo_adjusted',
        title: 'Your order of work changed',
        body: `${actor.name} ${MOVE_WORDS[out.value.move]}: "${todo.title}". ${out.value.reason}`,
        data: { todoId: todo.id, screen: 'MyWork' },
      });
    }
    emitToUsers([...(await audienceIds(todo.id)), todo.assignee_id].filter(Boolean), 'todo:changed', { todoId: todo.id, action: 'order' });
    require('../services/focusSlots').refreshSoon(todo.id);
    res.json({ ok: true, override: { ...out.value, by_id: actor.id, by_name: actor.name } });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id(\\d+)/order', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await loadForOrder(req, res);
    if (!todo) return;
    const gone = await db.query('DELETE FROM task_order_overrides WHERE todo_id = $1 RETURNING move', [todo.id]);
    if (gone.rowCount) {
      await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'order_changed', from: gone.rows[0].move, to: 'auto', note: 'Back to its worked-out place' });
      emitToUsers([...(await audienceIds(todo.id)), todo.assignee_id].filter(Boolean), 'todo:changed', { todoId: todo.id, action: 'order' });
      require('../services/focusSlots').refreshSoon(todo.id);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Carry-forward (migration 107, rules in utils/carryForward.js, job in jobs/carryForward.js) ----

const CARRY_ROW = `w.id, w.day::text AS day, w.to_day::text AS to_day, w.reason, w.note, w.next_step, w.streak,
  w.person_id, pu.name AS person_name, w.stopped_by, su.name AS stopped_by_name, w.reminded_at, w.followed_at, w.escalated_at, w.created_at`;

router.get('/:id(\\d+)/carry', authenticate, async (req, res, next) => {
  try {
    const { todo } = await load(req, res);
    if (!todo) return;
    const history = (await db.query(
      `SELECT ${CARRY_ROW} FROM work_carry w LEFT JOIN users pu ON pu.id = w.person_id LEFT JOIN users su ON su.id = w.stopped_by
        WHERE w.todo_id = $1 ORDER BY w.day DESC LIMIT 30`,
      [todo.id]
    )).rows;
    res.json({ history, today: todayInAppZone(), settings: await loadCarrySettings() });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/carry', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res);
    if (!todo) return;
    if (!mayUpdate(todo, actor)) return res.status(403).json({ error: 'Only people on this task can stop it for today' });
    if (todo.is_done) return res.status(400).json({ error: 'This task is already finished' });
    const today = todayInAppZone();
    const settings = await loadCarrySettings();
    const stop = cleanStop(req.body, { today, settings });
    if (stop.error) return res.status(400).json({ error: stop.error });
    if (!canGoOn(todo, null)) {
      const why = todo.status === 'in_review' ? 'It is waiting for approval, so there is nothing to carry'
        : todo.status === 'blocked' || todo.status === 'on_hold' ? 'It is Stuck or On hold. Move it on first, then stop it for today'
          : 'It is waiting for other work or has an open blocker, so it cannot go on yet';
      return res.status(400).json({ error: why });
    }
    const prev = (await db.query(
      `SELECT to_day::text AS to_day, streak FROM work_carry WHERE todo_id = $1 AND day < $2::date ORDER BY day DESC LIMIT 1`,
      [todo.id, today]
    )).rows[0];
    const responsible = todo.assignee_id || todo.created_by || actor.id;
    const row = (await db.query(
      `INSERT INTO work_carry (todo_id, day, to_day, person_id, reason, note, next_step, streak, stopped_by)
       VALUES ($1, $2, $3, $4, 'stopped', $5, $6, $7, $8)
       ON CONFLICT (todo_id, day) DO UPDATE SET to_day = EXCLUDED.to_day, person_id = EXCLUDED.person_id, reason = 'stopped',
         note = EXCLUDED.note, next_step = EXCLUDED.next_step, stopped_by = EXCLUDED.stopped_by, reminded_at = NULL, followed_at = NULL
       RETURNING id`,
      [todo.id, today, stop.resume_on, responsible, stop.note, stop.next_step, streakAfter(prev, today), actor.id]
    )).rows[0];
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: responsible, kind: 'carried', to: stop.resume_on,
      note: [stop.note ? `Stopped at: ${stop.note}` : null, stop.next_step ? `Next: ${stop.next_step}` : null].filter(Boolean).join(' · ') || null,
    });
    emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'carry' });
    const carry = (await db.query(
      `SELECT ${CARRY_ROW} FROM work_carry w LEFT JOIN users pu ON pu.id = w.person_id LEFT JOIN users su ON su.id = w.stopped_by WHERE w.id = $1`,
      [row.id]
    )).rows[0];
    res.json({ carry });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id(\\d+)/carry', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res);
    if (!todo) return;
    if (!mayUpdate(todo, actor)) return res.status(403).json({ error: 'Only people on this task can change this' });
    const r = await db.query(`DELETE FROM work_carry WHERE todo_id = $1 AND day = $2::date AND reason = 'stopped' AND reminded_at IS NULL`, [todo.id, todayInAppZone()]);
    if (r.rowCount) {
      await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'carried', note: 'Goes on today after all' });
      emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'carry' });
    }
    res.json({ removed: r.rowCount });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

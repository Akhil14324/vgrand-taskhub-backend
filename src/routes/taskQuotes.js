const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { emitToUsers, notify } = require('../utils/notify');
const { loadActor } = require('../utils/org');
const { getTodoFor, audienceIds } = require('../services/todoQueries');
const { logEvent } = require('../services/todoTimeline');
const { mayUpdate } = require('../utils/taskAccess');
const { cleanQuote, STATUS_LABELS } = require('../utils/taskQuotes');
const { validDate } = require('../utils/workflowInfo');
const { todayInAppZone } = require('../utils/recurrence');

/**
 * Quotes on a work category or task (migration 112), under /api/todos/:id/quotes. Same permission rules as
 * PUT /api/todos/:id/workflow: an editor, the owner, the coordinator or a member of the task, within what the person
 * may see. Reading needs only that the person can see the task.
 *   GET    /:id/quotes                      the quotes, with their files
 *   POST   /:id/quotes                      add one { vendor_name | vendor_id, title, amount_text, quote_date, ... }
 *   PUT    /:id/quotes/:qid                 edit any field
 *   PUT    /:id/quotes/:qid/status          { status: awaited | received | shortlisted | rejected | expired }
 *   POST   /:id/quotes/:qid/select          { replace } select this vendor: records it on the task, ticks nothing
 *   POST   /:id/quotes/:qid/unselect        back to Received
 *   POST   /:id/quotes/:qid/requote         { follow_up, note } ask for a new quote: a follow-up in the vendor history
 * Every change is written to the task's activity.
 */
const router = express.Router();

const COLUMNS = `q.id, q.todo_id, q.vendor_id, q.vendor_name, q.title, q.amount_text, q.amount_rupees, q.gst_included,
  q.quote_date, q.quote_date_text, q.valid_until, q.status, q.in_bank_report, q.next_step, q.owner_id, ow.name AS owner_name,
  q.follow_up, q.notes, q.source, q.created_by, q.created_at, q.updated_at, q.selected_by, sb.name AS selected_by_name, q.selected_at`;
const dateOnly = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

async function load(req, res, { write = false } = {}) {
  const actor = await loadActor(req.user.id);
  const todo = await getTodoFor(req.params.id, actor.id, actor);
  if (!todo) { res.status(404).json({ error: 'Task not found' }); return {}; }
  if (write && !mayUpdate(todo, actor)) { res.status(403).json({ error: 'Only people on this task can change its quotes' }); return {}; }
  return { actor, todo };
}

async function quotesOf(todoIds, { id = null } = {}) {
  const rows = (await db.query(
    `SELECT ${COLUMNS} FROM task_quotes q LEFT JOIN users ow ON ow.id = q.owner_id LEFT JOIN users sb ON sb.id = q.selected_by
      WHERE q.todo_id = ANY($1::int[]) AND ($2::int IS NULL OR q.id = $2)
      ORDER BY (q.status = 'selected') DESC, q.amount_rupees NULLS LAST, q.id`, [todoIds, id]
  )).rows;
  const files = rows.length
    ? (await db.query(
      `SELECT id, quote_id, url, filename, mime, size_bytes AS size, created_at FROM todo_attachments
        WHERE quote_id = ANY($1::int[]) AND draft = FALSE ORDER BY id`, [rows.map((r) => r.id)]
    )).rows : [];
  return rows.map((r) => ({
    ...r, quote_date: dateOnly(r.quote_date), valid_until: dateOnly(r.valid_until), follow_up: dateOnly(r.follow_up),
    files: files.filter((f) => f.quote_id === r.id),
  }));
}

async function find(todo, qid) {
  const [q] = await quotesOf([todo.id], { id: parseInt(qid, 10) || -1 });
  return q || null;
}

const money = (q) => [q.vendor_name, q.amount_text].filter(Boolean).join(' ');
async function announce(todo) {
  emitToUsers(await audienceIds(todo.id), 'todo:changed', { todoId: todo.id, action: 'quotes' });
}
async function tellOwner(actor, todo, title, body) {
  const ids = [todo.assignee_id, todo.workflow?.coordinator_id].filter((x) => x && x !== actor.id);
  if (ids.length) await notify(ids, { type: 'todo_adjusted', title, body, data: { todoId: todo.id, screen: 'Departments', businessId: todo.business_id || null } });
}

/** The vendor row for a quote: the one given, or one found / made by name in the task's company. */
async function vendorFor(todo, actor, q) {
  if (q.vendor_id) {
    const v = (await db.query('SELECT id, name, business_id FROM vendors WHERE id = $1 AND archived_at IS NULL', [q.vendor_id])).rows[0];
    if (v && (!v.business_id || !todo.business_id || v.business_id === todo.business_id)) return v;
  }
  if (!q.vendor_name) return null;
  const biz = todo.business_id || null;
  const found = (await db.query(
    'SELECT id, name FROM vendors WHERE COALESCE(business_id, 0) = COALESCE($1::int, 0) AND LOWER(name) = LOWER($2) AND archived_at IS NULL ORDER BY id LIMIT 1', [biz, q.vendor_name]
  )).rows[0];
  if (found) return found;
  return (await db.query('INSERT INTO vendors (business_id, name, created_by) VALUES ($1, $2, $3) RETURNING id, name', [biz, q.vendor_name, actor.id])).rows[0];
}

router.get('/:id(\\d+)/quotes', authenticate, async (req, res, next) => {
  try {
    const { todo } = await load(req, res);
    if (!todo) return;
    res.json({ quotes: await quotesOf([todo.id]) });
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/quotes', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const out = cleanQuote({ status: 'received', ...req.body });
    if (out.error) return res.status(400).json({ error: out.error });
    const q = out.value;
    const vendor = await vendorFor(todo, actor, q);
    const row = (await db.query(
      `INSERT INTO task_quotes (todo_id, vendor_id, vendor_name, title, amount_text, amount_rupees, gst_included, quote_date, quote_date_text,
         valid_until, status, in_bank_report, next_step, owner_id, follow_up, notes, source, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [todo.id, vendor?.id || null, vendor?.name || q.vendor_name, q.title, q.amount_text || null, q.amount_rupees ?? null, q.gst_included ?? null,
        q.quote_date || null, q.quote_date_text || null, q.valid_until || null, q.status || 'received', !!q.in_bank_report, q.next_step || null,
        q.owner_id || null, q.follow_up || null, q.notes || null, q.source || null, actor.id]
    )).rows[0];
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_added', to: STATUS_LABELS[q.status || 'received'], note: `Quote added: ${money({ ...q, vendor_name: vendor?.name || q.vendor_name })} · ${q.title}` });
    await announce(todo);
    res.status(201).json({ quote: await find(todo, row.id) });
  } catch (err) { next(err); }
});

router.put('/:id(\\d+)/quotes/:qid(\\d+)', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const prev = await find(todo, req.params.qid);
    if (!prev) return res.status(404).json({ error: 'Quote not found' });
    const body = { ...req.body };
    delete body.status; // the status has its own routes (selecting also records the vendor)
    const out = cleanQuote(body, prev);
    if (out.error) return res.status(400).json({ error: out.error });
    const q = out.value;
    let vendor = null;
    if (body.vendor_name !== undefined || body.vendor_id !== undefined) vendor = await vendorFor(todo, actor, q);
    await db.query(
      `UPDATE task_quotes SET vendor_id = $2, vendor_name = $3, title = $4, amount_text = $5, amount_rupees = $6, gst_included = $7,
         quote_date = $8, quote_date_text = $9, valid_until = $10, in_bank_report = $11, next_step = $12, owner_id = $13, follow_up = $14,
         notes = $15, source = $16, updated_at = NOW() WHERE id = $1`,
      [prev.id, vendor ? vendor.id : q.vendor_id ?? prev.vendor_id, vendor ? vendor.name : q.vendor_name, q.title, q.amount_text || null, q.amount_rupees ?? null,
        q.gst_included ?? null, q.quote_date || null, q.quote_date_text || null, q.valid_until || null, !!q.in_bank_report, q.next_step || null,
        q.owner_id || null, q.follow_up || null, q.notes || null, q.source || null]
    );
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_changed', note: `Quote edited: ${money(q)} · ${q.title}` });
    await announce(todo);
    res.json({ quote: await find(todo, prev.id) });
  } catch (err) { next(err); }
});

router.put('/:id(\\d+)/quotes/:qid(\\d+)/status', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const prev = await find(todo, req.params.qid);
    if (!prev) return res.status(404).json({ error: 'Quote not found' });
    const out = cleanQuote({ status: req.body?.status }, prev);
    if (out.error) return res.status(400).json({ error: out.error });
    await db.query('UPDATE task_quotes SET status = $2, updated_at = NOW() WHERE id = $1', [prev.id, out.value.status]);
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_changed',
      from: STATUS_LABELS[prev.status], to: STATUS_LABELS[out.value.status], note: `Quote ${STATUS_LABELS[out.value.status].toLowerCase()}: ${money(prev)}`,
    });
    await announce(todo);
    res.json({ quote: await find(todo, prev.id) });
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/quotes/:qid(\\d+)/select', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const q = await find(todo, req.params.qid);
    if (!q) return res.status(404).json({ error: 'Quote not found' });
    if (q.status === 'selected') return res.json({ quote: q });
    if (q.status === 'awaited') return res.status(400).json({ error: 'This quote has not arrived yet' });
    const other = (await quotesOf([todo.id])).find((x) => x.status === 'selected');
    if (other && !req.body?.replace) return res.status(409).json({ error: `${other.vendor_name} is selected. Change the selection to use this vendor instead.`, selected_quote_id: other.id });
    if (other) await db.query(`UPDATE task_quotes SET status = 'received', selected_by = NULL, selected_at = NULL, updated_at = NOW() WHERE id = $1`, [other.id]);
    const vendor = await vendorFor(todo, actor, q);
    await db.query(`UPDATE task_quotes SET status = 'selected', selected_by = $2, selected_at = NOW(), vendor_id = COALESCE(vendor_id, $3), updated_at = NOW() WHERE id = $1`, [q.id, actor.id, vendor?.id || null]);
    // The vendor goes on the task (its "vendor" in Vendor and follow-up). Nothing is ticked or finished.
    if (vendor) {
      await db.query(
        `UPDATE todos SET workflow = COALESCE(workflow, '{}'::jsonb) || jsonb_build_object('vendor_id', $2::int, 'vendor', $3::text), updated_at = NOW() WHERE id = $1`,
        [todo.id, vendor.id, vendor.name]
      );
    }
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_selected',
      from: other ? other.vendor_name : null, to: vendor?.name || q.vendor_name, note: `Quote selected: ${money({ ...q, vendor_name: vendor?.name || q.vendor_name })}`,
    });
    await tellOwner(actor, todo, 'A quote was selected', `${actor.name} selected ${money(q)} for "${todo.title}".`);
    await announce(todo);
    res.json({ quote: await find(todo, q.id) });
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)/quotes/:qid(\\d+)/unselect', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const q = await find(todo, req.params.qid);
    if (!q) return res.status(404).json({ error: 'Quote not found' });
    if (q.status !== 'selected') return res.status(400).json({ error: 'This quote is not selected' });
    await db.query(`UPDATE task_quotes SET status = 'received', selected_by = NULL, selected_at = NULL, updated_at = NOW() WHERE id = $1`, [q.id]);
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_selected', from: q.vendor_name, to: null, note: `Quote unselected: ${money(q)}` });
    await tellOwner(actor, todo, 'A quote was unselected', `${actor.name} took back the selection of ${money(q)} for "${todo.title}".`);
    await announce(todo);
    res.json({ quote: await find(todo, q.id) });
  } catch (err) { next(err); }
});

// Ask the vendor for a new quote: the quote goes back to Awaited with a follow-up date, and the vendor's history on
// the task gets a line (vendor_communications), so it also shows in Vendor and follow-up.
router.post('/:id(\\d+)/quotes/:qid(\\d+)/requote', authenticate, async (req, res, next) => {
  try {
    const { actor, todo } = await load(req, res, { write: true });
    if (!todo) return;
    const q = await find(todo, req.params.qid);
    if (!q) return res.status(404).json({ error: 'Quote not found' });
    if (q.status === 'selected') return res.status(400).json({ error: 'Unselect the quote before asking for a new one' });
    const followUp = req.body?.follow_up || null;
    if (followUp && !validDate(followUp)) return res.status(400).json({ error: 'Use a real date (YYYY-MM-DD)' });
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
    const text = `Asked ${q.vendor_name} for a new quote: ${q.title}${note ? `. ${note}` : ''}`;
    await db.query(`UPDATE task_quotes SET status = 'awaited', follow_up = $2, updated_at = NOW() WHERE id = $1`, [q.id, followUp]);
    await db.query(
      `INSERT INTO vendor_communications (todo_id, vendor_id, channel, status_after, notes, follow_up, created_by)
       VALUES ($1, $2, 'other', 'awaiting_response', $3, $4, $5)`, [todo.id, q.vendor_id, text, followUp, actor.id]
    );
    await db.query(
      `UPDATE todos SET workflow = COALESCE(workflow, '{}'::jsonb) || jsonb_build_object('last_contact', $2::text, 'contact_status', 'awaiting_response')
         || CASE WHEN $3::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('follow_up', $3::text) END, updated_at = NOW() WHERE id = $1`,
      [todo.id, todayInAppZone(), followUp]
    );
    await logEvent({ todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'quote_changed', from: STATUS_LABELS[q.status], to: 'Awaited', note: `${text}${followUp ? ` · follow up ${followUp}` : ''}` });
    await announce(todo);
    res.json({ quote: await find(todo, q.id) });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.quotesOf = quotesOf;

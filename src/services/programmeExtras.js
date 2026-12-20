const db = require('../db');
const prog = require('./programme');
const { toNum, toStr } = require('./programmeSchedule');
const { todayInAppZone } = require('../utils/recurrence');
const { writeXlsx } = require('../utils/xlsxWriter');
const { makePdf } = require('../utils/simplePdf');
const taskCodes = require('./taskCodes');

const { day, httpError } = prog;
const lead = (info) => { if (!info.leader) throw httpError(403, 'Only leadership and department editors can change this'); };

// ------------------------------------------------------------------------------------------------------------ checks
async function listChecks(actor, programmeId, { floor, status } = {}) {
  await prog.forActor(actor, programmeId);
  const programme = await prog.programmeRow(programmeId);
  const codes = await taskCodes.codesFor(programme.business_id);
  const rows = (await db.query(
    `SELECT c.*, f.code AS floor_code, t.impact, t.if_missed, t.before_text, t.authority, t.code AS template_code,
            a.key AS gate_key, a.name AS gate_name, a.todo_id AS gate_todo, a.status AS gate_status, a.early_start AS gate_start
       FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id
       LEFT JOIN programme_floors f ON f.id = c.floor_id LEFT JOIN programme_activities a ON a.id = c.gate_activity_id
      WHERE c.programme_id = $1 AND ($2::text IS NULL OR f.code = $2) AND ($3::text IS NULL OR c.status = $3)
      ORDER BY c.due_on NULLS LAST, c.id`, [programmeId, floor || null, status || null])).rows;
  // The site photos on the task of the step a check gates: pour checklists show them beside the sign-offs.
  const gateTodos = [...new Set(rows.map((c) => c.gate_todo).filter(Boolean))];
  const photos = new Map();
  if (gateTodos.length) {
    for (const a of (await db.query(`SELECT id, todo_id, url, filename, mime FROM todo_attachments WHERE todo_id = ANY($1::int[]) AND draft = FALSE AND comment_id IS NULL AND (mime LIKE 'image/%') ORDER BY id`, [gateTodos])).rows) {
      if (!photos.has(a.todo_id)) photos.set(a.todo_id, []);
      photos.get(a.todo_id).push({ id: a.id, url: a.url, filename: a.filename });
    }
  }
  return rows.map((c) => ({
    photos: photos.get(c.gate_todo) || [], gate_todo: c.gate_todo || null,
    id: c.id, key: c.key, title: c.title, status: c.status, impact: c.impact, if_missed: c.if_missed, before: c.before_text, authority: c.authority,
    floor: c.floor_code, due_on: day(c.due_on), start_by: day(c.start_by), done_at: c.done_at, na_reason: c.na_reason, evidence_note: c.evidence_note,
    signoffs: c.signoffs || [], ref_no: c.ref_no, applied_on: day(c.applied_on), expected_on: day(c.expected_on), received_on: day(c.received_on), notes: c.notes,
    gate: c.gate_key ? { id: c.gate_activity_id, key: c.gate_key, name: c.gate_name, code: c.gate_todo ? codes.get(c.gate_todo) || null : null, status: c.gate_status, early_start: day(c.gate_start) } : null,
  }));
}

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const addDays = (dateStr, n) => toStr(toNum(dateStr) + n);

/**
 * Add a check the plan missed (a pour checklist for a new floor, a pressure test). It can be tied to the step it must
 * be done before (`gate_activity_id`) and to a floor; with a check type (`template_id`) it also says what happens if it is missed.
 * body: { title, due_on?, gate_activity_id?, template_id?, floor_code?, notes? }. Leadership and department editors.
 */
async function addCheck(actor, programmeId, body = {}) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const title = String(body.title || '').trim().slice(0, 300);
  if (!title) throw httpError(400, 'Give the check a name');
  const gate = body.gate_activity_id ? (await db.query('SELECT id, late_start, early_start FROM programme_activities WHERE id = $1 AND programme_id = $2', [parseInt(body.gate_activity_id, 10) || 0, programmeId])).rows[0] : null;
  if (body.gate_activity_id && !gate) throw httpError(404, 'That step is not in this plan');
  const tpl = body.template_id ? (await db.query('SELECT id FROM programme_check_templates WHERE id = $1 AND programme_id = $2', [parseInt(body.template_id, 10) || 0, programmeId])).rows[0] : null;
  if (body.template_id && !tpl) throw httpError(404, 'That check type is not in this plan');
  const floor = body.floor_code ? (await db.query('SELECT id FROM programme_floors WHERE programme_id = $1 AND code = $2', [programmeId, String(body.floor_code)])).rows[0] : null;
  if (body.floor_code && !floor) throw httpError(400, 'That floor is not in this plan');
  if (body.due_on && !isDate(body.due_on)) throw httpError(400, 'Write the date as YYYY-MM-DD');
  const due = body.due_on || (gate && prog.day(gate.late_start)) || null;
  if (!due) throw httpError(400, 'Say when it is due, or the step it must be done before');
  const n = (await db.query(`SELECT COALESCE(MAX(SUBSTRING(key FROM 5)::int), 0) + 1 AS n FROM programme_checks WHERE programme_id = $1 AND key ~ '^CHK\\.[0-9]+$'`, [programmeId])).rows[0].n;
  const r = await db.query(
    `INSERT INTO programme_checks (programme_id, key, template_id, floor_id, title, gate_activity_id, due_on, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, key`,
    [programmeId, `CHK.${n}`, tpl ? tpl.id : null, floor ? floor.id : null, title, gate ? gate.id : null, due, String(body.notes || '').slice(0, 2000) || null]);
  await prog.logEvent(programmeId, 'check_added', r.rows[0].id, { title, due, gate: gate ? gate.id : null }, actor.id);
  await prog.announce(programmeId, 'check', { checkId: r.rows[0].id });
  return { id: r.rows[0].id, key: r.rows[0].key, due_on: due };
}

async function patchCheck(actor, programmeId, checkId, body) {
  const info = await prog.forActor(actor, programmeId);
  const c = (await db.query(
    `SELECT c.*, t.impact, a.todo_id AS gate_todo FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id
       LEFT JOIN programme_activities a ON a.id = c.gate_activity_id WHERE c.id = $1 AND c.programme_id = $2`, [checkId, programmeId])).rows[0];
  if (!c) throw httpError(404, 'Check not found');
  // Signing a check off, or saying it is not needed, is for leadership and department editors, not every member of the business.
  if ((body.status || body.signoffs) && !info.leader) throw httpError(403, 'Only leadership and department editors can sign off a check');
  const set = []; const vals = [c.id];
  const add = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };
  if (body.status) {
    if (!['open', 'done', 'na'].includes(body.status)) throw httpError(400, 'Status must be open, done or na');
    if (body.status === 'na' && !String(body.na_reason || '').trim()) throw httpError(400, 'Say why it is not needed');
    if (body.status === 'done' && c.impact === 'cannot_fix' && !body.skip_photo_reason) {
      const n = c.gate_todo ? (await db.query('SELECT COUNT(*)::int AS n FROM todo_attachments WHERE todo_id = $1 AND COALESCE(draft, FALSE) = FALSE', [c.gate_todo])).rows[0].n : 0;
      if (!n) throw httpError(409, 'This cannot be fixed later. Add at least one site photo, or say why not', { code: 'photo_needed' });
    }
    add('status', body.status);
    add('done_at', body.status === 'done' ? new Date() : null); add('done_by', body.status === 'done' ? actor.id : null);
    add('na_reason', body.status === 'na' ? String(body.na_reason).trim() : null);
    await prog.logEvent(programmeId, body.status === 'na' ? 'check_na' : 'check_done', c.id, { status: body.status, skipped_photo: !!body.skip_photo_reason, skip_photo_reason: body.skip_photo_reason ? String(body.skip_photo_reason).slice(0, 500) : null }, actor.id);
  }
  if (body.signoffs) add('signoffs', JSON.stringify((body.signoffs || []).slice(0, 6).map((s) => ({ role: String(s.role || '').slice(0, 60), name: String(s.name || '').slice(0, 100), at: s.at || new Date().toISOString() }))));
  for (const k of ['evidence_note', 'notes', 'ref_no']) if (body[k] !== undefined) add(k, String(body[k] || '').slice(0, 2000) || null);
  for (const k of ['applied_on', 'expected_on', 'received_on']) if (body[k] !== undefined) add(k, body[k] || null);
  if (!set.length) return { ok: true };
  await db.query(`UPDATE programme_checks SET ${set.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
  await prog.announce(programmeId, 'check', { checkId: c.id });
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------------ long lead
async function listLongLead(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  const today = todayInAppZone();
  const rows = (await db.query(
    `SELECT l.*, v.name AS vendor_name FROM programme_long_lead l LEFT JOIN vendors v ON v.id = l.vendor_id WHERE l.programme_id = $1 ORDER BY l.order_by NULLS LAST, l.id`, [programmeId])).rows;
  const out = [];
  for (const l of rows) {
    const quotes = (await db.query(
      `SELECT q.id, q.vendor_name, q.title, q.amount_text, q.status FROM programme_long_lead_quotes x JOIN task_quotes q ON q.id = x.quote_id WHERE x.long_lead_id = $1 ORDER BY q.id`, [l.id])).rows;
    out.push({
      id: l.id, code: l.code, item: l.item, lead_weeks: l.lead_weeks, need_on: day(l.need_on), order_by: day(l.order_by), status: l.status, notes: l.notes,
      ordered_on: day(l.ordered_on), expected_on: day(l.expected_on), delivered_on: day(l.delivered_on), vendor_id: l.vendor_id, vendor_name: l.vendor_name,
      category_todo_id: l.category_todo_id, quotes, days_to_order_by: l.order_by ? toNum(day(l.order_by)) - toNum(today) : null, is_estimate: true,
    });
  }
  return out;
}

/**
 * Add a long-lead order the plan missed (a lift, a generator, a scanner). `order_by` is the date it must be ordered by; leave it
 * out and it is worked out as the date it is needed on site less the lead time in weeks (an estimate).
 * body: { item, need_on (YYYY-MM-DD), lead_weeks, order_by?, category_todo_id?, need_on_activity_id?, notes? }.
 */
async function addLongLead(actor, programmeId, body = {}) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const item = String(body.item || '').trim().slice(0, 300);
  if (!item) throw httpError(400, 'Say what has to be ordered');
  const act = body.need_on_activity_id ? (await db.query('SELECT id, early_start FROM programme_activities WHERE id = $1 AND programme_id = $2', [parseInt(body.need_on_activity_id, 10) || 0, programmeId])).rows[0] : null;
  if (body.need_on_activity_id && !act) throw httpError(404, 'That step is not in this plan');
  const needOn = body.need_on || (act && prog.day(act.early_start)) || null;
  if (!needOn || !isDate(needOn)) throw httpError(400, 'Say the date it is needed on site (YYYY-MM-DD)');
  const weeks = body.lead_weeks == null || body.lead_weeks === '' ? null : Math.max(0, Math.min(200, parseInt(body.lead_weeks, 10)));
  if (body.lead_weeks != null && body.lead_weeks !== '' && !Number.isFinite(weeks)) throw httpError(400, 'The lead time is a number of weeks');
  if (body.order_by && !isDate(body.order_by)) throw httpError(400, 'Write the order-by date as YYYY-MM-DD');
  const orderBy = body.order_by || (weeks != null ? addDays(needOn, -7 * weeks) : null);
  const cat = body.category_todo_id ? (await db.query('SELECT id FROM todos WHERE id = $1 AND business_id = $2 AND parent_id IS NULL', [parseInt(body.category_todo_id, 10) || 0, info.programme.business_id])).rows[0] : null;
  if (body.category_todo_id && !cat) throw httpError(400, 'Pick a work category of this business');
  const n = (await db.query(`SELECT COALESCE(MAX(SUBSTRING(code FROM 2)::int), 0) + 1 AS n FROM programme_long_lead WHERE programme_id = $1 AND code ~ '^L[0-9]+$'`, [programmeId])).rows[0].n;
  const r = await db.query(
    `INSERT INTO programme_long_lead (programme_id, code, item, lead_weeks, need_on, order_by, need_on_activity_id, category_todo_id, status, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'not_ordered', $9) RETURNING id, code`,
    [programmeId, `L${String(n).padStart(2, '0')}`, item, weeks, needOn, orderBy, act ? act.id : null, cat ? cat.id : null, String(body.notes || '').slice(0, 2000) || null]);
  await prog.logEvent(programmeId, 'long_lead_added', r.rows[0].id, { item, need_on: needOn, order_by: orderBy }, actor.id);
  return { id: r.rows[0].id, code: r.rows[0].code, order_by: orderBy, is_estimate: !body.order_by };
}

async function patchLongLead(actor, programmeId, id, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const set = []; const vals = [id, programmeId];
  const add = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };
  if (body.status) { if (!['not_ordered', 'ordered', 'delivered', 'installed'].includes(body.status)) throw httpError(400, 'Unknown status'); add('status', body.status); }
  for (const k of ['ordered_on', 'expected_on', 'delivered_on']) if (body[k] !== undefined) add(k, body[k] || null);
  if (body.vendor_id !== undefined) add('vendor_id', body.vendor_id || null);
  if (body.notes !== undefined) add('notes', String(body.notes || '').slice(0, 2000) || null);
  if (body.lead_weeks !== undefined) add('lead_weeks', Math.max(0, parseInt(body.lead_weeks, 10) || 0));
  if (!set.length) return { ok: true };
  const r = await db.query(`UPDATE programme_long_lead SET ${set.join(', ')} WHERE id = $1 AND programme_id = $2 RETURNING id`, vals);
  if (!r.rowCount) throw httpError(404, 'Not found');
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------------ issues, conflicts
async function listIssues(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  return (await db.query(`SELECT i.*, f.code AS floor_code FROM programme_issues i LEFT JOIN programme_floors f ON f.id = i.floor_id WHERE i.programme_id = $1 ORDER BY (i.status = 'closed'), i.close_by NULLS LAST, i.id`, [programmeId])).rows
    .map((i) => ({ ...i, close_by: day(i.close_by), raised_on: day(i.raised_on) }));
}
async function addIssue(actor, programmeId, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const title = String(body.title || '').trim();
  if (!title) throw httpError(400, 'Give the drawing point a title');
  const n = (await db.query(`SELECT COUNT(*)::int + 1 AS n FROM programme_issues WHERE programme_id = $1`, [programmeId])).rows[0].n;
  const r = await db.query(
    `INSERT INTO programme_issues (programme_id, code, title, detail, raised_with, raised_on, close_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, code`,
    [programmeId, `D${n}x${Date.now() % 1000}`, title.slice(0, 300), body.detail || null, body.raised_with || null, body.raised_on || null, body.close_by || null]);
  return r.rows[0];
}
async function patchIssue(actor, programmeId, id, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const set = []; const vals = [id, programmeId];
  const add = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };
  if (body.status) { if (!['open', 'raised', 'answered', 'closed'].includes(body.status)) throw httpError(400, 'Unknown status'); add('status', body.status); }
  for (const k of ['answer', 'raised_with', 'detail', 'title']) if (body[k] !== undefined) add(k, String(body[k] || '').slice(0, 3000) || null);
  for (const k of ['raised_on', 'close_by']) if (body[k] !== undefined) add(k, body[k] || null);
  if (!set.length) return { ok: true };
  const r = await db.query(`UPDATE programme_issues SET ${set.join(', ')} WHERE id = $1 AND programme_id = $2 RETURNING id`, vals);
  if (!r.rowCount) throw httpError(404, 'Not found');
  return { ok: true };
}
async function listConflicts(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  return (await db.query(`SELECT * FROM programme_conflicts WHERE programme_id = $1 ORDER BY (status = 'resolved'), id`, [programmeId])).rows;
}
/** Raise a clash between plans (a duct against a beam, two drawings that disagree). body: { title, detail?, todo_ids? }. */
async function addConflict(actor, programmeId, body = {}) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const title = String(body.title || '').trim().slice(0, 300);
  if (!title) throw httpError(400, 'Give the conflict a title');
  const todoIds = [...new Set((Array.isArray(body.todo_ids) ? body.todo_ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 10);
  const n = (await db.query(`SELECT COALESCE(MAX(SUBSTRING(code FROM 2)::int), 0) + 1 AS n FROM programme_conflicts WHERE programme_id = $1 AND code ~ '^K[0-9]+$'`, [programmeId])).rows[0].n;
  const r = await db.query(`INSERT INTO programme_conflicts (programme_id, code, title, detail, todo_ids) VALUES ($1, $2, $3, $4, $5) RETURNING id, code`,
    [programmeId, `K${n}`, title, String(body.detail || '').slice(0, 2000) || null, todoIds]);
  await prog.logEvent(programmeId, 'conflict_added', r.rows[0].id, { title }, actor.id);
  return r.rows[0];
}

async function resolveConflict(actor, programmeId, id, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  if (body.status === 'open') { await db.query(`UPDATE programme_conflicts SET status = 'open', resolution = NULL, resolved_by = NULL, resolved_at = NULL WHERE id = $1 AND programme_id = $2`, [id, programmeId]); return { ok: true }; }
  if (!String(body.resolution || '').trim()) throw httpError(400, 'Write how it was settled');
  const r = await db.query(`UPDATE programme_conflicts SET status = 'resolved', resolution = $3, resolved_by = $4, resolved_at = NOW() WHERE id = $1 AND programme_id = $2 RETURNING id`, [id, programmeId, String(body.resolution).slice(0, 2000), actor.id]);
  if (!r.rowCount) throw httpError(404, 'Not found');
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------------------ holidays, delays
async function listHolidays(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  return (await db.query('SELECT id, day, note FROM programme_holidays WHERE programme_id = $1 ORDER BY day', [programmeId])).rows.map((h) => ({ ...h, day: day(h.day) }));
}
async function addHoliday(actor, programmeId, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.day || ''))) throw httpError(400, 'Give the day as YYYY-MM-DD');
  await db.query('INSERT INTO programme_holidays (programme_id, day, note) VALUES ($1, $2, $3) ON CONFLICT (programme_id, day) DO UPDATE SET note = EXCLUDED.note', [programmeId, body.day, String(body.note || '').slice(0, 200) || null]);
  await prog.logEvent(programmeId, 'setting_changed', null, { holiday_added: body.day }, actor.id);
  prog.scheduleRecalc(programmeId, { actorId: actor.id, reason: 'holiday added' });
  return { ok: true };
}
async function removeHoliday(actor, programmeId, id) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  await db.query('DELETE FROM programme_holidays WHERE id = $1 AND programme_id = $2', [id, programmeId]);
  await prog.logEvent(programmeId, 'setting_changed', null, { holiday_removed: id }, actor.id);
  prog.scheduleRecalc(programmeId, { actorId: actor.id, reason: 'holiday removed' });
  return { ok: true };
}
async function delayLog(actor, programmeId, { days, reason } = {}) {
  await prog.forActor(actor, programmeId);
  const rows = (await db.query(
    `SELECT d.*, a.key, a.name, a.todo_id, dp.name AS department FROM programme_delays d JOIN programme_activities a ON a.id = d.activity_id LEFT JOIN departments dp ON dp.id = a.department_id
      WHERE d.programme_id = $1 AND ($2::text IS NULL OR d.reason = $2) AND d.logged_at >= NOW() - ($3::int || ' days')::interval ORDER BY d.logged_at DESC LIMIT 300`,
    [programmeId, reason || null, Math.max(1, parseInt(days, 10) || 3650)])).rows;
  const by = (k) => { const m = {}; for (const r of rows) m[r[k] || 'none'] = (m[r[k] || 'none'] || 0) + r.days; return Object.entries(m).map(([key, total]) => ({ key, total })).sort((a, b) => b.total - a.total); };
  return { entries: rows.map((r) => ({ id: r.id, activity: r.name, key: r.key, days: r.days, reason: r.reason, note: r.note, department: r.department, logged_at: r.logged_at })), by_reason: by('reason'), by_department: by('department'), total_days: rows.reduce((n, r) => n + r.days, 0) };
}

// ------------------------------------------------------------------------------------------------------------ licences, payments
async function listLicences(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  const programme = await prog.programmeRow(programmeId);
  const codes = await taskCodes.codesFor(programme.business_id);
  const rows = (await db.query(
    `SELECT a.id AS activity_id, a.key, a.name, a.status, a.todo_id, a.early_finish, l.id, l.ref_no, l.issued_on, l.valid_until, l.renew_every_months, l.renew_lead_days, l.renewal_todo_id
       FROM programme_activities a LEFT JOIN programme_licences l ON l.activity_id = a.id WHERE a.programme_id = $1 AND a.kind = 'approval' ORDER BY a.early_start, a.id`, [programmeId])).rows;
  return rows.map((r) => ({ ...r, code: r.todo_id ? codes.get(r.todo_id) || null : null, issued_on: day(r.issued_on), valid_until: day(r.valid_until), early_finish: day(r.early_finish) }));
}
async function saveLicence(actor, programmeId, activityId, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const a = (await db.query('SELECT id FROM programme_activities WHERE id = $1 AND programme_id = $2 AND kind = $3', [activityId, programmeId, 'approval'])).rows[0];
  if (!a) throw httpError(404, 'Approval not found');
  await db.query(
    `INSERT INTO programme_licences (programme_id, activity_id, ref_no, issued_on, valid_until, renew_every_months, renew_lead_days, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (activity_id) DO UPDATE SET ref_no = EXCLUDED.ref_no, issued_on = EXCLUDED.issued_on, valid_until = EXCLUDED.valid_until,
       renew_every_months = EXCLUDED.renew_every_months, renew_lead_days = EXCLUDED.renew_lead_days, notes = EXCLUDED.notes, renewal_notified_at = NULL`,
    [programmeId, activityId, body.ref_no || null, body.issued_on || null, body.valid_until || null, body.renew_every_months || null, body.renew_lead_days == null ? 60 : parseInt(body.renew_lead_days, 10), body.notes || null]);
  return { ok: true };
}
async function listPayments(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  return (await db.query(
    `SELECT m.*, v.name AS vendor_name, a.key AS activity_key, a.name AS activity_name, a.status AS activity_status FROM programme_payment_milestones m
       LEFT JOIN vendors v ON v.id = m.vendor_id LEFT JOIN programme_activities a ON a.id = m.activity_id WHERE m.programme_id = $1 ORDER BY m.id`, [programmeId])).rows
    .map((m) => ({ ...m, paid_on: day(m.paid_on) }));
}
async function savePayment(actor, programmeId, id, body) {
  const info = await prog.forActor(actor, programmeId); lead(info);
  const f = [body.package, body.activity_id || null, body.vendor_id || null, body.percent ?? null, body.amount ?? null, body.notes || null];
  if (!id) {
    if (!String(body.package || '').trim()) throw httpError(400, 'Name the package');
    const r = await db.query(`INSERT INTO programme_payment_milestones (programme_id, package, activity_id, vendor_id, percent, amount, notes) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [programmeId, ...f]);
    // The work that triggers it may already be done: it is due at once.
    if (f[1]) {
      const done = (await db.query(`SELECT 1 FROM programme_activities WHERE id = $1 AND status = 'done'`, [f[1]])).rowCount;
      if (done) await paymentsDue(programmeId, f[1], actor.id);
    }
    return { id: r.rows[0].id };
  }
  const set = []; const vals = [id, programmeId];
  const add = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };
  if (body.status) { if (!['not_due', 'due', 'paid'].includes(body.status)) throw httpError(400, 'Unknown status'); add('status', body.status); if (body.status === 'paid') add('paid_on', body.paid_on || todayInAppZone()); }
  for (const k of ['package', 'notes']) if (body[k] !== undefined) add(k, body[k]);
  for (const k of ['percent', 'amount', 'activity_id', 'vendor_id']) if (body[k] !== undefined) add(k, body[k] || null);
  if (!set.length) return { ok: true };
  await db.query(`UPDATE programme_payment_milestones SET ${set.join(', ')} WHERE id = $1 AND programme_id = $2`, vals);
  return { ok: true };
}

/** When an activity is done: payment milestones that wait on it turn due, with a Finance task (no owner) and a note to the editors. */
async function paymentsDue(programmeId, activityId, actorId) {
  const rows = (await db.query(`SELECT * FROM programme_payment_milestones WHERE programme_id = $1 AND activity_id = $2 AND status = 'not_due'`, [programmeId, activityId])).rows;
  if (!rows.length) return 0;
  const programme = await prog.programmeRow(programmeId);
  const fin = (await db.query(`SELECT id FROM departments WHERE business_id = $1 AND LOWER(name) LIKE 'finance%' AND archived_at IS NULL ORDER BY id LIMIT 1`, [programme.business_id])).rows[0];
  const cat = fin ? (await db.query(`SELECT o.id FROM todos o JOIN task_classifications c ON c.todo_id = o.id WHERE c.department_id = $1 AND o.parent_id IS NULL AND o.business_id = $2 ORDER BY o.id LIMIT 1`, [fin.id, programme.business_id])).rows[0] : null;
  const { notify } = require('../utils/notify');
  for (const m of rows) {
    let todoId = null;
    if (cat) {
      const t = await db.query(
        `INSERT INTO todos (created_by, title, notes, parent_id, business_id, labels, status, priority, is_done, review_state, item_type)
         VALUES ($1, $2, $3, $4, $5, ARRAY['Hospital'], 'todo', 2, FALSE, 'accepted', 'task') RETURNING id`,
        [actorId || programme.created_by, `Payment due: ${m.package}`.slice(0, 500), `Milestone reached. ${m.percent ? m.percent + '% ' : ''}${m.amount ? 'Rs ' + m.amount : ''}`.trim(), cat.id, programme.business_id]);
      todoId = t.rows[0].id;
    }
    await db.query(`UPDATE programme_payment_milestones SET status = 'due', due_todo_id = $2 WHERE id = $1`, [m.id, todoId]);
    await notify(await prog.editorIds(programme.business_id), { type: 'payment_due', title: `Payment due: ${m.package}`, body: 'The work that triggers it is done.', data: { screen: 'Departments', businessId: programme.business_id, view: 'road' } });
  }
  return rows.length;
}

// ------------------------------------------------------------------------------------------------------------ gantt, events, sheets
async function gantt(actor, programmeId, filters = {}) {
  await prog.forActor(actor, programmeId);
  await prog.ensureFresh(programmeId);
  const list = await listActivities(programmeId, { floor: filters.floor, department: filters.department, critical: filters.critical === '1' || filters.critical === true, from: filters.from, to: filters.to });
  const ids = new Set(list.activities.map((a) => a.id));
  const links = (await db.query('SELECT pred_id, succ_id, type, lag_days FROM programme_links WHERE programme_id = $1', [programmeId])).rows.filter((l) => ids.has(l.pred_id) && ids.has(l.succ_id));
  const programme = await prog.programmeRow(programmeId);
  return { bars: list.activities, links, floors: list.floors, departments: list.departments, today: todayInAppZone(), opening_date: day(programme.opening_date), early_opening: day(programme.early_opening) };
}
const listActivities = (...a) => prog.listActivities(...a);

async function events(actor, programmeId, { limit = 100 } = {}) {
  await prog.forActor(actor, programmeId);
  return (await db.query(`SELECT e.id, e.kind, e.ref, e.payload, e.created_at, u.name AS actor FROM programme_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.programme_id = $1 ORDER BY e.id DESC LIMIT $2`, [programmeId, Math.min(500, limit)])).rows;
}

/** The plain-text "next 2 weeks" sheet for one department (or all), to paste into WhatsApp or print. */
async function weeklySheet(actor, programmeId, { department, format = 'text', days = 14 } = {}) {
  await prog.forActor(actor, programmeId);
  const rd = await prog.road(programmeId);
  const list = await listActivities(programmeId, {});
  const today = todayInAppZone();
  const end = toStr(toNum(today) + days);
  const dept = department ? list.departments.find((d) => String(d.id) === String(department) || d.name.toLowerCase() === String(department).toLowerCase()) : null;
  const inDept = (a) => !dept || a.department_id === dept.id;
  const codes = (a) => (a.code ? `${a.code} ` : '');
  const fmt = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const open = list.activities.filter((a) => a.status !== 'done' && a.kind !== 'milestone' && inDept(a));
  const starts = open.filter((a) => a.status === 'open' && a.early_start >= today && a.early_start <= end).sort((x, y) => x.early_start.localeCompare(y.early_start));
  const underway = open.filter((a) => a.status === 'in_progress');
  const checks = (await listChecks(actor, programmeId, { status: 'open' })).filter((c) => c.due_on && c.due_on <= end && (!dept || true));
  const orders = (await listLongLead(actor, programmeId)).filter((l) => l.status === 'not_ordered' && l.order_by && l.order_by <= end);
  const byArea = new Map();
  for (const a of starts) { const k = a.area || a.department || 'Other'; if (!byArea.has(k)) byArea.set(k, []); byArea.get(k).push(a); }
  const lines = [`Next ${days} days${dept ? `: ${dept.name}` : ''} (${fmt(today)} to ${fmt(end)}). Dates are estimates.`, `Opening: ${fmt(rd.programme.opening_date)} ${rd.programme.opening_date.slice(0, 4)}; ${rd.days_to_opening} days to go.`, ''];
  lines.push('# Starting');
  if (!starts.length) lines.push('Nothing is due to start in this window.');
  for (const [area, items] of byArea) { lines.push(`${area}:`); for (const a of items) lines.push(`  ${fmt(a.early_start)}  ${codes(a)}${a.name} (${a.duration_days} working days, estimate)`); }
  lines.push('', '# Under way');
  if (!underway.length) lines.push('Nothing marked as under way.');
  for (const a of underway) lines.push(`  ${codes(a)}${a.name}, due ${fmt(a.early_finish)}`);
  lines.push('', '# Must be ready first');
  const g = await prog.graph(programmeId);
  const byId = new Map(g.activities.map((x) => [x.id, x]));
  const codeMap = await taskCodes.codesFor((await prog.programmeRow(programmeId)).business_id);
  let any = false;
  for (const a of starts.slice(0, 25)) {
    const waits = prog.blockingPreds(byId.get(a.id), g, byId);
    if (waits.length) { any = true; lines.push(`  ${codes(a)}${a.name} needs: ${waits.slice(0, 3).map((w) => `${w.pred.todo_id ? (codeMap.get(w.pred.todo_id) || '') + ' ' : ''}${w.pred.name}`).join('; ')}`); }
  }
  if (!any) lines.push('  Nothing is waiting on other work.');
  lines.push('', '# Checks due');
  if (!checks.length) lines.push('None in this window.');
  for (const c of checks.slice(0, 20)) lines.push(`  ${fmt(c.due_on)}  ${c.title}`);
  lines.push('', '# Orders due');
  if (!orders.length) lines.push('None in this window.');
  for (const o of orders) lines.push(`  ${fmt(o.order_by)}  ${o.item} (lead time ${o.lead_weeks} weeks, estimate)`);
  if (format === 'pdf') return { contentType: 'application/pdf', filename: `next-${days}-days.pdf`, body: makePdf(`V Grand Hospital: next ${days} days${dept ? ' - ' + dept.name : ''}`, lines) };
  return { contentType: 'text/plain; charset=utf-8', filename: `next-${days}-days.txt`, body: Buffer.from(lines.join('\n'), 'utf8'), text: lines.join('\n') };
}

/** The Excel the team already has, from live data: the same tabs. */
async function exportXlsx(actor, programmeId) {
  await prog.forActor(actor, programmeId);
  await prog.ensureFresh(programmeId);
  const programme = await prog.programmeRow(programmeId);
  const list = await listActivities(programmeId, {});
  const g = await prog.graph(programmeId);
  const codeMap = await taskCodes.codesFor(programme.business_id);
  const byId = new Map(g.activities.map((a) => [a.id, a]));
  const codeOf = (a) => (a.todo_id ? codeMap.get(a.todo_id) || '' : '');
  const A = list.activities;
  const preds = new Map(); for (const l of g.links) { if (!preds.has(l.succ_id)) preds.set(l.succ_id, []); preds.get(l.succ_id).push(l); }
  const today = todayInAppZone();
  const header = ['Code', 'No', 'Step', 'Department', 'Floor', 'Kind', 'Status', 'Days (estimate)', 'Early start', 'Early finish', 'Late finish', 'Float (working days)', 'Critical', 'Waits for'];
  const row = (a) => [a.code || '', a.no, a.name, a.department, a.floor || '', a.kind, a.status, a.duration_days, a.early_start, a.early_finish, a.late_finish, a.total_float, a.is_critical ? 'yes' : '', (preds.get(a.id) || []).map((l) => codeOf(byId.get(l.pred_id)) || byId.get(l.pred_id)?.key).join(', ')];
  const bl = (await db.query(`SELECT bl.from_block_id, bl.to_block_id, bl.link_count, bl.example_from, bl.example_to, f.name AS from_name, t.name AS to_name, fd.name AS from_dept, td.name AS to_dept
     FROM programme_block_links bl JOIN programme_blocks f ON f.id = bl.from_block_id JOIN programme_blocks t ON t.id = bl.to_block_id
     LEFT JOIN departments fd ON fd.id = f.department_id LEFT JOIN departments td ON td.id = t.department_id WHERE bl.programme_id = $1 ORDER BY bl.link_count DESC`, [programmeId])).rows;
  const checks = await listChecks(actor, programmeId);
  const sheets = [
    { name: 'Connections', rows: [['From department', 'From block', 'To department', 'To block', 'Links', 'Example from', 'Example to'], ...bl.map((b) => [b.from_dept, b.from_name, b.to_dept, b.to_name, b.link_count, b.example_from, b.example_to])] },
    { name: 'Next 3 weeks', rows: [header, ...A.filter((a) => a.status !== 'done' && a.early_start <= toStr(toNum(today) + 21) && a.early_finish >= today).sort((x, y) => x.early_start.localeCompare(y.early_start)).map(row)] },
    { name: 'Critical road', rows: [header, ...A.filter((a) => a.is_critical && a.status !== 'done').sort((x, y) => x.early_start.localeCompare(y.early_start)).map(row)] },
    { name: 'Milestones', rows: [['Milestone', 'Early date', 'Late date', 'Float'], ...A.filter((a) => a.kind === 'milestone').map((a) => [a.name, a.early_finish, a.late_finish, a.total_float])] },
    { name: 'Activities', rows: [header, ...A.map(row)] },
    { name: 'By floor', rows: [['Floor', ...header], ...list.floors.flatMap((f) => A.filter((a) => a.floor === f.code).map((a) => [f.name, ...row(a)]))] },
    { name: 'Checks', rows: [['Key', 'Check', 'Status', 'Floor', 'Due', 'Impact if missed', 'Gates'], ...checks.map((c) => [c.key, c.title, c.status, c.floor || '', c.due_on, c.impact, c.gate ? `${c.gate.code || ''} ${c.gate.name}` : ''])] },
  ];
  return writeXlsx(sheets);
}

module.exports = {
  listChecks, addCheck, patchCheck, listLongLead, addLongLead, patchLongLead, listIssues, addIssue, patchIssue, listConflicts, addConflict, resolveConflict,
  listHolidays, addHoliday, removeHoliday, delayLog, listLicences, saveLicence, listPayments, savePayment, paymentsDue,
  gantt, events, weeklySheet, exportXlsx,
};

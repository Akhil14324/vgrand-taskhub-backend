const express = require('express');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const prog = require('../services/programme');
const extras = require('../services/programmeExtras');

/**
 * /api/programmes: a programme is a network of activities that wait for each other (migration 115). The first one is the
 * hospital's road to opening. Rules are in services/programme.js; a person outside the business gets a plain 404.
 *   GET    /current?businessId                          the programme id for a business (or null)
 *   GET    /:id/road                                    days to opening, early opening, float, start this week, late, decide now, blocked ...
 *   GET    /:id/board                                   every step with status, blockers, responsible, impact; floors; summary
 *   GET    /:id/suggestions, POST { pred_id, succ_id, approve }   proposed dependencies, applied only on approval
 *   GET    /:id/activities?floor&department&status&critical&from&to&block
 *   GET    /:id/activities/:aid                         one activity with waits-for, unblocks, checks, linked task
 *   POST   /:id/activities/:aid/start | /done | /reopen { date?, override_reason?, delay?, skip_photo_reason? }
 *   PATCH  /:id/activities/:aid                         { duration_days?, remaining_days?, percent_complete?, snet?, note?, delay? }  leadership, department editors
 *   POST   /:id/links, DELETE /:id/links                { pred_id, succ_id, type?, lag_days? }
 *   GET    /:id/gantt?from&to&floor&department&critical
 *   GET    /:id/delay-cost?activity&days
 *   checks, long-lead, issues, conflicts, proposals, holidays, licences, payments, delays, events, weekly-sheet, export.xlsx, settings
 */
const router = express.Router();

router.use(authenticate, async (req, res, next) => {
  try {
    req.actor = await loadActor(req.user.id);
    if (!req.actor) return res.status(401).json({ error: 'Not signed in' });
    next();
  } catch (err) { next(err); }
});

const h = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message, code: err.code, blocking: err.blocking, days: err.days });
    console.error('[programmes]', req.method, req.path, err);
    res.status(500).json({ error: 'Something went wrong' });
  }
};
const pid = (req) => parseInt(req.params.id, 10);
const aid = (req) => parseInt(req.params.aid, 10);

router.get('/current', h(async (req) => ({ id: await prog.current(req.actor, req.query.businessId) })));
router.get('/:id/road', h(async (req) => { const info = await prog.forActor(req.actor, pid(req)); return { ...(await prog.road(pid(req))), may_edit: !!info.leader, is_admin: !!info.admin }; }));
router.get('/:id/board', h(async (req) => prog.board(req.actor, pid(req))));
router.get('/:id/suggestions', h(async (req) => prog.suggestions(req.actor, pid(req))));
router.post('/:id/suggestions', h(async (req) => prog.decideSuggestion(req.actor, pid(req), req.body || {})));
router.get('/:id/activities', h(async (req) => { await prog.forActor(req.actor, pid(req)); await prog.ensureFresh(pid(req)); return prog.listActivities(pid(req), { ...req.query, critical: req.query.critical === '1' }); }));

router.get('/:id/activities/:aid', h(async (req) => {
  await prog.forActor(req.actor, pid(req));
  const [why, un] = await Promise.all([prog.whyBlocked(pid(req), aid(req)), prog.unblocks(pid(req), aid(req))]);
  const db = require('../db');
  const checks = (await db.query(
    `SELECT c.id, c.key, c.title, c.status, c.due_on, t.impact FROM programme_checks c LEFT JOIN programme_check_templates t ON t.id = c.template_id WHERE c.gate_activity_id = $1 ORDER BY c.due_on NULLS LAST`, [aid(req)])).rows;
  const full = (await db.query('SELECT a.*, l.ref_no, l.valid_until FROM programme_activities a LEFT JOIN programme_licences l ON l.activity_id = a.id WHERE a.id = $1', [aid(req)])).rows[0];
  const baseline = (await prog.baselineMap(pid(req))).get(aid(req)) || null;
  return { ...why, unblocks: un, checks: checks.map((c) => ({ ...c, due_on: prog.day(c.due_on) })), licence: full?.ref_no ? { ref_no: full.ref_no, valid_until: prog.day(full.valid_until) } : null,
    photos: full?.todo_id ? (await db.query(`SELECT id, url, filename FROM todo_attachments WHERE todo_id = $1 AND draft = FALSE AND comment_id IS NULL AND mime LIKE 'image/%' ORDER BY id`, [full.todo_id])).rows : [],
    baseline, todo_id: full?.todo_id || null, note: full?.note || null, conditional: full?.condition_key || null };
}));
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : undefined);
router.post('/:id/activities', h(async (req) => prog.addActivity(req.actor, pid(req), req.body || {})));
router.post('/:id/activities/:aid/start', h(async (req) => prog.start(req.actor, pid(req), aid(req), { date: dateOf(req.body.date), overrideReason: req.body.override_reason })));
router.post('/:id/activities/:aid/done', h(async (req) => prog.done(req.actor, pid(req), aid(req), { date: dateOf(req.body.date), overrideReason: req.body.override_reason, delay: req.body.delay, skipPhotoReason: req.body.skip_photo_reason })));
router.post('/:id/activities/:aid/reopen', h(async (req) => prog.reopen(req.actor, pid(req), aid(req))));
router.delete('/:id/activities/:aid', h(async (req) => prog.removeActivity(req.actor, pid(req), aid(req), { reconnect: req.query.reconnect !== 'false' })));
router.patch('/:id/activities/:aid', h(async (req) => prog.patchActivity(req.actor, pid(req), aid(req), req.body || {})));
router.post('/:id/links', h(async (req) => prog.addLink(req.actor, pid(req), req.body || {})));
router.delete('/:id/links', h(async (req) => prog.removeLink(req.actor, pid(req), req.body || {})));
router.get('/:id/gantt', h(async (req) => extras.gantt(req.actor, pid(req), req.query)));
router.get('/:id/delay-cost', h(async (req) => { await prog.forActor(req.actor, pid(req)); return prog.delayCost(pid(req), parseInt(req.query.activity, 10), req.query.days); }));
router.get('/:id/resolve', h(async (req) => {
  await prog.forActor(req.actor, pid(req));
  const found = await prog.resolveTarget(pid(req), req.query.q || '');
  const codes = await prog.codeList(await prog.programmeRow(pid(req)));
  return { matches: found.map((a) => prog.slim(a, codes)) };
}));

// The flowchart: work blocks with their numbers, and the links between blocks (level 1); every link (level 2, focus mode).
router.get('/:id/connections', h(async (req) => {
  await prog.forActor(req.actor, pid(req));
  await prog.ensureFresh(pid(req));
  const db = require('../db');
  const P = pid(req);
  const [blocks, links, deps, acts] = await Promise.all([
    db.query(`SELECT b.id, b.key, b.name, b.department_id, b.sort FROM programme_blocks b WHERE b.programme_id = $1 ORDER BY b.sort`, [P]),
    db.query(`SELECT bl.from_block_id AS "from", bl.to_block_id AS "to", bl.link_count AS count, bl.example_from, bl.example_to FROM programme_block_links bl WHERE bl.programme_id = $1`, [P]),
    db.query(`SELECT d.id, d.name, d.code_letter AS letter FROM departments d WHERE d.id IN (SELECT department_id FROM programme_activities WHERE programme_id = $1) ORDER BY d.sort_order, d.id`, [P]),
    db.query(`SELECT block_id, COUNT(*)::int AS steps, COUNT(*) FILTER (WHERE status = 'done')::int AS done, COUNT(*) FILTER (WHERE is_critical AND status <> 'done')::int AS critical,
                     MIN(early_start) AS first_start, MAX(early_finish) AS last_finish,
                     COUNT(*) FILTER (WHERE status = 'open' AND late_start < CURRENT_DATE)::int AS late
                FROM programme_activities WHERE programme_id = $1 AND kind <> 'milestone' GROUP BY block_id`, [P]),
  ]);
  const stats = new Map(acts.rows.map((r) => [r.block_id, r]));
  return {
    departments: deps.rows,
    blocks: blocks.rows.map((b) => { const s = stats.get(b.id) || {}; return { ...b, steps: s.steps || 0, done: s.done || 0, critical: s.critical || 0, late: s.late || 0, first_start: prog.day(s.first_start), last_finish: prog.day(s.last_finish) }; }),
    links: links.rows,
  };
}));
router.get('/:id/links', h(async (req) => {
  await prog.forActor(req.actor, pid(req));
  return (await require('../db').query('SELECT pred_id AS pred, succ_id AS succ, type, lag_days AS lag FROM programme_links WHERE programme_id = $1', [pid(req)])).rows;
}));
router.get('/:id/checks', h(async (req) => extras.listChecks(req.actor, pid(req), req.query)));
router.post('/:id/checks', h(async (req) => extras.addCheck(req.actor, pid(req), req.body || {})));
router.patch('/:id/checks/:cid', h(async (req) => extras.patchCheck(req.actor, pid(req), parseInt(req.params.cid, 10), req.body || {})));
router.get('/:id/long-lead', h(async (req) => extras.listLongLead(req.actor, pid(req))));
router.post('/:id/long-lead', h(async (req) => extras.addLongLead(req.actor, pid(req), req.body || {})));
router.patch('/:id/long-lead/:lid', h(async (req) => extras.patchLongLead(req.actor, pid(req), parseInt(req.params.lid, 10), req.body || {})));
router.get('/:id/issues', h(async (req) => extras.listIssues(req.actor, pid(req))));
router.post('/:id/issues', h(async (req) => extras.addIssue(req.actor, pid(req), req.body || {})));
router.patch('/:id/issues/:iid', h(async (req) => extras.patchIssue(req.actor, pid(req), parseInt(req.params.iid, 10), req.body || {})));
router.get('/:id/conflicts', h(async (req) => extras.listConflicts(req.actor, pid(req))));
router.post('/:id/conflicts', h(async (req) => extras.addConflict(req.actor, pid(req), req.body || {})));
router.patch('/:id/conflicts/:cid', h(async (req) => extras.resolveConflict(req.actor, pid(req), parseInt(req.params.cid, 10), req.body || {})));
router.get('/:id/proposals', h(async (req) => prog.proposals(req.actor, pid(req))));
router.post('/:id/proposals/apply', h(async (req) => prog.applyProposals(req.actor, pid(req), (req.body?.ids || []).map(Number))));
router.post('/:id/proposals/dismiss', h(async (req) => prog.dismissProposals(req.actor, pid(req), (req.body?.ids || []).map(Number))));
router.get('/:id/holidays', h(async (req) => extras.listHolidays(req.actor, pid(req))));
router.post('/:id/holidays', h(async (req) => extras.addHoliday(req.actor, pid(req), req.body || {})));
router.delete('/:id/holidays/:hid', h(async (req) => extras.removeHoliday(req.actor, pid(req), parseInt(req.params.hid, 10))));
router.get('/:id/delays', h(async (req) => extras.delayLog(req.actor, pid(req), req.query)));
router.get('/:id/licences', h(async (req) => extras.listLicences(req.actor, pid(req))));
router.put('/:id/licences/:aid', h(async (req) => extras.saveLicence(req.actor, pid(req), aid(req), req.body || {})));
router.get('/:id/payments', h(async (req) => extras.listPayments(req.actor, pid(req))));
router.post('/:id/payments', h(async (req) => extras.savePayment(req.actor, pid(req), null, req.body || {})));
router.patch('/:id/payments/:mid', h(async (req) => extras.savePayment(req.actor, pid(req), parseInt(req.params.mid, 10), req.body || {})));
router.get('/:id/events', h(async (req) => extras.events(req.actor, pid(req), { limit: parseInt(req.query.limit, 10) || 100 })));
router.patch('/:id', h(async (req) => prog.updateSettings(req.actor, pid(req), req.body || {})));
router.post('/:id/baselines', h(async (req) => prog.takeBaseline(req.actor, pid(req), req.body?.name)));
router.get('/:id/conditions', h(async (req) => { await prog.forActor(req.actor, pid(req)); return (await require('../db').query('SELECT key, name, is_on, note FROM programme_conditions WHERE programme_id = $1', [pid(req)])).rows; }));

router.get('/:id/weekly-sheet', async (req, res) => {
  try {
    const out = await extras.weeklySheet(req.actor, pid(req), { department: req.query.department, format: req.query.format === 'pdf' ? 'pdf' : 'text', days: parseInt(req.query.days, 10) || 14 });
    res.set('Content-Type', out.contentType).set('Content-Disposition', `inline; filename="${out.filename}"`).send(out.body);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('[programmes] weekly sheet', err); res.status(500).json({ error: 'Something went wrong' });
  }
});
router.get('/:id/export.xlsx', async (req, res) => {
  try {
    const buf = await extras.exportXlsx(req.actor, pid(req));
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="road-to-opening.xlsx"').send(buf);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('[programmes] export', err); res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;

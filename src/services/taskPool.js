const db = require('../db');
const { loadActor } = require('../utils/org');
const { notify } = require('../utils/notify');
const { chatJSON, configured } = require('../utils/openai');
const { todayInAppZone } = require('../utils/recurrence');
const pool = require('../utils/taskPool');

// Task pool and scheduled tasks (migration 079). Routes are in routes/taskPool.js, the timers in jobs/taskPool.js,
// the pure matching rules in utils/taskPool.js.

const MAX_ITEMS_PER_RUN = 40;
const MAX_PEOPLE_PER_RUN = 30;
const MAX_FAILS = 3; // after this many failed attempts an item stops being tried until someone edits it
const STALE_CLAIM = "INTERVAL '10 minutes'";

async function getSettings() {
  const row = (await db.query('SELECT enabled, mode, last_run_at, last_run_summary FROM pool_settings WHERE id = 1')).rows[0];
  return row || { enabled: false, mode: 'review', last_run_at: null, last_run_summary: null };
}

/** The people kept topped up: enabled, still active, with their name. */
async function activePeople() {
  return (await db.query(
    `SELECT pp.user_id AS id, u.name, u.username, pp.target_open, pp.skills, pp.notes
     FROM pool_people pp JOIN users u ON u.id = pp.user_id
     WHERE pp.enabled = TRUE AND u.status <> 'inactive' ORDER BY u.name LIMIT $1`, [MAX_PEOPLE_PER_RUN]
  )).rows;
}

/** Open tasks each person is accountable for (top level, accepted, not in their Dump) and tasks proposed to them. */
async function loads(ids) {
  if (!ids.length) return { open: new Map(), proposed: new Map() };
  const open = (await db.query(
    `SELECT t.assignee_id AS id, COUNT(*)::int AS n FROM todos t
     WHERE t.assignee_id = ANY($1::int[]) AND t.is_done = FALSE AND t.parent_id IS NULL AND t.review_state = 'accepted'
       AND NOT EXISTS (SELECT 1 FROM todo_members m WHERE m.todo_id = t.id AND m.user_id = t.assignee_id AND m.dumped_at IS NOT NULL)
     GROUP BY t.assignee_id`, [ids]
  )).rows;
  const proposed = (await db.query(
    `SELECT proposed_user_id AS id, COUNT(*)::int AS n FROM pool_tasks WHERE status = 'proposed' AND proposed_user_id = ANY($1::int[]) GROUP BY proposed_user_id`, [ids]
  )).rows;
  return { open: new Map(open.map((r) => [r.id, r.n])), proposed: new Map(proposed.map((r) => [r.id, r.n])) };
}

/** What each person is doing and has finished lately: the evidence GPT matches against. */
async function history(ids) {
  const out = new Map(ids.map((id) => [id, { open_titles: [], recent_done: [], done_30: 0 }]));
  if (!ids.length) return out;
  const open = (await db.query(
    `SELECT assignee_id AS id, title FROM todos WHERE assignee_id = ANY($1::int[]) AND is_done = FALSE AND parent_id IS NULL
     ORDER BY id DESC LIMIT 200`, [ids]
  )).rows;
  const done = (await db.query(
    `SELECT assignee_id AS id, title, done_at > NOW() - INTERVAL '30 days' AS recent FROM todos
     WHERE assignee_id = ANY($1::int[]) AND is_done = TRUE AND parent_id IS NULL AND done_at > NOW() - INTERVAL '90 days'
     ORDER BY done_at DESC LIMIT 400`, [ids]
  )).rows;
  for (const r of open) out.get(r.id).open_titles.push(r.title);
  for (const r of done) {
    const h = out.get(r.id);
    if (h.recent_done.length < 12) h.recent_done.push(r.title);
    if (r.recent) h.done_30 += 1;
  }
  return out;
}

/** Map<business_id, Set<user_id>>: who may be given work in each business the items belong to. */
async function eligibility(items, peopleIds) {
  const businessIds = [...new Set(items.map((i) => i.business_id).filter(Boolean))];
  const map = new Map();
  if (!businessIds.length || !peopleIds.length) return map;
  const rows = (await db.query(
    `SELECT b.id AS business_id, u.id AS user_id FROM businesses b CROSS JOIN users u
     LEFT JOIN user_businesses ub ON ub.user_id = u.id AND ub.business_id = b.id
     WHERE b.id = ANY($1::int[]) AND u.id = ANY($2::int[]) AND u.status <> 'inactive'
       AND (ub.user_id IS NOT NULL OR u.org_level IS NOT NULL OR u.role IN ('admin', 'super_admin'))`, [businessIds, peopleIds]
  )).rows;
  for (const r of rows) {
    if (!map.has(r.business_id)) map.set(r.business_id, new Set());
    map.get(r.business_id).add(r.user_id);
  }
  return map;
}

const bodyFor = (row, assigneeId, creatorId, today) => {
  const body = {
    title: row.title,
    notes: row.notes || '',
    priority: row.priority || undefined,
    due_date: pool.dueFor(row, today) || undefined,
    business_id: row.business_id || undefined,
    board_id: row.business_id ? row.board_id || undefined : undefined,
  };
  if (row.business_id) {
    body.assign_to = assigneeId;
    body.mention_ids = [assigneeId];
  } else if (assigneeId !== creatorId) {
    body.delegate_to = assigneeId;
  }
  return body;
};

/**
 * Create the real task for a pool item or a scheduled task, as the person who wrote it. Returns the new todo id,
 * or throws an Error whose message is shown to the leader.
 */
async function createFor(row, assigneeId) {
  const { createTodoCore } = require('../routes/todos');
  const actor = await loadActor(row.created_by);
  if (!actor || actor.status === 'inactive') throw new Error('The person who wrote this task is no longer active');
  const out = await createTodoCore(actor, bodyFor(row, assigneeId, actor.id, todayInAppZone()));
  if (out.error) throw new Error(out.error);
  return { id: out.id, actor };
}

const failure = (err) => String(err?.message || err).slice(0, 300);

/**
 * Give a pool item to a person. `from` is the status it must currently have ('waiting' for the job, 'proposed' or
 * 'waiting' for a leader's approval). The conditional update is the claim: two servers never assign it twice.
 */
async function assignItem(itemId, userId, { method, reason, from = ['waiting'] }) {
  const claimed = (await db.query(
    `UPDATE pool_tasks SET status = 'claimed', claimed_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status = ANY($2::text[]) RETURNING *`, [itemId, from]
  )).rows[0];
  if (!claimed) return { ok: false, error: 'It was already handled' };
  try {
    const person = await loadActor(userId);
    if (!person || person.status === 'inactive') throw new Error('That person is not active');
    const eligible = await eligibility([claimed], [userId]);
    if (!pool.isEligible({ ...claimed, rejected_users: [] }, { id: userId }, eligible)) throw new Error('That person is not part of this business');
    const made = await createFor(claimed, userId);
    await db.query(
      `UPDATE pool_tasks SET status = 'assigned', assigned_user_id = $2, assigned_reason = $3, assigned_method = $4, assigned_at = NOW(),
              todo_id = $5, proposed_user_id = NULL, proposed_reason = NULL, last_error = NULL, updated_at = NOW() WHERE id = $1`,
      [itemId, userId, reason, method, made.id]
    );
    if (reason) {
      await db.query(`INSERT INTO todo_comments (todo_id, user_id, body, kind) VALUES ($1, $2, $3, 'comment')`,
        [made.id, made.actor.id, `Picked for ${person.name.split(' ')[0]} (${method === 'ai' ? 'by the AI' : method === 'rules' ? 'by the rules' : 'by hand'}): ${reason}`]).catch(() => {});
    }
    return { ok: true, todo_id: made.id };
  } catch (err) {
    await db.query(
      `UPDATE pool_tasks SET status = 'waiting', proposed_user_id = NULL, proposed_reason = NULL, fail_count = fail_count + 1,
              last_error = $2, updated_at = NOW() WHERE id = $1`, [itemId, failure(err)]
    );
    return { ok: false, error: failure(err) };
  }
}

/**
 * One pass: find people below their target, pick backlog items for them, then assign (mode 'auto') or propose
 * (mode 'review'). `dryRun` only reports what it would do and writes nothing.
 */
async function runFill({ dryRun = false } = {}) {
  const settings = await getSettings();
  if (!settings.enabled && !dryRun) return { skipped: 'off' };

  await db.query(`UPDATE pool_tasks SET status = 'waiting' WHERE status = 'claimed' AND claimed_at < NOW() - ${STALE_CLAIM}`);
  const everyone = await activePeople();
  const { open, proposed } = await loads(everyone.map((p) => p.id));
  const hist = await history(everyone.map((p) => p.id));
  const people = everyone
    .map((p) => ({ ...p, open: open.get(p.id) || 0, ...hist.get(p.id), slots: pool.slotsFor(p, open.get(p.id) || 0, proposed.get(p.id) || 0) }))
    .filter((p) => p.slots > 0);
  const items = (await db.query(
    `SELECT * FROM pool_tasks WHERE status = 'waiting' AND fail_count < $1
     ORDER BY COALESCE(priority, 9), COALESCE(due_date, DATE '9999-12-31'), id LIMIT $2`, [MAX_FAILS, MAX_ITEMS_PER_RUN]
  )).rows;
  const summary = { people_below_target: people.length, waiting: items.length, method: null, proposals: [], assigned: 0, proposed: 0, failed: 0, ai_error: null };
  if (!people.length || !items.length) return finish(summary, settings, dryRun);

  const eligible = await eligibility(items, people.map((p) => p.id));
  let picks = [];
  if (configured()) {
    try {
      const { system, user } = pool.buildPrompt({ people, items, eligible, today: todayInAppZone() });
      picks = pool.cleanAssignments(await chatJSON({ system, user, temperature: 0.2, maxTokens: 2000 }), { people, items, eligible });
      summary.method = 'ai';
    } catch (err) {
      summary.ai_error = failure(err);
    }
  }
  if (!summary.method) {
    picks = pool.matchByRules({ people, items, eligible });
    summary.method = 'rules';
  }

  const titleOf = new Map(items.map((i) => [i.id, i.title]));
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  summary.proposals = picks.map((p) => ({ item_id: p.item_id, title: titleOf.get(p.item_id), user_id: p.user_id, name: nameOf.get(p.user_id), reason: p.reason }));
  if (dryRun) return summary;

  const creators = new Set();
  for (const pick of picks) {
    if (settings.mode === 'auto') {
      const res = await assignItem(pick.item_id, pick.user_id, { method: summary.method, reason: pick.reason });
      if (res.ok) summary.assigned += 1; else summary.failed += 1;
    } else {
      const res = await db.query(
        `UPDATE pool_tasks SET status = 'proposed', proposed_user_id = $2, proposed_reason = $3, assigned_method = $4, updated_at = NOW()
         WHERE id = $1 AND status = 'waiting' RETURNING created_by`, [pick.item_id, pick.user_id, pick.reason, summary.method]
      );
      if (res.rows.length) { summary.proposed += 1; if (res.rows[0].created_by) creators.add(res.rows[0].created_by); }
    }
  }
  if (summary.proposed && creators.size) {
    await notify([...creators], {
      type: 'pool_proposed',
      title: `${summary.proposed} task${summary.proposed === 1 ? '' : 's'} ready to hand out`,
      body: 'The task pool picked who gets what. Look it over and approve.',
      data: { screen: 'TaskPool' },
    });
  }
  return finish(summary, settings, dryRun);
}

async function finish(summary, settings, dryRun) {
  if (!dryRun) {
    await db.query('UPDATE pool_settings SET last_run_at = NOW(), last_run_summary = $1 WHERE id = 1', [JSON.stringify({ ...summary, proposals: undefined })]);
  }
  return summary;
}

/** Create the task for one scheduled row that is due. Used by the job and by "Release now". */
async function releaseScheduled(id, { force = false } = {}) {
  const row = (await db.query(
    `UPDATE scheduled_tasks SET status = 'releasing', claimed_at = NOW()
     WHERE id = $1 AND status = 'scheduled' AND ($2::boolean OR release_at <= NOW()) RETURNING *`, [id, force]
  )).rows[0];
  if (!row) return { ok: false, error: 'It was already released or is not due yet' };
  try {
    const person = await loadActor(row.assignee_id);
    if (!person || person.status === 'inactive') throw new Error('The person is no longer active');
    const made = await createFor(row, row.assignee_id);
    await db.query(`UPDATE scheduled_tasks SET status = 'released', todo_id = $2, released_at = NOW(), error = NULL WHERE id = $1`, [id, made.id]);
    return { ok: true, todo_id: made.id };
  } catch (err) {
    await db.query(`UPDATE scheduled_tasks SET status = 'failed', error = $2 WHERE id = $1`, [id, failure(err)]);
    await notify([row.created_by], {
      type: 'scheduled_failed',
      title: 'A scheduled task could not be released',
      body: `${row.title}: ${failure(err)}`,
      data: { screen: 'TaskPool' },
    }).catch(() => {});
    return { ok: false, error: failure(err) };
  }
}

/** Release everything that is due (the job runs this every minute). */
async function releaseDue() {
  await db.query(`UPDATE scheduled_tasks SET status = 'scheduled' WHERE status = 'releasing' AND claimed_at < NOW() - ${STALE_CLAIM}`);
  const due = (await db.query(
    `SELECT id FROM scheduled_tasks WHERE status = 'scheduled' AND release_at <= NOW() ORDER BY release_at LIMIT 50`
  )).rows;
  let released = 0;
  for (const { id } of due) if ((await releaseScheduled(id)).ok) released += 1;
  return { due: due.length, released };
}

module.exports = { MAX_FAILS, getSettings, activePeople, loads, eligibility, assignItem, runFill, releaseScheduled, releaseDue };

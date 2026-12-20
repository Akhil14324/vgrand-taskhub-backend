const db = require('../db');
const { listTodos } = require('./todoQueries');
const { monitoredSet } = require('./plan');
const { isLeader } = require('../utils/org');
const { todayInAppZone } = require('../utils/recurrence');
const { buildCentre, cleanSettings, assessFollowUp } = require('../utils/vendorFollowups');

/**
 * Vendor Follow-up Centre and vendor profiles (migration 106). Vendor tasks are ordinary tasks with workflow details
 * (a vendor or contractor profile, a contact, a communication status); nothing is copied. The viewer sees only tasks
 * they may see anyway (listTodos), and their own team's unless they are level 0.
 */

const VENDOR_TASK = `t.workflow IS NOT NULL AND (t.workflow ? 'vendor_id' OR t.workflow ? 'contractor_id'
  OR COALESCE(t.workflow->>'vendor', '') <> '' OR COALESCE(t.workflow->>'contact_name', '') <> '')`;

async function loadSettings() {
  const row = (await db.query('SELECT settings FROM vendor_settings WHERE id = 1').catch(() => ({ rows: [] }))).rows[0];
  return cleanSettings(row?.settings);
}

/** May this person change the organisation's reminder settings? Leadership only. */
const mayManageSettings = (actor) => actor.global === 0 || isLeader(actor);

const VENDOR_COLS = 'id, business_id, name, kind, trade, contact_name, phone, whatsapp, email, notes, created_at, updated_at, archived_at';

/**
 * Add what the follow-up engine needs: open tasks waiting on each (only those the viewer may see when a viewer is
 * given), the vendor and contractor profiles, and the names of the communicator and approver.
 */
async function enrich(tasks, viewerId = null) {
  const ids = tasks.map((t) => t.id);
  if (!ids.length) return [];
  const vendorIds = [...new Set(tasks.flatMap((t) => [t.workflow?.vendor_id, t.workflow?.contractor_id]).map(Number).filter(Boolean))];
  const peopleIds = [...new Set(tasks.flatMap((t) => [t.workflow?.coordinator_id, t.workflow?.approver_id]).map(Number).filter(Boolean))];
  const [deps, vendors, people] = await Promise.all([
    db.query(
      `SELECT d.depends_on_id AS of_id, w.id, w.title, w.priority, w.assignee_id, u.name AS assignee_name, w.due_date::text AS due_date,
              (SELECT COUNT(*)::int FROM todo_dependencies d2 JOIN todos p ON p.id = d2.depends_on_id
                WHERE d2.todo_id = w.id AND NOT p.is_done AND p.id <> d.depends_on_id) AS other_open
         FROM todo_dependencies d JOIN todos w ON w.id = d.todo_id LEFT JOIN users u ON u.id = w.assignee_id
        WHERE d.depends_on_id = ANY($1::int[]) AND NOT w.is_done
          AND ($2::int IS NULL OR hierarchy_can_see($2, w.business_id, w.site_id, w.project_id))
        ORDER BY w.priority, w.due_date NULLS LAST, w.id`,
      [ids, viewerId]
    ),
    vendorIds.length ? db.query(`SELECT ${VENDOR_COLS} FROM vendors WHERE id = ANY($1::int[])`, [vendorIds]) : { rows: [] },
    peopleIds.length ? db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [peopleIds]) : { rows: [] },
  ]);
  const byTask = new Map();
  for (const d of deps.rows) {
    if (!byTask.has(d.of_id)) byTask.set(d.of_id, []);
    byTask.get(d.of_id).push(d);
  }
  const vendorById = new Map(vendors.rows.map((v) => [v.id, v]));
  const personById = new Map(people.rows.map((p) => [p.id, p]));
  return tasks.map((t) => {
    const w = t.workflow || {};
    const coordinator = personById.get(Number(w.coordinator_id)) || null;
    const approver = personById.get(Number(w.approver_id)) || null;
    return {
      ...t,
      dependents: byTask.get(t.id) || [],
      vendor: vendorById.get(Number(w.vendor_id)) || null,
      contractor: vendorById.get(Number(w.contractor_id)) || null,
      // The five roles of a vendor task, spelled out.
      roles: {
        owner: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
        communicator: coordinator ? { id: coordinator.id, name: coordinator.name } : (t.assignee_id ? { id: t.assignee_id, name: t.assignee_name, is_owner: true } : null),
        approver: approver ? { id: approver.id, name: approver.name } : null,
      },
    };
  });
}

/** Slim a task for the Centre (the client gets the follow-up, the roles and what its controls need). */
function slim(t) {
  return {
    id: t.id, title: t.title, priority: t.priority, status: t.status, is_done: t.is_done, due_date: t.due_date,
    deadline_date: t.deadline_date, start_date: t.start_date, business_id: t.business_id, business_name: t.business_name,
    department_id: t.department_id, department_name: t.department_name, parent_id: t.parent_id,
    assignee_id: t.assignee_id, assignee_name: t.assignee_name, assigned_by_id: t.assigned_by_id, assigned_by_name: t.assigned_by_name,
    dep_state: t.dep_state, downstream_count: t.downstream_count, depends_on: t.depends_on, open_blocker_count: t.open_blocker_count,
    needs_review: t.needs_review, last_review: t.last_review, rework_state: t.rework_state,
    workflow: t.workflow, permissions: t.permissions, vendor: t.vendor, contractor: t.contractor, roles: t.roles,
    followup: t.followup,
  };
}

/**
 * The Centre for `actor`. scope: 'mine' (I own, talk to or approve it), 'team' (me and the people I monitor; the
 * default), 'all' (level 0 only). Optional businessId, departmentId, personId (owner or communicator).
 */
async function centreFor(actor, { scope, businessId, departmentId, personId } = {}) {
  const monitored = await monitoredSet(actor.id);
  const everyone = actor.global === 0;
  // Inside a department (the Departments screen's Vendors view) the default is everything there the person may see,
  // like the department's own lists; `mine` narrows it. Without a business the old person-based scopes apply.
  const inPlace = !!businessId;
  const chosen = scope === 'mine' || scope === 'all' || scope === 'team' ? scope : (everyone || inPlace ? 'all' : monitored.ids.size ? 'team' : 'mine');
  const sc = chosen === 'all' && !everyone && !inPlace ? 'team' : chosen;
  const params = [];
  const p = (v) => { params.push(v); return `$${params.length + 4}`; };
  const where = [VENDOR_TASK, 'NOT t.is_done'];
  if (sc === 'mine') {
    const me = p(actor.id);
    where.push(`(t.assignee_id = ${me} OR (t.workflow->>'coordinator_id') = ${me}::text OR (t.workflow->>'approver_id') = ${me}::text)`);
  } else if (sc === 'team') {
    const ids = p([actor.id, ...monitored.ids]);
    where.push(`(t.assignee_id = ANY(${ids}::int[]) OR NULLIF(t.workflow->>'coordinator_id', '')::int = ANY(${ids}::int[])
      OR NULLIF(t.workflow->>'approver_id', '')::int = ANY(${ids}::int[]))`);
  }
  if (businessId) where.push(`t.business_id = ${p(businessId)}`);
  if (departmentId === 'none') where.push('hd.department_id IS NULL');
  else if (departmentId) where.push(`hd.department_id = ${p(departmentId)}`);
  if (personId) {
    const pid = p(personId);
    where.push(`(t.assignee_id = ${pid} OR (t.workflow->>'coordinator_id') = ${pid}::text)`);
  }
  const rows = await listTodos(actor.id, {
    actor, seeAll: true, where: where.join(' AND '), params,
    tail: 'ORDER BY LEAST(t.due_date, t.deadline_date) NULLS LAST, t.id LIMIT 1000',
  });
  const [tasks, settings] = await Promise.all([enrich(rows, actor.id), loadSettings()]);
  const today = todayInAppZone();
  const centre = buildCentre(tasks, { today, settings });

  // People who can be picked in the "Responsible" filter: owners and communicators of these tasks.
  const people = new Map();
  for (const t of centre.items) {
    for (const r of [t.roles.owner, t.roles.communicator]) if (r?.id) people.set(r.id, r.name);
  }
  // Vendors that appear, with how many open tasks and how many need contact now.
  const vendors = new Map();
  for (const t of centre.items) {
    const v = t.vendor || t.contractor;
    const key = v ? v.id : `n:${t.followup.whom.company || t.followup.whom.person}`;
    if (!vendors.has(key)) vendors.set(key, { id: v?.id || null, name: v?.name || t.followup.whom.company || t.followup.whom.person, kind: v?.kind || 'vendor', phone: v?.phone || t.followup.whom.phone, open: 0, urgent: 0 });
    const e = vendors.get(key);
    e.open += 1;
    if (['contact_now', 'yesterday', 'today'].includes(t.followup.category)) e.urgent += 1;
  }
  return {
    today,
    businesses: await myBusinesses(actor),
    scope: sc,
    scopes: inPlace ? ['all', 'mine'] : everyone ? ['mine', 'team', 'all'] : monitored.ids.size ? ['mine', 'team'] : ['mine'],
    settings,
    may_manage_settings: mayManageSettings(actor),
    items: centre.items.map(slim),
    order: centre.order,
    sections: centre.sections,
    panels: centre.panels,
    next: centre.next,
    counts: centre.counts,
    people: [...people.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    vendors: [...vendors.values()].sort((a, b) => b.urgent - a.urgent || b.open - a.open || a.name.localeCompare(b.name)),
  };
}

/** Business ids whose vendors this person may see and use: their own businesses (level 0: all). */
function vendorScope(actor) {
  return actor.global === 0 ? null : [...new Set([...actor.memberships.keys(), ...(actor.editorOf || [])])];
}

/** The companies this person can file vendors under: { id, name }. */
async function myBusinesses(actor) {
  const scope = vendorScope(actor);
  return (await db.query(
    `SELECT id, name FROM businesses WHERE ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY name`, [scope]
  )).rows;
}

async function listVendors(actor, { q, businessId, includeArchived = false } = {}) {
  const scope = vendorScope(actor);
  const params = [];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  const where = [includeArchived ? 'TRUE' : 'v.archived_at IS NULL'];
  if (scope) where.push(`(v.business_id = ANY(${p(scope)}::int[]) OR (v.business_id IS NULL AND v.created_by = ${p(actor.id)}))`);
  if (businessId) where.push(`v.business_id = ${p(businessId)}`);
  if (q) where.push(`(v.name ILIKE ${p(`%${q}%`)} OR v.contact_name ILIKE $${params.length} OR v.trade ILIKE $${params.length})`);
  const rows = (await db.query(
    `SELECT v.${VENDOR_COLS.split(', ').join(', v.')}, b.name AS business_name,
            (SELECT COUNT(*)::int FROM todos t WHERE NOT t.is_done
               AND (NULLIF(t.workflow->>'vendor_id', '')::int = v.id OR NULLIF(t.workflow->>'contractor_id', '')::int = v.id)) AS open_tasks,
            (SELECT MAX(c.created_at) FROM vendor_communications c WHERE c.vendor_id = v.id) AS last_contacted_at
       FROM vendors v LEFT JOIN businesses b ON b.id = v.business_id
      WHERE ${where.join(' AND ')}
      ORDER BY v.archived_at NULLS FIRST, LOWER(v.name) LIMIT 500`,
    params
  )).rows;
  return rows;
}

/** May this person see (and use) a vendor? */
function mayUseVendor(actor, vendor) {
  if (!vendor) return false;
  if (actor.global === 0) return true;
  if (vendor.business_id) return actor.memberships.has(Number(vendor.business_id)) || !!actor.editorOf?.has(Number(vendor.business_id));
  return vendor.created_by === actor.id;
}

/** One vendor's profile: details, the tasks with them the viewer can see (open first), and the communication history. */
async function vendorProfile(actor, vendorId) {
  const vendor = (await db.query(`SELECT ${VENDOR_COLS}, created_by FROM vendors WHERE id = $1`, [vendorId])).rows[0];
  if (!mayUseVendor(actor, vendor)) return null;
  const rows = await listTodos(actor.id, {
    actor, seeAll: true,
    where: `(NULLIF(t.workflow->>'vendor_id', '')::int = $5 OR NULLIF(t.workflow->>'contractor_id', '')::int = $5)`,
    params: [vendorId],
    tail: 'ORDER BY t.is_done, LEAST(t.due_date, t.deadline_date) NULLS LAST, t.id DESC LIMIT 300',
  });
  const tasks = await enrich(rows, actor.id);
  const today = todayInAppZone();
  const settings = await loadSettings();
  const withFollowup = tasks.map((t) => slim({ ...t, followup: assessFollowUp(t, { today, settings }) }));
  const ids = rows.map((t) => t.id);
  const history = ids.length ? await communications(ids) : [];
  const missed = withFollowup.filter((t) => t.followup?.missed_by > 0).length;
  return {
    vendor: { ...vendor, business_name: vendor.business_id ? (await db.query('SELECT name FROM businesses WHERE id = $1', [vendor.business_id])).rows[0]?.name || null : null },
    tasks: withFollowup,
    history,
    stats: {
      open: withFollowup.filter((t) => !t.is_done).length,
      done: withFollowup.filter((t) => t.is_done).length,
      missed,
      last_contacted_at: history[0]?.created_at || null,
    },
  };
}

/** Communication history of these tasks, newest first, with who logged it and the files. */
async function communications(todoIds, { limit = 200 } = {}) {
  const rows = (await db.query(
    `SELECT c.id, c.todo_id, t.title AS todo_title, c.vendor_id, v.name AS vendor_name, c.channel, c.status_after, c.notes,
            c.response, c.committed_date::text AS committed_date, c.follow_up::text AS follow_up, c.attachment_ids,
            c.created_by, u.name AS created_by_name, c.created_at
       FROM vendor_communications c JOIN todos t ON t.id = c.todo_id
       LEFT JOIN vendors v ON v.id = c.vendor_id LEFT JOIN users u ON u.id = c.created_by
      WHERE c.todo_id = ANY($1::int[])
      ORDER BY c.created_at DESC, c.id DESC LIMIT $2`,
    [todoIds, limit]
  )).rows;
  const fileIds = [...new Set(rows.flatMap((r) => r.attachment_ids || []))];
  const files = fileIds.length ? (await db.query(
    'SELECT id, filename, url, mime, size_bytes FROM todo_attachments WHERE id = ANY($1::int[])', [fileIds]
  ).catch(() => ({ rows: [] }))).rows : [];
  const fileById = new Map(files.map((f) => [f.id, f]));
  return rows.map((r) => ({ ...r, files: (r.attachment_ids || []).map((id) => fileById.get(id)).filter(Boolean) }));
}

module.exports = {
  VENDOR_TASK, myBusinesses, loadSettings, mayManageSettings, enrich, centreFor, listVendors, mayUseVendor, vendorProfile, communications, VENDOR_COLS,
};

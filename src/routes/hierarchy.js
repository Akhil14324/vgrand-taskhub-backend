const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor, isLeader } = require('../utils/org');
const { SITE_STATUSES } = require('../utils/orgTree');
const { COLOR_NAMES } = require('../utils/columns');
const { parseDate } = require('../services/todoInput');
const { ensureBusinessGroup, setMemberships } = require('../services/org');
const hierarchy = require('../services/hierarchy');
const rules = require('../utils/hierarchy');

/**
 * /api/hierarchy: business -> region -> branch -> department -> team -> project (migration 094).
 * Every route checks the caller's scope here on the server; roles are described in utils/hierarchy.js.
 *
 *   GET    /tree                                     what I may see, with open task counts and what I may change
 *   GET    /businesses/:id/dashboard?from&to         business admins (all branches), regional / branch managers (theirs)
 *   PATCH  /businesses/:id                           { name?, description?, color?, archived? }  (archive: leadership)
 *   PUT    /businesses/:id/admins/:userId            { admin }                                    leadership
 *   GET    /businesses/:id/people                    business admins
 *   POST   /regions { business_id, name } · PATCH /regions/:id { name?, archived? }               business admins
 *   PUT|DELETE /regions/:id/managers/:userId                                                      business admins
 *   POST   /branches { business_id, name, code?, address?, region_id?, status?, manager_id? }     business admins
 *   PATCH  /branches/:id                             branch managers; region and archiving: business admins
 *   GET    /branches/:id/dashboard                   people of the branch and those above it
 *   PUT|DELETE /branches/:id/members/:userId         { manager? }  naming a manager: business admins / regional
 *   POST   /departments { business_id, site_id?, parent_id?, name } · PATCH /departments/:id { name?, archived? }
 *   PUT|DELETE /departments/:id/members/:userId      { head? }
 *   POST   /teams { business_id, site_id?, department_id?, name } · PATCH /teams/:id
 *   PUT|DELETE /teams/:id/members/:userId            { lead? }
 *   GET    /departments/:id/members · GET /teams/:id/members
 *   POST   /projects { business_id, site_id?, department_id?, team_id?, name, description?, start_date?, due_date?, shared_site_ids? }
 *   PATCH  /projects/:id
 *   PUT    /people/:userId                           { business_id, primary_site_id?, reports_to_id?, title? }
 *   PUT    /tasks/:todoId/placement                  { site_id?, department_id?, team_id?, project_id? }  move / transfer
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

const fail = (status, message) => Object.assign(new Error(message), { status });
const route = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.code === '23505') return res.status(409).json({ error: 'That name or code is already used there' });
    next(err);
  }
};

async function business(id) {
  const row = (await db.query('SELECT * FROM businesses WHERE id = $1', [int(id) || 0])).rows[0];
  if (!row) throw fail(404, 'Business not found');
  return row;
}

async function found(kind, id) {
  const row = await hierarchy.rowOf(kind, id);
  if (!row) throw fail(404, 'Not found');
  return row;
}

async function person(id) {
  const row = (await db.query(`SELECT id, name FROM users WHERE id = $1 AND status <> 'inactive'`, [int(id) || 0])).rows[0];
  if (!row) throw fail(404, 'Person not found');
  return row;
}

const need = (ok, message = 'You do not have permission to do that') => { if (!ok) throw fail(403, message); };
const needAdmin = (actor, businessId) => need(rules.isBusinessAdmin(actor, businessId), 'Only a business administrator can do that');
const named = (value, length = 80) => {
  const name = sanitizeText(value, length);
  if (!name) throw fail(400, 'Give it a name');
  return name;
};
const archiveSql = `archived_at = CASE WHEN $2::boolean IS NULL THEN archived_at WHEN $2 THEN COALESCE(archived_at, NOW()) ELSE NULL END`;
const archived = (body) => (body.archived === undefined ? null : !!body.archived);

async function inBusiness(userId, businessId) {
  return !!(await db.query('SELECT 1 FROM user_businesses WHERE user_id = $1 AND business_id = $2', [userId, businessId])).rows.length;
}

/**
 * Puts someone in a business (as an ordinary member) when they are not in it yet. Only a business administrator
 * brings in a new person: being in a business shows its business-wide tasks.
 */
async function joinBusiness(actor, userId, businessId) {
  if (await inBusiness(userId, businessId)) return;
  need(rules.isBusinessAdmin(actor, businessId), 'That person is not in this business. A business administrator can add them.');
  await db.query(
    `INSERT INTO user_businesses (user_id, business_id, designation) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
    [userId, businessId]
  );
  await ensureBusinessGroup(db, businessId);
}

async function joinBranch(userId, siteId) {
  await db.query(`INSERT INTO site_members (site_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [siteId, userId]);
  await db.query('UPDATE users SET primary_site_id = $2 WHERE id = $1 AND primary_site_id IS NULL', [userId, siteId]);
}

router.get('/tree', route(async (req, res) => res.json(await hierarchy.tree(req.actor))));

// ---- Business -------------------------------------------------------------------------------------------------

router.get('/businesses/:id(\\d+)/dashboard', route(async (req, res) => {
  const biz = await business(req.params.id);
  let siteIds = null;
  if (!rules.isBusinessAdmin(req.actor, biz.id)) {
    const scopes = await hierarchy.loadScopes(req.actor.id);
    const mine = [...new Set([...scopes.managedSites, ...scopes.regionSites])];
    siteIds = mine.length
      ? (await db.query('SELECT id FROM sites WHERE business_id = $1 AND id = ANY($2::int[])', [biz.id, mine])).rows.map((r) => r.id)
      : [];
    need(siteIds.length, 'Only the people who run this business or its branches can see this dashboard');
  }
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);
  if (from && to && from > to) throw fail(400, 'The start date is after the end date');
  res.json({
    business: { id: biz.id, name: biz.name, color: biz.color },
    scope: siteIds ? 'my_branches' : 'business',
    range: { from, to },
    ...(await hierarchy.businessDashboard(biz.id, { siteIds, from, to })),
  });
}));

router.patch('/businesses/:id(\\d+)', route(async (req, res) => {
  const biz = await business(req.params.id);
  needAdmin(req.actor, biz.id);
  const hide = archived(req.body);
  if (hide !== null) need(isLeader(req.actor), 'Only leadership can archive a business');
  const name = req.body.name === undefined ? biz.name : named(req.body.name, 120);
  const description = req.body.description === undefined ? biz.description : sanitizeText(req.body.description, 1000) || '';
  const color = COLOR_NAMES.includes(req.body.color) ? req.body.color : biz.color;
  const row = (await db.query(
    `UPDATE businesses SET name = $3, description = $4, color = $5, ${archiveSql} WHERE id = $1 RETURNING id, name, description, color, archived_at`,
    [biz.id, hide, name, description, color]
  )).rows[0];
  res.json({ business: row });
}));

router.put('/businesses/:id(\\d+)/admins/:userId(\\d+)', route(async (req, res) => {
  const biz = await business(req.params.id);
  need(isLeader(req.actor), 'Only leadership can name business administrators');
  const who = await person(req.params.userId);
  const memberships = (await db.query('SELECT business_id, designation, title FROM user_businesses WHERE user_id = $1', [who.id])).rows;
  const mine = memberships.find((m) => m.business_id === biz.id);
  const designation = req.body.admin === false ? 'member' : 'head';
  if (mine) {
    await db.query('UPDATE user_businesses SET designation = $3 WHERE user_id = $1 AND business_id = $2', [who.id, biz.id, designation]);
  } else if (designation === 'head') {
    await setMemberships(db, who.id, [...memberships, { business_id: biz.id, designation }]);
    await ensureBusinessGroup(db, biz.id);
  }
  res.json({ ok: true });
}));

router.get('/businesses/:id(\\d+)/people', route(async (req, res) => {
  const biz = await business(req.params.id);
  needAdmin(req.actor, biz.id);
  res.json({ people: await hierarchy.people(biz.id) });
}));

// ---- Regions --------------------------------------------------------------------------------------------------

router.post('/regions', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  needAdmin(req.actor, biz.id);
  const row = (await db.query('INSERT INTO regions (business_id, name) VALUES ($1, $2) RETURNING *', [biz.id, named(req.body.name)])).rows[0];
  res.status(201).json({ region: row });
}));

router.patch('/regions/:id(\\d+)', route(async (req, res) => {
  const region = await found('region', req.params.id);
  needAdmin(req.actor, region.business_id);
  const name = req.body.name === undefined ? region.name : named(req.body.name);
  const row = (await db.query(`UPDATE regions SET name = $3, ${archiveSql} WHERE id = $1 RETURNING *`, [region.id, archived(req.body), name])).rows[0];
  res.json({ region: row });
}));

router.put('/regions/:id(\\d+)/managers/:userId(\\d+)', route(async (req, res) => {
  const region = await found('region', req.params.id);
  needAdmin(req.actor, region.business_id);
  const who = await person(req.params.userId);
  await joinBusiness(req.actor, who.id, region.business_id);
  await db.query('INSERT INTO region_managers (region_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [region.id, who.id]);
  res.json({ ok: true });
}));

router.delete('/regions/:id(\\d+)/managers/:userId(\\d+)', route(async (req, res) => {
  const region = await found('region', req.params.id);
  needAdmin(req.actor, region.business_id);
  await db.query('DELETE FROM region_managers WHERE region_id = $1 AND user_id = $2', [region.id, int(req.params.userId)]);
  res.json({ ok: true });
}));

// ---- Branches -------------------------------------------------------------------------------------------------

async function regionIn(businessId, value) {
  if (!int(value)) return null;
  const region = await found('region', value);
  if (region.business_id !== businessId || region.archived_at) throw fail(400, 'That region belongs to another business');
  return region.id;
}

const codeOf = (value) => sanitizeText(value, 20) || null;

router.post('/branches', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  needAdmin(req.actor, biz.id);
  const name = named(req.body.name, 120);
  const regionId = await regionIn(biz.id, req.body.region_id);
  const manager = int(req.body.manager_id) ? await person(req.body.manager_id) : null;
  const status = SITE_STATUSES.includes(req.body.status) ? req.body.status : 'active';
  const row = (await db.query(
    `INSERT INTO sites (business_id, name, code, address, region_id, status, kind, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, 'branch', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM sites WHERE business_id = $1)) RETURNING *`,
    [biz.id, name, codeOf(req.body.code), sanitizeText(req.body.address, 500) || null, regionId, status]
  )).rows[0];
  if (manager) {
    await joinBusiness(req.actor, manager.id, biz.id);
    await joinBranch(manager.id, row.id);
    await db.query(`UPDATE site_members SET designation = 'manager' WHERE site_id = $1 AND user_id = $2`, [row.id, manager.id]);
  }
  res.status(201).json({ branch: row });
}));

async function branchFor(req) {
  const site = await found('site', req.params.id);
  const scopes = await hierarchy.loadScopes(req.actor.id);
  return { site, scopes };
}

router.patch('/branches/:id(\\d+)', route(async (req, res) => {
  const { site, scopes } = await branchFor(req);
  need(rules.manageBranch(req.actor, scopes, site), 'You do not run this branch');
  const hide = archived(req.body);
  if (hide !== null || req.body.region_id !== undefined) needAdmin(req.actor, site.business_id);
  const name = req.body.name === undefined ? site.name : named(req.body.name, 120);
  const code = req.body.code === undefined ? site.code : codeOf(req.body.code);
  const address = req.body.address === undefined ? site.address : sanitizeText(req.body.address, 500) || null;
  const status = SITE_STATUSES.includes(req.body.status) ? req.body.status : site.status;
  const regionId = req.body.region_id === undefined ? site.region_id : await regionIn(site.business_id, req.body.region_id);
  const row = (await db.query(
    `UPDATE sites SET name = $3, code = $4, address = $5, status = $6, region_id = $7, ${archiveSql} WHERE id = $1 RETURNING *`,
    [site.id, hide, name, code, address, status, regionId]
  )).rows[0];
  res.json({ branch: row });
}));

router.get('/branches/:id(\\d+)/dashboard', route(async (req, res) => {
  const { site, scopes } = await branchFor(req);
  need(rules.seeBranch(req.actor, scopes, site), 'You do not work in this branch');
  const info = (await db.query(
    `SELECT s.id, s.business_id, s.name, s.code, s.address, s.status, s.region_id, s.archived_at,
            b.name AS business_name, r.name AS region_name,
            COALESCE((SELECT json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY u.name) FROM site_members sm
                      JOIN users u ON u.id = sm.user_id AND u.status <> 'inactive'
                      WHERE sm.site_id = s.id AND sm.designation IN ('head', 'manager')), '[]') AS managers
     FROM sites s JOIN businesses b ON b.id = s.business_id LEFT JOIN regions r ON r.id = s.region_id WHERE s.id = $1`, [site.id]
  )).rows[0];
  res.json({
    branch: { ...info, can_manage: rules.manageBranch(req.actor, scopes, site) },
    ...(await hierarchy.branchDashboard(site)),
  });
}));

router.put('/branches/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { site, scopes } = await branchFor(req);
  need(rules.manageBranch(req.actor, scopes, site), 'You do not run this branch');
  const who = await person(req.params.userId);
  const current = (await db.query('SELECT designation FROM site_members WHERE site_id = $1 AND user_id = $2', [site.id, who.id])).rows[0];
  const isManager = !!current && ['head', 'manager'].includes(current.designation);
  const wantManager = req.body.manager === undefined ? isManager : !!req.body.manager;
  if (wantManager !== isManager) {
    // A branch manager cannot make or unmake managers of their own branch.
    need(rules.isBusinessAdmin(req.actor, site.business_id) || scopes.regionSites.has(site.id), 'Only a business administrator or the regional manager names branch managers');
  }
  await joinBusiness(req.actor, who.id, site.business_id);
  await joinBranch(who.id, site.id);
  if (wantManager !== isManager) {
    await db.query('UPDATE site_members SET designation = $3 WHERE site_id = $1 AND user_id = $2', [site.id, who.id, wantManager ? 'manager' : 'member']);
  }
  res.json({ ok: true });
}));

router.delete('/branches/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { site, scopes } = await branchFor(req);
  need(rules.manageBranch(req.actor, scopes, site), 'You do not run this branch');
  const userId = int(req.params.userId);
  const current = (await db.query('SELECT designation FROM site_members WHERE site_id = $1 AND user_id = $2', [site.id, userId])).rows[0];
  if (current && ['head', 'manager'].includes(current.designation)) {
    need(rules.isBusinessAdmin(req.actor, site.business_id) || scopes.regionSites.has(site.id), 'Only a business administrator or the regional manager removes a branch manager');
  }
  // Leaving a branch also leaves its departments and teams; the person stays in the business.
  await db.query('DELETE FROM department_members m USING departments d WHERE d.id = m.department_id AND d.site_id = $1 AND m.user_id = $2', [site.id, userId]);
  await db.query('DELETE FROM team_members m USING teams t WHERE t.id = m.team_id AND t.site_id = $1 AND m.user_id = $2', [site.id, userId]);
  await db.query('DELETE FROM site_members WHERE site_id = $1 AND user_id = $2', [site.id, userId]);
  await db.query('UPDATE users SET primary_site_id = NULL WHERE id = $1 AND primary_site_id = $2', [userId, site.id]);
  res.json({ ok: true });
}));

// ---- Departments and teams ------------------------------------------------------------------------------------

/** { site, department } named by a body, checked to sit inside the business. */
async function parents(biz, body) {
  const department = int(body.department_id) ? await found('department', body.department_id) : null;
  if (department && (department.business_id !== biz.id || department.archived_at)) throw fail(400, 'That department belongs to another business');
  const siteId = department?.site_id || int(body.site_id);
  if (department?.site_id && int(body.site_id) && int(body.site_id) !== department.site_id) throw fail(400, 'That department is in another branch');
  const site = siteId ? await found('site', siteId) : null;
  if (site && (site.business_id !== biz.id || site.archived_at)) throw fail(400, 'That branch belongs to another business');
  return { site, department };
}

router.post('/departments', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  const { site, department: parent } = await parents(biz, { site_id: req.body.site_id, department_id: req.body.parent_id });
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageAt(req.actor, scopes, { business_id: biz.id, site_id: site?.id, department_id: parent?.id }), 'You cannot add departments here');
  const name = named(req.body.name);
  if (name.toLowerCase() === 'unclassified') throw fail(400, 'Unclassified is kept for tasks without a department');
  const row = (await db.query(
    `INSERT INTO departments (business_id, site_id, parent_id, name, created_by, sort_order)
     VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM departments WHERE business_id = $1)) RETURNING *`,
    [biz.id, site?.id || null, parent?.id || null, name, req.actor.id]
  )).rows[0];
  await require('../services/departmentDefaults').ensureDepartmentDefaults(row.id);
  res.status(201).json({ department: row });
}));

async function departmentFor(req) {
  const department = await found('department', req.params.id);
  if (department.archived_at) throw fail(404, 'Department not found');
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageDepartment(req.actor, scopes, department), 'You do not run this department');
  return { department, scopes };
}

router.patch('/departments/:id(\\d+)', route(async (req, res) => {
  const { department, scopes } = await departmentFor(req);
  const hide = archived(req.body);
  // A head runs their department but does not remove it.
  if (hide) need(rules.manageAt(req.actor, scopes, { business_id: department.business_id, site_id: department.site_id, department_id: department.parent_id }), 'Only someone above this department can remove it');
  const name = req.body.name === undefined ? department.name : named(req.body.name);
  const row = (await db.query(`UPDATE departments SET name = $3, ${archiveSql} WHERE id = $1 RETURNING *`, [department.id, hide, name])).rows[0];
  if (hide) {
    await db.query('UPDATE task_classifications SET department_id = NULL, confirmed_at = NULL, suggested_at = NULL WHERE department_id = $1', [department.id]);
  }
  res.json({ department: row });
}));

const MEMBERS = {
  departments: { table: 'department_members', key: 'department_id', flag: 'is_manager' },
  teams: { table: 'team_members', key: 'team_id', flag: 'is_lead' },
};

async function listMembers(kind, id) {
  const m = MEMBERS[kind];
  return (await db.query(
    `SELECT u.id, u.name, u.username, x.${m.flag} AS lead FROM ${m.table} x JOIN users u ON u.id = x.user_id AND u.status <> 'inactive'
     WHERE x.${m.key} = $1 ORDER BY x.${m.flag} DESC, u.name`, [id]
  )).rows;
}

async function putMember(actor, kind, row, userId, flag) {
  const m = MEMBERS[kind];
  const who = await person(userId);
  await joinBusiness(actor, who.id, row.business_id);
  if (row.site_id) await joinBranch(who.id, row.site_id);
  await db.query(
    `INSERT INTO ${m.table} (${m.key}, user_id, ${m.flag}) VALUES ($1, $2, COALESCE($3::boolean, FALSE))
     ON CONFLICT (${m.key}, user_id) DO UPDATE SET ${m.flag} = COALESCE($3::boolean, ${m.table}.${m.flag})`,
    [row.id, who.id, flag === undefined ? null : !!flag]
  );
}

router.get('/departments/:id(\\d+)/members', route(async (req, res) => {
  const { department } = await departmentFor(req);
  res.json({ members: await listMembers('departments', department.id) });
}));

router.put('/departments/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { department, scopes } = await departmentFor(req);
  // Naming the head is for whoever is above the department.
  if (req.body.head !== undefined) need(rules.manageAt(req.actor, scopes, { business_id: department.business_id, site_id: department.site_id, department_id: department.parent_id }), 'Only someone above this department names its head');
  await putMember(req.actor, 'departments', department, req.params.userId, req.body.head);
  res.json({ members: await listMembers('departments', department.id) });
}));

router.delete('/departments/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { department, scopes } = await departmentFor(req);
  const current = (await db.query('SELECT is_manager FROM department_members WHERE department_id = $1 AND user_id = $2', [department.id, int(req.params.userId)])).rows[0];
  if (current?.is_manager) need(rules.manageAt(req.actor, scopes, { business_id: department.business_id, site_id: department.site_id, department_id: department.parent_id }), 'Only someone above this department removes its head');
  await db.query('DELETE FROM department_members WHERE department_id = $1 AND user_id = $2', [department.id, int(req.params.userId)]);
  res.json({ members: await listMembers('departments', department.id) });
}));

router.post('/teams', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  const { site, department } = await parents(biz, req.body);
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageAt(req.actor, scopes, { business_id: biz.id, site_id: site?.id, department_id: department?.id }), 'You cannot add teams here');
  const row = (await db.query(
    'INSERT INTO teams (business_id, site_id, department_id, name, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [biz.id, site?.id || null, department?.id || null, named(req.body.name), req.actor.id]
  )).rows[0];
  res.status(201).json({ team: row });
}));

async function teamFor(req) {
  const team = await found('team', req.params.id);
  if (team.archived_at) throw fail(404, 'Team not found');
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageAt(req.actor, scopes, { ...team, team_id: team.id }), 'You do not run this team');
  return { team, scopes, above: rules.manageAt(req.actor, scopes, { business_id: team.business_id, site_id: team.site_id, department_id: team.department_id }) };
}

router.patch('/teams/:id(\\d+)', route(async (req, res) => {
  const { team, above } = await teamFor(req);
  const hide = archived(req.body);
  if (hide !== null) need(above, 'Only someone above this team can remove it');
  const name = req.body.name === undefined ? team.name : named(req.body.name);
  const row = (await db.query(`UPDATE teams SET name = $3, ${archiveSql} WHERE id = $1 RETURNING *`, [team.id, hide, name])).rows[0];
  res.json({ team: row });
}));

router.get('/teams/:id(\\d+)/members', route(async (req, res) => {
  const { team } = await teamFor(req);
  res.json({ members: await listMembers('teams', team.id) });
}));

router.put('/teams/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { team, above } = await teamFor(req);
  if (req.body.lead !== undefined) need(above, 'Only someone above this team names its leader');
  await putMember(req.actor, 'teams', team, req.params.userId, req.body.lead);
  res.json({ members: await listMembers('teams', team.id) });
}));

router.delete('/teams/:id(\\d+)/members/:userId(\\d+)', route(async (req, res) => {
  const { team, above } = await teamFor(req);
  const current = (await db.query('SELECT is_lead FROM team_members WHERE team_id = $1 AND user_id = $2', [team.id, int(req.params.userId)])).rows[0];
  if (current?.is_lead) need(above, 'Only someone above this team removes its leader');
  await db.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [team.id, int(req.params.userId)]);
  res.json({ members: await listMembers('teams', team.id) });
}));

// ---- Projects -------------------------------------------------------------------------------------------------

const PROJECT_STATUSES = ['active', 'on_hold', 'completed'];

async function shareProject(project, siteIds) {
  const wanted = [...new Set((Array.isArray(siteIds) ? siteIds : []).map(int).filter((id) => id && id !== project.site_id))];
  const ok = (await db.query(
    'SELECT id FROM sites WHERE id = ANY($1::int[]) AND business_id = $2 AND archived_at IS NULL', [wanted, project.business_id]
  )).rows.map((r) => r.id);
  if (ok.length !== wanted.length) throw fail(400, 'A project is shared between branches of its own business');
  await db.query('DELETE FROM project_sites WHERE project_id = $1 AND NOT (site_id = ANY($2::int[]))', [project.id, wanted]);
  for (const id of wanted) await db.query('INSERT INTO project_sites (project_id, site_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [project.id, id]);
}

router.post('/projects', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  const team = int(req.body.team_id) ? await found('team', req.body.team_id) : null;
  if (team && (team.business_id !== biz.id || team.archived_at)) throw fail(400, 'That team belongs to another business');
  const { site, department } = await parents(biz, { site_id: req.body.site_id || team?.site_id, department_id: req.body.department_id || team?.department_id });
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageAt(req.actor, scopes, { business_id: biz.id, site_id: site?.id, department_id: department?.id, team_id: team?.id }), 'You cannot add projects here');
  const shared = Array.isArray(req.body.shared_site_ids) ? req.body.shared_site_ids : [];
  // Sharing opens the project to other branches: that is for whoever runs the owning branch or the business.
  if (shared.length) need(rules.manageAt(req.actor, scopes, { business_id: biz.id, site_id: site?.id }), 'Only a branch manager or business administrator shares a project across branches');
  const row = (await db.query(
    `INSERT INTO projects (business_id, site_id, department_id, team_id, name, description, start_date, due_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [biz.id, site?.id || null, department?.id || null, team?.id || null, named(req.body.name, 120),
      sanitizeText(req.body.description, 2000) || '', parseDate(req.body.start_date), parseDate(req.body.due_date), req.actor.id]
  )).rows[0];
  if (shared.length) await shareProject(row, shared);
  res.status(201).json({ project: row });
}));

router.patch('/projects/:id(\\d+)', route(async (req, res) => {
  const project = await found('project', req.params.id);
  const scopes = await hierarchy.loadScopes(req.actor.id);
  need(rules.manageAt(req.actor, scopes, project), 'You do not run this project');
  const name = req.body.name === undefined ? project.name : named(req.body.name, 120);
  const description = req.body.description === undefined ? project.description : sanitizeText(req.body.description, 2000) || '';
  const status = PROJECT_STATUSES.includes(req.body.status) ? req.body.status : project.status;
  const start = req.body.start_date === undefined ? project.start_date : parseDate(req.body.start_date);
  const due = req.body.due_date === undefined ? project.due_date : parseDate(req.body.due_date);
  if (req.body.shared_site_ids !== undefined) {
    need(rules.manageAt(req.actor, scopes, { business_id: project.business_id, site_id: project.site_id }), 'Only a branch manager or business administrator shares a project across branches');
    await shareProject(project, req.body.shared_site_ids);
  }
  const row = (await db.query(
    `UPDATE projects SET name = $3, description = $4, status = $5, start_date = $6, due_date = $7, ${archiveSql} WHERE id = $1 RETURNING *`,
    [project.id, archived(req.body), name, description, status, start, due]
  )).rows[0];
  res.json({ project: row });
}));

// ---- Employees ------------------------------------------------------------------------------------------------

router.put('/people/:userId(\\d+)', route(async (req, res) => {
  const biz = await business(req.body.business_id);
  needAdmin(req.actor, biz.id);
  const who = await person(req.params.userId);
  if (!(await inBusiness(who.id, biz.id))) throw fail(400, 'That person is not in this business');
  if (req.body.primary_site_id !== undefined) {
    const siteId = int(req.body.primary_site_id);
    if (siteId) {
      const site = await found('site', siteId);
      if (site.business_id !== biz.id) throw fail(400, 'That branch belongs to another business');
      await db.query('INSERT INTO site_members (site_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [siteId, who.id]);
    }
    await db.query('UPDATE users SET primary_site_id = $2 WHERE id = $1', [who.id, siteId]);
  }
  if (req.body.reports_to_id !== undefined) {
    const boss = int(req.body.reports_to_id);
    if (boss) {
      await person(boss);
      if (boss === who.id) throw fail(400, 'A person cannot report to themselves');
      const loop = (await db.query(
        `WITH RECURSIVE up AS (
           SELECT id, reports_to_id, 0 AS depth FROM users WHERE id = $1
           UNION ALL SELECT u.id, u.reports_to_id, up.depth + 1 FROM users u JOIN up ON u.id = up.reports_to_id WHERE up.depth < 30
         ) SELECT 1 FROM up WHERE id = $2`, [boss, who.id]
      )).rows.length;
      if (loop) throw fail(400, 'That would make a reporting loop');
    }
    await db.query('UPDATE users SET reports_to_id = $2 WHERE id = $1', [who.id, boss]);
  }
  if (req.body.title !== undefined) {
    await db.query('UPDATE user_businesses SET title = $3 WHERE user_id = $1 AND business_id = $2', [who.id, biz.id, sanitizeText(req.body.title, 100) || null]);
  }
  res.json({ ok: true });
}));

// ---- Tasks ----------------------------------------------------------------------------------------------------

router.put('/tasks/:todoId(\\d+)/placement', route(async (req, res) => {
  const out = await hierarchy.moveTask(req.actor, int(req.params.todoId), req.body || {});
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ todo: out.todo, placement: out.placement });
}));

module.exports = router;

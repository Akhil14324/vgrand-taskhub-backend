const db = require('../db');
const { isLeader } = require('../utils/org');
const rules = require('../utils/hierarchy');
const { todayInAppZone, APP_TIMEZONE } = require('../utils/recurrence');
const { getTodoFor, descendantIds, audienceIds } = require('./todoQueries');
const { logEvent } = require('./todoTimeline');
const { emitToUsers } = require('../utils/notify');

/** Database side of the branch hierarchy (migration 087). The rules are in utils/hierarchy.js. */

const ids = (rows, key) => new Set(rows.map((r) => r[key]));

/** Where this person holds a scoped role. */
async function loadScopes(userId) {
  const [sites, region, departments, teams] = await Promise.all([
    db.query(
      `SELECT sm.site_id, sm.designation FROM site_members sm JOIN sites s ON s.id = sm.site_id
       WHERE sm.user_id = $1 AND s.archived_at IS NULL`, [userId]
    ),
    db.query(
      `SELECT s.id FROM region_managers r JOIN regions g ON g.id = r.region_id AND g.archived_at IS NULL
       JOIN sites s ON s.region_id = r.region_id AND s.archived_at IS NULL WHERE r.user_id = $1`, [userId]
    ),
    db.query(
      `WITH RECURSIVE headed AS (
         SELECT d.id, 0 AS depth FROM department_members m JOIN departments d ON d.id = m.department_id
         WHERE m.user_id = $1 AND m.is_manager AND d.archived_at IS NULL
         UNION ALL
         SELECT d.id, h.depth + 1 FROM departments d JOIN headed h ON d.parent_id = h.id WHERE h.depth < 20 AND d.archived_at IS NULL
       ) SELECT DISTINCT id FROM headed`, [userId]
    ),
    db.query('SELECT team_id FROM team_members WHERE user_id = $1 AND is_lead', [userId]),
  ]);
  return {
    memberSites: ids(sites.rows, 'site_id'),
    managedSites: ids(sites.rows.filter((r) => ['head', 'manager'].includes(r.designation)), 'site_id'),
    regionSites: ids(region.rows, 'id'),
    headedDepartments: ids(departments.rows, 'id'),
    ledTeams: ids(teams.rows, 'team_id'),
  };
}

const TABLES = { site: 'sites', department: 'departments', team: 'teams', project: 'projects', region: 'regions' };

async function rowOf(kind, id) {
  const wanted = parseInt(id, 10);
  if (!wanted) return null;
  return (await db.query(`SELECT * FROM ${TABLES[kind]} WHERE id = $1`, [wanted])).rows[0] || null;
}

/**
 * Checks where a business task is wanted and whether this person may put it there.
 * Returns { error, status } or { site_id, department_id, team_id, project_id }.
 * `anyBranch`: the person is transferring a task out of a branch they run, so they need not belong to the target.
 */
async function placementFor(actor, businessId, wanted, { anyBranch = false } = {}) {
  const project = await rowOf('project', wanted.project_id);
  const team = await rowOf('team', wanted.team_id || project?.team_id);
  const department = await rowOf('department', wanted.department_id || team?.department_id || project?.department_id);
  const site = await rowOf('site', wanted.site_id || project?.site_id || team?.site_id || department?.site_id);
  const projectSiteIds = project
    ? (await db.query('SELECT site_id FROM project_sites WHERE project_id = $1', [project.id])).rows.map((r) => r.site_id)
    : [];
  const out = rules.resolvePlacement(businessId, wanted, { site, department, team, project, projectSiteIds });
  if (out.error) return out;
  const business = (await db.query('SELECT archived_at FROM businesses WHERE id = $1', [businessId])).rows[0];
  if (business?.archived_at) return { status: 400, error: 'That business is archived' };
  if (out.site_id && !anyBranch) {
    const scopes = await loadScopes(actor.id);
    const shared = project && [project.site_id, ...projectSiteIds].some((id) => scopes.memberSites.has(id) || scopes.managedSites.has(id) || scopes.regionSites.has(id));
    if (!rules.seeBranch(actor, scopes, site) && !shared) return { status: 403, error: 'You do not work in that branch' };
  } else if (!out.site_id && !isLeader(actor) && !actor.memberships.has(Number(businessId)) && (out.department_id || out.team_id || out.project_id)) {
    return { status: 403, error: 'You are not part of that business' };
  }
  return out;
}

/**
 * Transfers a task (with its sub-tasks) to another place inside its business, or edits where it sits.
 * Anyone who may edit it can move it between departments / teams / projects. Taking it out of a branch needs the
 * person who set it or someone who runs that branch (or the business).
 */
async function moveTask(actor, todoId, input) {
  const todo = await getTodoFor(todoId, actor.id, actor);
  if (!todo) return { status: 404, error: 'To-do not found' };
  if (!todo.business_id) return { status: 400, error: 'Only business tasks sit in a branch' };
  if (todo.parent_id) return { status: 400, error: 'A sub-task moves with its task' };
  if (!todo.permissions.can_edit) return { status: 403, error: 'You cannot move this task' };

  const wantedSite = parseInt(input.site_id, 10) || null;
  const leaving = !!todo.site_id && wantedSite !== todo.site_id;
  let runsSource = false;
  if (todo.site_id) {
    const scopes = await loadScopes(actor.id);
    runsSource = rules.manageBranch(actor, scopes, await rowOf('site', todo.site_id));
    if (leaving && !runsSource && todo.created_by !== actor.id) {
      return { status: 403, error: 'Only the person who set it, or someone who runs the branch, can transfer it' };
    }
  }
  const at = await placementFor(actor, todo.business_id, input, { anyBranch: leaving && runsSource });
  if (at.error) return at;

  const names = async (siteId) => (siteId ? (await rowOf('site', siteId))?.name : 'Whole business');
  await db.query('UPDATE todos SET site_id = $2, team_id = $3, project_id = $4 WHERE id = $1', [todo.id, at.site_id, at.team_id, at.project_id]);
  await db.query(
    `INSERT INTO task_classifications (todo_id, department_id, confirmed_by, confirmed_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (todo_id) DO UPDATE SET department_id = $2, confirmed_by = $3, confirmed_at = NOW()`,
    [todo.id, at.department_id, actor.id]
  );
  // Sub-tasks follow their task into its department.
  await db.query('DELETE FROM task_classifications WHERE todo_id = ANY($1::int[])', [await descendantIds(todo.id)]);
  if (at.site_id !== (todo.site_id || null)) {
    await logEvent({
      todoId: todo.id, userId: actor.id, subjectId: todo.assignee_id, kind: 'branch_moved',
      from: await names(todo.site_id), to: await names(at.site_id),
    });
  }
  for (const userId of await audienceIds(todo.id)) emitToUsers([userId], 'todo:changed', { todoId: todo.id, action: 'updated' });
  // The person moving it may no longer see it afterwards.
  return { status: 200, todo: await getTodoFor(todo.id, actor.id, actor), placement: at };
}

const COUNTS = (today) => `
  COUNT(*)::int AS total,
  COUNT(*) FILTER (WHERE t.is_done)::int AS completed,
  COUNT(*) FILTER (WHERE NOT t.is_done)::int AS pending,
  COUNT(*) FILTER (WHERE NOT t.is_done AND t.status = 'in_progress')::int AS in_progress,
  COUNT(*) FILTER (WHERE NOT t.is_done AND LEAST(t.due_date, t.deadline_date) < ${today}::date)::int AS overdue`;

// What a dashboard counts: accepted top-level tasks. Sub-tasks are steps of those and are never added on top.
const COUNTED = `t.parent_id IS NULL AND t.review_state = 'accepted'`;

/** Businesses, regions, branches, departments, teams and projects this person may see, with open task counts. */
async function tree(actor) {
  const scopes = await loadScopes(actor.id);
  const leader = isLeader(actor);
  const [businesses, regions, sites, departments, teams, projects, projectSites, counts] = await Promise.all([
    db.query('SELECT id, name, color, type, description FROM businesses WHERE archived_at IS NULL ORDER BY sort_order, id'),
    db.query('SELECT id, business_id, name FROM regions WHERE archived_at IS NULL ORDER BY name'),
    db.query('SELECT id, business_id, region_id, name, code, address, kind, status FROM sites WHERE archived_at IS NULL ORDER BY sort_order, id'),
    db.query('SELECT id, business_id, site_id, parent_id, name FROM departments WHERE archived_at IS NULL ORDER BY sort_order, name'),
    db.query('SELECT id, business_id, site_id, department_id, name FROM teams WHERE archived_at IS NULL ORDER BY name'),
    db.query('SELECT id, business_id, site_id, department_id, team_id, name, status, description, start_date, due_date FROM projects WHERE archived_at IS NULL ORDER BY name'),
    db.query('SELECT project_id, site_id FROM project_sites'),
    db.query(
      `SELECT t.business_id, t.site_id, hierarchy_task_department(t.id) AS department_id, t.team_id, t.project_id, COUNT(*)::int AS open
       FROM todos t WHERE t.business_id IS NOT NULL AND NOT t.is_done AND ${COUNTED}
         AND hierarchy_can_see($1, t.business_id, t.site_id, t.project_id)
       GROUP BY 1, 2, 3, 4, 5`, [actor.id]
    ),
  ]);

  const sharedWith = new Map();
  for (const r of projectSites.rows) sharedWith.set(r.project_id, [...(sharedWith.get(r.project_id) || []), r.site_id]);
  const open = (match) => counts.rows.filter(match).reduce((n, r) => n + r.open, 0);

  const visible = businesses.rows.filter((b) => leader || actor.memberships.has(b.id));
  return {
    can_create_business: leader,
    businesses: visible.map((b) => {
      const admin = rules.isBusinessAdmin(actor, b.id);
      const branches = sites.rows.filter((s) => s.business_id === b.id);
      const mine = branches.filter((s) => rules.seeBranch(actor, scopes, s));
      const myIds = new Set(mine.map((s) => s.id));
      const depts = departments.rows.filter((d) => d.business_id === b.id && (!d.site_id || myIds.has(d.site_id)));
      const businessProjects = projects.rows.filter((p) => p.business_id === b.id)
        .map((p) => ({ ...p, shared_site_ids: sharedWith.get(p.id) || [] }))
        .filter((p) => admin || !p.site_id || myIds.has(p.site_id) || p.shared_site_ids.some((id) => myIds.has(id)));
      const dept = (d) => ({
        ...d,
        open: open((r) => r.business_id === b.id && r.department_id === d.id),
        can_manage: rules.manageDepartment(actor, scopes, d),
      });
      return {
        ...b,
        is_admin: admin,
        open: open((r) => r.business_id === b.id),
        // Every branch name, for transferring and sharing work; details only for the ones this person is in.
        all_branches: branches.map((s) => ({ id: s.id, name: s.name })),
        regions: regions.rows.filter((r) => r.business_id === b.id),
        branches: mine.map((s) => ({
          ...s,
          can_manage: rules.manageBranch(actor, scopes, s),
          open: open((r) => r.site_id === s.id),
        })),
        departments: depts.map(dept),
        teams: teams.rows.filter((t) => t.business_id === b.id && (!t.site_id || myIds.has(t.site_id))).map((t) => ({
          ...t,
          open: open((r) => r.team_id === t.id),
          can_manage: rules.manageAt(actor, scopes, { business_id: b.id, site_id: t.site_id, department_id: t.department_id, team_id: t.id }),
        })),
        projects: businessProjects.map((p) => ({
          ...p,
          open: open((r) => r.project_id === p.id),
          can_manage: rules.manageAt(actor, scopes, p),
        })),
      };
    }),
  };
}

const PEOPLE = `
  SELECT u.id, u.name, u.username, u.profile_picture, u.primary_site_id, u.reports_to_id, ru.name AS reports_to_name,
         ub.designation, ub.title,
         COALESCE((SELECT json_agg(json_build_object('id', s.id, 'name', s.name, 'manager', sm.designation IN ('head', 'manager')) ORDER BY s.name)
                   FROM site_members sm JOIN sites s ON s.id = sm.site_id
                   WHERE sm.user_id = u.id AND s.business_id = ub.business_id AND s.archived_at IS NULL), '[]') AS branches,
         COALESCE((SELECT json_agg(json_build_object('id', d.id, 'name', d.name, 'site_id', d.site_id, 'head', m.is_manager) ORDER BY d.name)
                   FROM department_members m JOIN departments d ON d.id = m.department_id
                   WHERE m.user_id = u.id AND d.business_id = ub.business_id AND d.archived_at IS NULL), '[]') AS departments
  FROM user_businesses ub JOIN users u ON u.id = ub.user_id AND u.status <> 'inactive'
  LEFT JOIN users ru ON ru.id = u.reports_to_id
  WHERE ub.business_id = $1`;

/** The people of a business, or of one of its branches. */
async function people(businessId, siteId = null) {
  return (await db.query(
    `${PEOPLE} AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM site_members x WHERE x.user_id = u.id AND x.site_id = $2)) ORDER BY u.name`,
    [businessId, siteId]
  )).rows;
}

/** Open and overdue tasks per assignee within `where` (parameters start at $2; $1 is today). */
async function workload(where, params, today) {
  return (await db.query(
    `SELECT t.assignee_id AS user_id, COALESCE(u.name, 'Nobody yet') AS name,
            COUNT(*) FILTER (WHERE NOT t.is_done)::int AS open,
            COUNT(*) FILTER (WHERE NOT t.is_done AND LEAST(t.due_date, t.deadline_date) < $1::date)::int AS overdue,
            COUNT(*) FILTER (WHERE t.is_done)::int AS completed
     FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
     WHERE ${COUNTED} AND ${where} GROUP BY t.assignee_id, u.name ORDER BY open DESC, overdue DESC, name`,
    [today, ...params]
  )).rows;
}

async function departmentProgress(where, params, today) {
  const rows = (await db.query(
    `SELECT x.department_id, d.name, d.site_id, s.name AS site_name, ${COUNTS('$1').replace(/\bt\./g, 'x.')}
     FROM (SELECT hierarchy_task_department(t.id) AS department_id, t.is_done, t.status, t.due_date, t.deadline_date
           FROM todos t WHERE ${COUNTED} AND ${where}) x
     LEFT JOIN departments d ON d.id = x.department_id
     LEFT JOIN sites s ON s.id = d.site_id
     GROUP BY x.department_id, d.name, d.site_id, s.name ORDER BY d.name NULLS LAST`,
    [today, ...params]
  )).rows;
  return rows.map((r) => ({ ...r, name: r.name || 'No department', progress: r.total ? Math.round((r.completed / r.total) * 100) : 0 }));
}

const TASK_ROW = `t.id, t.title, t.status, t.is_done, t.priority, t.due_date, t.deadline_date, t.assignee_id, u.name AS assignee_name,
  hierarchy_task_department(t.id) AS department_id, t.team_id, t.project_id, t.site_id`;

/** Everything on one branch's dashboard, from the task rows themselves. */
async function branchDashboard(site) {
  const today = todayInAppZone();
  const where = 't.site_id = $2';
  const params = [site.id];
  const [counts, steps, upcoming, tasks, departments, load, members, deptCount, projects, activity, dependencies, staff] = await Promise.all([
    db.query(`SELECT ${COUNTS('$1')} FROM todos t WHERE ${COUNTED} AND ${where}`, [today, ...params]),
    db.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_done)::int AS completed
       FROM todos WHERE site_id = $1 AND parent_id IS NOT NULL`, params
    ),
    db.query(
      `SELECT ${TASK_ROW} FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
       WHERE ${COUNTED} AND ${where} AND NOT t.is_done AND LEAST(t.due_date, t.deadline_date) BETWEEN $1::date AND $1::date + 14
       ORDER BY LEAST(t.due_date, t.deadline_date), t.priority LIMIT 20`, [today, ...params]
    ),
    db.query(
      `SELECT ${TASK_ROW} FROM todos t LEFT JOIN users u ON u.id = t.assignee_id
       WHERE ${COUNTED} AND t.site_id = $1
       ORDER BY t.is_done, LEAST(t.due_date, t.deadline_date) NULLS LAST, t.priority, t.id DESC LIMIT 200`, params
    ),
    departmentProgress(where, params, today),
    workload(where, params, today),
    db.query(`SELECT COUNT(*)::int AS n FROM site_members sm JOIN users u ON u.id = sm.user_id AND u.status <> 'inactive' WHERE sm.site_id = $1`, params),
    db.query('SELECT COUNT(*)::int AS n FROM departments WHERE site_id = $1 AND archived_at IS NULL', params),
    db.query(
      `SELECT p.id, p.name, p.status, p.due_date, p.site_id,
              COUNT(t.id)::int AS total, COUNT(t.id) FILTER (WHERE t.is_done)::int AS completed
       FROM projects p LEFT JOIN todos t ON t.project_id = p.id AND ${COUNTED}
       WHERE p.archived_at IS NULL AND p.status <> 'completed'
         AND (p.site_id = $1 OR EXISTS (SELECT 1 FROM project_sites ps WHERE ps.project_id = p.id AND ps.site_id = $1))
       GROUP BY p.id ORDER BY p.name`, params
    ),
    db.query(
      `SELECT e.id, e.kind, e.created_at AS at, e.from_value, e.to_value, u.name AS by_name, t.id AS todo_id, t.title
       FROM todo_events e JOIN todos t ON t.id = e.todo_id LEFT JOIN users u ON u.id = e.user_id
       WHERE t.site_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 20`, params
    ),
    // Work waiting across branches, in either direction.
    db.query(
      `SELECT t.id, t.title, ts.name AS branch, dp.id AS depends_on_id, dp.title AS depends_on_title, ds.name AS depends_on_branch, dp.is_done AS depends_on_done
       FROM todo_dependencies x JOIN todos t ON t.id = x.todo_id JOIN todos dp ON dp.id = x.depends_on_id
       LEFT JOIN sites ts ON ts.id = t.site_id LEFT JOIN sites ds ON ds.id = dp.site_id
       WHERE (t.site_id = $1 OR dp.site_id = $1) AND t.site_id IS DISTINCT FROM dp.site_id AND NOT t.is_done
       ORDER BY t.id LIMIT 30`, params
    ),
    people(site.business_id, site.id),
  ]);
  const totals = rules.sumCounts(counts.rows);
  return {
    stats: { ...totals, employees: members.rows[0].n, departments: deptCount.rows[0].n, subtasks: steps.rows[0] },
    upcoming: upcoming.rows,
    tasks: tasks.rows,
    departments,
    workload: load,
    projects: projects.rows,
    activity: activity.rows,
    dependencies: dependencies.rows,
    people: staff,
  };
}

/**
 * A business across its branches. `siteIds` limits it (a regional or branch manager); null = the whole business.
 * from / to keep the tasks that were live in that period: created by `to`, and not finished before `from`.
 */
async function businessDashboard(businessId, { siteIds = null, from = null, to = null } = {}) {
  const today = todayInAppZone();
  const zone = `'${String(APP_TIMEZONE).replace(/'/g, "''")}'`;
  const params = [businessId, siteIds, from, to];
  const where = `t.business_id = $2 AND ($3::int[] IS NULL OR t.site_id = ANY($3::int[]))
    AND ($5::date IS NULL OR (t.created_at AT TIME ZONE ${zone})::date <= $5::date)
    AND ($4::date IS NULL OR NOT t.is_done OR (t.done_at AT TIME ZONE ${zone})::date >= $4::date)`;

  const [byBranch, sites, departments, load, members, headcount] = await Promise.all([
    db.query(`SELECT t.site_id, ${COUNTS('$1')} FROM todos t WHERE ${COUNTED} AND ${where} GROUP BY t.site_id`, [today, ...params]),
    db.query(
      `SELECT id, name, code, status FROM sites WHERE business_id = $1 AND archived_at IS NULL AND ($2::int[] IS NULL OR id = ANY($2::int[]))
       ORDER BY sort_order, id`, [businessId, siteIds]
    ),
    departmentProgress(where, params, today),
    workload(where, params, today),
    db.query(
      `SELECT sm.site_id, COUNT(*)::int AS people FROM site_members sm JOIN sites s ON s.id = sm.site_id AND s.business_id = $1
       JOIN users u ON u.id = sm.user_id AND u.status <> 'inactive' GROUP BY sm.site_id`, [businessId]
    ),
    db.query(
      `SELECT COUNT(DISTINCT u.id)::int AS n FROM user_businesses ub JOIN users u ON u.id = ub.user_id AND u.status <> 'inactive'
       WHERE ub.business_id = $1 AND ($2::int[] IS NULL OR EXISTS (SELECT 1 FROM site_members x WHERE x.user_id = u.id AND x.site_id = ANY($2::int[])))`,
      [businessId, siteIds]
    ),
  ]);

  const row = (siteId) => byBranch.rows.find((r) => r.site_id === siteId);
  const branches = sites.rows.map((s) => {
    const counts = rules.sumCounts(row(s.id) ? [row(s.id)] : []);
    const staff = members.rows.find((m) => m.site_id === s.id)?.people || 0;
    return { ...s, ...counts, people: staff, open_per_person: staff ? Math.round((counts.pending / staff) * 10) / 10 : null };
  });
  return {
    stats: { ...rules.sumCounts(byBranch.rows), employees: headcount.rows[0].n, branches: sites.rows.length },
    branches,
    // Tasks of the business that belong to no branch.
    unplaced: row(null) ? rules.sumCounts([row(null)]) : null,
    departments,
    workload: load,
  };
}

module.exports = { loadScopes, rowOf, placementFor, moveTask, tree, people, branchDashboard, businessDashboard };

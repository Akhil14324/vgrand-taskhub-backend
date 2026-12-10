const { managesBusiness } = require('./org');

/**
 * Branch hierarchy rules with no database in them (see migration 087), so they are unit-tested.
 *
 * Roles are never stored as one "role" on a person: each comes from where they are placed, so the same person can be
 * a manager in one branch and an ordinary member in another.
 *   Super admin       leadership circle (users.org_level / admin roles): every business
 *   Business admin    user_businesses.designation head | manager: every branch of that business
 *   Regional manager  region_managers: the branches of that region
 *   Branch manager    site_members.designation head | manager: that branch
 *   Department head   department_members.is_manager: that department and its sub-departments
 *   Team leader       team_members.is_lead: that team
 *   Employee          everything else
 *
 * `scopes` = { managedSites, regionSites, memberSites, headedDepartments, ledTeams } (Sets of ids).
 */

const emptyScopes = () => ({
  managedSites: new Set(), regionSites: new Set(), memberSites: new Set(), headedDepartments: new Set(), ledTeams: new Set(),
});

const isBusinessAdmin = (actor, businessId) => managesBusiness(actor, businessId);

const manageBranch = (actor, scopes, site) => !!site && (isBusinessAdmin(actor, site.business_id)
  || scopes.managedSites.has(site.id) || scopes.regionSites.has(site.id));

const seeBranch = (actor, scopes, site) => !!site && (manageBranch(actor, scopes, site) || scopes.memberSites.has(site.id));

/** May they run this department (members, sub-departments, teams, projects)? */
function manageDepartment(actor, scopes, department) {
  if (!department) return false;
  if (isBusinessAdmin(actor, department.business_id) || scopes.headedDepartments.has(department.id)) return true;
  return !!department.site_id && (scopes.managedSites.has(department.site_id) || scopes.regionSites.has(department.site_id));
}

/** May they create or change something placed at { business_id, site_id, department_id, team_id }? */
function manageAt(actor, scopes, at) {
  if (isBusinessAdmin(actor, at.business_id)) return true;
  if (at.site_id && (scopes.managedSites.has(at.site_id) || scopes.regionSites.has(at.site_id))) return true;
  if (at.department_id && scopes.headedDepartments.has(at.department_id)) return true;
  return !!at.team_id && scopes.ledTeams.has(at.team_id);
}

const refuse = (error, status = 400) => ({ error, status });

/**
 * Checks a wanted placement of a business task and fills in the levels it implies (a team brings its department,
 * a department its branch). `rows` = { site, department, team, project, projectSiteIds } for the ids that were given.
 * Returns { error, status } or { site_id, department_id, team_id, project_id }.
 */
function resolvePlacement(businessId, wanted, rows = {}) {
  const id = (v) => parseInt(v, 10) || null;
  const out = {
    site_id: id(wanted.site_id), department_id: id(wanted.department_id), team_id: id(wanted.team_id), project_id: id(wanted.project_id),
  };
  const { site, department, team, project, projectSiteIds = [] } = rows;
  const gone = (row) => !row || !!row.archived_at;
  const elsewhere = (row) => Number(row.business_id) !== Number(businessId);

  if (out.project_id) {
    if (gone(project)) return refuse('That project no longer exists', 404);
    if (elsewhere(project)) return refuse('That project belongs to another business');
    out.team_id = out.team_id || project.team_id || null;
    out.department_id = out.department_id || project.department_id || null;
    const shared = new Set([project.site_id, ...projectSiteIds].filter(Boolean));
    if (!out.site_id) out.site_id = project.site_id || null;
    else if (shared.size && !shared.has(out.site_id)) return refuse('That branch is not part of this project');
  }
  // Rows implied by the project are checked by the caller loading them too (see services/hierarchy.js).
  if (out.team_id) {
    if (gone(team)) return refuse('That team no longer exists', 404);
    if (elsewhere(team)) return refuse('That team belongs to another business');
    if (team.department_id) {
      if (out.department_id && out.department_id !== team.department_id) return refuse('That team is in another department');
      out.department_id = team.department_id;
    }
    if (team.site_id) {
      if (out.site_id && out.site_id !== team.site_id && !out.project_id) return refuse('That team is in another branch');
      out.site_id = out.site_id || team.site_id;
    }
  }
  if (out.department_id) {
    if (gone(department)) return refuse('That department no longer exists', 404);
    if (elsewhere(department)) return refuse('That department belongs to another business');
    if (department.site_id) {
      if (out.site_id && out.site_id !== department.site_id && !out.project_id) return refuse('That department is in another branch');
      out.site_id = out.site_id || department.site_id;
    }
  }
  if (out.site_id) {
    if (gone(site)) return refuse('That branch no longer exists', 404);
    if (elsewhere(site)) return refuse('That branch belongs to another business');
  }
  return out;
}

/** Totals of a set of grouped task counts. Each task is in exactly one group, so nothing is counted twice. */
function sumCounts(rows) {
  const total = { total: 0, completed: 0, pending: 0, in_progress: 0, overdue: 0 };
  for (const r of rows) for (const key of Object.keys(total)) total[key] += r[key] || 0;
  total.progress = total.total ? Math.round((total.completed / total.total) * 100) : 0;
  return total;
}

module.exports = {
  emptyScopes, isBusinessAdmin, manageBranch, seeBranch, manageDepartment, manageAt, resolvePlacement, sumCounts,
};

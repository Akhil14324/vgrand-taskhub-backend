const test = require('node:test');
const assert = require('node:assert');
const rules = require('./hierarchy');

const actor = (id, memberships = [], global = null) => ({ id, global, memberships: new Map(memberships) });
const scopes = (over = {}) => ({ ...rules.emptyScopes(), ...over });
const ongole = { id: 10, business_id: 1 };
const hyderabad = { id: 11, business_id: 1 };

test('a branch manager runs their own branch and no other', () => {
  const who = actor(5, [[1, 'member']]);
  const mine = scopes({ managedSites: new Set([10]), memberSites: new Set([10]) });
  assert.strictEqual(rules.manageBranch(who, mine, ongole), true);
  assert.strictEqual(rules.manageBranch(who, mine, hyderabad), false);
  assert.strictEqual(rules.seeBranch(who, mine, hyderabad), false);
});

test('business administrators and leadership run every branch; other businesses stay closed', () => {
  assert.strictEqual(rules.manageBranch(actor(2, [[1, 'head']]), scopes(), hyderabad), true);
  assert.strictEqual(rules.manageBranch(actor(3, [], 2), scopes(), hyderabad), true);
  assert.strictEqual(rules.manageBranch(actor(4, [[2, 'head']]), scopes(), hyderabad), false);
});

test('a department head runs that department only, not its twin in another branch', () => {
  const who = actor(5, [[1, 'member']]);
  const heads = scopes({ headedDepartments: new Set([100]), memberSites: new Set([10]) });
  assert.strictEqual(rules.manageDepartment(who, heads, { id: 100, business_id: 1, site_id: 10 }), true);
  assert.strictEqual(rules.manageDepartment(who, heads, { id: 101, business_id: 1, site_id: 11 }), false);
});

const rows = {
  site: { id: 10, business_id: 1 },
  department: { id: 100, business_id: 1, site_id: 10 },
  team: { id: 200, business_id: 1, site_id: 10, department_id: 100 },
};

test('placement: a team brings its department and branch', () => {
  assert.deepStrictEqual(rules.resolvePlacement(1, { team_id: 200 }, rows), { site_id: 10, department_id: 100, team_id: 200, project_id: null });
});

test('placement: branch, department, team and project are all optional', () => {
  assert.deepStrictEqual(rules.resolvePlacement(1, {}, {}), { site_id: null, department_id: null, team_id: null, project_id: null });
  assert.deepStrictEqual(rules.resolvePlacement(1, { site_id: 10 }, rows), { site_id: 10, department_id: null, team_id: null, project_id: null });
});

test('placement: levels that contradict each other or belong elsewhere are refused', () => {
  assert.match(rules.resolvePlacement(1, { site_id: 11, department_id: 100 }, rows).error, /another branch/);
  assert.match(rules.resolvePlacement(2, { site_id: 10 }, rows).error, /another business/);
  assert.strictEqual(rules.resolvePlacement(1, { site_id: 10 }, { site: { ...rows.site, archived_at: 'x' } }).status, 404);
});

test('placement: a shared project accepts its participating branches only', () => {
  const project = { id: 300, business_id: 1, site_id: 10 };
  const shared = { project, projectSiteIds: [11], site: { id: 11, business_id: 1 } };
  assert.strictEqual(rules.resolvePlacement(1, { project_id: 300, site_id: 11 }, shared).site_id, 11);
  assert.match(rules.resolvePlacement(1, { project_id: 300, site_id: 12 }, shared).error, /not part of this project/);
});

test('totals add each group once', () => {
  assert.deepStrictEqual(
    rules.sumCounts([{ total: 3, completed: 1, pending: 2, in_progress: 1, overdue: 1 }, { total: 1, completed: 1, pending: 0, in_progress: 0, overdue: 0 }]),
    { total: 4, completed: 2, pending: 2, in_progress: 1, overdue: 1, progress: 50 },
  );
});

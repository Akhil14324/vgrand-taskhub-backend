/**
 * Who may see which indexed files. A folder belongs to one business; a person sees its files when they are in the
 * leadership circle / an admin, or a member of that business (the same rule as tasks). A file with no business is
 * for leadership only.
 */
function isAdminActor(actor) {
  return !!actor && ((actor.global !== null && actor.global !== undefined && actor.global <= 3) || ['admin', 'super_admin'].includes(actor.role));
}

/** { all: true } or { all: false, ids: [business ids] } */
function visibility(actor) {
  if (isAdminActor(actor)) return { all: true, ids: [] };
  if (actor && actor.global !== null && actor.global !== undefined) return { all: true, ids: [] }; // leadership
  return { all: false, ids: actor?.memberships ? [...actor.memberships.keys()].map(Number) : [] };
}

/**
 * SQL for "this person may see the file". `alias` is the knowledge_files alias; the two placeholders are added to
 * `params` (all-flag and business ids).
 */
function accessSql(actor, params, alias = 'f') {
  const v = visibility(actor);
  params.push(v.all);
  params.push(v.ids);
  return `(($${params.length - 1}::boolean) OR ${alias}.business_id = ANY($${params.length}::int[]))`;
}

/** The same rule, in code, for tests and on-the-fly reads. */
function canSee(actor, businessId) {
  const v = visibility(actor);
  return v.all || (businessId !== null && businessId !== undefined && v.ids.includes(Number(businessId)));
}

module.exports = { visibility, accessSql, canSee, isAdminActor };

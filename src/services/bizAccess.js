const { isLeader, managesBusiness } = require('../utils/org');

/**
 * What the actor may do in one business's workspace (sprints, epics, releases, time):
 * anyone in the business, and leadership, can see it; managers of the business, and leadership, plan it.
 */
function accessFor(actor, businessId) {
  // A department editor (migration 115) has no business-wide rights here: they control department tasks only
  // (todoAccess, deptTools, programme.forActor), never sprints, epics, releases or time for the whole business.
  return {
    view: isLeader(actor) || actor.memberships.has(businessId),
    manage: isLeader(actor) || managesBusiness(actor, businessId),
  };
}

module.exports = { accessFor };

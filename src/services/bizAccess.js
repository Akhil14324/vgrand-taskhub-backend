const { isLeader, managesBusiness } = require('../utils/org');

/**
 * What the actor may do in one business's workspace (sprints, epics, releases, time):
 * anyone in the business, and leadership, can see it; managers of the business, and leadership, plan it.
 */
function accessFor(actor, businessId) {
  const editor = !!actor.editorOf?.has(Number(businessId)); // a department editor (migration 115) sees and manages it
  return {
    view: isLeader(actor) || actor.memberships.has(businessId) || editor,
    manage: isLeader(actor) || managesBusiness(actor, businessId) || editor,
  };
}

module.exports = { accessFor };

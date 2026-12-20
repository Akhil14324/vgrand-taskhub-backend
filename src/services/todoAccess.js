const {
  levelWithDesignation,
  actorLevelIn,
  isLeader,
  managesBusiness,
  loadActor,
  OUTSIDER_LEVEL,
} = require('../utils/org');

/**
 * Who may see and do what with a to-do.
 *
 * Personal to-dos (no business) belong to the people on them (todo_members): they can all edit and
 * tick them, the creator deletes them for everyone.
 *
 * Business to-dos follow the chain of command (lower level number = more senior):
 *   - everyone in the business sees them, leadership sees all of them
 *   - anyone in the business assigns them to anyone else in it (open assignment, no decline)
 *   - the creator, or anyone senior to the creator, edits and deletes
 *   - the assignee (or anyone, when unassigned) does the work; seniors may too
 *   - a senior person reviews finished work and proposals, and may warn the assignee
 * Nobody ever acts on someone more senior than themselves.
 */

function levelOf(row, prefix) {
  if (!row[`_${prefix}_role`] && !row[`_${prefix}_org_level`]) return OUTSIDER_LEVEL;
  return levelWithDesignation(
    { role: row[`_${prefix}_role`], org_level: row[`_${prefix}_org_level`] },
    row[`_${prefix}_designation`]
  );
}

/**
 * SQL parameters $1..$4 that every visibility-aware to-do query starts with. `seeAll` is for looking one
 * to-do up (or the audit list): holders of view_all_todos then see any to-do, read-only. Lists that feed
 * a person's own views never pass it.
 */
async function viewerParams(userId, actor = null, seeAll = false) {
  const a = actor || await loadActor(userId);
  if (!a) return [userId, false, [], []];
  // A department editor (migration 115) sees the DEPARTMENT tasks of their business, not everything in it: their
  // businesses go into the same list as negative ids, which VISIBLE reads as "department tasks only".
  const memberOf = [...a.memberships.keys()];
  const editsDepartments = [...(a.editorOf || [])].filter((id) => !a.memberships.has(id)).map((id) => -id);
  // A 0 in the business list is the "sees every to-do" switch (see VISIBLE in todoQueries.js).
  const sees = seeAll && typeof a.can === 'function' && a.can('view_all_todos') ? [0] : [];
  return [a.id, isLeader(a), [...sees, ...memberOf, ...editsDepartments], memberOf.filter((id) => managesBusiness(a, id))];
}

/** Parameters that limit a query to what is literally on someone's own list (no business visibility). */
function listOnlyParams(userId) {
  return [userId, false, [], []];
}

function personalPermissions(row) {
  const isMember = !!row.is_member;
  const isCreator = row.created_by === row._actor_id;
  if (isMember && row.watching) {
    // Following a to-do I gave away: see it and its sub-tasks, add sub-tasks, comment, and take it back by deleting
    // it if I made it. The person it was given to does the work.
    // The person who gave it away (made it or handed it on) may still correct it: fix the title, dates, notes, or give it
    // to someone else when they picked the wrong person. The person doing the work ticks it off.
    const isGiver = isCreator || (!!row.assigned_by_id && row.assigned_by_id === row._actor_id);
    return {
      can_edit: isGiver, can_delete: isCreator, can_leave: !isCreator, can_request_delete: false, can_change_status: false,
      can_hold: false, can_assign: isGiver, can_approve: false, can_review: false, can_warn: false, can_nudge: !row.is_done,
      can_comment: true, can_add_subtask: true,
    };
  }
  return {
    can_edit: isMember,
    can_delete: isMember && isCreator,
    can_leave: isMember && !isCreator,
    can_request_delete: false,
    can_change_status: isMember,
    can_hold: isMember,
    can_assign: isMember,
    can_approve: false,
    can_review: false,
    can_warn: false,
    // The bell on a shared to-do: remind the other people on it.
    can_nudge: isMember && !row.is_done && (row.members || []).some((m) => m.id !== row._actor_id),
    can_comment: true,
    can_add_subtask: isMember,
    // A personal to-do that is mine to do (made by me or given to me) can be handed to someone else; I then follow it.
    can_hand_over: isMember && !row.is_done && row.assignee_id === row._actor_id
      && !(row.declined_at && row.declined_giver === row._actor_id),
    // Someone else gave it to me: I may decline it (back to them) or hand it to another person.
    can_decline: isMember && !row.is_done && !!row.assigned_by_id && row.assignee_id === row._actor_id && row.assigned_by_id !== row._actor_id
      && !(row.declined_at && row.declined_giver === row._actor_id), // a task that was just declined back to me is not sent on again
  };
}

/** The more senior of a business level and a scoped role over this task (branch, department, team; migration 094). */
const scoped = (level, scope) => (scope ? Math.min(level, scope) : level);

/** A department editor may do everything on a department task (G6): nothing blocks them, gates only warn. */
function editorPermissions(row, actor) {
  return {
    can_edit: true, can_delete: true, can_leave: false, can_request_delete: false, can_change_status: true, can_hold: true,
    can_assign: true, can_approve: row.status === 'in_review' && row.submitted_by !== actor.id, can_review: false,
    can_warn: !row.is_done, can_nudge: !row.is_done && !!row.assignee_id && row.assignee_id !== actor.id,
    can_comment: true, can_add_subtask: true, can_decline: false, is_department_editor: true,
  };
}

function businessPermissions(row, actor) {
  const bid = row.business_id;
  if (row.department_id && actor.editorOf?.has(Number(bid))) return editorPermissions(row, actor);
  const myLevel = scoped(actorLevelIn(actor, bid), row._my_scope_level);
  const creatorLevel = scoped(levelOf(row, 'creator'), row._creator_scope_level);
  const assigneeLevel = row.assignee_id ? scoped(levelOf(row, 'assignee'), row._assignee_scope_level) : null;
  const submitterLevel = row.submitted_by ? scoped(levelOf(row, 'submitter'), row._submitter_scope_level) : null;
  const isCreator = row.created_by === actor.id;
  const isAssignee = row.assignee_id === actor.id;
  const inBusiness = actor.memberships.has(Number(bid));
  const manages = managesBusiness(actor, bid) || !!row._my_scope_level;
  const outranksCreator = myLevel < creatorLevel;
  const rejected = row.review_state === 'rejected';

  const canEdit = !rejected && (isCreator || outranksCreator || isAssignee);
  // The leadership circle may tick off any business to-do, in any business.
  const canWork = !rejected && (
    isLeader(actor) || isAssignee || isCreator || outranksCreator
    || (!row.assignee_id && inBusiness)
    || (assigneeLevel !== null && myLevel < assigneeLevel)
  );
  const reviewTargetLevel = submitterLevel ?? assigneeLevel ?? OUTSIDER_LEVEL;
  const canApprove = row.status === 'in_review'
    && row.submitted_by !== actor.id
    && (isCreator || myLevel < reviewTargetLevel);
  const canWarn = row.review_state === 'accepted' && !row.is_done && row.status !== 'on_hold' && (
    assigneeLevel !== null
      ? myLevel < assigneeLevel && (isCreator || myLevel <= 5 || isLeader(actor))
      : manages
  );
  const canDelete = isCreator || outranksCreator;

  return {
    can_edit: canEdit,
    can_delete: canDelete,
    can_leave: false,
    can_request_delete: !canDelete && (isAssignee || inBusiness) && !row.pending_delete_request_id,
    can_change_status: canWork,
    can_hold: canEdit || (manages && !rejected),
    // Open assignment: anyone in the business (or leadership) gives its tasks to anyone else in it.
    can_assign: canEdit || (!rejected && (manages || inBusiness || isLeader(actor))),
    can_approve: canApprove,
    can_review: row.review_state !== 'accepted' && !isCreator && manages && outranksCreator,
    can_warn: canWarn,
    // The bell: anyone who can see an open business task may ping the person doing it.
    can_nudge: row.review_state === 'accepted' && !row.is_done && row.status !== 'on_hold' && !!row.assignee_id && !isAssignee,
    can_comment: true,
    can_add_subtask: canWork,
    can_decline: isAssignee && !row.is_done && !rejected && row.review_state === 'accepted' && !!row.assigned_by_id && row.assigned_by_id !== actor.id
      && !(row.declined_at && row.declined_giver === actor.id),
  };
}

/**
 * Sent back by the reviewer and not yet sent again: 'required' (rework) or 'rescheduled' (pushed to tomorrow) until
 * work starts, then 'working'. Null otherwise.
 */
function reworkState(row) {
  const last = row.last_review;
  if (!last || !['changes_requested', 'rejected'].includes(last.status) || row.is_done || row.status === 'in_review') return null;
  if (row.status !== 'todo') return 'working';
  return last.kind === 'push' ? 'rescheduled' : 'required';
}

/**
 * Attach permission flags and drop the internal columns (_creator_*, ...) used to compute them.
 * `row` comes from TODO_SELECT.
 */
function decorateTodo(row, actor) {
  const permissions = row.business_id == null
    ? personalPermissions({ ...row, _actor_id: actor.id })
    : businessPermissions(row, actor);
  const todo = {};
  for (const [key, value] of Object.entries(row)) {
    if (!key.startsWith('_')) todo[key] = value;
  }
  // With a chosen reviewer (task_reviews), only that person decides, on the Review page: the other approve buttons go.
  if (row.review_reviewer_id) permissions.can_approve = false;
  // A task someone else gave to its assignee is finished only through the Review page (services/reviewRule.js).
  if (row.needs_review) {
    permissions.can_approve = false;
    permissions.must_review = true;
  }
  // Who may change the department (services/departments.js mayClassify; a department's manager is added by the client
  // from the structure's i_manage, and the server checks every change either way).
  permissions.can_classify = !!(permissions.can_edit
    || (row.business_id != null && (actor.can?.('manage_businesses') || managesBusiness(actor, row.business_id))));
  todo.permissions = permissions;
  todo.rework_state = reworkState(row);
  todo.my_level = row.business_id == null ? null : scoped(actorLevelIn(actor, row.business_id), row._my_scope_level);
  return todo;
}

module.exports = { decorateTodo, reworkState, viewerParams, listOnlyParams };

/** Who may change a task's workflow, quotes and decisions: an editor, the owner, its coordinator or a member (not a watcher). */
const mayUpdate = (todo, actor) => !!todo.permissions?.can_edit || todo.assignee_id === actor.id
  || todo.workflow?.coordinator_id === actor.id || (todo.is_member && !todo.watching);

module.exports = { mayUpdate };

// The real collaborators the tools use. Tools take them from ctx.d, so tests hand in fakes instead.
const db = require('../db');
const { sanitizeText } = require('../middleware/sanitize');
const { loadActor, isLeader } = require('../utils/org');
const { getTodoFor, listTodos } = require('../services/todoQueries');
const todoWrites = require('../services/todoWrites');
const listWrites = require('../services/listWrites');
const timelineWrites = require('../services/todoTimelineWrites');
const recycle = require('../services/recycle');
const monitor = require('../services/monitor');
const { like } = require('./format');
const { safeFetch } = require('./safeFetch');
const { requestApi } = require('../services/automation/internalApi');

async function directory(q) {
  const params = [];
  let filter = "WHERE u.status != 'inactive'";
  const text = sanitizeText(q, 50);
  if (text) {
    params.push(like(text));
    filter += ' AND (u.name ILIKE $1 OR u.username ILIKE $1)';
  }
  // Same query and same fields as GET /api/org/directory, which every signed-in person may call.
  const { PERSON_SELECT, decoratePerson } = require('../routes/org');
  const result = await db.query(`${PERSON_SELECT} ${filter} GROUP BY u.id ORDER BY u.org_level NULLS LAST, u.name LIMIT 200`, params);
  return result.rows.map((p) => {
    const d = decoratePerson(p);
    return {
      id: d.id, name: d.name, username: d.username, display_title: d.display_title, level: d.level,
      businesses: d.memberships.map((m) => ({ id: m.business_id, name: m.business_name, designation: m.designation })),
    };
  });
}

/** @param base the public address of this server (used in links inside answers) */
function realDeps(base) {
  const { createTodoCore } = require('../routes/todos');
  return {
    base, db, loadActor, isLeader, getTodoFor, listTodos, directory, monitor, requestApi, safeFetch,
    COMMENT_SELECT: todoWrites.COMMENT_SELECT,
    createTodoCore,
    updateTodo: todoWrites.updateTodo,
    deleteTodo: todoWrites.deleteTodo,
    toggleTodo: todoWrites.toggleTodo,
    reorderTodos: todoWrites.reorderTodos,
    moveTodosToList: todoWrites.moveTodosToList,
    addComment: todoWrites.addComment,
    deleteComment: todoWrites.deleteComment,
    addAttachmentByUrl: todoWrites.addAttachmentByUrl,
    deleteAttachment: todoWrites.deleteAttachment,
    setTodoStatus: timelineWrites.setTodoStatus,
    assignTodoTo: timelineWrites.assignTodoTo,
    addBlocker: timelineWrites.addBlocker,
    resolveBlocker: timelineWrites.resolveBlocker,
    createList: listWrites.createList,
    ensureList: listWrites.ensureList,
    updateList: listWrites.updateList,
    deleteList: listWrites.deleteList,
    createSection: listWrites.createSection,
    createBusinessSection: listWrites.createBusinessSection,
    updateSection: listWrites.updateSection,
    deleteSection: listWrites.deleteSection,
    renameLabel: listWrites.renameLabel,
    deleteLabel: listWrites.deleteLabel,
    listRecycle: recycle.listRecycle,
    restoreFromRecycle: recycle.restoreFromRecycle,
  };
}

module.exports = { realDeps };

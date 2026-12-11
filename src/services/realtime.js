// Tell people's open apps that a to-do changed. Moved out of routes/todos.js unchanged so services can use it.
const { emitToUsers } = require('../utils/notify');
const { audienceIds } = require('./todoQueries');

/** Tell everyone who can see the to-do that it changed. */
async function announce(todoId, action = 'updated') {
  emitToUsers(await audienceIds(todoId), 'todo:changed', { todoId: Number(todoId), action });
}

function announceTo(userIds, todoId, action = 'updated') {
  emitToUsers(userIds, 'todo:changed', { todoId: Number(todoId), action });
}

module.exports = { announce, announceTo };

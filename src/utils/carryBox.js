/**
 * Put the last day's unfinished items into a day's box (daily accountability). Pure.
 * Top 3 first where there is room, the rest into Brain dump. What the person planned is never changed, and an item
 * already anywhere in the box is not added again.
 */
const { keyOf } = require('./unfinished');
const { MAX_PRIORITIES } = require('./timebox');

const MAX_DUMP = 60; // as utils/timebox.js keeps

function carryInto(box = {}, items = []) {
  const priorities = [...(box.priorities || [])];
  const dump = [...(box.brain_dump || [])];
  const has = new Set();
  for (const x of [...priorities, ...dump, ...(box.blocks || [])]) {
    if (x.todo_id) has.add(keyOf(x.todo_id));
    if (x.text) has.add(keyOf(null, x.text));
  }
  const placed = []; // the items now in the box, whether added here or already planned
  for (const item of items) {
    if (!has.has(item.key) && !has.has(keyOf(null, item.text))) {
      const entry = { text: String(item.text).slice(0, 300), todo_id: item.todo_id || null, done: false };
      if (priorities.length < MAX_PRIORITIES) priorities.push(entry);
      else if (dump.length < MAX_DUMP) dump.push(entry);
      else continue;
      has.add(item.key);
      has.add(keyOf(null, item.text));
    }
    placed.push(item);
  }
  return { priorities, brain_dump: dump, placed };
}

module.exports = { carryInto };

const test = require('node:test');
const assert = require('node:assert/strict');
const { explainTasks, shortLine } = require('./explain');

const TODAY = '2026-12-18'; // a Friday

test('a task is said as its action, with the deadline only when it has one', () => {
  assert.equal(shortLine({ title: 'Order 50 bags of sand for Block C' }, TODAY), 'Order 50 bags of sand for Block C.');
  assert.equal(shortLine({ title: 'Contact the electrical vendor', due: TODAY, due_time: '15:00' }, TODAY), 'Contact the electrical vendor by 3 PM today.');
  assert.equal(shortLine({ title: 'Prepare the site inspection report', due: '2026-12-19' }, TODAY), 'Prepare the site inspection report by tomorrow.');
  assert.equal(shortLine({ title: 'Submit attendance', due: TODAY }, TODAY), 'Submit attendance today.');
  assert.equal(shortLine({ title: 'Pour concrete', due: '2026-12-22' }, TODAY), 'Pour concrete by Tuesday.');
  assert.equal(shortLine({ title: 'Book crane', due: '2027-01-04' }, TODAY), 'Book crane by 4 January.');
  assert.equal(shortLine({ title: 'Collect cement quotation', due: '2026-12-16' }, TODAY), 'Collect cement quotation. It is 2 days overdue.');
  // A title that already says when is not given the day twice.
  assert.equal(shortLine({ title: 'Contact the electrical vendor before 3 PM', due: TODAY, due_time: '15:00' }, TODAY), 'Contact the electrical vendor before 3 PM.');
  assert.equal(shortLine({ title: 'prepare the site inspection report by tomorrow', due: '2026-12-19' }, TODAY), 'Prepare the site inspection report by tomorrow.');
});

test('English lines are made without the AI; nothing else about the task is said', async () => {
  let called = false;
  const out = await explainTasks({ tasks: [{ id: 1, title: 'Order sand', due: '2026-12-19', priority: 'urgent', given_by: 'Ashok', company: 'VGrand', why: ['Late'] }], lang: 'en', today: TODAY, chat: async () => { called = true; } });
  assert.deepEqual(out, [{ id: 1, text: 'Order sand by tomorrow.' }]);
  assert.equal(called, false);
});

test('another language: the AI only translates the line, in the order shown', async () => {
  let asked = null;
  const chat = async (o) => { asked = o; return { segments: [{ id: 2, text: '**హాజరు** పంపండి.' }, { id: 1, text: 'రేపటిలోగా సిమెంట్ కోటేషన్ తీసుకోండి.' }] }; };
  const out = await explainTasks({ tasks: [{ id: 1, title: 'Collect cement quotation', due: '2026-12-19' }, { id: 2, title: 'Submit attendance' }], lang: 'te', today: TODAY, chat });
  assert.deepEqual(out.map((x) => x.id), [1, 2]);
  assert.equal(out[1].text, 'హాజరు పంపండి.');
  assert.match(asked.system, /Telugu/);
  assert.match(asked.system, /Add nothing/);
  assert.deepEqual(JSON.parse(asked.user).lines, [{ id: 1, text: 'Collect cement quotation by tomorrow.' }, { id: 2, text: 'Submit attendance.' }]);
});

test('a line the AI left out, or an AI that is down, falls back to the English line', async () => {
  const out = await explainTasks({ tasks: [{ id: 5, title: 'Pour concrete' }], lang: 'hi', today: TODAY, chat: async () => ({ segments: [] }) });
  assert.deepEqual(out, [{ id: 5, text: 'Pour concrete.' }]);
  const down = await explainTasks({ tasks: [{ id: 6, title: 'Order sand', priority: 'urgent', due: '2026-12-19' }], lang: 'te', today: TODAY, chat: async () => { throw new Error('busy'); } });
  assert.deepEqual(down, [{ id: 6, text: 'Order sand by tomorrow.' }]);
  assert.equal(down.fallback, true);
  let called = false;
  assert.deepEqual(await explainTasks({ tasks: [], lang: 'en', chat: async () => { called = true; } }), []);
  assert.equal(called, false);
});

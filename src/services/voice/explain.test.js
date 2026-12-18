const test = require('node:test');
const assert = require('node:assert/strict');
const { explainTasks } = require('./explain');

test('one explanation per task, in the order shown, in the asked language', async () => {
  let asked = null;
  const chat = async (o) => { asked = o; return { segments: [{ id: 2, text: 'రెండవది: **హాజరు** పంపండి.' }, { id: 1, text: 'మొదట సిమెంట్ కోటేషన్ తీసుకోండి.' }] }; };
  const out = await explainTasks({ tasks: [{ id: 1, title: 'Collect cement quotation' }, { id: 2, title: 'Submit attendance' }], lang: 'te', today: '2026-12-17', chat });
  assert.deepEqual(out.map((x) => x.id), [1, 2]);
  assert.equal(out[1].text, 'రెండవది: హాజరు పంపండి.');
  assert.match(asked.system, /Telugu/);
  assert.match(asked.system, /waits_for/);
  assert.match(asked.system, /priority/);
  assert.match(asked.system, /name/);
});

test('a task the AI left out still gets its title said, and an empty list asks nothing', async () => {
  const out = await explainTasks({ tasks: [{ id: 5, title: 'Pour concrete' }], lang: 'hi', chat: async () => ({ segments: [] }) });
  assert.deepEqual(out, [{ id: 5, text: 'Pour concrete' }]);
  const down = await explainTasks({ tasks: [{ id: 6, title: 'Order sand', priority: 'urgent', due: '2026-12-18' }], lang: 'te', chat: async () => { throw new Error('busy'); } });
  assert.deepEqual(down, [{ id: 6, text: 'Order sand. urgent priority. due 2026-12-18' }]);
  let called = false;
  assert.deepEqual(await explainTasks({ tasks: [], lang: 'en', chat: async () => { called = true; } }), []);
  assert.equal(called, false);
});

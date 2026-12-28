const test = require('node:test');
const assert = require('node:assert');
const { keptRate, needsYou } = require('./teamInsights');

const people = [{ id: 1, name: 'Ravi' }, { id: 2, name: 'Sita' }];

test('promise kept is done over reported', () => {
  assert.equal(keptRate(3, 4), 75);
  assert.equal(keptRate(0, 0), null);
});

test('the most pressing comes first and strangers are left out', () => {
  const out = needsYou({
    people,
    missed: [{ person_id: 2, count: 2 }],
    stuck: [{ id: 5, person_id: 1, title: 'Licence', days: 3, waiting_on: 'Kumar' }],
    carried: [{ todo_id: 6, person_id: 1, text: 'Pump', days: 4, reason: 'no part' }, { todo_id: 7, person_id: 1, text: 'New', days: 1 }],
    quiet: [{ id: 8, person_id: 2, title: 'Call bank' }],
    notPicked: [{ person_id: 99, count: 1 }],
  });
  assert.deepEqual(out.map((x) => x.kind), ['missed', 'stuck', 'carried', 'quiet']);
  assert.match(out[1].detail, /waiting on Kumar/);
});

const test = require('node:test');
const assert = require('node:assert/strict');

test('a hint given back on silence or noise counts as nothing said; real speech with a name stays', () => {
  const { echoOfHint } = require('./speech');
  const prompt = 'Names: Nagarjuna, Ashok Kumar, Sri Balaji Traders, VGrand Infra';
  assert.equal(echoOfHint('Context: ###\nWork tasks at a construction company. Names: Nagarjuna, Ashok Kumar\n###', prompt), true);
  assert.equal(echoOfHint('Names: Nagarjuna, Ashok Kumar, Sri Balaji Traders', prompt), true);
  assert.equal(echoOfHint('Nagarjuna Ashok Kumar Sri Balaji Traders', prompt), true);
  assert.equal(echoOfHint('Who assigned the Sri Balaji Traders task?', prompt), false);
  assert.equal(echoOfHint('నా ఈ రోజు పనులు ఏమిటి?', prompt), false);
});

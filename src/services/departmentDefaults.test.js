const test = require('node:test');
const assert = require('node:assert/strict');
const { pickLetter, LABELS } = require('./departmentDefaults');

test('the letter is the first letter of the name', () => assert.equal(pickLetter('Finance', []), 'F'));
test('a letter already used moves on to the next free one', () => assert.equal(pickLetter('Finance', ['F']), 'G'));
test('case does not matter and a name without letters gets X', () => { assert.equal(pickLetter('purchase', ['p']), 'Q'); assert.equal(pickLetter('123', []), 'X'); });
test('the six standard columns', () => assert.deepEqual(LABELS.map((l) => l[2]), ['todo', 'in_progress', 'blocked', 'in_review', 'on_hold', 'done']));

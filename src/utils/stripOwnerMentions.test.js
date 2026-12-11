const test = require('node:test');
const assert = require('node:assert/strict');
const { stripOwnerMentions } = require('./mentions');

const vamsi = { username: 'vamsi_krishna', name: 'Vamsi Krishna Reddy' };
const ravi = { username: 'ravik', name: 'Ravi Kumar' };

test('the owner tag at the start goes, with the comma or dot after it', () => {
  assert.equal(stripOwnerMentions('@vamsi_krishna ,task hub new notification', [vamsi]), 'task hub new notification');
  assert.equal(stripOwnerMentions('@vamsi_krishna . more options', [vamsi]), 'more options');
  assert.equal(stripOwnerMentions('@vamsi_krishna, check the bot', [vamsi]), 'check the bot');
});

test('several owners, first names and a tag at the end', () => {
  assert.equal(stripOwnerMentions('@ravi @vamsi_krishna call the bank', [vamsi, ravi]), 'call the bank');
  assert.equal(stripOwnerMentions('call the bank @ravik', [ravi]), 'call the bank');
});

test('names that belong to the sentence stay', () => {
  assert.equal(stripOwnerMentions('send the report to @ravik', [ravi]), 'send the report to @ravik');
  assert.equal(stripOwnerMentions('ask @ravik about the invoice', [ravi]), 'ask @ravik about the invoice');
  assert.equal(stripOwnerMentions("@ravik's laptop repair", [ravi]), "@ravik's laptop repair");
});

test('people who do not own it are left alone, and a title of only tags is kept', () => {
  assert.equal(stripOwnerMentions('@akhil check this', [ravi]), '@akhil check this');
  assert.equal(stripOwnerMentions('@ravik', [ravi]), '@ravik');
  assert.equal(stripOwnerMentions('@ravik pay rent', []), '@ravik pay rent');
});

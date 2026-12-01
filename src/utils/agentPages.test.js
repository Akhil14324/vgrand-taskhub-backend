const test = require('node:test');
const assert = require('node:assert');
const { signInPage } = require('./agentPages');

const params = { client_id: 'a', redirect_uri: 'https://claude.ai/cb' };

test('the sign-in page has no write option while writes are off, and says it cannot change anything', () => {
  const html = signInPage({ params, clientName: 'Claude' });
  assert.ok(!html.includes('allow_write'));
  assert.ok(html.includes('It cannot change anything.'));
});

test('with writes on, a separate checkbox is offered and it is not ticked by default', () => {
  const html = signInPage({ params, clientName: 'Claude', writesOn: true });
  const box = html.match(/<input type="checkbox"[^>]*>/)[0];
  assert.ok(box.includes('name="allow_write"') && box.includes('value="1"'));
  assert.ok(!/checked/.test(box));
  assert.ok(!html.includes('It cannot change anything.'));
});

test('the agent name is escaped', () => {
  assert.ok(!signInPage({ params, clientName: '<script>x</script>', writesOn: true }).includes('<script>x'));
});

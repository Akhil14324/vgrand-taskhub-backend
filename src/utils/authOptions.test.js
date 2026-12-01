const test = require('node:test');
const assert = require('node:assert/strict');
const { authOptions } = require('./authOptions');

test('open sign-up and open password reset are off unless switched on', () => {
  for (const env of [{}, { OPEN_SIGNUP: '', OPEN_PASSWORD_RESET: '' }, { OPEN_SIGNUP: 'false', OPEN_PASSWORD_RESET: 'false' }, { OPEN_SIGNUP: '1', OPEN_PASSWORD_RESET: 'yes' }]) {
    assert.deepEqual(authOptions(env), { signup: false, password_reset: false });
  }
});

test('each switch opens only its own door', () => {
  assert.deepEqual(authOptions({ OPEN_SIGNUP: 'TRUE ' }), { signup: true, password_reset: false });
  assert.deepEqual(authOptions({ OPEN_PASSWORD_RESET: 'true' }), { signup: false, password_reset: true });
});

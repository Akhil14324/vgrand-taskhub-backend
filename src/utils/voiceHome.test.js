const test = require('node:test');
const assert = require('node:assert');
const { isVoiceHome } = require('./voiceHome');

test('voice home is only for the listed user ids', () => {
  assert.equal(isVoiceHome(9, {}), true);
  assert.equal(isVoiceHome('6', {}), true);
  assert.equal(isVoiceHome(1, {}), false);
  assert.equal(isVoiceHome(9, { VOICE_HOME_USER_IDS: '' }), false);
  assert.equal(isVoiceHome(4, { VOICE_HOME_USER_IDS: '4, 5' }), true);
});

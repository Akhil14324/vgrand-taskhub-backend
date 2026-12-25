/**
 * Who opens TaskHub straight on the Voice assistant: people who find the app hard to use. They are named by user id,
 * never by name. VOICE_HOME_USER_IDS (comma separated) replaces the default; set it empty to turn this off.
 * Only the first page changes: roles and permissions stay as they are.
 */
const DEFAULT_IDS = '9,6';

function isVoiceHome(userId, env = process.env) {
  const list = env.VOICE_HOME_USER_IDS ?? DEFAULT_IDS;
  return String(list).split(',').map((v) => Number(v.trim())).filter(Boolean).includes(Number(userId));
}

module.exports = { isVoiceHome };

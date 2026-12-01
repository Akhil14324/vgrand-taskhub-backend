/**
 * What someone who is not signed in may do. Both are off unless the host switches them on:
 *   OPEN_PASSWORD_RESET=true  anyone can set any account's password, with no proof of who they are
 *   OPEN_SIGNUP=true          anyone can make an active account, which can then list the staff
 * Normally people are added, and passwords reset, from the Organisation screen.
 */
const isOn = (value) => String(value || '').trim().toLowerCase() === 'true';

const authOptions = (env = process.env) => ({
  signup: isOn(env.OPEN_SIGNUP),
  password_reset: isOn(env.OPEN_PASSWORD_RESET),
});

module.exports = { authOptions };

/**
 * Talking to Google: settings, the sign-in address, token requests and the encryption of the stored refresh token.
 * No database here. Meet links come from the Google Calendar API (an event with a conference), so that is the only
 * API the company account needs.
 */
const crypto = require('crypto');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CALENDAR_URL = 'https://www.googleapis.com/calendar/v3';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const SCOPES = ['openid', 'email', CALENDAR_SCOPE];
const TIMEOUT_MS = 15000;

/** An error with a status and a code the app can act on. Its message is safe to show. */
class GoogleError extends Error {
  constructor(message, { status = 502, code = 'google_error' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The settings from the environment. `missing` names what still has to be set. */
function googleConfig(env = process.env) {
  const base = String(env.PUBLIC_API_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : ''))
    .replace(/\/+$/, '').replace(/\/api$/, '');
  const config = {
    clientId: String(env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: String(env.GOOGLE_CLIENT_SECRET || '').trim(),
    allowedAccount: String(env.GOOGLE_ALLOWED_ACCOUNT || '').trim().toLowerCase(),
    tokenKey: String(env.GOOGLE_TOKEN_KEY || '').trim(),
    redirectUri: String(env.GOOGLE_REDIRECT_URI || '').trim() || (base ? `${base}/api/google/oauth/callback` : ''),
  };
  const missing = [];
  if (!config.clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!config.clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!config.allowedAccount) missing.push('GOOGLE_ALLOWED_ACCOUNT');
  if (config.tokenKey.length < 32) missing.push('GOOGLE_TOKEN_KEY (32 characters or more)');
  if (!config.redirectUri) missing.push('GOOGLE_REDIRECT_URI');
  return { ...config, missing, ready: missing.length === 0 };
}

const keyOf = (secret) => crypto.createHash('sha256').update(secret).digest();

/** AES-256-GCM: 'v1.iv.tag.data', all base64url. */
function seal(text, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((p) => (Buffer.isBuffer(p) ? p.toString('base64url') : p)).join('.');
}

/** The text back, or an error when the key is not the one it was sealed with or the value was altered. */
function open(sealed, secret) {
  const [version, iv, tag, data] = String(sealed || '').split('.');
  if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Not a sealed value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(secret), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

const domainOf = (email) => String(email).split('@')[1] || '';
/** A consumer Gmail address, which belongs to no Google Workspace domain. */
const isGmail = (email) => ['gmail.com', 'googlemail.com'].includes(domainOf(email));

/** Where an administrator is sent to authorise the company account. */
function authUrl(config, state) {
  // `hd` narrows Google's account chooser to a Workspace domain; Gmail has none.
  const domain = isGmail(config.allowedAccount) ? '' : domainOf(config.allowedAccount);
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // gives a refresh token
    prompt: 'consent',
    state,
    login_hint: config.allowedAccount,
    ...(domain ? { hd: domain } : {}),
  });
  return `${AUTH_URL}?${params}`;
}

async function request(url, options, fetchImpl) {
  try {
    return await (fetchImpl || fetch)(url, { signal: AbortSignal.timeout(TIMEOUT_MS), ...options });
  } catch (err) {
    throw new GoogleError('Google could not be reached. Try again in a moment.', { status: 502, code: 'google_unreachable' });
  }
}

/** A call to the token endpoint. `invalid_grant` means the authorisation is gone: revoked, expired or password changed. */
async function tokenRequest(fields, fetchImpl) {
  const res = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  }, fetchImpl);
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.access_token) return data;
  if (data.error === 'invalid_grant') {
    throw new GoogleError('Google no longer accepts the company account\'s authorisation. An administrator has to connect it again.', { status: 503, code: 'google_reconnect' });
  }
  if (data.error === 'invalid_client' || data.error === 'unauthorized_client') {
    throw new GoogleError('Google rejected the app\'s credentials. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.', { status: 503, code: 'google_credentials' });
  }
  throw new GoogleError('Google sign-in failed. Try again in a moment.', { status: 502 });
}

const exchangeCode = (config, code, fetchImpl) => tokenRequest({
  code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, grant_type: 'authorization_code',
}, fetchImpl);

const refreshToken = (config, token, fetchImpl) => tokenRequest({
  refresh_token: token, client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token',
}, fetchImpl);

async function userInfo(accessToken, fetchImpl) {
  const res = await request(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } }, fetchImpl);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.email) throw new GoogleError('Google did not say which account was authorised.');
  return data;
}

/** Why this Google account may not be the organisation account, or null. */
function accountProblem(info, config) {
  const email = String(info.email || '').toLowerCase();
  if (info.email_verified === false) return 'That Google account\'s e-mail address is not verified.';
  if (email !== config.allowedAccount) return `Sign in with ${config.allowedAccount}. ${email} is not the company account.`;
  // `hd` is only present for Google Workspace accounts. A Gmail address is accepted when it is the very one named in
  // GOOGLE_ALLOWED_ACCOUNT (the company's choice); any other address has to be a Workspace account, so that a personal
  // Google account opened with a company e-mail address cannot stand in for it.
  if (!info.hd && !isGmail(config.allowedAccount)) {
    return `${email} is a personal Google account. The company account has to be a Google Workspace account.`;
  }
  return null;
}

async function revoke(token, fetchImpl) {
  await request(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
  }, fetchImpl);
}

module.exports = {
  CALENDAR_URL, CALENDAR_SCOPE, SCOPES, GoogleError, googleConfig, seal, open, authUrl, request,
  exchangeCode, refreshToken, userInfo, accountProblem, revoke,
};

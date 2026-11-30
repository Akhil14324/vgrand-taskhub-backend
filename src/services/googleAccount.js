/**
 * The organisation's Google account (table google_org_account): connecting it, keeping an access token fresh, and
 * calling the Calendar API with it. Employees never connect an account of their own.
 */
const crypto = require('crypto');
const db = require('../db');
const { notify } = require('../utils/notify');
const google = require('../utils/google');

const { GoogleError, CALENDAR_URL, CALENDAR_SCOPE } = google;
const STATE_MINUTES = 10;
const EARLY_MS = 2 * 60 * 1000; // an access token is renewed this long before it expires
const RETRY_MS = [400, 1500];

const real = { db, notify, env: process.env, fetch: null, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

let cache = { key: null, token: null, until: 0 };
let renewing = null;
const forget = () => { cache = { key: null, token: null, until: 0 }; };

const account = async (d = real) => (await d.db.query('SELECT * FROM google_org_account WHERE id = 1')).rows[0] || null;

const usable = (row) => !!row && row.status === 'connected' && !!row.refresh_token_enc;

/** What the app may know. Settings and errors only for administrators; the token never. */
async function status(isAdmin, d = real) {
  const config = google.googleConfig(d.env);
  const row = await account(d);
  const out = { configured: config.ready, connected: config.ready && usable(row), organizer_email: row && row.status !== 'disconnected' ? row.email : null, can_admin: !!isAdmin };
  if (isAdmin) {
    Object.assign(out, {
      missing: config.missing,
      allowed_account: config.allowedAccount || null,
      redirect_uri: config.redirectUri || null,
      status: row?.status || 'disconnected',
      last_error: row?.last_error || null,
      connected_at: row?.connected_at || null,
    });
  }
  return out;
}

/** Starts connecting: the Google address to open, tied to this administrator for ten minutes, usable once. */
async function startConnect(userId, d = real) {
  const config = google.googleConfig(d.env);
  if (!config.ready) throw new GoogleError(`Set these on the server first: ${config.missing.join(', ')}`, { status: 503, code: 'google_not_configured' });
  const nonce = crypto.randomBytes(32).toString('base64url');
  await d.db.query('DELETE FROM google_oauth_states WHERE expires_at < NOW()');
  await d.db.query(`INSERT INTO google_oauth_states (nonce, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '${STATE_MINUTES} minutes')`, [nonce, userId]);
  return google.authUrl(config, nonce);
}

/** Google's answer. `mayConnect(userId)` re-checks that the person who started is still an administrator. */
async function finishConnect({ state, code, error }, mayConnect, d = real) {
  const config = google.googleConfig(d.env);
  const found = state
    ? (await d.db.query('DELETE FROM google_oauth_states WHERE nonce = $1 AND expires_at > NOW() RETURNING user_id', [String(state)])).rows[0]
    : null;
  if (!found) throw new GoogleError('This sign-in link has expired or was already used. Start again from TaskHub.', { status: 400, code: 'google_state' });
  if (error) throw new GoogleError('Google access was not granted.', { status: 400, code: 'google_denied' });
  if (!(await mayConnect(found.user_id))) throw new GoogleError('Only an administrator can connect the company account.', { status: 403, code: 'forbidden' });
  if (!config.ready || !code) throw new GoogleError('Google sign-in is not set up on the server.', { status: 503, code: 'google_not_configured' });

  const tokens = await google.exchangeCode(config, String(code), d.fetch);
  const granted = String(tokens.scope || '').split(' ');
  const info = await google.userInfo(tokens.access_token, d.fetch);
  const problem = google.accountProblem(info, config)
    || (!granted.includes(CALENDAR_SCOPE) ? 'Calendar access was left unticked. Connect again and allow it.' : null)
    || (!tokens.refresh_token ? 'Google did not give lasting access. Connect again.' : null);
  if (problem) throw new GoogleError(problem, { status: 400, code: 'google_account' });

  await d.db.query(
    `INSERT INTO google_org_account (id, email, hosted_domain, refresh_token_enc, scopes, status, last_error, connected_by, connected_at, updated_at)
     VALUES (1, $1, $2, $3, $4, 'connected', NULL, $5, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET email = $1, hosted_domain = $2, refresh_token_enc = $3, scopes = $4, status = 'connected',
       last_error = NULL, connected_by = $5, connected_at = NOW(), updated_at = NOW()`,
    [info.email.toLowerCase(), info.hd, google.seal(tokens.refresh_token, config.tokenKey), granted.join(' '), found.user_id]
  );
  forget();
  console.log(`[google] organisation account connected by user ${found.user_id}`);
  return { email: info.email.toLowerCase() };
}

async function disconnect(userId, d = real) {
  const config = google.googleConfig(d.env);
  const row = await account(d);
  if (row?.refresh_token_enc) {
    try {
      await google.revoke(google.open(row.refresh_token_enc, config.tokenKey), d.fetch);
    } catch (err) {
      console.warn('[google] could not revoke at Google; the stored token is removed all the same:', err.message);
    }
  }
  await d.db.query(`UPDATE google_org_account SET refresh_token_enc = NULL, status = 'disconnected', last_error = NULL, updated_at = NOW() WHERE id = 1`);
  forget();
  console.log(`[google] organisation account disconnected by user ${userId}`);
}

/** The authorisation stopped working: remember it, and tell the person who connected it (once). */
async function markRevoked(row, message, d) {
  const changed = await d.db.query(
    `UPDATE google_org_account SET status = 'revoked', last_error = $2, updated_at = NOW()
     WHERE id = 1 AND status = 'connected' AND refresh_token_enc = $1 RETURNING connected_by`,
    [row.refresh_token_enc, message]
  );
  forget();
  const owner = changed.rows[0]?.connected_by;
  if (owner) {
    await d.notify([owner], { type: 'google_account', title: 'Google Meet needs to be connected again', body: message, data: { screen: 'Meetings' } });
  }
}

/** A valid access token of the company account, renewed when it is about to expire (or when `force`d). */
async function accessToken({ force = false } = {}, d = real) {
  const config = google.googleConfig(d.env);
  const row = await account(d);
  if (!config.ready || !usable(row)) {
    forget();
    const revoked = row?.status === 'revoked';
    throw new GoogleError(
      revoked ? 'The company Google account has to be connected again by an administrator.' : 'Google Meet is not connected yet. Ask an administrator to connect the company account.',
      { status: 503, code: revoked ? 'google_reconnect' : 'google_not_connected' }
    );
  }
  // The cache belongs to one stored token: a reconnect, here or on another server, replaces it.
  if (!force && cache.key === row.refresh_token_enc && Date.now() < cache.until) return { token: cache.token, email: row.email };
  if (!renewing || renewing.key !== row.refresh_token_enc) {
    const work = (async () => {
      let secret;
      try {
        secret = google.open(row.refresh_token_enc, config.tokenKey);
      } catch {
        const message = 'The stored authorisation cannot be read (was GOOGLE_TOKEN_KEY changed?). Connect the account again.';
        await markRevoked(row, message, d);
        throw new GoogleError(message, { status: 503, code: 'google_reconnect' });
      }
      try {
        const out = await google.refreshToken(config, secret, d.fetch);
        cache = { key: row.refresh_token_enc, token: out.access_token, until: Date.now() + Number(out.expires_in || 3600) * 1000 - EARLY_MS };
        return out.access_token;
      } catch (err) {
        if (err.code === 'google_reconnect') await markRevoked(row, err.message, d);
        throw err;
      }
    })();
    renewing = { key: row.refresh_token_enc, work };
    work.finally(() => { if (renewing?.work === work) renewing = null; }).catch(() => {});
  }
  return { token: await renewing.work, email: row.email };
}

/**
 * A Calendar API call as the company account. An expired token is renewed and the call repeated once; a busy or failing
 * Google is tried again twice. Callers make repeats safe (events are created under an id they choose).
 * Returns { status, data }; 404, 409 and 410 are returned for the caller to judge.
 */
async function calendar(method, path, body, d = real) {
  let renewed = false;
  for (let attempt = 0; ; attempt += 1) {
    const { token } = await accessToken({}, d);
    let res;
    try {
      res = await google.request(`${CALENDAR_URL}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }, d.fetch);
    } catch (err) {
      if (attempt >= RETRY_MS.length) throw err;
      await d.sleep(RETRY_MS[attempt]);
      continue;
    }
    if (res.status === 401 && !renewed) {
      renewed = true;
      forget();
      attempt -= 1;
      continue;
    }
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (res.ok || [404, 409, 410].includes(res.status)) return { status: res.status, data };
    const reason = data.error?.errors?.[0]?.reason || data.error?.status || '';
    const busy = res.status === 429 || res.status >= 500 || /rateLimit/i.test(reason);
    if (busy && attempt < RETRY_MS.length) {
      await d.sleep(RETRY_MS[attempt]);
      continue;
    }
    console.error(`[google] ${method} ${path.split('?')[0]} failed: ${res.status} ${reason} ${data.error?.message || ''}`);
    if (res.status === 401 || /insufficient|PERMISSION_DENIED/i.test(`${reason} ${data.error?.message || ''}`)) {
      throw new GoogleError('The company Google account does not allow this. An administrator should check its permissions and connect it again.', { status: 503, code: 'google_permission' });
    }
    if (/accessNotConfigured|SERVICE_DISABLED/i.test(`${reason} ${data.error?.message || ''}`)) {
      throw new GoogleError('The Google Calendar API is not switched on in the Google Cloud project.', { status: 503, code: 'google_api_disabled' });
    }
    throw new GoogleError(busy ? 'Google is busy. Try again in a few minutes.' : 'Google could not complete that.', { status: busy ? 503 : 502 });
  }
}

module.exports = { account, status, startConnect, finishConnect, disconnect, accessToken, calendar, forget, real };

/**
 * Read-only access to Google Drive with a service account (no person signs in, nothing expires).
 * A JWT signed with RS256 (Node's crypto) is exchanged for an access token, cached until 2 minutes before it expires.
 * Fetch based like utils/google.js; no googleapis package. Only the drive.readonly scope is ever asked for, and only
 * GET requests are made, so nothing in Drive can be changed, moved, shared or deleted.
 * The key only comes from the environment (GOOGLE_DRIVE_SA_JSON: the key JSON, or base64 of it) and is never logged.
 */
const crypto = require('crypto');

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const GOOGLE_DOC = 'application/vnd.google-apps.document';
const GOOGLE_SHEET = 'application/vnd.google-apps.spreadsheet';
const GOOGLE_SLIDES = 'application/vnd.google-apps.presentation';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FILE_FIELDS = 'id,name,mimeType,parents,modifiedTime,md5Checksum,version,size,webViewLink,trashed';
const TIMEOUT_MS = 30000;
const MAX_ATTEMPTS = 5;

class DriveError extends Error {
  constructor(message, { status = 502, code = 'drive_error' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const b64url = (input) => Buffer.from(input).toString('base64url');
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** The service account key from its raw text (JSON, or base64 of the JSON). Throws a DriveError that never shows the key. */
function parseKey(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new DriveError('GOOGLE_DRIVE_SA_JSON is empty', { code: 'no_key' });
  let json = null;
  for (const candidate of [text, (() => { try { return Buffer.from(text, 'base64').toString('utf8'); } catch { return ''; } })()]) {
    try { json = JSON.parse(candidate); break; } catch { /* try the next form */ }
  }
  if (!json || !json.client_email || !json.private_key) {
    throw new DriveError('GOOGLE_DRIVE_SA_JSON is not a service account key (it needs client_email and private_key)', { code: 'bad_key' });
  }
  return { clientEmail: json.client_email, privateKey: String(json.private_key).replace(/\\n/g, '\n'), tokenUri: json.token_uri || 'https://oauth2.googleapis.com/token' };
}

/** A signed JWT assertion for the token endpoint. */
function signJwt(key, { now = Date.now(), tokenUri } = {}) {
  const iat = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: key.clientEmail, scope: SCOPE, aud: tokenUri || key.tokenUri, iat, exp: iat + 3600 }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${signer.sign(key.privateKey).toString('base64url')}`;
}

/**
 * A Drive client. `fetchImpl`, `now` and `sleep` can be replaced in tests; the API base can be pointed at a
 * stand-in server with GOOGLE_DRIVE_API_BASE / GOOGLE_DRIVE_TOKEN_URL (used by the local fixture check only).
 */
function createDriveClient({ key, fetchImpl, now = Date.now, sleep = sleepMs, env = process.env } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const base = () => String(env.GOOGLE_DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3').replace(/\/+$/, '');
  const tokenUrl = () => env.GOOGLE_DRIVE_TOKEN_URL || key.tokenUri;
  let cached = null; // { token, expiresAt }
  let inflight = null;

  async function fetchToken() {
    const assertion = signJwt(key, { now: now(), tokenUri: tokenUrl() });
    const res = await doFetch(tokenUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new DriveError(`Google would not give an access token (${data.error_description || data.error || res.status})`, { status: res.status === 400 || res.status === 401 ? 401 : 502, code: 'token_failed' });
    }
    // Used until 2 minutes before it expires.
    cached = { token: data.access_token, expiresAt: now() + Math.max(0, (Number(data.expires_in) || 3600) - 120) * 1000 };
    return cached.token;
  }

  /** The access token, from the cache while it is still good. */
  async function accessToken() {
    if (cached && cached.expiresAt > now()) return cached.token;
    if (!inflight) inflight = fetchToken().finally(() => { inflight = null; });
    return inflight;
  }

  /** One GET with retries on 429 and 5xx (backoff, Retry-After honoured) and one fresh token on a 401. */
  async function get(path, params = {}, { raw = false, maxBytes } = {}) {
    const url = new URL(`${base()}${path}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    let refreshed = false;
    for (let attempt = 1; ; attempt += 1) {
      const token = await accessToken();
      let res;
      try {
        res = await doFetch(url.toString(), { method: 'GET', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (err) {
        if (attempt >= MAX_ATTEMPTS) throw new DriveError(`Google Drive could not be reached (${err.message})`, { code: 'unreachable' });
        await sleep(400 * 2 ** (attempt - 1));
        continue;
      }
      if (res.status === 401 && !refreshed) { cached = null; refreshed = true; continue; }
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS) {
        const wait = Number(res.headers?.get?.('retry-after')) * 1000 || 400 * 2 ** (attempt - 1);
        await sleep(Math.min(wait, 30000));
        continue;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const reason = body.error?.message || res.statusText || res.status;
        throw new DriveError(`Google Drive answered ${res.status}: ${reason}`, { status: res.status, code: res.status === 404 ? 'not_found' : res.status === 403 ? 'forbidden' : 'drive_error' });
      }
      if (!raw) return res.json();
      const declared = Number(res.headers?.get?.('content-length'));
      if (maxBytes && declared > maxBytes) throw new DriveError('The file is bigger than the allowed size', { code: 'too_big' });
      const buf = Buffer.from(await res.arrayBuffer());
      if (maxBytes && buf.length > maxBytes) throw new DriveError('The file is bigger than the allowed size', { code: 'too_big' });
      return buf;
    }
  }

  const listParams = { supportsAllDrives: true, includeItemsFromAllDrives: true };

  /** One file's metadata. */
  const getFile = (fileId) => get(`/files/${encodeURIComponent(fileId)}`, { fields: FILE_FIELDS, supportsAllDrives: true });

  /** The raw bytes of a stored file (not a Google Doc/Sheet/Slides). `maxBytes` refuses anything bigger. */
  const download = (fileId, { maxBytes } = {}) => get(`/files/${encodeURIComponent(fileId)}`, { alt: 'media', supportsAllDrives: true }, { raw: true, maxBytes });

  /** A Google Doc / Slides as text, a Sheet as xlsx. */
  const exportFile = (fileId, mimeType, { maxBytes } = {}) => get(`/files/${encodeURIComponent(fileId)}/export`, { mimeType }, { raw: true, maxBytes });

  /** All pages of one files.list query. */
  async function listAll(query, fields = FILE_FIELDS) {
    const out = [];
    let pageToken;
    do {
      const page = await get('/files', { ...listParams, q: query, pageSize: 1000, fields: `nextPageToken,files(${fields})`, pageToken, orderBy: 'name' });
      out.push(...(page.files || []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  /**
   * Every file under a folder, any depth, all pages. Each file gets `path` (the folder names above it, the root
   * folder's name first, joined with " / ") and `folderId`. Shortcuts are left out.
   */
  async function listFolder(folderId, { rootName } = {}) {
    const root = rootName ?? (await getFile(folderId)).name;
    const files = [];
    const folders = [{ id: folderId, path: root }];
    while (folders.length) {
      const folder = folders.shift();
      const children = await listAll(`'${q(folder.id)}' in parents and trashed = false`);
      for (const f of children) {
        if (f.mimeType === SHORTCUT) continue;
        if (f.mimeType === FOLDER) folders.push({ id: f.id, path: `${folder.path} / ${f.name}` });
        else files.push({ ...f, path: folder.path, folderId: folder.id });
      }
    }
    return { name: root, files };
  }

  /** Files whose name contains the words, anywhere the account can see (the caller checks which folder they are in). */
  const searchByName = (name) => listAll(`name contains '${q(name)}' and trashed = false and mimeType != '${FOLDER}'`);

  const getStartPageToken = async () => (await get('/changes/startPageToken', { supportsAllDrives: true })).startPageToken;

  /** Every change since the token, all pages: { changes, newStartPageToken }. */
  async function listChanges(pageToken) {
    const changes = [];
    let token = pageToken;
    for (;;) {
      const page = await get('/changes', {
        ...listParams, pageToken: token, pageSize: 1000, includeRemoved: true, spaces: 'drive',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      });
      changes.push(...(page.changes || []));
      if (page.nextPageToken) token = page.nextPageToken;
      else return { changes, newStartPageToken: page.newStartPageToken || token };
    }
  }

  return { accessToken, getFile, download, exportFile, listFolder, searchByName, getStartPageToken, listChanges };
}

let shared = null;
/** The client for the key in the environment, or null when there is none. */
function driveFromEnv(env = process.env) {
  if (shared && shared.raw === env.GOOGLE_DRIVE_SA_JSON) return shared.client;
  if (!String(env.GOOGLE_DRIVE_SA_JSON || '').trim()) return null;
  const client = createDriveClient({ key: parseKey(env.GOOGLE_DRIVE_SA_JSON), env });
  shared = { raw: env.GOOGLE_DRIVE_SA_JSON, client };
  return client;
}

module.exports = {
  DriveError, createDriveClient, driveFromEnv, parseKey, signJwt,
  SCOPE, FOLDER, SHORTCUT, GOOGLE_DOC, GOOGLE_SHEET, GOOGLE_SLIDES, XLSX,
};

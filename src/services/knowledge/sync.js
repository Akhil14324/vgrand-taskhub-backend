/**
 * The Drive sync: keeps knowledge_files / knowledge_chunks in step with the configured folders.
 *   first run per folder  - list the whole tree, remember a start page token
 *   later runs            - changes.list from the token; only files inside the folders count (parents are walked up)
 *   a file is read again only when its id is new or its modifiedTime / md5 changed
 *   trashed, removed or moved-out files become 'deleted' and lose their chunks
 * One file failing never stops the run; it is retried on later runs, up to 3 tries.
 * Read-only on Drive. Never touches anything but the knowledge_* and ai_usage tables.
 */
const db = require('../../db');
const { driveFromEnv, FOLDER } = require('../../utils/googleDrive');
const { configured: aiConfigured, embed } = require('../../utils/openai');
const { knowledgeConfig } = require('./config');
const { methodFor, skipReason, fetchBytes, extractText, readWithVision } = require('./extract');
const { classify, cleanClassification } = require('./classify');
const { chunkSegments, chunkPrefix } = require('./chunk');
const { hasVector, toVector } = require('./vector');
const { track, installUsageLog } = require('./usage');

const LOCK_KEY = 7340114;
const MAX_TRIES = 3;
const FULL_EVERY_MS = 24 * 3600 * 1000;
const PER_RUN_FILES = 500;
const EMBED_BATCH = 100;

const state = { running: false, startedAt: null, trigger: null, last: null };

/** The version of a Drive file: changes when its content or modified time does. */
const versionOf = (f) => `${f.modifiedTime || ''}|${f.md5Checksum || f.version || ''}`;

/** Does a file need reading again? A new id, a new modifiedTime / md5, or a file that was deleted and came back. */
const needsIndexing = (existing, f) => !existing || existing.status === 'deleted' || existing.md5_or_version !== versionOf(f);

/** What one entry of the changes feed means for a source: 'delete', 'folder' (re-list), 'drop' (outside the folders) or 'upsert'. */
function changeAction(change, place) {
  const f = change.file;
  if (change.removed || !f || f.trashed) return 'delete';
  if (f.mimeType === FOLDER) return 'folder';
  return place && place.inside ? 'upsert' : 'drop';
}

async function withLock(fn) {
  const client = await db.directPool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (!rows[0].ok) return { skipped: 'another sync is already running' };
    try { return await fn(); } finally { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {}); }
  } finally {
    client.release();
  }
}

// ---- sources ---------------------------------------------------------------------------------------------------

async function businessFor(match) {
  return (await db.query('SELECT id FROM businesses WHERE name ILIKE $1 AND archived_at IS NULL ORDER BY id LIMIT 1', [match])).rows[0]?.id || null;
}

/** One knowledge_sources row per configured folder; folders no longer configured are switched off (never deleted). */
async function ensureSources(client, cfg) {
  const businessId = await businessFor(cfg.businessMatch);
  const sources = [];
  for (const folderId of cfg.folders) {
    let name = null;
    let error = null;
    try { name = (await client.getFile(folderId)).name; } catch (err) { error = err.code === 'not_found' || err.code === 'forbidden' ? `The folder is not shared with the service account (${err.message})` : err.message; }
    const row = (await db.query(
      `INSERT INTO knowledge_sources (folder_id, name, business_id, enabled, last_error) VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (folder_id) DO UPDATE SET name = COALESCE($2, knowledge_sources.name), business_id = COALESCE($3, knowledge_sources.business_id),
         enabled = TRUE, last_error = COALESCE($4, knowledge_sources.last_error)
       RETURNING *`,
      [folderId, name, businessId, error]
    )).rows[0];
    sources.push({ ...row, unreachable: !!error });
  }
  await db.query('UPDATE knowledge_sources SET enabled = FALSE WHERE NOT (folder_id = ANY($1::text[]))', [cfg.folders]);
  return sources;
}

// ---- keeping the file list ---------------------------------------------------------------------------------------

async function markDeleted(fileId) {
  const r = await db.query("UPDATE knowledge_files SET status = 'deleted', chunk_count = 0, updated_at = NOW() WHERE file_id = $1 AND status <> 'deleted'", [fileId]);
  await db.query('DELETE FROM knowledge_chunks WHERE file_id = $1', [fileId]);
  return r.rowCount;
}

/** Add or update one file. A new id, or a changed modifiedTime / md5, makes it pending; a rename or move does not. */
async function upsertFile(source, f, path) {
  const version = versionOf(f);
  const existing = (await db.query('SELECT status, md5_or_version FROM knowledge_files WHERE file_id = $1', [f.id])).rows[0];
  const changed = needsIndexing(existing, f);
  await db.query(
    `INSERT INTO knowledge_files (file_id, source_id, name, mime_type, path, web_link, modified_time, md5_or_version, size_bytes, business_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')
     ON CONFLICT (file_id) DO UPDATE SET source_id = $2, name = $3, mime_type = $4, path = $5, web_link = $6, modified_time = $7,
       md5_or_version = $8, size_bytes = $9, business_id = $10, updated_at = NOW(),
       status = CASE WHEN $11 THEN 'pending' ELSE knowledge_files.status END,
       tries = CASE WHEN $11 THEN 0 ELSE knowledge_files.tries END,
       error = CASE WHEN $11 THEN NULL ELSE knowledge_files.error END`,
    [f.id, source.id, f.name, f.mimeType, path, f.webViewLink || null, f.modifiedTime || null, version, f.size ? Number(f.size) : null, source.business_id, changed]
  );
  return changed;
}

/** Walks a folder's parents up to the source folder. { inside, path } with path = the folder names joined with " / ". */
function ancestry(client, source, cache) {
  const walk = async (folderId, depth = 0) => {
    if (folderId === source.folder_id) return { inside: true, path: source.name || '' };
    if (cache.has(folderId)) return cache.get(folderId);
    let out = { inside: false, path: '' };
    if (depth < 25) {
      try {
        const meta = await client.getFile(folderId);
        const parent = (meta.parents || [])[0];
        const up = parent ? await walk(parent, depth + 1) : { inside: false, path: '' };
        out = up.inside ? { inside: true, path: `${up.path} / ${meta.name}` } : up;
      } catch { out = { inside: false, path: '' }; }
    }
    cache.set(folderId, out);
    return out;
  };
  return async (file) => {
    for (const parent of file.parents || []) {
      const a = await walk(parent);
      if (a.inside) return a;
    }
    return { inside: false, path: '' };
  };
}

/** List a folder tree and make the database match it. Returns { seen, changed, deleted }. */
async function fullSync(client, source) {
  const startToken = await client.getStartPageToken();
  const { name, files } = await client.listFolder(source.folder_id, { rootName: source.name || undefined });
  let changed = 0;
  const seen = new Set();
  for (const f of files) {
    seen.add(f.id);
    if (await upsertFile(source, f, f.path)) changed += 1;
  }
  const known = (await db.query("SELECT file_id FROM knowledge_files WHERE source_id = $1 AND status <> 'deleted'", [source.id])).rows.map((r) => r.file_id);
  let deleted = 0;
  for (const id of known) if (!seen.has(id)) deleted += await markDeleted(id);
  await db.query('UPDATE knowledge_sources SET page_token = $2, name = COALESCE($3, name), last_full_sync_at = NOW(), last_synced_at = NOW(), last_error = NULL WHERE id = $1', [source.id, startToken, name]);
  return { seen: files.length, changed, deleted };
}

/** Apply the changes since the saved token. Returns { seen, changed, deleted, needFull }. */
async function incrementalSync(client, source) {
  const { changes, newStartPageToken } = await client.listChanges(source.page_token);
  const where = ancestry(client, source, new Map());
  let changed = 0;
  let deleted = 0;
  let folderMoved = false;
  for (const c of changes) {
    const f = c.file;
    const place = f && !f.trashed && f.mimeType !== FOLDER && !c.removed ? await where(f) : null;
    const action = changeAction(c, place);
    if (action === 'delete') deleted += await markDeleted(c.fileId);
    else if (action === 'folder') folderMoved = true;
    else if (action === 'drop') deleted += await markDeleted(f.id); // moved out of the folders
    else if (await upsertFile(source, f, place.path)) changed += 1;
  }
  // A folder that changed (renamed, moved in or out): one full listing puts every path and member right.
  if (folderMoved) return { seen: changes.length, changed, deleted, needFull: true };
  await db.query('UPDATE knowledge_sources SET page_token = $2, last_synced_at = NOW(), last_error = NULL WHERE id = $1', [source.id, newStartPageToken]);
  return { seen: changes.length, changed, deleted, needFull: false };
}

async function syncSource(client, source) {
  const stale = !source.last_full_sync_at || Date.now() - new Date(source.last_full_sync_at).getTime() > FULL_EVERY_MS;
  if (!source.page_token || stale) return fullSync(client, source);
  const r = await incrementalSync(client, source);
  return r.needFull ? fullSync(client, source) : r;
}

// ---- reading one file ---------------------------------------------------------------------------------------------

const joined = (segments) => segments.map((s) => s.text).join('\n\n');

/**
 * Extract, classify, chunk and embed one file, then store it. `ctx.visionLeft` is how many more pictures / scans
 * this run may read; a file that needs vision with none left is returned as 'deferred' and stays pending.
 */
async function indexOne(client, cfg, file, ctx) {
  const maxBytes = cfg.maxFileMb * 1048576;
  const reason = skipReason(file, maxBytes);
  if (reason) return { status: 'skipped', error: reason };
  const method = methodFor(file);
  if (method === 'image' && !ctx.force && ctx.visionLeft <= 0) return { status: 'deferred' };
  if (!aiConfigured()) return { status: 'deferred', note: 'OPENAI_API_KEY is not set' };

  const buffer = await fetchBytes(client, file, method, maxBytes);
  const read = await extractText(method, buffer, file);
  let segments = read.segments;
  let info = null;
  if (read.hint === 'vision') {
    if (!ctx.force && ctx.visionLeft <= 0) return { status: 'deferred' };
    ctx.visionLeft -= 1;
    const v = await readWithVision(buffer, file, method === 'image' ? 'image' : 'pdf');
    info = v.info;
    segments = [...v.segments, ...segments];
  }
  if (!segments.some((s) => s.text.trim())) return { status: 'skipped', error: 'No text could be read from this file' };

  const cl = info && info.kind
    ? { ...cleanClassification(info), summary: cleanClassification(info).summary }
    : await classify({ name: file.name, path: file.path, text: joined(segments) });
  const prefix = chunkPrefix({ name: file.name, path: file.path, vendor: cl.vendor, date: cl.doc_date });
  const chunks = chunkSegments(segments, { prefix }).map((c) => ({
    ...c, meta: { ...c.meta, kind: cl.kind, ...(cl.vendor ? { vendor: cl.vendor } : {}), ...(cl.amounts?.length ? { amount: cl.amounts[0] } : {}) },
  }));

  let vectors = null;
  if (await hasVector()) {
    vectors = [];
    for (let i = 0; i < chunks.length; i += EMBED_BATCH) vectors.push(...await embed(chunks.slice(i, i + EMBED_BATCH).map((c) => c.text), { purpose: 'embed' }));
  }
  return { status: 'indexed', cl, chunks, vectors, chars: segments.reduce((n, s) => n + s.text.length, 0) };
}

async function storeResult(file, r, cost) {
  const pg = await db.pool.connect();
  try {
    await pg.query('BEGIN');
    await pg.query('DELETE FROM knowledge_chunks WHERE file_id = $1', [file.file_id]);
    const n = r.chunks.length;
    if (n) {
      const nos = r.chunks.map((_, i) => i);
      const texts = r.chunks.map((c) => c.text);
      const metas = r.chunks.map((c) => JSON.stringify(c.meta));
      if (r.vectors) {
        await pg.query(
          `INSERT INTO knowledge_chunks (file_id, chunk_no, text, meta, embedding)
           SELECT $1, t.no, t.text, t.meta::jsonb, t.emb::vector FROM unnest($2::int[], $3::text[], $4::text[], $5::text[]) AS t(no, text, meta, emb)`,
          [file.file_id, nos, texts, metas, r.vectors.map(toVector)]
        );
      } else {
        await pg.query(
          `INSERT INTO knowledge_chunks (file_id, chunk_no, text, meta)
           SELECT $1, t.no, t.text, t.meta::jsonb FROM unnest($2::int[], $3::text[], $4::text[]) AS t(no, text, meta)`,
          [file.file_id, nos, texts, metas]
        );
      }
    }
    await pg.query(
      `UPDATE knowledge_files SET status = 'indexed', error = NULL, tries = 0, kind = $2, vendor = $3, doc_date = $4, summary = $5,
         extracted_chars = $6, chunk_count = $7, tokens_in = $8, tokens_out = $9, cost_usd = $10, indexed_version = md5_or_version,
         indexed_at = NOW(), updated_at = NOW() WHERE file_id = $1`,
      [file.file_id, r.cl.kind, r.cl.vendor, r.cl.doc_date, r.cl.summary, r.chars, n, cost.tokensIn, cost.tokensOut, cost.costUsd]
    );
    await pg.query('COMMIT');
  } catch (err) {
    await pg.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    pg.release();
  }
}

/** Index every pending file (and failed ones with tries left). */
async function processPending(client, cfg, run) {
  const files = (await db.query(
    `SELECT * FROM knowledge_files WHERE status = 'pending' OR (status = 'failed' AND tries < $1)
      ORDER BY (status = 'pending') DESC, modified_time DESC NULLS LAST LIMIT $2`,
    [MAX_TRIES, PER_RUN_FILES]
  )).rows;
  const ctx = { visionLeft: cfg.visionMaxPerRun };
  for (const file of files) {
    const counter = { fileId: file.file_id, runId: run.id, purpose: 'index' };
    try {
      const r = await track(counter, () => indexOne(client, cfg, file, ctx));
      if (r.status === 'deferred') { run.deferred += 1; if (r.note) run.notes.add(r.note); continue; }
      if (r.status === 'skipped') {
        await db.query("UPDATE knowledge_files SET status = 'skipped', error = $2, chunk_count = 0, indexed_version = md5_or_version, updated_at = NOW() WHERE file_id = $1", [file.file_id, r.error]);
        await db.query('DELETE FROM knowledge_chunks WHERE file_id = $1', [file.file_id]);
        continue;
      }
      await storeResult(file, r, counter);
      run.indexed += 1;
    } catch (err) {
      run.failed += 1;
      console.error(`[knowledge] ${file.name} failed: ${err.message}`);
      await db.query("UPDATE knowledge_files SET status = 'failed', error = $2, tries = tries + 1, updated_at = NOW() WHERE file_id = $1", [file.file_id, String(err.message).slice(0, 500)]).catch(() => {});
    } finally {
      run.tokens += (counter.tokensIn || 0) + (counter.tokensOut || 0);
      run.costUsd += counter.costUsd || 0;
    }
  }
}

// ---- one run ------------------------------------------------------------------------------------------------------

/** A sync run: sources, changes, indexing. Returns a summary; `skipped` says why nothing ran. */
async function runSync({ trigger = 'job', env = process.env, client: given } = {}) {
  const cfg = knowledgeConfig(env);
  if (!cfg.enabled) return { skipped: cfg.disabledByEnv ? 'KNOWLEDGE_ENABLED is false' : `${cfg.missing.join(', ')} is not set` };
  if (state.running) return { skipped: 'a sync is already running' };
  state.running = true;
  state.startedAt = new Date();
  state.trigger = trigger;
  installUsageLog();
  try {
    const out = await withLock(async () => {
      const client = given || driveFromEnv(env);
      const runRow = (await db.query('INSERT INTO knowledge_runs DEFAULT VALUES RETURNING id')).rows[0];
      const run = { id: runRow.id, seen: 0, indexed: 0, failed: 0, deferred: 0, tokens: 0, costUsd: 0, notes: new Set() };
      try {
        if (!(await hasVector())) run.notes.add('pgvector is not installed: keyword search only');
        const sources = await ensureSources(client, cfg);
        for (const source of sources) {
          if (source.unreachable) { run.notes.add(`Folder ${source.folder_id}: ${source.last_error}`); continue; }
          try {
            const r = await syncSource(client, source);
            run.seen += r.seen;
          } catch (err) {
            run.notes.add(`Folder ${source.name || source.folder_id}: ${err.message}`);
            await db.query('UPDATE knowledge_sources SET last_error = $2 WHERE id = $1', [source.id, String(err.message).slice(0, 500)]);
          }
        }
        await processPending(client, cfg, run);
        if (run.deferred) run.notes.add(`${run.deferred} file(s) wait for the next run`);
      } finally {
        await db.query(
          'UPDATE knowledge_runs SET finished_at = NOW(), files_seen = $2, files_indexed = $3, files_failed = $4, tokens = $5, cost_usd = $6, notes = $7 WHERE id = $1',
          [run.id, run.seen, run.indexed, run.failed, run.tokens, run.costUsd, [...run.notes].join('; ').slice(0, 1000) || null]
        ).catch(() => {});
      }
      return { run_id: run.id, files_seen: run.seen, files_indexed: run.indexed, files_failed: run.failed, deferred: run.deferred, tokens: run.tokens, cost_usd: Number(run.costUsd.toFixed(6)), notes: [...run.notes] };
    });
    state.last = { at: new Date(), ...out };
    return out;
  } finally {
    state.running = false;
  }
}

/** Mark files to be read again (one file, or every file that is not deleted). Returns how many. */
async function requeue({ fileId, all, failedOnly } = {}) {
  if (!fileId && !all && !failedOnly) return 0;
  const r = await db.query(
    `UPDATE knowledge_files SET status = 'pending', tries = 0, error = NULL, indexed_version = NULL, updated_at = NOW()
      WHERE status <> 'deleted' AND ($1::text IS NULL OR file_id = $1) AND (NOT $2 OR status = 'failed')`,
    [fileId || null, !!failedOnly]
  );
  return r.rowCount;
}

module.exports = {
  runSync, requeue, versionOf, needsIndexing, changeAction, ensureSources, syncSource, fullSync, incrementalSync, upsertFile, markDeleted, ancestry, indexOne, processPending,
  syncState: state, LOCK_KEY, MAX_TRIES,
};

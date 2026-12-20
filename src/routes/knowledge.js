const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { loadActor } = require('../utils/org');
const { isAdminActor, canSee } = require('../services/knowledge/access');
const { driveFromEnv } = require('../utils/googleDrive');
const drive = require('../utils/googleDrive');
const { stripPrefix } = require('../services/knowledge/search');
const { knowledgeConfig } = require('../services/knowledge/config');
const { runSync, requeue, syncState } = require('../services/knowledge/sync');
const { hasVector } = require('../services/knowledge/vector');

// /api/knowledge: the status of the Drive document library, for administrators. The library itself is read through the
// assistant tools. Nothing here changes Drive.
const router = express.Router();

router.use(authenticate, async (req, res, next) => {
  try { req.actor = await loadActor(req.user.id); next(); } catch (err) { next(err); }
});
const adminOnly = (req, res, next) => (isAdminActor(req.actor) ? next() : res.status(403).json({ error: 'Only administrators can manage the document library' }));

// ---- viewing a file inside TaskHub (any person who may see the file; read-only, nothing is stored) ----------------
const GOOGLE_NATIVE = new Set([drive.GOOGLE_DOC, drive.GOOGLE_SHEET, drive.GOOGLE_SLIDES]);
async function visibleFile(req, res) {
  const f = (await db.query("SELECT * FROM knowledge_files WHERE file_id = $1 AND status <> 'deleted'", [String(req.params.id)])).rows[0];
  if (!f || !canSee(req.actor, f.business_id)) { res.status(404).json({ error: 'File not found' }); return null; }
  return f;
}

// GET /api/knowledge/files/:id/content: the file itself for PDFs and pictures, a PDF export for Google Docs / Sheets /
// Slides. Word and Excel files answer 415: the app then shows their text (/text).
router.get('/files/:id/content', async (req, res, next) => {
  try {
    const f = await visibleFile(req, res);
    if (!f) return;
    const client = driveFromEnv();
    if (!client) return res.status(503).json({ error: 'Google Drive is not connected' });
    const max = knowledgeConfig().maxFileMb * 1048576;
    const mime = f.mime_type || '';
    let buf; let type;
    if (GOOGLE_NATIVE.has(mime)) { buf = await client.exportFile(f.file_id, 'application/pdf', { maxBytes: max }); type = 'application/pdf'; }
    else if (mime === 'application/pdf' || mime.startsWith('image/')) { buf = await client.download(f.file_id, { maxBytes: max }); type = mime; }
    else return res.status(415).json({ error: 'This type opens as text', as: 'text' });
    res.set({ 'Content-Type': type, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    res.send(buf);
  } catch (err) {
    if (err.code === 'too_big') return res.status(413).json({ error: err.message });
    if (err.code === 'not_found' || err.code === 'forbidden') return res.status(404).json({ error: 'Drive no longer has this file' });
    next(err);
  }
});

// GET /api/knowledge/files/:id/text: the stored text of the file (Word, Excel and anything not shown as a picture).
router.get('/files/:id/text', async (req, res, next) => {
  try {
    const f = await visibleFile(req, res);
    if (!f) return;
    const rows = (await db.query('SELECT text FROM knowledge_chunks WHERE file_id = $1 ORDER BY chunk_no', [f.file_id])).rows;
    res.json({ name: f.name, path: f.path, link: f.web_link, text: rows.map((r) => stripPrefix(r.text)).join('\n\n') });
  } catch (err) { next(err); }
});

const num = (v) => Number(v || 0);

router.get('/status', adminOnly, async (req, res, next) => {
  try {
    const cfg = knowledgeConfig();
    const [sources, byStatus, failed, chunks, sizes, month, runs] = await Promise.all([
      db.query('SELECT s.id, s.folder_id, s.name, s.enabled, s.last_synced_at, s.last_full_sync_at, s.last_error, b.name AS business FROM knowledge_sources s LEFT JOIN businesses b ON b.id = s.business_id ORDER BY s.id'),
      db.query('SELECT status, COUNT(*)::int AS n FROM knowledge_files GROUP BY status'),
      db.query("SELECT file_id, name, path, error, tries, web_link, updated_at FROM knowledge_files WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 50"),
      db.query('SELECT COUNT(*)::int AS n FROM knowledge_chunks'),
      db.query(`SELECT relname AS table, pg_total_relation_size(c.oid)::bigint AS bytes FROM pg_class c
                 WHERE relname IN ('knowledge_sources','knowledge_files','knowledge_chunks','knowledge_runs','ai_usage') AND relkind = 'r'`),
      db.query(`SELECT purpose, COALESCE(SUM(tokens_in),0)::bigint AS tokens_in, COALESCE(SUM(tokens_out),0)::bigint AS tokens_out, COALESCE(SUM(cost_usd),0)::float AS cost_usd
                  FROM ai_usage WHERE at >= date_trunc('month', NOW()) GROUP BY purpose ORDER BY purpose`),
      db.query('SELECT id, started_at, finished_at, files_seen, files_indexed, files_failed, tokens, cost_usd::float AS cost_usd, notes FROM knowledge_runs ORDER BY id DESC LIMIT 5'),
    ]);
    const files = Object.fromEntries(['pending', 'indexed', 'skipped', 'failed', 'deleted'].map((k) => [k, 0]));
    byStatus.rows.forEach((r) => { files[r.status] = r.n; });
    res.json({
      enabled: cfg.enabled,
      off_reason: cfg.enabled ? null : cfg.disabledByEnv ? 'KNOWLEDGE_ENABLED is false' : `${cfg.missing.join(', ')} is not set`,
      semantic_search: await hasVector(),
      running: syncState.running, running_since: syncState.running ? syncState.startedAt : null,
      sources: sources.rows, files, chunks: chunks.rows[0].n,
      failed: failed.rows,
      table_sizes: sizes.rows.map((r) => ({ table: r.table, bytes: num(r.bytes) })),
      this_month: { tokens_in: month.rows.reduce((n, r) => n + num(r.tokens_in), 0), tokens_out: month.rows.reduce((n, r) => n + num(r.tokens_out), 0), cost_usd: Number(month.rows.reduce((n, r) => n + r.cost_usd, 0).toFixed(4)), by_purpose: month.rows },
      recent_runs: runs.rows,
    });
  } catch (err) { next(err); }
});

/** Start a sync in the background (a long run would outlast the request). */
function startSync(trigger) {
  if (syncState.running) return false;
  runSync({ trigger }).then((out) => { if (out.skipped) console.log(`[knowledge] ${trigger} sync not run: ${out.skipped}`); }).catch((err) => console.error('[knowledge] sync failed:', err.message));
  return true;
}

router.post('/sync', adminOnly, (req, res) => {
  const cfg = knowledgeConfig();
  if (!cfg.enabled) return res.status(409).json({ error: cfg.disabledByEnv ? 'KNOWLEDGE_ENABLED is false' : `${cfg.missing.join(', ')} is not set on the server` });
  res.status(202).json({ started: startSync('admin'), running: true });
});

router.post('/reindex', adminOnly, async (req, res, next) => {
  try {
    const cfg = knowledgeConfig();
    if (!cfg.enabled) return res.status(409).json({ error: `${cfg.missing.join(', ') || 'KNOWLEDGE_ENABLED'} is not set on the server` });
    const fileId = req.body?.file_id ? String(req.body.file_id) : null;
    const failedOnly = req.body?.failed === true;
    if (!fileId && req.body?.all !== true && !failedOnly) return res.status(400).json({ error: 'Send file_id, failed: true, or all: true' });
    const marked = await requeue({ fileId, all: req.body?.all === true, failedOnly });
    res.status(202).json({ queued: marked, started: startSync('reindex') });
  } catch (err) { next(err); }
});

module.exports = router;

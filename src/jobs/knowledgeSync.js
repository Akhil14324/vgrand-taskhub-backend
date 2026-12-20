const { knowledgeConfig } = require('../services/knowledge/config');
const { runSync } = require('../services/knowledge/sync');
const { hasVector } = require('../services/knowledge/vector');

/**
 * Drive knowledge sync (migration 114, services/knowledge). Every KNOWLEDGE_SYNC_MINUTES, one run at a time (a
 * Postgres advisory lock keeps two Railway instances apart). With GOOGLE_DRIVE_SA_JSON missing, or
 * KNOWLEDGE_ENABLED=false, nothing is scheduled and one line says why; once the variables are set and the service
 * redeploys, the sync starts by itself.
 */
async function run() {
  try {
    const out = await runSync({ trigger: 'job' });
    if (out.run_id) console.log(`[knowledge] run ${out.run_id}: ${out.files_seen} seen, ${out.files_indexed} indexed, ${out.files_failed} failed, ${out.deferred} waiting, $${out.cost_usd}${out.notes.length ? ` (${out.notes.join('; ')})` : ''}`);
  } catch (err) {
    console.error('[knowledge] sync failed:', err.message);
  }
}

function scheduleKnowledgeSync() {
  const cfg = knowledgeConfig();
  if (!cfg.enabled) {
    console.log(`[knowledge] Drive knowledge is off: ${cfg.disabledByEnv ? 'KNOWLEDGE_ENABLED is false' : `${cfg.missing.join(', ')} is not set (add it on Railway and redeploy)`}.`);
    return;
  }
  hasVector().then((has) => { if (!has) console.warn('[knowledge] pgvector is not available in this database: document search uses keywords only.'); }).catch(() => {});
  console.log(`[knowledge] Drive knowledge is on: ${cfg.folders.length} folder(s), every ${cfg.syncMinutes} minute(s).`);
  setTimeout(run, 60 * 1000);
  setInterval(run, cfg.syncMinutes * 60 * 1000);
}

module.exports = { scheduleKnowledgeSync, run };

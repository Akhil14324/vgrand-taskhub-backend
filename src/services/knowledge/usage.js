/**
 * The log of what the OpenAI calls for indexing and for answers about documents cost. utils/openai.js reports every
 * call that carries a `purpose`; calls made inside track() are also added up (per file, per run).
 */
const { AsyncLocalStorage } = require('async_hooks');
const db = require('../../db');
const { setUsageSink } = require('../../utils/openai');
const { costOf } = require('./config');

const als = new AsyncLocalStorage();

/** Run fn with a counter: { fileId, runId, tokensIn, tokensOut, costUsd } that every reported call adds to. */
function track(counter, fn) {
  Object.assign(counter, { tokensIn: counter.tokensIn || 0, tokensOut: counter.tokensOut || 0, costUsd: counter.costUsd || 0 });
  return als.run(counter, fn);
}

function record(ev) {
  const counter = als.getStore();
  if (!ev.purpose && !counter) return; // other features of the app are not part of this log
  const cost = costOf(ev.kind, ev.tokensIn, ev.tokensOut);
  if (counter) {
    counter.tokensIn += ev.tokensIn;
    counter.tokensOut += ev.tokensOut;
    counter.costUsd += cost;
  }
  db.query(
    'INSERT INTO ai_usage (purpose, model, tokens_in, tokens_out, cost_usd, file_id, run_id, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [ev.purpose || counter?.purpose || 'index', ev.model, ev.tokensIn, ev.tokensOut, cost, counter?.fileId || null, counter?.runId || null, ev.userId || null]
  ).catch((err) => { if (err.code !== '42P01') console.error('[knowledge] usage log failed:', err.message); });
}

let installed = false;
function installUsageLog() {
  if (installed) return;
  installed = true;
  setUsageSink(record);
}

module.exports = { track, installUsageLog, record };

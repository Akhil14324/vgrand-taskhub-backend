/** Whether this database has pgvector (the embedding column). Without it search falls back to keywords only. */
const db = require('../../db');

let known = null; // { has, at }

async function hasVector() {
  if (known && (known.has || Date.now() - known.at < 5 * 60 * 1000)) return known.has;
  try {
    const r = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'knowledge_chunks' AND column_name = 'embedding'");
    known = { has: r.rows.length > 0, at: Date.now() };
  } catch {
    known = { has: false, at: Date.now() };
  }
  return known.has;
}

/** Postgres text form of an embedding: '[0.1,0.2,...]' (cast with ::vector). */
const toVector = (arr) => `[${arr.map((n) => Number(n.toFixed ? n.toFixed(7) : n)).join(',')}]`;

const forgetVector = () => { known = null; };

module.exports = { hasVector, toVector, forgetVector };

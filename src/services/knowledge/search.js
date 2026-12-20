/**
 * Hybrid search over the indexed chunks: vector similarity + keywords (tsvector) + file name / vendor / folder
 * words, merged by reciprocal rank fusion, filtered by what the asking person may see.
 */
const db = require('../../db');
const { embed, configured } = require('../../utils/openai');
const { accessSql } = require('./access');
const { hasVector, toVector } = require('./vector');

const STOP = new Set(['it', 'is', 'in', 'of', 'to', 'on', 'at', 'be', 'as', 'by', 'we', 'or', 'an', 'if', 'my', 'me', 'no', 'so', 'up', 'do', 'he', 'am', 'us', 'the', 'and', 'for', 'what', 'which', 'who', 'how', 'many', 'much', 'does', 'did', 'are', 'was', 'were', 'with', 'from', 'that', 'this', 'have', 'has', 'any', 'all', 'our', 'about', 'than', 'then', 'there', 'their', 'into', 'per', 'include', 'includes']);

/** The words worth searching for. */
function searchWords(query) {
  const words = String(query || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}.-]*/gu) || [];
  return [...new Set(words.map((w) => w.replace(/[.-]+$/, '')).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 12);
}

/** A tsquery text: any word matches; a word of 4+ letters also matches longer forms (lift -> lifts). */
function tsQueryText(words) {
  return words.map((w) => {
    const clean = w.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    if (!clean) return null;
    const stem = clean.length > 4 && clean.endsWith('s') ? clean.slice(0, -1) : clean;
    return clean.length >= 3 ? `${stem}:*` : clean;
  }).filter(Boolean).join(' | ');
}

/** Reciprocal rank fusion: each list is an array of ids, best first. Returns [{ id, score }] best first. */
function rrf(lists, k = 60) {
  const score = new Map();
  for (const list of lists) list.forEach((id, i) => score.set(id, (score.get(id) || 0) + 1 / (k + i + 1)));
  return [...score.entries()].map(([id, s]) => ({ id, score: s })).sort((a, b) => b.score - a.score || a.id - b.id);
}

/** The chunk text without its "File: ... | Folder: ..." line. */
const stripPrefix = (text) => String(text).replace(/^File: [^\n]*\n/, '');

function filters(args, params) {
  const where = [];
  if (args.kind) { params.push(String(args.kind).toLowerCase()); where.push(`f.kind = $${params.length}`); }
  if (args.vendor) { params.push(`%${args.vendor}%`); where.push(`(f.vendor ILIKE $${params.length} OR f.name ILIKE $${params.length})`); }
  if (args.folder) { params.push(`%${args.folder}%`); where.push(`f.path ILIKE $${params.length}`); }
  return where;
}

async function searchDocuments(actor, args = {}) {
  const words = searchWords(args.query);
  const limit = Math.min(Math.max(parseInt(args.limit, 10) || 8, 1), 15);
  if (!words.length) return { searched: [], hits: [], note: 'Nothing to search for' };
  const base = ["f.status = 'indexed'"];
  const params = [];
  base.push(accessSql(actor, params));
  base.push(...filters(args, params));
  const baseSql = base.join(' AND ');
  const at = params.length;

  const lists = [];
  const ts = tsQueryText(words);
  if (ts) {
    lists.push((await db.query(
      `SELECT c.id FROM knowledge_chunks c JOIN knowledge_files f ON f.file_id = c.file_id, to_tsquery('simple', $${at + 1}) q
        WHERE c.tsv @@ q AND ${baseSql} ORDER BY ts_rank_cd(c.tsv, q) DESC, c.id LIMIT 30`,
      [...params, ts]
    )).rows.map((r) => r.id));
  }
  // Words in the file name, folder or vendor ("KONE", "oxygen"): the file's first chunk.
  const likes = words.map((w) => `%${w}%`);
  lists.push((await db.query(
    `SELECT c.id FROM knowledge_files f JOIN knowledge_chunks c ON c.file_id = f.file_id AND c.chunk_no = 0
      WHERE ${baseSql} AND (f.name ILIKE ANY($${at + 1}::text[]) OR f.vendor ILIKE ANY($${at + 1}::text[]) OR f.path ILIKE ANY($${at + 1}::text[]))
      ORDER BY (SELECT COUNT(*) FROM unnest($${at + 1}::text[]) w WHERE f.name ILIKE w OR f.vendor ILIKE w OR f.path ILIKE w) DESC, f.modified_time DESC NULLS LAST LIMIT 15`,
    [...params, likes]
  )).rows.map((r) => r.id));
  let semantic = false;
  if (configured() && await hasVector()) {
    try {
      const [vec] = await embed([String(args.query).slice(0, 2000)], { purpose: 'answer' });
      lists.push((await db.query(
        `SELECT c.id FROM knowledge_chunks c JOIN knowledge_files f ON f.file_id = c.file_id
          WHERE c.embedding IS NOT NULL AND ${baseSql} ORDER BY c.embedding <=> $${at + 1}::vector LIMIT 30`,
        [...params, toVector(vec)]
      )).rows.map((r) => r.id));
      semantic = true;
    } catch (err) {
      console.error('[knowledge] vector search skipped:', err.message);
    }
  }

  const merged = rrf(lists);
  if (!merged.length) return { searched: words, hits: [], mode: semantic ? 'hybrid' : 'keywords' };
  const rows = (await db.query(
    `SELECT c.id, c.chunk_no, c.text, c.meta, f.file_id, f.name, f.path, f.kind, f.vendor, f.doc_date::text AS doc_date, f.modified_time, f.web_link
       FROM knowledge_chunks c JOIN knowledge_files f ON f.file_id = c.file_id WHERE c.id = ANY($1::bigint[])`,
    [merged.slice(0, 60).map((m) => m.id)]
  )).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const perFile = new Map();
  const hits = [];
  for (const m of merged) {
    const r = byId.get(m.id) || byId.get(String(m.id));
    if (!r) continue;
    const n = perFile.get(r.file_id) || 0;
    if (n >= 3) continue;
    perFile.set(r.file_id, n + 1);
    hits.push({
      file_id: r.file_id, file: r.name, path: r.path, kind: r.kind, vendor: r.vendor, date: r.doc_date || (r.modified_time ? new Date(r.modified_time).toISOString().slice(0, 10) : null),
      page: r.meta?.page ?? null, sheet: r.meta?.sheet ?? null, rows: r.meta?.rows ?? null,
      text: stripPrefix(r.text).slice(0, 1500), link: r.web_link,
    });
    if (hits.length >= limit) break;
  }
  return { searched: words, hits, mode: semantic ? 'hybrid' : 'keywords' };
}

module.exports = { searchDocuments, searchWords, tsQueryText, rrf, stripPrefix };

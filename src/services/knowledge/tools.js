/**
 * The three document tools shared by the text assistant (routes/assistant.js) and the voice assistant
 * (services/voice/tools.js): search_documents, open_document, list_documents. Every result only holds files the
 * asking person may see, and carries the Drive link of each file used.
 */
const db = require('../../db');
const { driveFromEnv } = require('../../utils/googleDrive');
const { knowledgeConfig } = require('./config');
const { accessSql, canSee } = require('./access');
const { searchDocuments, stripPrefix } = require('./search');
const { methodFor, skipReason, fetchBytes, extractText, readWithVision } = require('./extract');
const sync = require('./sync');

const fn = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const KIND_LIST = ['quotation', 'floor_plan', 'boq', 'report', 'agreement', 'photo', 'sheet', 'document', 'other'];
const FILTERS = {
  kind: { type: 'string', enum: KIND_LIST, description: 'type of document' },
  vendor: { type: 'string', description: 'company the document is from (KONE, Bharath, Alpine ...)' },
  folder: { type: 'string', description: 'words of the Drive folder path' },
};

const DOCUMENT_TOOLS = [
  fn('search_documents', 'Search the text of every company document in Google Drive (quotations, floor plans, BOQs, the bank report / DPR, equipment plans, agreements, notes) the person may see. Use it FIRST for any question about quotes, prices, vendors, floor plans, the BOQ or the bank report. Returns the best passages with the file name, folder, date, page or sheet and the Drive link.', {
    query: { type: 'string', description: 'the words to look for, e.g. "KONE lift quotation bed lift"' },
    ...FILTERS,
    limit: { type: 'integer', description: 'at most 15, default 8' },
  }, ['query']),
  fn('open_document', 'Read the whole stored text of ONE document (paged), for questions that need the full file, e.g. comparing every line of two quotes. Give the file_id from a search result, or the file name.', {
    file_id: { type: 'string' }, name: { type: 'string', description: 'file name or part of it' },
    page: { type: 'integer', description: 'only this PDF page' }, sheet: { type: 'string', description: 'only this sheet' },
    part: { type: 'integer', description: 'which part of a long document, from 1 (default 1)' },
  }),
  fn('list_documents', 'List the documents (name, date, link) the person may see, e.g. "what quotes do we have for lifts". Filters narrow it; newer_than / older_than take a number of days ("30") or a date YYYY-MM-DD and compare the document date (else the file date).', {
    ...FILTERS,
    newer_than: { type: 'string' }, older_than: { type: 'string' },
    words: { type: 'string', description: 'words in the file name' },
  }),
];
const DOCUMENT_NAMES = new Set(DOCUMENT_TOOLS.map((t) => t.function.name));

const MAX_PART_CHARS = 48000; // about 12k tokens

const driveLink = (r) => ({ file_id: r.file_id, name: r.name || r.file, link: r.web_link || r.link || null, kind: r.kind || null });

/** A day from "30" (days ago) or "YYYY-MM-DD". */
function dayFrom(value, today = new Date()) {
  const v = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const n = parseInt(v, 10);
  if (Number.isFinite(n) && n >= 0) { const d = new Date(today); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
  return null;
}

async function listDocuments(actor, args = {}, today = new Date()) {
  const params = [];
  const where = ["f.status = 'indexed'", accessSql(actor, params)];
  if (args.kind) { params.push(String(args.kind).toLowerCase()); where.push(`f.kind = $${params.length}`); }
  if (args.vendor) { params.push(`%${args.vendor}%`); where.push(`(f.vendor ILIKE $${params.length} OR f.name ILIKE $${params.length})`); }
  if (args.folder) { params.push(`%${args.folder}%`); where.push(`f.path ILIKE $${params.length}`); }
  if (args.words) { params.push(`%${String(args.words).trim()}%`); where.push(`(f.name ILIKE $${params.length} OR f.summary ILIKE $${params.length})`); }
  const newer = dayFrom(args.newer_than, today);
  const older = dayFrom(args.older_than, today);
  if (newer) { params.push(newer); where.push(`COALESCE(f.doc_date, f.modified_time::date) >= $${params.length}::date`); }
  if (older) { params.push(older); where.push(`COALESCE(f.doc_date, f.modified_time::date) < $${params.length}::date`); }
  const rows = (await db.query(
    `SELECT f.file_id, f.name, f.path, f.kind, f.vendor, f.doc_date::text AS doc_date, f.modified_time, f.web_link, f.summary
       FROM knowledge_files f WHERE ${where.join(' AND ')} ORDER BY COALESCE(f.doc_date, f.modified_time::date) DESC NULLS LAST, f.name LIMIT 50`,
    params
  )).rows;
  return {
    count: rows.length, note: rows.length === 50 ? 'Showing the first 50' : undefined,
    documents: rows.map((r) => ({
      file_id: r.file_id, file: r.name, path: r.path, kind: r.kind, vendor: r.vendor,
      date: r.doc_date || (r.modified_time ? new Date(r.modified_time).toISOString().slice(0, 10) : null),
      summary: r.summary ? r.summary.slice(0, 240) : null, link: r.web_link,
    })),
  };
}

async function findIndexed(actor, { file_id: fileId, name }) {
  const params = [];
  const where = ["f.status = 'indexed'", accessSql(actor, params)];
  if (fileId) { params.push(String(fileId)); where.push(`f.file_id = $${params.length}`); }
  else if (name) { params.push(`%${String(name).trim()}%`); where.push(`f.name ILIKE $${params.length}`); }
  else return [];
  return (await db.query(`SELECT f.* FROM knowledge_files f WHERE ${where.join(' AND ')} ORDER BY (f.name ILIKE $${params.length}) DESC, f.modified_time DESC NULLS LAST LIMIT 6`, params)).rows;
}

/** A file that is not indexed yet: read it from Drive now (same code as the sync), and queue it for indexing. */
async function readLive(actor, { file_id: fileId, name }) {
  const cfg = knowledgeConfig();
  const client = cfg.enabled ? driveFromEnv() : null;
  if (!client) return { error: 'The document library is not connected to Google Drive yet.' };
  const sources = (await db.query('SELECT * FROM knowledge_sources WHERE enabled')).rows.filter((s) => canSee(actor, s.business_id));
  if (!sources.length) return { error: 'No document folder is available to this person.' };
  let meta = null;
  try {
    if (fileId) meta = await client.getFile(fileId);
    else if (name) {
      const found = await client.searchByName(String(name).slice(0, 100));
      meta = found.find((f) => f.name.toLowerCase() === String(name).toLowerCase()) || found[0] || null;
    }
  } catch { meta = null; }
  if (!meta || meta.trashed) return { error: 'I could not find that file in the shared folders.' };
  let source = null;
  let path = '';
  const cache = new Map();
  for (const s of sources) {
    const place = await sync.ancestry(client, s, cache)(meta);
    if (place.inside) { source = s; path = place.path; break; }
  }
  if (!source) return { error: 'That file is not in the shared document folders.' };
  const file = { file_id: meta.id, name: meta.name, mime_type: meta.mimeType, path, size_bytes: meta.size ? Number(meta.size) : null };
  const maxBytes = cfg.maxFileMb * 1048576;
  const reason = skipReason(file, maxBytes);
  if (reason) return { error: `That file cannot be read: ${reason}` };
  const method = methodFor(file);
  const buffer = await fetchBytes(client, file, method, maxBytes);
  const read = await extractText(method, buffer, file);
  let segments = read.segments;
  if (read.hint === 'vision') segments = [...(await readWithVision(buffer, file, method === 'image' ? 'image' : 'pdf')).segments, ...segments];
  await sync.upsertFile(source, meta, path); // pending: the next sync run indexes it
  return { file: { ...file, web_link: meta.webViewLink }, segments, live: true };
}

function pickSegments(segments, args) {
  let list = segments;
  if (args.page) list = list.filter((s) => Number(s.meta?.page) === Number(args.page));
  if (args.sheet) list = list.filter((s) => String(s.meta?.sheet || '').toLowerCase() === String(args.sheet).toLowerCase());
  return list;
}

function partOf(text, part) {
  const parts = Math.max(1, Math.ceil(text.length / MAX_PART_CHARS));
  const n = Math.min(Math.max(parseInt(part, 10) || 1, 1), parts);
  return { text: text.slice((n - 1) * MAX_PART_CHARS, n * MAX_PART_CHARS), part: n, parts };
}

async function openDocument(actor, args = {}) {
  if (!args.file_id && !args.name) return { error: 'Give a file_id or a file name' };
  const found = await findIndexed(actor, args);
  const exact = found.filter((f) => !args.name || f.name.toLowerCase() === String(args.name).toLowerCase());
  if (found.length > 1 && !args.file_id && exact.length !== 1) {
    return { choices: found.map((f) => ({ file_id: f.file_id, file: f.name, path: f.path, link: f.web_link })), note: 'Several files match: pick one by file_id' };
  }
  const file = args.file_id ? found[0] : exact[0] || found[0];
  if (file) {
    const chunks = (await db.query('SELECT text, meta FROM knowledge_chunks WHERE file_id = $1 ORDER BY chunk_no', [file.file_id])).rows;
    const picked = pickSegments(chunks.map((c) => ({ text: stripPrefix(c.text), meta: c.meta })), args);
    const full = picked.map((c) => c.text).join('\n\n');
    return {
      file: { file_id: file.file_id, name: file.name, path: file.path, kind: file.kind, vendor: file.vendor, date: file.doc_date, link: file.web_link, summary: file.summary },
      ...partOf(full || '(nothing on that page or sheet)', args.part),
    };
  }
  const live = await readLive(actor, args);
  if (live.error) return { error: live.error };
  const text = pickSegments(live.segments, args).map((s) => s.text).join('\n\n');
  return {
    file: { file_id: live.file.file_id, name: live.file.name, path: live.file.path, link: live.file.web_link },
    note: 'Read from Drive just now; it is being added to the searchable library.',
    ...partOf(text || '(no text could be read)', args.part),
  };
}

/** Runs one document tool. `collect` receives the files used (for the "Sources" list on screen). */
async function runDocumentTool(actor, name, args = {}, collect) {
  const add = (rows) => { if (collect) rows.forEach((r) => { if (r.file_id && !collect.some((c) => c.file_id === r.file_id)) collect.push(driveLink(r)); }); };
  if (name === 'search_documents') {
    const out = await searchDocuments(actor, args);
    add(out.hits);
    return out;
  }
  if (name === 'list_documents') {
    const out = await listDocuments(actor, args);
    add(out.documents);
    return out;
  }
  if (name === 'open_document') {
    const out = await openDocument(actor, args);
    if (out.file) add([{ ...out.file, file_id: out.file.file_id }]);
    return out;
  }
  return { error: 'Unknown tool' };
}

/** The instruction both assistants get about documents. */
const DOCUMENT_RULES = 'DOCUMENTS: for questions about quotes, prices, vendors, floor plans, the BOQ, the bank report (DPR), equipment plans or agreements, call search_documents first (open_document when you need the whole file, list_documents for "what do we have"). '
  + 'Never invent a number: quote amounts exactly as the file says, with or without GST as written. Name the files you used (their names; the app shows the Drive links). '
  + 'If two files disagree, say so and give both. If nothing is found, say which words you searched. Use search_documents together with the task tools when a question needs both.';

module.exports = { DOCUMENT_TOOLS, DOCUMENT_NAMES, DOCUMENT_RULES, runDocumentTool, searchDocuments, listDocuments, openDocument, dayFrom, partOf };

/**
 * Local check of the Drive knowledge sync WITHOUT Google or OpenAI: a stand-in Drive API and a stand-in OpenAI API
 * (deterministic embeddings) serve a folder of sample files, and the real sync code runs against a LOCAL Postgres.
 *   DATABASE_URL=postgres://...local... npm run knowledge:check
 * Refuses a hosted database. Prints what it checked; exits 1 on the first failure.
 */
const http = require('http');
const crypto = require('crypto');
const assert = require('assert/strict');
const { zipSync, strToU8 } = require('fflate');

const MANAGED = ['render.com', 'supabase.co', 'supabase.com', 'railway.app', 'rlwy.net', 'neon.tech'];
if (!process.env.DATABASE_URL || MANAGED.some((h) => process.env.DATABASE_URL.includes(h))) {
  console.error('Set DATABASE_URL to a LOCAL Postgres (never a hosted one).');
  process.exit(1);
}

// ---- sample files -------------------------------------------------------------------------------------------------

function pdf(lines) {
  const body = lines.length ? `BT /F1 11 Tf 14 TL 40 740 Td ${lines.map((l) => `(${l.replace(/[()\\]/g, '')}) Tj T*`).join(' ')} ET` : '';
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${body.length}>>\nstream\n${body}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

function docx(paragraphs, table) {
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const tbl = `<w:tbl>${table.map((row) => `<w:tr>${row.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map(p).join('')}${tbl}</w:body></w:document>`),
  }));
}

function xlsx(sheets) {
  const strings = [];
  const si = (t) => { let i = strings.indexOf(t); if (i < 0) { strings.push(t); i = strings.length - 1; } return i; };
  const col = (n) => String.fromCharCode(65 + n);
  const sheetXml = (rows) => `<worksheet><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const files = {};
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows)); });
  files['xl/workbook.xml'] = strToU8(`<workbook><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`);
  files['xl/sharedStrings.xml'] = strToU8(`<sst>${strings.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>`);
  return Buffer.from(zipSync(files));
}

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FOLDER = 'application/vnd.google-apps.folder';

// ---- stand-in Drive ------------------------------------------------------------------------------------------------

const drive = { files: {}, log: [], downloads: [] };
const stamp = () => new Date().toISOString();
function put(id, name, mimeType, parents, content) {
  drive.files[id] = { id, name, mimeType, parents, modifiedTime: stamp(), md5Checksum: crypto.createHash('md5').update(content || id).digest('hex'), size: String(content ? content.length : 0), webViewLink: `https://drive.google.com/file/d/${id}/view`, trashed: false, content };
  drive.log.push(id);
}
const meta = (f) => { const { content, ...m } = f; return m; };

function driveServer(keyPublic) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (req.method === 'POST' && url.pathname === '/token') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const jwt = new URLSearchParams(raw).get('assertion') || '';
        const [h, c, sig] = jwt.split('.');
        const ok = crypto.createVerify('RSA-SHA256').update(`${h}.${c}`).verify(keyPublic, Buffer.from(sig || '', 'base64url'));
        const claims = ok ? JSON.parse(Buffer.from(c, 'base64url')) : {};
        if (!ok || claims.scope !== 'https://www.googleapis.com/auth/drive.readonly') return send(400, { error: 'bad_jwt' });
        return send(200, { access_token: 'tok', expires_in: 3600 });
      });
      return;
    }
    if (req.method !== 'GET') return send(405, { error: { message: 'read-only' } });
    if (req.headers.authorization !== 'Bearer tok') return send(401, {});
    const p = url.pathname;
    if (p === '/files') {
      const parent = /'([^']+)' in parents/.exec(url.searchParams.get('q') || '')?.[1];
      const word = /name contains '([^']+)'/.exec(url.searchParams.get('q') || '')?.[1];
      if (word) return send(200, { files: Object.values(drive.files).filter((f) => !f.trashed && f.mimeType !== FOLDER && f.name.toLowerCase().includes(word.toLowerCase())).map(meta) });
      return send(200, { files: Object.values(drive.files).filter((f) => !f.trashed && f.parents.includes(parent)).map(meta) });
    }
    if (p === '/changes/startPageToken') return send(200, { startPageToken: String(drive.log.length) });
    if (p === '/changes') {
      const from = Number(url.searchParams.get('pageToken'));
      const ids = [...new Set(drive.log.slice(from))];
      return send(200, { changes: ids.map((id) => ({ fileId: id, removed: false, file: meta(drive.files[id]) })), newStartPageToken: String(drive.log.length) });
    }
    const m = /^\/files\/([^/]+)(\/export)?$/.exec(p);
    if (m) {
      const f = drive.files[m[1]];
      if (!f) return send(404, { error: { message: 'File not found' } });
      if (url.searchParams.get('alt') === 'media' || m[2]) { drive.downloads.push(f.name); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': f.content.length }); return res.end(f.content); }
      return send(200, meta(f));
    }
    return send(404, { error: { message: 'unknown' } });
  });
}

// ---- stand-in OpenAI -----------------------------------------------------------------------------------------------

const openai = { calls: [], answerFrom: null };
function embedding(text) {
  const v = new Array(1536).fill(0);
  for (const w of String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) v[parseInt(crypto.createHash('md5').update(w).digest('hex').slice(0, 6), 16) % 1536] += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
const tokens = (s) => Math.ceil(String(s).length / 4);

function openaiServer() {
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url.endsWith('/embeddings')) {
        openai.calls.push('embed');
        return send({ data: body.input.map((t, index) => ({ index, embedding: embedding(t) })), usage: { prompt_tokens: body.input.reduce((n, t) => n + tokens(t), 0) } });
      }
      const sys = String(body.messages[0].content);
      const last = body.messages[body.messages.length - 1];
      const userText = typeof last.content === 'string' ? last.content : last.content.map((p) => p.text || '').join(' ');
      const reply = (obj) => send({ choices: [{ message: { role: 'assistant', content: JSON.stringify(obj) } }], usage: { prompt_tokens: tokens(sys + userText), completion_tokens: tokens(JSON.stringify(obj)) } });
      if (body.tools) { // the assistant: search first, then answer from what the search returned
        openai.calls.push('assistant');
        if (last.role === 'tool') {
          const out = JSON.parse(last.content);
          const hits = out.hits || out.documents || [];
          const names = [...new Set(hits.map((h) => h.file))];
          const text = hits[0] ? `${String(hits[0].text || hits[0].summary || '').split('\n').slice(0, 4).join(' ')}` : `Nothing found for: ${(out.searched || []).join(', ')}`;
          return send({ choices: [{ message: { role: 'assistant', content: `${text} (from ${names.join(', ') || 'no file'})` } }], usage: { prompt_tokens: 500, completion_tokens: 60 } });
        }
        const q = String(last.content);
        const call = /older than|what quotes|which quotations/i.test(q)
          ? { name: 'list_documents', args: { kind: 'quotation', older_than: '30' } }
          : { name: 'search_documents', args: { query: q } };
        return send({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }], usage: { prompt_tokens: 400, completion_tokens: 30 } });
      }
      if (sys.startsWith('You label documents')) {
        openai.calls.push('classify');
        const name = /File name: (.*)/.exec(userText)?.[1] || '';
        const kind = /quot/i.test(name) ? 'quotation' : /plan/i.test(name) ? 'floor_plan' : /boq|compar/i.test(name) ? 'boq' : /dpr|report/i.test(name) ? 'report' : 'document';
        const vendor = ['Bharath', 'Alpine', 'KONE', 'Siemens'].find((v) => name.includes(v)) || null;
        const date = /Date: (\d{4}-\d{2}-\d{2})/.exec(userText)?.[1] || null;
        return reply({ kind, vendor, doc_date: date, summary: `${name}: a ${kind}`, amounts: [] });
      }
      if (sys.startsWith('You read documents')) {
        openai.calls.push('vision');
        const name = /File name: (.*)/.exec(userText)?.[1] || '';
        if (/KONE/.test(name)) return reply({ kind: 'quotation', vendor: 'KONE', doc_date: '2026-09-01', amounts: ['Rs 38,50,000 + GST'], text: '| Item | Qty | Amount |\n| --- | --- | --- |\n| Passenger lift 13 persons | 2 | Rs 22,00,000 |\n| Bed lift 21 persons | 1 | Rs 16,50,000 |\nTotal Rs 38,50,000 + GST. The offer includes one bed lift.', summary: 'KONE quotation for 2 passenger lifts and 1 bed lift' });
        return reply({ kind: 'floor_plan', floor: '2', rooms: ['Ward A', 'Ward B', 'Nurses station'], counts: { 'AC units': 6, 'cassette AC': 4, 'split AC': 2 }, vendor: null, doc_date: null, amounts: [], text: 'FLOOR 2 PLAN. Ward A: 2 cassette AC. Ward B: 2 cassette AC. Nurses station: 2 split AC.', summary: 'Second floor plan with 6 air conditioners' });
      }
      return reply({});
    });
  });
}

// ---- the check ------------------------------------------------------------------------------------------------------

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const ok = (msg) => console.log(`  ok  ${msg}`);

(async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dSrv = driveServer(publicKey);
  const oSrv = openaiServer();
  const dPort = await listen(dSrv);
  const oPort = await listen(oSrv);
  Object.assign(process.env, {
    GOOGLE_DRIVE_SA_JSON: JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `http://127.0.0.1:${dPort}/token` }),
    GOOGLE_DRIVE_API_BASE: `http://127.0.0.1:${dPort}`, GOOGLE_DRIVE_TOKEN_URL: `http://127.0.0.1:${dPort}/token`,
    OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${oPort}/v1`, KNOWLEDGE_FOLDERS: 'ROOT', KNOWLEDGE_VISION_MAX_PER_RUN: '2', JWT_SECRET: 'fixture-secret',
  });
  const db = require('../db');
  const sync = require('../services/knowledge/sync');
  const { installUsageLog } = require('../services/knowledge/usage');
  const { DOCUMENT_NAMES, runDocumentTool } = require('../services/knowledge/tools');
  const { loadActor } = require('../utils/org');
  const { hasVector } = require('../services/knowledge/vector');
  installUsageLog();
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const status = async () => Object.fromEntries((await q('SELECT name, status, chunk_count, indexed_at FROM knowledge_files')).map((r) => [r.name, r]));
  console.log(`pgvector in this database: ${await hasVector()}`);

  await q('DELETE FROM knowledge_files; DELETE FROM knowledge_sources; DELETE FROM knowledge_runs; DELETE FROM ai_usage');
  put('ROOT', 'Hospital Related', FOLDER, ['top']);
  put('QUOTES', 'Quotes', FOLDER, ['ROOT']);
  put('DPR', 'DPR Related', FOLDER, ['ROOT']);
  put('PLANS', 'Plans', FOLDER, ['ROOT']);
  put('OUT', 'Somebody private', FOLDER, ['elsewhere']);
  put('f1', 'Bharath Oxygen Quote.pdf', PDF, ['QUOTES'], pdf(['Bharath Gas Systems - Quotation', 'Date: 2026-11-02', 'Medical oxygen pipeline, 40 outlets', 'Total Rs 7,57,088 incl GST', 'Rate per outlet Rs 18,927 incl GST']));
  put('f2', 'Alpine Oxygen Quote.docx', DOCX, ['QUOTES'], docx(['Alpine Medical Gas - Quotation', 'Date: 2026-10-05'], [['Item', 'Outlets', 'Amount'], ['Oxygen pipeline', '40', 'Rs 8,10,000 + GST']]));
  put('f3', 'KONE Lift Quotation (scan).pdf', PDF, ['QUOTES'], pdf([]));
  put('f4', 'Oxygen Comparison.xlsx', XLSX, ['DPR'], xlsx([{ name: 'Comparison', rows: [['Vendor', 'Total', 'Outlets', 'Per outlet'], ['Bharath', 757088, 40, 18927], ['Alpine', 810000, 40, 20250]] }, { name: 'Notes', rows: [['Note'], ['Bharath is cheaper per outlet']] }]));
  put('f5', 'Bank Report DPR.pdf', PDF, ['DPR'], pdf(['Detailed Project Report', 'Total project cost Rs 48.5 crore', 'Civil works Rs 21 crore', 'Medical equipment Rs 17 crore', 'MEP and interiors Rs 10.5 crore']));
  put('f6', 'Floor 2 AC Plan.jpg', 'image/jpeg', ['PLANS'], Buffer.from('fake-jpeg-bytes-floor-2'));
  put('f7', 'Site photo 1.jpg', 'image/jpeg', ['PLANS'], Buffer.from('photo-1'));
  put('f8', 'Site photo 2.jpg', 'image/jpeg', ['PLANS'], Buffer.from('photo-2'));
  put('f9', 'drawing.dwg', 'application/acad', ['PLANS'], Buffer.from('dwg'));
  put('f10', 'Siemens Fire Alarm Quote.pdf', PDF, ['QUOTES'], pdf(['Siemens Fire Alarm - Quotation', `Date: ${day(-5)}`, 'Addressable fire alarm system Rs 9,40,000 + GST']));
  put('p1', 'Personal.pdf', PDF, ['OUT'], pdf(['not for the library']));

  // 1. first run: the whole tree, vision capped at 2 per run
  console.log('\nRun 1: first sync');
  let r = await sync.runSync({ trigger: 'fixture' });
  let s = await status();
  console.log(`  ${JSON.stringify(r)}`);
  for (const n of ['Bharath Oxygen Quote.pdf', 'Alpine Oxygen Quote.docx', 'Oxygen Comparison.xlsx', 'Bank Report DPR.pdf', 'Siemens Fire Alarm Quote.pdf']) {
    assert.equal(s[n].status, 'indexed', `${n} is ${s[n]?.status}`); assert.ok(s[n].chunk_count > 0, `${n} has chunks`);
  }
  assert.equal(s['drawing.dwg'].status, 'skipped');
  assert.equal(s['Personal.pdf'], undefined, 'a file outside the folders is not listed');
  const needVision = ['Floor 2 AC Plan.jpg', 'Site photo 1.jpg', 'Site photo 2.jpg', 'KONE Lift Quotation (scan).pdf'];
  assert.equal(needVision.filter((n) => s[n].status === 'indexed').length, 2, 'only 2 pictures / scans are read per run');
  assert.equal(needVision.filter((n) => s[n].status === 'pending').length, 2, 'the others wait');
  assert.equal(r.deferred, 2);
  ok('every file ends indexed with chunks, .dwg skipped, outside file ignored, vision capped (2 per run, rest deferred)');
  if (await hasVector()) assert.ok((await q('SELECT count(*)::int n FROM knowledge_chunks WHERE embedding IS NOT NULL'))[0].n > 0, 'chunks have embeddings');

  // 2. later runs index the rest of the pictures, then nothing
  console.log('Run 2 and 3: the pictures that waited, then nothing new');
  r = await sync.runSync({ trigger: 'fixture' });
  assert.equal(r.files_indexed, 2, 'the two waiting pictures / scans'); assert.equal(r.deferred, 0);
  s = await status();
  for (const n of ['Floor 2 AC Plan.jpg', 'Site photo 1.jpg', 'Site photo 2.jpg', 'KONE Lift Quotation (scan).pdf']) assert.equal(s[n].status, 'indexed', n);
  const downloadsBefore = drive.downloads.length;
  r = await sync.runSync({ trigger: 'fixture' });
  assert.equal(r.files_indexed, 0); assert.equal(drive.downloads.length, downloadsBefore, 'nothing downloaded');
  ok('a second run indexes nothing and downloads nothing');

  // 3. change one file -> only that file again
  console.log('Change one file');
  const before = await status();
  await new Promise((x) => setTimeout(x, 30));
  put('f4', 'Oxygen Comparison.xlsx', XLSX, ['DPR'], xlsx([{ name: 'Comparison', rows: [['Vendor', 'Total', 'Outlets', 'Per outlet'], ['Bharath', 757088, 40, 18927], ['Alpine', 800000, 40, 20000]] }]));
  drive.downloads.length = 0;
  r = await sync.runSync({ trigger: 'fixture' });
  s = await status();
  assert.equal(r.files_indexed, 1); assert.deepEqual(drive.downloads, ['Oxygen Comparison.xlsx']);
  assert.ok(new Date(s['Oxygen Comparison.xlsx'].indexed_at) > new Date(before['Oxygen Comparison.xlsx'].indexed_at));
  assert.equal(String(s['Bharath Oxygen Quote.pdf'].indexed_at), String(before['Bharath Oxygen Quote.pdf'].indexed_at));
  assert.equal((await q("SELECT count(*)::int n FROM knowledge_chunks WHERE text LIKE '%Notes%'"))[0].n, 0, 'the removed sheet is gone from the index');
  ok('only the changed file was read again; its old chunks were replaced');

  // 4. trash one, move one out of the folders
  console.log('Remove one, move one out');
  drive.files.f2.trashed = true; drive.log.push('f2');
  drive.files.f5.parents = ['OUT']; drive.files.f5.modifiedTime = stamp(); drive.log.push('f5');
  r = await sync.runSync({ trigger: 'fixture' });
  s = await status();
  assert.equal(s['Alpine Oxygen Quote.docx'].status, 'deleted'); assert.equal(s['Bank Report DPR.pdf'].status, 'deleted');
  assert.equal((await q("SELECT count(*)::int n FROM knowledge_chunks c JOIN knowledge_files f USING (file_id) WHERE f.status = 'deleted'"))[0].n, 0);
  ok('a trashed file and a file moved out of the folders are marked deleted and lose their chunks');
  drive.files.f5.parents = ['DPR']; drive.files.f5.modifiedTime = stamp(); drive.log.push('f5'); drive.files.f2.trashed = false; drive.files.f2.modifiedTime = stamp(); drive.log.push('f2');
  await sync.runSync({ trigger: 'fixture' });
  s = await status();
  assert.equal(s['Bank Report DPR.pdf'].status, 'indexed'); assert.equal(s['Alpine Oxygen Quote.docx'].status, 'indexed');
  ok('files that come back are indexed again');

  // 5. a failing file never stops the run, and is retried at most 3 times
  console.log('A failing file');
  put('bad', 'Broken.pdf', PDF, ['QUOTES'], Buffer.from('this is not a pdf at all'));
  for (let i = 0; i < 4; i += 1) r = await sync.runSync({ trigger: 'fixture' });
  const bad = (await q("SELECT status, tries, error FROM knowledge_files WHERE name = 'Broken.pdf'"))[0];
  assert.equal(bad.status, 'failed'); assert.equal(bad.tries, 3); assert.ok(bad.error);
  assert.equal((await status())['Bharath Oxygen Quote.pdf'].status, 'indexed');
  ok(`Broken.pdf failed ${bad.tries} times (${bad.error.slice(0, 50)}) and was left alone; the others were not affected`);

  // 6. who can see what, and the five questions
  console.log('\nWho can see what');
  const member = await loadActor(10); const outsider = await loadActor(12); const leader = await loadActor(5);
  const hospital = (await q("SELECT id FROM businesses WHERE name ILIKE '%health%care%' LIMIT 1"))[0].id;
  await q('INSERT INTO user_businesses (user_id, business_id, designation) VALUES (10, $1, $2) ON CONFLICT DO NOTHING', [hospital, 'member']);
  await q('DELETE FROM user_businesses WHERE user_id = 12 AND business_id = $1', [hospital]);
  const memberNow = await (async () => { const a = await new Promise((x) => setTimeout(x, 5100)).then(() => loadActor(10)); return a; })();
  const find = (actor, query) => runDocumentTool(actor, 'search_documents', { query });
  assert.ok((await find(memberNow, 'KONE lifts')).hits.length > 0);
  assert.equal((await find(outsider, 'KONE lifts')).hits.length, 0);
  assert.ok((await find(leader, 'KONE lifts')).hits.length > 0);
  assert.equal((await runDocumentTool(outsider, 'list_documents', {})).count, 0);
  assert.equal((await runDocumentTool(outsider, 'open_document', { name: 'KONE' })).error !== undefined, true);
  ok(`hospital member and leader find the KONE quote; a person outside the hospital business gets nothing (search, list, open) [pgvector: ${await hasVector()}]`);

  console.log('\nThe five questions (retrieval, on the fixtures)');
  const names = (o) => [...new Set((o.hits || o.documents).map((h) => h.file))];
  let o = await find(memberNow, 'Which oxygen pipeline quote is cheaper per outlet, Bharath or Alpine?');
  console.log('  a.', names(o).join(' | '));
  assert.ok(names(o).includes('Bharath Oxygen Quote.pdf') && names(o).includes('Alpine Oxygen Quote.docx') && names(o).includes('Oxygen Comparison.xlsx'));
  o = await find(memberNow, 'How many AC units are on floor 2 and what types?');
  console.log('  b.', names(o).join(' | '));
  assert.equal(names(o)[0], 'Floor 2 AC Plan.jpg'); assert.ok(o.hits[0].text.includes('AC units 6') || o.hits[0].text.includes('cassette'));
  o = await find(memberNow, 'What did KONE quote for the lifts and does it include a bed lift?');
  console.log('  c.', names(o).join(' | '));
  assert.equal(names(o)[0], 'KONE Lift Quotation (scan).pdf'); assert.ok(o.hits.some((h) => h.text.includes('Rs 38,50,000 + GST') && h.text.includes('bed lift')));
  o = await runDocumentTool(memberNow, 'list_documents', { kind: 'quotation', older_than: '30' });
  console.log('  d.', o.documents.map((d) => `${d.file} (${d.date})`).join(' | '));
  assert.ok(o.documents.every((d) => d.date < day(-30)) && !names(o).includes('Siemens Fire Alarm Quote.pdf') && names(o).includes('KONE Lift Quotation (scan).pdf'));
  o = await find(memberNow, 'What is the total project cost in the bank report and how is it split?');
  console.log('  e.', names(o).join(' | '));
  assert.equal(names(o)[0], 'Bank Report DPR.pdf'); assert.ok(o.hits[0].text.includes('Rs 48.5 crore'));
  ok('each question finds the right files with the exact numbers');

  // open_document: stored text, page filter, and a live read of a file that is not indexed yet
  const opened = await runDocumentTool(memberNow, 'open_document', { name: 'Oxygen Comparison' });
  assert.ok(opened.text.includes('| Bharath | 757088 | 40 | 18927 |'));
  put('f11', 'New Lift Quote.pdf', PDF, ['QUOTES'], pdf(['Schindler lift quotation', 'Total Rs 41,00,000 + GST']));
  const live = await runDocumentTool(memberNow, 'open_document', { name: 'New Lift Quote.pdf' });
  assert.ok(live.text, JSON.stringify(live).slice(0, 300));
  assert.ok(live.text.includes('Rs 41,00,000 + GST') && live.note.includes('just now'));
  assert.equal((await status())['New Lift Quote.pdf'].status, 'pending');
  await sync.runSync({ trigger: 'fixture' });
  assert.equal((await status())['New Lift Quote.pdf'].status, 'indexed');
  ok('open_document returns stored text; a file not yet indexed is read live from Drive, queued, and indexed by the next run');

  // 7. the assistant route end to end (stand-in model: searches, then answers from the result)
  console.log('\nThe assistant route');
  const express = require('express'); const jwt = require('jsonwebtoken');
  const app = express(); app.use(express.json()); app.use('/api/assistant', require('../routes/assistant')); app.use('/api/knowledge', require('../routes/knowledge'));
  const aPort = await listen(http.createServer(app));
  const tok = (id) => jwt.sign({ id }, process.env.JWT_SECRET);
  const ask = async (id, text) => (await fetch(`http://127.0.0.1:${aPort}/api/assistant/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok(id)}` }, body: JSON.stringify({ messages: [{ role: 'user', content: text }] }) })).json();
  let a = await ask(10, 'What did KONE quote for the lifts and does it include a bed lift?');
  assert.ok(a.reply.includes('KONE') && a.sources.some((x) => x.name === 'KONE Lift Quotation (scan).pdf' && x.link.startsWith('https://drive.google.com/')));
  console.log(`  reply: ${a.reply.slice(0, 140)}…\n  sources: ${a.sources.map((x) => x.name).join(', ')}`);
  a = await ask(12, 'What did KONE quote for the lifts?');
  assert.ok(a.sources.length === 0 && /Nothing found/.test(a.reply), 'an outsider is told nothing was found, with the words searched');
  const adminGet = async (id, path, method = 'GET') => fetch(`http://127.0.0.1:${aPort}/api/knowledge${path}`, { method, headers: { authorization: `Bearer ${tok(id)}` } });
  assert.equal((await adminGet(12, '/status')).status, 403);
  const st = await (await adminGet(5, '/status')).json();
  assert.equal(st.files.indexed >= 8, true); assert.ok(st.table_sizes.length >= 4); assert.ok(st.this_month.cost_usd >= 0);
  const getAs = (id, path) => fetch(`http://127.0.0.1:${aPort}/api/knowledge${path}`, { headers: { authorization: `Bearer ${tok(id)}` } });
  let v = await getAs(10, '/files/f1/content');
  assert.equal(v.status, 200); assert.equal(v.headers.get('content-type'), 'application/pdf'); assert.ok((await v.text()).startsWith('%PDF'));
  assert.equal((await getAs(12, '/files/f1/content')).status, 404, 'a person outside the business cannot open it');
  assert.equal((await getAs(10, '/files/f4/content')).status, 415, 'Excel opens as text');
  v = await (await getAs(10, '/files/f4/text')).json();
  assert.ok(v.text.includes('| Bharath | 757088 | 40 | 18927 |'));
  assert.equal((await getAs(12, '/files/f4/text')).status, 404);
  assert.equal((await getAs(10, '/status')).status, 403, 'status stays administrators only');
  ok('files open inside the app: PDF bytes for a member, 404 for an outsider, text for Excel');
  ok('assistant answers with Drive links as sources; an outsider gets nothing; the status endpoint is for administrators only');

  // 8. cost
  const spend = await q("SELECT purpose, SUM(tokens_in)::int tin, SUM(tokens_out)::int tout, ROUND(SUM(cost_usd)::numeric, 6)::float cost FROM ai_usage GROUP BY purpose ORDER BY purpose");
  console.log('\nTokens and estimated cost of the fixture sync (stand-in token counts: 4 characters = 1 token; default prices)');
  console.table(spend);
  const files = await q("SELECT count(*)::int files, sum(chunk_count)::int chunks, sum(extracted_chars)::int chars FROM knowledge_files WHERE status = 'indexed'");
  console.log('  library:', files[0]);
  const sizes = await q("SELECT relname, pg_size_pretty(pg_total_relation_size(c.oid)) size FROM pg_class c WHERE relname IN ('knowledge_files','knowledge_chunks') AND relkind = 'r'");
  console.log('  table sizes:', sizes.map((x) => `${x.relname} ${x.size}`).join(', '));
  console.log('\nAll checks passed.');
  // For a look in the app: KNOWLEDGE_FIXTURE_KEEP=/path/to/file keeps the stand-in servers running and writes the
  // settings a local backend needs (GOOGLE_DRIVE_*, OPENAI_*) to that file.
  if (process.env.KNOWLEDGE_FIXTURE_KEEP) {
    require('fs').writeFileSync(process.env.KNOWLEDGE_FIXTURE_KEEP, JSON.stringify({ GOOGLE_DRIVE_SA_JSON: process.env.GOOGLE_DRIVE_SA_JSON, GOOGLE_DRIVE_API_BASE: process.env.GOOGLE_DRIVE_API_BASE, GOOGLE_DRIVE_TOKEN_URL: process.env.GOOGLE_DRIVE_TOKEN_URL, OPENAI_BASE_URL: process.env.OPENAI_BASE_URL }));
    console.log('Stand-in servers kept running.');
    return;
  }
  process.exit(0);
})().catch((err) => { console.error('\nFAILED:', err.stack || err); process.exit(1); });

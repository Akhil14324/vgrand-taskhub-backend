/**
 * A small .xlsx reader (zip + XML, no spreadsheet library): every sheet's cells as rows of text, cached values read
 * as stored; a formula with no cached value is kept as its formula text ("=SUM(B2:B9)"); date-formatted cells become
 * YYYY-MM-DD. Then sheets are cut into Markdown blocks of about 40 rows with the header row repeated.
 */
const { unzipSync, strFromU8 } = require('fflate');

const decode = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');

const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? decode(m[1]) : ''; };
const textOf = (xml) => [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const pad = (n) => String(n).padStart(2, '0');

/** Which cell styles (index into cellXfs) are dates. */
function dateStyles(stylesXml) {
  const custom = new Map([...stylesXml.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [attr(m[0], 'numFmtId'), attr(m[0], 'formatCode')]));
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] || '';
  const out = new Set();
  [...cellXfs.matchAll(/<xf\b[^>]*>/g)].forEach((m, i) => {
    const id = attr(m[0], 'numFmtId');
    const code = custom.get(id);
    if (code ? /[ymd]/i.test(code.replace(/\[[^\]]*\]|"[^"]*"|\\./g, '')) && !/[#0]/.test(code.replace(/\[[^\]]*\]|"[^"]*"|\\./g, '')) : BUILTIN_DATES.has(Number(id))) out.add(i);
  });
  return out;
}

function excelDay(n) {
  const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const cleanNumber = (v) => (/^-?\d+\.\d{9,}$/.test(v) ? String(Number(Number(v).toPrecision(12))) : v);

/** The sheets of a workbook: [{ name, rows: string[][] }]. Hidden sheets are left out. */
function readWorkbook(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const get = (p) => (files[p] ? strFromU8(files[p]) : '');
  const workbook = get('xl/workbook.xml');
  if (!workbook) throw new Error('This is not an .xlsx workbook');
  const rels = new Map([...get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const shared = [...get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const dates = dateStyles(get('xl/styles.xml'));
  const sheets = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    if (/state="(hidden|veryHidden)"/.test(m[0])) continue;
    const target = rels.get(attr(m[0], 'r:id')) || '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const xml = get(path);
    if (!xml) continue;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNo = Number(attr(rm[1], 'r')) || rows.length + 1;
      const cells = [];
      for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = cm[1];
        const body = cm[2] || '';
        const type = attr(tag, 't');
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
        let value = '';
        if (type === 'inlineStr') value = textOf(body);
        else if (v !== undefined) {
          const raw = decode(v);
          if (type === 's') value = shared[Number(raw)] ?? '';
          else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'str' || type === 'e') value = raw;
          else if (dates.has(Number(attr(tag, 's') || -1)) && Number(raw) > 0) value = excelDay(Number(raw));
          else value = cleanNumber(raw);
        } else if (f) value = `=${decode(f)}`;
        cells[colIndex(attr(tag, 'r') || 'A')] = value.replace(/\s+/g, ' ').trim();
      }
      for (let i = 0; i < cells.length; i += 1) if (cells[i] === undefined) cells[i] = '';
      rows[rowNo - 1] = cells;
    }
    for (let i = 0; i < rows.length; i += 1) if (!rows[i]) rows[i] = [];
    sheets.push({ name: attr(m[0], 'name'), rows });
  }
  return sheets;
}

const esc = (c) => String(c ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const mdRow = (cells, width) => `| ${Array.from({ length: width }, (_, i) => esc(cells[i])).join(' | ')} |`;

/**
 * One sheet as Markdown blocks of about `rowsPerBlock` rows, each with the sheet name and the header row (the first
 * non-empty row) repeated. Returns [{ text, meta: { sheet, rows: 'a-b' } }].
 */
function sheetBlocks(sheet, { rowsPerBlock = 40 } = {}) {
  const numbered = sheet.rows.map((cells, i) => ({ no: i + 1, cells })).filter((r) => r.cells.some((c) => c !== ''));
  if (!numbered.length) return [];
  const width = Math.max(...numbered.map((r) => {
    let last = r.cells.length;
    while (last > 0 && r.cells[last - 1] === '') last -= 1;
    return last;
  }), 1);
  const header = numbered[0];
  const body = numbered.slice(1);
  const out = [];
  const make = (slice) => {
    const first = slice[0]?.no ?? header.no;
    const last = slice[slice.length - 1]?.no ?? header.no;
    const lines = [`Sheet: ${sheet.name} (rows ${first}-${last})`, mdRow(header.cells, width), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...slice.map((r) => mdRow(r.cells, width))];
    out.push({ text: lines.join('\n'), meta: { sheet: sheet.name, rows: `${first}-${last}` } });
  };
  if (!body.length) make([header]);
  for (let i = 0; i < body.length; i += rowsPerBlock) make(body.slice(i, i + rowsPerBlock));
  return out;
}

module.exports = { readWorkbook, sheetBlocks };

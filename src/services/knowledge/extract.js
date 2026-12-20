/**
 * Turning one Drive file into text segments, once per version. A segment is { text, meta } (a page, a block of sheet
 * rows, a transcription). Pictures and scans go to OpenAI vision (capped per run by the caller).
 */
const mammoth = require('mammoth');
const { visionJSON, fileJSON } = require('../../utils/openai');
const { readWorkbook, sheetBlocks } = require('./xlsx');
const drive = require('../../utils/googleDrive');

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv)$/i;
const FLOOR_HINT = /\b(floor|layout|plan|drawing|elevation|section|site)\b/i;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** How a file is read: 'pdf' | 'xlsx' | 'docx' | 'text' | 'image' | 'gdoc' | 'gsheet' | 'gslides', or null (skipped). */
function methodFor(file) {
  const mime = String(file.mime_type || file.mimeType || '');
  const name = String(file.name || '');
  if (mime === drive.GOOGLE_DOC) return 'gdoc';
  if (mime === drive.GOOGLE_SHEET) return 'gsheet';
  if (mime === drive.GOOGLE_SLIDES) return 'gslides';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (mime === drive.XLSX || /\.xlsx$/i.test(name)) return 'xlsx';
  if (mime === DOCX || /\.docx$/i.test(name)) return 'docx';
  if (IMAGE_MIMES.has(mime) || /\.(jpe?g|png|webp)$/i.test(name)) return 'image';
  if (mime.startsWith('text/') || TEXT_EXT.test(name)) return 'text';
  return null;
}

/** Why a file is not read at all, or null. */
function skipReason(file, maxBytes) {
  if (!methodFor(file)) return `Not a type that is read (${file.mime_type || file.mimeType || 'unknown'})`;
  const size = Number(file.size_bytes ?? file.size);
  if (size > maxBytes) return `Bigger than ${Math.round(maxBytes / 1048576)} MB`;
  return null;
}

/** The bytes of a file: a download, or an export for Google Docs / Sheets / Slides. */
function fetchBytes(client, file, method, maxBytes) {
  const id = file.file_id || file.id;
  if (method === 'gdoc' || method === 'gslides') return client.exportFile(id, 'text/plain', { maxBytes });
  if (method === 'gsheet') return client.exportFile(id, drive.XLSX, { maxBytes });
  return client.download(id, { maxBytes });
}

function htmlToText(html) {
  return String(html)
    .replace(/<(td|th)\b[^>]*>\s*<p>/gi, '<$1>').replace(/<\/p>\s*<\/(td|th)>/gi, '</$1>')
    .replace(/<\/(td|th)>\s*/gi, ' | ').replace(/<tr\b[^>]*>/gi, '\n| ').replace(/<\/tr>/gi, '')
    .replace(/<\/(p|h[1-6]|li|div|table)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .split('\n').map((l) => (l.startsWith('| ') ? l.replace(/\s*\|\s*$/, ' |') : l)).join('\n')
    .trim();
}

/** Markdown table rules after the first row of each run of table rows, so the chunker can repeat the header. */
function withTableRules(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i]);
    if (lines[i].startsWith('|') && !(lines[i - 1] || '').startsWith('|') && (lines[i + 1] || '').startsWith('|')) {
      out.push(`| ${lines[i].split('|').slice(1, -1).map(() => '---').join(' | ')} |`);
    }
  }
  return out.join('\n');
}

async function readPdf(buffer) {
  const pdfParse = require('pdf-parse/lib/pdf-parse.js');
  const pages = [];
  // A plain Uint8Array: with a Node Buffer the bundled pdf.js fails on Node 22 ("bad XRef entry") for every PDF.
  await pdfParse(new Uint8Array(buffer), {
    pagerender: (page) => page.getTextContent({ normalizeWhitespace: true }).then((c) => {
      let y;
      let text = '';
      for (const item of c.items) {
        if (y !== undefined && Math.abs(y - item.transform[5]) > 2) text += '\n';
        else if (text && !text.endsWith('\n') && !text.endsWith(' ')) text += ' ';
        text += item.str;
        y = item.transform[5];
      }
      pages.push(text.trim());
      return text;
    }),
  });
  return pages;
}

/**
 * Reads the text of a file's bytes. Returns { segments, scanned, hint }:
 *  scanned: a PDF whose pages have almost no text (a scan or a photo of a quote): it needs vision.
 *  hint:    'floor_plan' when a PDF has little text and looks like a drawing: vision reads it too.
 */
async function extractText(method, buffer, file) {
  if (method === 'pdf') {
    const pages = await readPdf(buffer);
    const segments = pages.map((text, i) => ({ text, meta: { page: i + 1 } })).filter((s) => s.text.length > 0);
    const chars = pages.reduce((n, p) => n + p.length, 0);
    const thin = pages.filter((p) => p.length < 40).length;
    const scanned = pages.length > 0 && thin / pages.length >= 0.5;
    const looksLikePlan = FLOOR_HINT.test(`${file.name || ''} ${file.path || ''}`) && chars / Math.max(1, pages.length) < 400;
    return { segments, scanned, hint: scanned || looksLikePlan ? 'vision' : null, pages: pages.length };
  }
  if (method === 'xlsx' || method === 'gsheet') {
    const segments = readWorkbook(buffer).flatMap((sheet) => sheetBlocks(sheet));
    return { segments, scanned: false, hint: null };
  }
  if (method === 'docx') {
    const { value } = await mammoth.convertToHtml({ buffer });
    return { segments: [{ text: withTableRules(htmlToText(value)), meta: {} }], scanned: false, hint: null };
  }
  if (method === 'text' || method === 'gdoc' || method === 'gslides') {
    return { segments: [{ text: buffer.toString('utf8').replace(/^\uFEFF/, ''), meta: {} }], scanned: false, hint: null };
  }
  if (method === 'image') return { segments: [], scanned: false, hint: 'vision' };
  return { segments: [], scanned: false, hint: null };
}

const VISION_SYSTEM = 'You read documents for a company building a hospital in India: quotations, floor plans, drawings, BOQs, brochures, site photos. '
  + 'Answer with a JSON object only: {"kind": "quotation|floor_plan|boq|report|agreement|photo|sheet|document|other", "floor": "which floor or level, or null", '
  + '"rooms": ["room names written on a plan"], "counts": {"what is counted (beds, AC units, gas outlets, lifts ...)": number}, '
  + '"vendor": "company the document is from, or null", "doc_date": "YYYY-MM-DD or null", "amounts": ["amounts exactly as written, with GST wording"], '
  + '"text": "a faithful transcription of ALL the text: tables as Markdown tables, every number and unit exactly as written, nothing invented, nothing skipped", '
  + '"summary": "one paragraph of what it shows"}. '
  + 'Count only what you can actually see; when you cannot be sure of a count, leave it out. Never guess a number.';

/** Vision for a picture or a PDF. Returns { segments, info } where info = { kind, vendor, doc_date, summary, amounts, floor }. */
async function readWithVision(buffer, file, method) {
  const user = `File name: ${file.name}\nFolder: ${file.path || ''}\nRead this ${method === 'image' ? 'picture' : 'document'}.`;
  let raw;
  if (method === 'image') {
    if (buffer.length > MAX_IMAGE_BYTES) throw Object.assign(new Error('Picture is too big to read'), { skip: true });
    const mime = /\.png$/i.test(file.name) ? 'image/png' : /\.webp$/i.test(file.name) ? 'image/webp' : (file.mime_type || 'image/jpeg');
    raw = await visionJSON({ system: VISION_SYSTEM, user, imageUrl: `data:${mime};base64,${buffer.toString('base64')}`, maxTokens: 6000, purpose: 'vision' });
  } else {
    raw = await fileJSON({ system: VISION_SYSTEM, user, fileName: file.name || 'document.pdf', fileDataUrl: `data:application/pdf;base64,${buffer.toString('base64')}`, purpose: 'vision' });
  }
  const counts = raw.counts && typeof raw.counts === 'object' ? Object.entries(raw.counts).filter(([, n]) => Number.isFinite(Number(n))) : [];
  const facts = [
    raw.floor ? `Floor: ${raw.floor}` : '',
    Array.isArray(raw.rooms) && raw.rooms.length ? `Rooms: ${raw.rooms.slice(0, 80).join(', ')}` : '',
    counts.length ? `Counts: ${counts.map(([k, n]) => `${k} ${n}`).join('; ')}` : '',
    raw.summary ? `Summary: ${raw.summary}` : '',
  ].filter(Boolean).join('\n');
  const meta = { vision: true, ...(raw.floor ? { floor: String(raw.floor) } : {}) };
  const segments = [
    ...(facts ? [{ text: facts, meta }] : []),
    ...(raw.text ? [{ text: String(raw.text), meta }] : []),
  ];
  return { segments, info: raw };
}

module.exports = { readPdf, methodFor, skipReason, fetchBytes, extractText, readWithVision, htmlToText, withTableRules, IMAGE_MIMES };

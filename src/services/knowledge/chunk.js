/**
 * Splitting extracted text into chunks of about 800 tokens with 100 tokens of overlap (1 token ~ 4 characters).
 * A table row (a line starting with "|") is never split: a chunk that continues a table starts with the table's
 * header rows again, so every chunk reads on its own. Every chunk starts with the "File: ... | Folder: ..." line so
 * keyword search and the model both see where it came from.
 */
const CHARS_PER_TOKEN = 4;
const estimateTokens = (s) => Math.ceil(String(s || '').length / CHARS_PER_TOKEN);

const isRow = (line) => line.trimStart().startsWith('|');
const isRule = (line) => /^\s*\|\s*:?-{2,}/.test(line);

/** "File: <name> | Folder: <path> | Vendor: <vendor> | Date: <date>" */
function chunkPrefix({ name, path, vendor, date }) {
  return `File: ${name || ''} | Folder: ${path || ''} | Vendor: ${vendor || 'unknown'} | Date: ${date || 'unknown'}`;
}

/** A line longer than the budget (prose, not a table row) cut at sentence ends or spaces. */
function splitLong(line, max) {
  if (line.length <= max || isRow(line)) return [line];
  const parts = [];
  let rest = line;
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf('. ', max), rest.lastIndexOf('; ', max));
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.3) cut = max;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The header of the table a line belongs to: the row before a "| --- |" rule and the rule itself. */
function tableHeader(lines) {
  for (let i = 1; i < lines.length; i += 1) if (isRule(lines[i]) && isRow(lines[i - 1])) return [lines[i - 1], lines[i]];
  return null;
}

/**
 * segments: [{ text, meta }] (a page, a block of sheet rows ...). Returns [{ text, meta }] with the prefix on each.
 * Chunks never cross a segment, so page and sheet meta stay true.
 */
function chunkSegments(segments, { prefix = '', maxTokens = 800, overlapTokens = 100 } = {}) {
  const maxChars = maxTokens * CHARS_PER_TOKEN;
  const overlapChars = overlapTokens * CHARS_PER_TOKEN;
  const head = prefix ? `${prefix}\n` : '';
  const budget = Math.max(400, maxChars - head.length);
  const out = [];
  for (const seg of segments) {
    const raw = String(seg.text || '').replace(/\r/g, '').split('\n');
    const header = tableHeader(raw);
    const lines = raw.flatMap((l) => splitLong(l, budget)).filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));
    let cur = [];
    let size = 0;
    const flush = () => {
      const body = cur.join('\n').trim();
      if (body) out.push({ text: `${head}${body}`, meta: { ...(seg.meta || {}) } });
    };
    for (const line of lines) {
      const add = line.length + 1;
      if (cur.length && size + add > budget) {
        flush();
        const prev = cur;
        cur = [];
        size = 0;
        if (isRow(line) && header && !isRule(line)) {
          // continues a table: repeat its header
          cur.push(header[0], header[1]);
          size = header[0].length + header[1].length + 2;
        } else if (!isRow(line)) {
          // overlap with the end of the previous chunk, whole lines only
          const keep = [];
          let n = 0;
          for (let i = prev.length - 1; i >= 0 && !isRow(prev[i]); i -= 1) {
            if (n + prev[i].length + 1 > overlapChars) break;
            keep.unshift(prev[i]);
            n += prev[i].length + 1;
          }
          if (!keep.length) {
            // The last line is itself longer than the overlap: keep its tail from a sentence start.
            const last = (prev[prev.length - 1] || '');
            if (last && !isRow(last)) {
              const from = last.length - overlapChars;
              const cut = from > 0 ? last.indexOf('. ', from) : -1;
              const tail = from <= 0 ? last : cut >= 0 ? last.slice(cut + 2) : '';
              if (tail) { keep.push(tail); n = tail.length + 1; }
            }
          }
          cur = keep;
          size = n;
        }
      }
      cur.push(line);
      size += add;
    }
    // A last chunk holding only a repeated header adds nothing.
    if (cur.length && !(header && cur.every((l) => l === header[0] || l === header[1]))) flush();
  }
  return out;
}

module.exports = { chunkSegments, chunkPrefix, estimateTokens, splitLong, CHARS_PER_TOKEN };

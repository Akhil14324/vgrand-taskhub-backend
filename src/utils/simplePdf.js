/**
 * A tiny text-only PDF writer (Helvetica, A4, paginated). Enough for a printable sheet: lines of plain text, a line starting
 * with "# " is a heading. Characters outside Latin-1 are replaced with "?", because the base fonts carry no more.
 */
const W = 595; const H = 842; const MARGIN = 48; const LEAD = 14;
const clean = (s) => String(s).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const esc = (s) => clean(s).replace(/([\\()])/g, '\\$1');

function wrap(text, size, width) {
  const per = Math.max(10, Math.floor(width / (size * 0.5)));
  const out = [];
  for (const raw of String(text).split('\n')) {
    let line = '';
    for (const word of raw.split(/\s+/)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= per) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

function makePdf(title, lines) {
  const pages = [[]];
  let y = H - MARGIN;
  const push = (text, size, bold) => {
    for (const l of wrap(text, size, W - MARGIN * 2)) {
      if (y < MARGIN) { pages.push([]); y = H - MARGIN; }
      pages[pages.length - 1].push({ text: l, size, bold, y });
      y -= size + 4;
    }
  };
  push(title, 16, true); y -= 4;
  for (const l of lines) {
    if (String(l).startsWith('# ')) { y -= 6; push(String(l).slice(2), 12, true); } else push(l, 9.5, false);
  }
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(''); const pagesObj = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const p of pages) {
    const stream = p.map((t) => `BT /${t.bold ? 'F2' : 'F1'} ${t.size} Tf ${MARGIN} ${t.y.toFixed(1)} Td (${esc(t.text)}) Tj ET`).join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

module.exports = { makePdf };

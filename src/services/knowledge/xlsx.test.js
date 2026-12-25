const test = require('node:test');
const assert = require('node:assert/strict');
const { zipSync, strToU8 } = require('fflate');
const { readWorkbook, sheetBlocks } = require('./xlsx');

function workbook() {
  const shared = ['Item', 'Description', 'Amount', 'Date', 'Oxygen outlet', 'Lift | KONE'];
  const rows1 = ['<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>'];
  for (let i = 2; i <= 61; i += 1) rows1.push(`<row r="${i}"><c r="A${i}"><v>${i - 1}</v></c><c r="B${i}" t="s"><v>4</v></c><c r="C${i}"><v>${757088 + i}</v></c><c r="D${i}" s="1"><v>46000</v></c></row>`);
  rows1.push('<row r="62"><c r="A62" t="inlineStr"><is><t>Total</t></is></c><c r="C62"><f>SUM(C2:C61)</f></c></row>');
  const sheet1 = `<worksheet><sheetData>${rows1.join('')}</sheetData></worksheet>`;
  const sheet2 = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>5</v></c></row><row r="2"><c r="A2"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>';
  const hidden = '<worksheet><sheetData><row r="1"><c r="A1"><v>9</v></c></row></sheetData></worksheet>';
  return Buffer.from(zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="BOQ" sheetId="1" r:id="rId1"/><sheet name="Compare" sheetId="2" r:id="rId2"/><sheet name="Old" sheetId="3" state="hidden" r:id="rId3"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8(`<sst>${shared.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>`),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet1),
    'xl/worksheets/sheet2.xml': strToU8(sheet2),
    'xl/worksheets/sheet3.xml': strToU8(hidden),
  }));
}

test('reads every visible sheet: shared strings, numbers, dates, formulas with and without a cached value', () => {
  const sheets = readWorkbook(workbook());
  assert.deepEqual(sheets.map((s) => s.name), ['BOQ', 'Compare']);
  const boq = sheets[0].rows;
  assert.deepEqual(boq[0], ['Item', 'Description', 'Amount', 'Date']);
  assert.deepEqual(boq[1], ['1', 'Oxygen outlet', '757090', '2025-12-09']);
  assert.deepEqual(boq[61].slice(0, 3), ['Total', '', '=SUM(C2:C61)']);
  assert.deepEqual(sheets[1].rows[1], ['2']);
});

test('sheets become Markdown blocks of 40 rows with the sheet name and the header row repeated', () => {
  const sheets = readWorkbook(workbook());
  const blocks = sheetBlocks(sheets[0], { rowsPerBlock: 40 });
  assert.equal(blocks.length, 2); // 61 data rows (60 items + total) -> 40 + 21
  assert.deepEqual(blocks.map((b) => b.meta), [{ sheet: 'BOQ', rows: '2-41' }, { sheet: 'BOQ', rows: '42-62' }]);
  for (const b of blocks) {
    const lines = b.text.split('\n');
    assert.match(lines[0], /^Sheet: BOQ \(rows \d+-\d+\)$/);
    assert.equal(lines[1], '| Item | Description | Amount | Date |');
    assert.equal(lines[2], '| --- | --- | --- | --- |');
  }
  assert.ok(blocks[1].text.includes('| Total |  | =SUM(C2:C61) |'));
});

test('a pipe inside a cell does not break the table', () => {
  const [block] = sheetBlocks(readWorkbook(workbook())[1]);
  assert.ok(block.text.includes('Lift \\| KONE'));
});

// Usage: node scripts/generate-file.mjs <rows> <output.csv|output.xlsx> [invalid row every N, 0 = none]
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';

const rows = Number(process.argv[2] ?? 1_000_000);
const output = process.argv[3] ?? 'data/transactions.csv';
const invalidEvery = Number(process.argv[4] ?? 0);
const ROWS_PER_SHEET = 1_048_575; // Excel's limit minus the header

const pad = (value) => String(value).padStart(2, '0');
const thousands = (value) => String(value).replace(/\B(?=(\d{3})+$)/g, '.');

function row(i) {
  const deposit = i % 2 === 0;
  const d = new Date(Date.UTC(2020, 2, 21, 10, 20, 11) + i * 1000);
  return {
    date: `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    content: `Chuyển khoản, mã ${i}`,
    amount: `${deposit ? '+' : '-'}${thousands(((i % 5000) + 1) * 1000)}`,
    type: invalidEvery && i % invalidEvery === 0 ? 'Unknown' : deposit ? 'Deposit' : 'Withdraw',
  };
}

/** Joins small strings into chunks, so that streams are not flooded with tiny writes. */
function* buffered(parts) {
  let chunk = '';
  for (const part of parts) {
    chunk += part;
    if (chunk.length > 65_536) {
      yield chunk;
      chunk = '';
    }
  }
  yield chunk;
}

function* csv() {
  yield 'date,content,amount,type\n';
  for (let i = 1; i <= rows; i++) {
    const { date, content, amount, type } = row(i);
    yield `${date},"${content}",${amount},${type}\n`;
  }
}

// Shared strings are what Excel itself writes, and the hardest case for the reader's memory.
const HEADER = ['date', 'content', 'amount', 'type'];
const stringId = (i, column) => HEADER.length + (i - 1) * HEADER.length + column;

function* sheet(from, to) {
  yield '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
  yield `<row r="1">${HEADER.map((_, c) => `<c r="${'ABCD'[c]}1" t="s"><v>${c}</v></c>`).join('')}</row>`;
  for (let i = from; i <= to; i++) {
    const r = i - from + 2;
    yield `<row r="${r}">${HEADER.map((_, c) => `<c r="${'ABCD'[c]}${r}" t="s"><v>${stringId(i, c)}</v></c>`).join('')}</row>`;
  }
  yield '</sheetData></worksheet>';
}

function* sharedStrings() {
  yield '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  for (const name of HEADER) yield `<si><t>${name}</t></si>`;
  for (let i = 1; i <= rows; i++) {
    const values = row(i);
    for (const name of HEADER) yield `<si><t>${values[name]}</t></si>`;
  }
  yield '</sst>';
}

async function writeXlsx() {
  const zip = new yazl.ZipFile();
  const add = (name, parts) => zip.addReadStream(Readable.from(buffered(parts), { objectMode: false }), name);
  const sheets = Array.from({ length: Math.ceil(rows / ROWS_PER_SHEET) || 1 }, (_, n) => n + 1);
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  add('[Content_Types].xml', [
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${CT}.sharedStrings+xml"/>${sheets.map((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}</Types>`,
  ]);
  add('_rels/.rels', [
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  ]);
  add('xl/workbook.xml', [
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${sheets.map((n) => `<sheet name="Part ${n}" sheetId="${n}" r:id="rId${n}"/>`).join('')}</sheets></workbook>`,
  ]);
  add('xl/_rels/workbook.xml.rels', [
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((n) => `<Relationship Id="rId${n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`).join('')}<Relationship Id="strings" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  ]);
  for (const n of sheets) {
    add(`xl/worksheets/sheet${n}.xml`, sheet((n - 1) * ROWS_PER_SHEET + 1, Math.min(n * ROWS_PER_SHEET, rows)));
  }
  add('xl/sharedStrings.xml', sharedStrings());
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(output));
}

mkdirSync(dirname(output), { recursive: true });
if (extname(output) === '.xlsx') await writeXlsx();
else await pipeline(Readable.from(buffered(csv())), createWriteStream(output));
console.log(`Wrote ${rows} rows to ${output}`);

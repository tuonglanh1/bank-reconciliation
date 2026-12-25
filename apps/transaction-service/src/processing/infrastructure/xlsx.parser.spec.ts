import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { ZipFile } from 'yazl';
import { InvalidFileError, RawRow } from '../domain/transaction-row';
import { XlsxTransactionParser } from './xlsx.parser';

const HEADER =
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>';
const text = (reference: string, value: string) =>
  `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (reference: string, value: string) => `<c r="${reference}"><v>${value}</v></c>`;

interface Options {
  sheets?: Record<string, string>;
  strings?: string;
  workbookPr?: string;
  extraParts?: Record<string, Buffer>;
  omit?: string;
}

function workbook({ sheets = {}, strings = '', workbookPr = '', extraParts, omit }: Options) {
  const names = Object.keys(sheets);
  const parts: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns:r="r">${workbookPr}<sheets>${names.map((name, i) => `<sheet name="${name}" r:id="r${i}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((_, i) => `<Relationship Id="r${i}" Type="x/worksheet" Target="worksheets/s${i}.xml"/>`).join('')}<Relationship Id="s" Type="x/sharedStrings" Target="/xl/sharedStrings.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst>${['date', 'content', 'amount', 'type'].map((s) => `<si><t>${s}</t></si>`).join('')}${strings}</sst>`,
  };
  names.forEach((name, i) => {
    parts[`xl/worksheets/s${i}.xml`] =
      `<worksheet><sheetData>${sheets[name]}</sheetData></worksheet>`;
  });
  const zip = new ZipFile();
  for (const [name, xml] of Object.entries(parts)) {
    if (name !== omit) zip.addBuffer(Buffer.from(xml), name);
  }
  for (const [name, data] of Object.entries(extraParts ?? {})) zip.addBuffer(data, name);
  zip.end();
  return buffer(zip.outputStream as Readable);
}

async function parse(file: Buffer): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  for await (const row of new XlsxTransactionParser().parse(Readable.from([file]))) rows.push(row);
  return rows;
}
const parseRows = async (xml: string, options: Options = {}) =>
  parse(await workbook({ ...options, sheets: { Sheet1: HEADER + xml } }));

describe('XlsxTransactionParser', () => {
  it('reads every sheet and gives each row a unique, increasing position', async () => {
    const rows = await parse(
      await workbook({
        sheets: {
          January: `${HEADER}<row r="2">${text('B2', 'a')}</row>`,
          Empty: '',
          February: `${HEADER}<row r="2">${text('B2', 'b')}</row>`,
        },
      }),
    );
    expect(rows.map(({ sheet, rowNumber, position }) => [sheet, rowNumber, position])).toEqual([
      ['January', 2, 2],
      ['February', 2, 2 * 1_048_576 + 2],
    ]);
  });

  it('turns real date and number cells into the same text a CSV would contain', async () => {
    const [row] = await parseRows(
      `<row r="2">${number('A2', '43911.430682870369')}${text('B2', 'x')}${number('C2', '-50000')}${text('D2', 'Withdraw')}</row>`,
    );
    expect(row).toMatchObject({ date: '21/03/2020 10:20:11', amount: '-50000' });
  });

  it('honours the 1904 date system', async () => {
    const [row] = await parseRows(`<row r="2">${number('A2', '42449')}</row>`, {
      workbookPr: '<workbookPr date1904="1"/>',
    });
    expect(row.date).toBe('21/03/2020 00:00:00');
  });

  it('never lets a decimal pass for a thousands separator', async () => {
    const [row] = await parseRows(`<row r="2">${number('C2', '100.123')}</row>`);
    expect(row.amount).toBe('100,123'); // rejected by validateRow
  });

  it('joins rich text, ignores phonetic hints and decodes escapes', async () => {
    const [row] = await parseRows('<row r="2"><c r="B2" t="s"><v>4</v></c></row>', {
      strings:
        '<si><r><t>Chuyển </t></r><r><t>khoản &amp;</t></r><rPh><t>NO</t></rPh><r><t>_x000A_1_x0000_</t></r></si>',
    });
    expect(row.content).toBe('Chuyển khoản &\n1');
  });

  it('places cells by reference, skips blank rows and flags extra columns', async () => {
    const rows = await parseRows(
      `<row r="2">${text('A2', ' ')}</row><row r="5">${text('D5', 'Deposit')}${text('F5', 'extra')}</row>`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowNumber: 5,
      date: '',
      type: 'Deposit',
      columnCountMatches: false,
    });
  });

  it('names the sheet that has no usable header', async () => {
    const file = await workbook({
      sheets: { Data: HEADER, Notes: `<row r="1">${text('A1', 'hi')}</row>` },
    });
    await expect(parse(file)).rejects.toThrow('Sheet "Notes": Missing column(s)');
  });

  it.each<[string, () => Promise<Buffer>]>([
    ['a corrupt archive', async () => Buffer.from('PK\u0003\u0004 not really a zip')],
    ['a zip that is not a workbook', () => workbook({ omit: 'xl/workbook.xml' })],
    ['a missing part', () => workbook({ sheets: { A: HEADER }, omit: 'xl/worksheets/s0.xml' })],
    ['broken XML', () => workbook({ sheets: { A: '<row r="1"><c>' } })],
    ['rows out of order', () => workbook({ sheets: { A: `${HEADER}<row r="1"></row>` } })],
    [
      'an unknown shared string',
      () => workbook({ sheets: { A: `${HEADER}<row r="2"><c r="A2" t="s"><v>99</v></c></row>` } }),
    ],
    [
      'a zip bomb',
      () =>
        workbook({
          sheets: { A: HEADER },
          omit: 'xl/sharedStrings.xml',
          extraParts: { 'xl/sharedStrings.xml': Buffer.alloc(201 * 1024 ** 2, ' ') },
        }),
    ],
  ])('rejects %s as an invalid file', async (_name, file) => {
    await expect(parse(await file())).rejects.toThrow(InvalidFileError);
  });

  it('removes its temporary file, even when the consumer stops early', async () => {
    const file = await workbook({ sheets: { A: `${HEADER}<row r="2">${text('B2', 'a')}</row>` } });
    const count = () => readdirSync(tmpdir()).filter((name) => name.startsWith('import-')).length;
    const before = count();
    for await (const _ of new XlsxTransactionParser().parse(Readable.from([file]))) break;
    expect(count()).toBe(before);
  });
});

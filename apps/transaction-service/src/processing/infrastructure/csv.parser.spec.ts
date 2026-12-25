import { Readable } from 'node:stream';
import { InvalidFileError, RawRow } from '../domain/transaction-row';
import { CsvTransactionParser } from './csv.parser';

const parse = async (...chunks: (string | Buffer)[]): Promise<RawRow[]> => {
  const rows: RawRow[] = [];
  const source = Readable.from(chunks.map((chunk) => Buffer.from(chunk)), { objectMode: false });
  for await (const row of new CsvTransactionParser().parse(source)) rows.push(row);
  return rows;
};
const HEADER = 'date,content,amount,type\n';

describe('CsvTransactionParser', () => {
  it('numbers rows as a spreadsheet does, counting the header and blank lines', async () => {
    const rows = await parse(`${HEADER}d1,a,+1,Deposit\n\nd2,b,-1,Withdraw\n`);
    expect(rows.map((row) => [row.rowNumber, row.content])).toEqual([
      [2, 'a'],
      [4, 'b'],
    ]);
  });

  it('handles BOM, ";" delimiter, CRLF, reordered columns and quoted text', async () => {
    const rows = await parse('\uFEFFType;Amount;Content;Date\r\nDeposit;+1;"a; ""b""\nc";d1\r\n');
    expect(rows).toEqual([
      {
        position: 2,
        sheet: null,
        rowNumber: 2,
        date: 'd1',
        content: 'a; "b"\nc',
        amount: '+1',
        type: 'Deposit',
        columnCountMatches: true,
      },
    ]);
  });

  it('keeps multi-byte characters intact when they are split across chunks', async () => {
    const file = Buffer.from(`${HEADER}d1,Chuyển khoản,+1,Deposit\n`);
    const cut = file.indexOf('ể') + 1;
    const rows = await parse(file.subarray(0, cut), file.subarray(cut));
    expect(rows[0].content).toBe('Chuyển khoản');
  });

  it('flags a row with a missing column', async () => {
    expect((await parse(`${HEADER}d1,a,+1\n`))[0]).toMatchObject({
      type: '',
      columnCountMatches: false,
    });
  });

  it.each([
    ['an empty file', ''],
    ['a missing column', 'date,content,amount\n'],
    ['an unclosed quote', `${HEADER}d1,"${'x'.repeat(70_000)}`],
  ])('rejects %s', async (_name, content) => {
    await expect(parse(content)).rejects.toThrow(InvalidFileError);
  });

  it('lets storage errors through untouched, so they are retried', async () => {
    const source = Readable.from(
      (async function* () {
        yield Buffer.from(`${HEADER}d1,a,+1,Deposit\n`);
        throw new Error('connection reset');
      })(),
    );
    const read = async () => {
      for await (const row of new CsvTransactionParser().parse(source)) void row;
    };
    await expect(read()).rejects.toThrow('connection reset');
  });
});

import { CsvError, parse } from 'csv-parse';
import { pipeline, Readable } from 'node:stream';
import { TransactionFileParser } from '../application/ports';
import { InvalidFileError, RawRow } from '../domain/transaction-row';
import { HeaderMapping } from './columns';

/** Stops an unclosed quote from pulling the rest of the file into memory. */
const MAX_RECORD_BYTES = 64 * 1024;

export class CsvTransactionParser extends TransactionFileParser {
  async *parse(source: Readable): AsyncGenerator<RawRow> {
    const delimiter = detectDelimiter(await peek(source));
    const records = parse({
      bom: true,
      delimiter,
      relax_column_count: true, // reported per row by the validator
      relax_quotes: true, // free text may contain a stray quote
      max_record_size: MAX_RECORD_BYTES,
    });
    // pipeline forwards source errors to `records`; they surface in the loop below.
    pipeline(source, records, () => undefined);

    try {
      let rowNumber = 0;
      let header: HeaderMapping | undefined;

      for await (const record of records as AsyncIterable<string[]>) {
        rowNumber += 1;
        if (!header) {
          header = HeaderMapping.from(record);
          continue;
        }
        if (record.length === 1 && record[0].trim() === '') continue; // blank line
        yield {
          position: rowNumber,
          sheet: null,
          rowNumber,
          ...header.read(record),
          columnCountMatches: record.length === header.width,
        };
      }
      if (!header) throw new InvalidFileError('File is empty');
    } catch (error) {
      if (error instanceof CsvError) throw new InvalidFileError(`Malformed CSV: ${error.message}`);
      throw error;
    }
  }
}

/** Excel writes ";" instead of "," under Vietnamese regional settings. */
function detectDelimiter(head: Buffer): string {
  const header = head.toString('utf8').split('\n', 1)[0];
  const count = (delimiter: string) => header.split(delimiter).length;
  return [',', ';', '\t'].reduce((best, next) => (count(next) > count(best) ? next : best));
}

/** Reads the first chunk and puts it back. */
async function peek(source: Readable): Promise<Buffer> {
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => {
      source.off('readable', settle).off('end', settle).off('error', settle);
      if (error) reject(error);
      else resolve();
    };
    source.on('readable', settle).on('end', settle).on('error', settle);
  });
  const chunk = source.read() as Buffer | null;
  if (!chunk) return Buffer.alloc(0);
  source.unshift(chunk);
  return chunk;
}

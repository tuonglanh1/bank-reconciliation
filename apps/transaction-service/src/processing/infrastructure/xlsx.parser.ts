import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TransactionFileParser } from '../application/ports';
import { InvalidFileError, RawRow } from '../domain/transaction-row';
import { HeaderMapping } from './columns';
import { MAX_IN_MEMORY_PART_BYTES, MAX_PART_BYTES, XlsxArchive } from './xlsx-archive';

/** Excel's own limit, so sheet N always occupies positions after sheet N-1. */
const MAX_ROWS_PER_SHEET = 1_048_576;
const MAX_SHEETS = 1_000; // keeps every position within a Postgres integer
const MAX_COLUMNS = 16_384;

interface Workbook {
  sheets: { name: string; path: string }[];
  sharedStringsPath: string | null;
  uses1904Dates: boolean;
}

interface Cell {
  type: string;
  value: string;
}

/**
 * A zip can only be read reliably with random access, so the workbook goes to a temporary file
 * first. Its sheets are then streamed; only the shared string table is held in memory.
 */
export class XlsxTransactionParser extends TransactionFileParser {
  async *parse(source: Readable): AsyncGenerator<RawRow> {
    const directory = await mkdtemp(join(tmpdir(), 'import-'));
    try {
      const path = join(directory, 'workbook.xlsx');
      await pipeline(source, createWriteStream(path));
      yield* this.parseFile(path);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private async *parseFile(path: string): AsyncGenerator<RawRow> {
    let archive: XlsxArchive | undefined;
    try {
      archive = await XlsxArchive.open(path);
      const workbook = await readWorkbook(archive);
      const strings = workbook.sharedStringsPath
        ? await readSharedStrings(archive, workbook.sharedStringsPath)
        : [];
      for (const [index, sheet] of workbook.sheets.entries()) {
        yield* readSheet(archive, sheet, index, strings, workbook.uses1904Dates);
      }
    } catch (error) {
      if (error instanceof InvalidFileError || isSystemError(error)) throw error;
      throw new InvalidFileError(`Malformed workbook: ${(error as Error).message}`);
    } finally {
      archive?.close();
    }
  }
}

async function readWorkbook(archive: XlsxArchive): Promise<Workbook> {
  if (!archive.has('xl/workbook.xml')) throw new InvalidFileError('File is not an Excel workbook');
  const sheets: { name: string; relationId: string }[] = [];
  let uses1904Dates = false;
  await archive.read('xl/workbook.xml', MAX_IN_MEMORY_PART_BYTES, {
    open(name, attributes) {
      if (name === 'workbookPr') uses1904Dates = ['1', 'true'].includes(attributes.date1904);
      if (name !== 'sheet') return;
      const idKey = Object.keys(attributes).find((key) => key.endsWith(':id'));
      sheets.push({ name: attributes.name, relationId: idKey ? attributes[idKey] : '' });
    },
  });
  if (sheets.length > MAX_SHEETS) throw new InvalidFileError('Workbook has too many sheets');

  const relations = new Map<string, { type: string; path: string }>();
  await archive.read('xl/_rels/workbook.xml.rels', MAX_IN_MEMORY_PART_BYTES, {
    open(name, { Id, Type, Target }) {
      if (name !== 'Relationship' || !Id || !Type || !Target) return;
      const path = Target.startsWith('/') ? Target.slice(1) : posix.join('xl', Target);
      relations.set(Id, { type: Type.slice(Type.lastIndexOf('/') + 1), path });
    },
  });
  const strings = [...relations.values()].find(({ type }) => type === 'sharedStrings');
  return {
    uses1904Dates,
    sharedStringsPath: strings?.path ?? null,
    sheets: sheets.flatMap(({ name, relationId }) => {
      const relation = relations.get(relationId);
      if (!relation) throw new InvalidFileError(`Sheet "${name}" is missing from the workbook`);
      return relation.type === 'worksheet' ? [{ name, path: relation.path }] : []; // skips charts
    }),
  };
}

async function readSharedStrings(archive: XlsxArchive, path: string): Promise<string[]> {
  const strings: string[] = [];
  let parts: string[] = [];
  let inText = false;
  let inPhonetic = false;
  await archive.read(path, MAX_IN_MEMORY_PART_BYTES, {
    open(name) {
      if (name === 'si') parts = [];
      else if (name === 'rPh') inPhonetic = true;
      else if (name === 't') inText = !inPhonetic;
    },
    text(value) {
      if (inText) parts.push(value);
    },
    close(name) {
      if (name === 't') inText = false;
      else if (name === 'rPh') inPhonetic = false;
      else if (name === 'si') strings.push(detach(unescapeText(parts.join(''))));
    },
  });
  return strings;
}

async function* readSheet(
  archive: XlsxArchive,
  sheet: { name: string; path: string },
  sheetIndex: number,
  strings: string[],
  uses1904Dates: boolean,
): AsyncGenerator<RawRow> {
  let header: HeaderMapping | undefined;
  let ready: RawRow[] = [];
  let rowNumber = 0;
  let column = -1;
  let cells: Cell[] = [];
  let cell: Cell | undefined;
  let capturing = false;
  let inPhonetic = false;

  const finishRow = () => {
    const values = Array.from(cells, (item, index) => {
      if (!item) return '';
      if (item.type === 's') {
        const text = strings[Number(item.value)];
        if (text === undefined) throw new Error('unknown shared string');
        return text;
      }
      if (item.type === 'inlineStr' || item.type === 'str') return unescapeText(item.value);
      if (item.type !== 'n' || item.value === '') return item.value;
      if (header?.isDateColumn(index)) return formatSerialDate(item.value, uses1904Dates);
      if (header?.isAmountColumn(index)) return formatNumericAmount(item.value);
      return item.value;
    });
    if (values.every((value) => value.trim() === '')) return; // formatted but empty
    if (!header) {
      while (values.at(-1)?.trim() === '') values.pop();
      header = HeaderMapping.from(values, `Sheet "${sheet.name}": `);
      return;
    }
    const extra = values.slice(header.width).some((value) => value.trim() !== '');
    ready.push({
      position: sheetIndex * MAX_ROWS_PER_SHEET + rowNumber,
      sheet: sheet.name,
      rowNumber,
      ...header.read(values),
      columnCountMatches: !extra, // empty trailing cells are simply absent from the XML
    });
  };

  const walk = archive.walk(sheet.path, MAX_PART_BYTES, {
    open(name, attributes) {
      if (name === 'row') {
        const next = attributes.r ? Number(attributes.r) : rowNumber + 1;
        // Out-of-order rows would break the checkpoint, so they are refused, not reordered.
        if (!Number.isInteger(next) || next <= rowNumber || next > MAX_ROWS_PER_SHEET) {
          throw new Error(`invalid row number in sheet "${sheet.name}"`);
        }
        rowNumber = next;
        column = -1;
        cells = [];
      } else if (name === 'c') {
        column = attributes.r ? columnIndex(attributes.r) : column + 1;
        if (column < 0 || column >= MAX_COLUMNS) throw new Error('invalid cell reference');
        cell = { type: attributes.t ?? 'n', value: '' };
        cells[column] = cell;
      } else if (name === 'rPh') inPhonetic = true;
      else if (name === 'v' || name === 't') capturing = cell !== undefined && !inPhonetic;
    },
    text(value) {
      if (capturing && cell) cell.value += value;
    },
    close(name) {
      if (name === 'v' || name === 't') capturing = false;
      else if (name === 'rPh') inPhonetic = false;
      else if (name === 'c') cell = undefined;
      else if (name === 'row') finishRow();
    },
  });
  for await (const _ of walk) {
    const rows = ready;
    ready = [];
    yield* rows;
  }
}

/** "C12" -> 2 */
function columnIndex(reference: string): number {
  let index = 0;
  for (const character of reference) {
    const code = character.charCodeAt(0) - 64;
    if (code < 1 || code > 26) break;
    index = index * 26 + code;
  }
  return index - 1;
}

/**
 * Excel stores a real date as days since 1900 (or 1904), without a time zone. It is turned into
 * the text form used by CSV, so both formats go through exactly the same validation.
 */
function formatSerialDate(value: string, uses1904Dates: boolean): string {
  const serial = Number(value) + (uses1904Dates ? 1462 : 0);
  // Below 61 Excel counts a 29 February 1900 that never existed.
  if (!(serial >= 61 && serial < 2_958_466)) return value;
  const iso = new Date(Math.round((serial - 25_569) * 86_400) * 1000).toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 19)}`;
}

/**
 * In a numeric cell "." is a decimal point, but the validator reads it as a thousands separator:
 * 100.123 would become 100123. Fractions are written with "," so that they are rejected.
 */
function formatNumericAmount(value: string): string {
  const number = Number(value);
  return Number.isSafeInteger(number) ? String(number) : value.replace('.', ',');
}

/** Excel writes control characters as _xHHHH_. Only tab and line breaks are kept. */
function unescapeText(value: string): string {
  if (!value.includes('_x')) return value;
  return value.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => {
    const character = String.fromCharCode(parseInt(hex, 16));
    return character >= ' ' || '\t\n\r'.includes(character) ? character : '';
  });
}

/** V8 substrings keep their whole source chunk alive; a copy lets the chunk be freed. */
const detach = (value: string): string => Buffer.from(value).toString();

/** Disk and I/O problems are ours, not the file's, and are worth a retry. */
const isSystemError = (error: unknown): boolean =>
  typeof (error as NodeJS.ErrnoException).syscall === 'string';

import { InvalidFileError, RawRow } from '../domain/transaction-row';

const COLUMNS = ['date', 'content', 'amount', 'type'] as const;

/** Maps cells to fields by header name, so column order does not matter. */
export class HeaderMapping {
  private constructor(
    readonly width: number,
    private readonly index: Record<(typeof COLUMNS)[number], number>,
  ) {}

  static from(header: string[], where = ''): HeaderMapping {
    const names = header.map((name) => name.trim().toLowerCase());
    const missing = COLUMNS.filter((column) => !names.includes(column));
    if (missing.length > 0) {
      throw new InvalidFileError(`${where}Missing column(s): ${missing.join(', ')}`);
    }
    return new HeaderMapping(header.length, {
      date: names.indexOf('date'),
      content: names.indexOf('content'),
      amount: names.indexOf('amount'),
      type: names.indexOf('type'),
    });
  }

  read(cells: string[]): Pick<RawRow, 'date' | 'content' | 'amount' | 'type'> {
    return {
      date: cells[this.index.date] ?? '',
      content: cells[this.index.content] ?? '',
      amount: cells[this.index.amount] ?? '',
      type: cells[this.index.type] ?? '',
    };
  }

  isDateColumn = (column: number): boolean => column === this.index.date;
  isAmountColumn = (column: number): boolean => column === this.index.amount;
}

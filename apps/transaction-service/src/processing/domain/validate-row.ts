import type { RawRow, RowError, TransactionRow, TransactionType } from './transaction-row';

/** Bank ABC's local time; Vietnam has no daylight saving. */
const UTC_OFFSET = '+07:00';
const DATE_PATTERN = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;
/** "+100.000" is one hundred thousand: dots group thousands. "100.50" is rejected, not guessed. */
const AMOUNT_PATTERN = /^([+-]?)(\d{1,3}(?:\.\d{3})+|\d+)$/;
const MAX_AMOUNT_DIGITS = 18; // always fits in a Postgres bigint
const MAX_CONTENT_LENGTH = 1_000;

const TYPES = new Map<string, TransactionType>([
  ['deposit', 'DEPOSIT'],
  ['withdraw', 'WITHDRAW'],
]);

export type ValidationResult =
  | { ok: true; row: TransactionRow }
  | { ok: false; errors: RowError[] };

/** Reports every problem in the row at once, so the bank can fix the file in one pass. */
export function validateRow(raw: RawRow): ValidationResult {
  const errors: RowError[] = [];
  const reject = (field: string, code: string, message: string) =>
    errors.push({ field, code, message });

  if (!raw.columnCountMatches) {
    reject('row', 'COLUMN_COUNT', 'Row does not have the same number of columns as the header');
  }

  const transactionDate = parseDate(raw.date.trim());
  if (!transactionDate) reject('date', 'INVALID_DATE', 'Expected a real date as dd/MM/yyyy HH:mm:ss');

  const amount = parseAmount(raw.amount.trim());
  if (amount === null) {
    reject('amount', 'INVALID_AMOUNT', 'Expected a non-zero whole amount such as +100.000');
  }

  const type = TYPES.get(raw.type.trim().toLowerCase());
  if (!type) reject('type', 'INVALID_TYPE', 'Expected Deposit or Withdraw');

  if (amount !== null && type && (type === 'WITHDRAW') !== amount.startsWith('-')) {
    reject('amount', 'SIGN_TYPE_MISMATCH', 'Deposit must be positive and Withdraw negative');
  }

  const content = raw.content.trim();
  if (content.length > MAX_CONTENT_LENGTH) {
    reject('content', 'CONTENT_TOO_LONG', `Content exceeds ${MAX_CONTENT_LENGTH} characters`);
  }
  if (content.includes('\uFFFD')) {
    reject('content', 'INVALID_ENCODING', 'Content is not valid UTF-8');
  }

  if (errors.length > 0 || !transactionDate || amount === null || !type) return { ok: false, errors };
  return { ok: true, row: { position: raw.position, transactionDate, content, amount, type } };
}

function parseDate(value: string): string | null {
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const [, day, month, year, hour, minute, second] = match;
  const local = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  // Date rolls 31/02 over to 02/03, so an impossible date does not survive the round trip.
  const parsed = new Date(`${local}Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== local) return null;
  return year === '0000' ? null : local + UTC_OFFSET;
}

function parseAmount(value: string): string | null {
  const match = AMOUNT_PATTERN.exec(value);
  if (!match) return null;
  const digits = match[2].replaceAll('.', '').replace(/^0+/, '');
  if (digits === '' || digits.length > MAX_AMOUNT_DIGITS) return null;
  return match[1] === '-' ? `-${digits}` : digits;
}

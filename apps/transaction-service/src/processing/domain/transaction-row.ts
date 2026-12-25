export type TransactionType = 'DEPOSIT' | 'WITHDRAW';

/** Where a row is, in the terms the person who made the file sees. */
export interface RowLocation {
  /** Null for CSV. */
  sheet: string | null;
  /** As a spreadsheet shows it: the header is row 1. */
  rowNumber: number;
}

/** A row as it appears in the file. */
export interface RawRow extends RowLocation {
  /** Unique within the file and always increasing: identifies the row and serves as checkpoint. */
  position: number;
  date: string;
  content: string;
  amount: string;
  type: string;
  columnCountMatches: boolean;
}

export interface TransactionRow {
  position: number;
  /** ISO 8601 with offset. */
  transactionDate: string;
  content: string;
  /** Signed whole VND, kept as text: money never passes through a float. */
  amount: string;
  type: TransactionType;
}

export interface RowError {
  field: string;
  code: string;
  message: string;
}

export interface RejectedRow extends RowLocation {
  position: number;
  raw: Record<'date' | 'content' | 'amount' | 'type', string>;
  errors: RowError[];
}

/** The file itself is unusable. Retrying cannot help, so the import fails right away. */
export class InvalidFileError extends Error {}

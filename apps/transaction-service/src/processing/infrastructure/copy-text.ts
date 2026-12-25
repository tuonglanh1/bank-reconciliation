import type { TransactionRow } from '../domain/transaction-row';

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };

const escapeCopy = (value: string): string => value.replace(/[\\\t\n\r]/g, (c) => ESCAPES[c]);

/** Encodes rows in Postgres COPY text format. Only `content` is free text and needs escaping. */
export function toCopyText(importId: string, rows: TransactionRow[]): string {
  return rows
    .map(
      (row) =>
        `${importId}\t${row.position}\t${row.transactionDate}\t${escapeCopy(row.content)}\t${row.amount}\t${row.type}\n`,
    )
    .join('');
}

import type { Readable } from 'node:stream';
import type { ImportCounters, ImportRequested } from '@app/contracts';
import type { RawRow, RejectedRow, TransactionRow } from '../domain/transaction-row';

/** Strategy: one implementation per file format. */
export abstract class TransactionFileParser {
  abstract parse(source: Readable): AsyncIterable<RawRow>;
}

export type FileFormat = ImportRequested['format'];
export type ParserRegistry = Record<FileFormat, TransactionFileParser>;
export const PARSERS = Symbol('PARSERS');

export interface ImportJob {
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  lastPosition: number;
  counters: ImportCounters;
  failureReason: string | null;
}

export interface Batch {
  accepted: TransactionRow[];
  rejected: RejectedRow[];
  lastPosition: number;
}

export abstract class ImportJobRepository {
  abstract startOrResume(importId: string): Promise<ImportJob>;
  /** Stores the rows and moves the checkpoint in one database transaction. */
  abstract saveBatch(importId: string, batch: Batch): Promise<ImportCounters>;
  abstract complete(importId: string): Promise<ImportCounters>;
  /** Also removes the rows already stored: a failed import leaves nothing behind. */
  abstract fail(importId: string, reason: string): Promise<void>;
}

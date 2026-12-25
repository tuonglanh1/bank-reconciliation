import { Injectable } from '@nestjs/common';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PoolClient } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import { ImportCounters } from '@app/contracts';
import { Database } from '@app/database';
import { Batch, ImportJob, ImportJobRepository } from '../application/ports';
import type { RejectedRow, TransactionRow } from '../domain/transaction-row';
import { toCopyText } from './copy-text';

const COLUMNS = 'import_id, position, transaction_date, content, amount, type';
const MAX_RAW_LENGTH = 200;

interface JobRow {
  import_id: string;
  status: ImportJob['status'];
  last_position: number;
  processed_rows: number;
  inserted_rows: number;
  failed_rows: number;
  failure_reason: string | null;
}

@Injectable()
export class PgImportJobRepository extends ImportJobRepository {
  constructor(private readonly db: Database) {
    super();
  }

  async startOrResume(importId: string): Promise<ImportJob> {
    await this.db.query(
      'INSERT INTO import_jobs (import_id) VALUES ($1) ON CONFLICT (import_id) DO NOTHING',
      [importId],
    );
    const { rows } = await this.db.query<JobRow>('SELECT * FROM import_jobs WHERE import_id = $1', [
      importId,
    ]);
    return {
      status: rows[0].status,
      lastPosition: rows[0].last_position,
      failureReason: rows[0].failure_reason,
      counters: toCounters(rows[0]),
    };
  }

  /**
   * If a message is redelivered while the first worker is still busy, two workers can hold the
   * same rows. The row lock serialises them and rows behind the checkpoint are dropped, so
   * nothing is stored or counted twice.
   */
  async saveBatch(importId: string, batch: Batch): Promise<ImportCounters> {
    return this.db.transaction(async (client) => {
      const job = await lockJob(client, importId);
      if (job.status !== 'PROCESSING') {
        throw new Error(`Import ${importId} was already ${job.status} by another worker`);
      }
      const isNew = (row: { position: number }) => row.position > job.last_position;
      const accepted = batch.accepted.filter(isNew);
      const rejected = batch.rejected.filter(isNew);

      const inserted = await insertTransactions(client, importId, accepted);
      await insertErrors(client, importId, rejected);

      const { rows } = await client.query<JobRow>(
        `UPDATE import_jobs
         SET last_position = GREATEST(last_position, $2), processed_rows = processed_rows + $3,
             inserted_rows = inserted_rows + $4, failed_rows = failed_rows + $5, updated_at = now()
         WHERE import_id = $1 RETURNING *`,
        [importId, batch.lastPosition, accepted.length + rejected.length, inserted, rejected.length],
      );
      return toCounters(rows[0]);
    });
  }

  async complete(importId: string): Promise<ImportCounters> {
    return this.db.transaction(async (client) => {
      const job = await lockJob(client, importId);
      if (job.status === 'FAILED') throw new Error(`Import ${importId} has already failed`);
      await client.query(
        `UPDATE import_jobs SET status = 'COMPLETED', updated_at = now() WHERE import_id = $1`,
        [importId],
      );
      return toCounters(job);
    });
  }

  async fail(importId: string, reason: string): Promise<void> {
    await this.db.transaction(async (client) => {
      const job = await lockJob(client, importId);
      if (job.status === 'COMPLETED') throw new Error(`Import ${importId} has already completed`);
      await client.query('DELETE FROM transactions WHERE import_id = $1', [importId]);
      await client.query(
        `UPDATE import_jobs SET status = 'FAILED', failure_reason = $2, inserted_rows = 0,
                updated_at = now()
         WHERE import_id = $1`,
        [importId, reason],
      );
    });
  }
}

async function lockJob(client: PoolClient, importId: string): Promise<JobRow> {
  const { rows } = await client.query<JobRow>(
    'SELECT * FROM import_jobs WHERE import_id = $1 FOR UPDATE',
    [importId],
  );
  if (!rows[0]) throw new Error(`Unknown import ${importId}`);
  return rows[0];
}

/** COPY cannot skip conflicts, hence the staging table. UNIQUE (import_id, position) decides. */
async function insertTransactions(
  client: PoolClient,
  importId: string,
  rows: TransactionRow[],
): Promise<number> {
  if (rows.length === 0) return 0;
  await client.query(
    `CREATE TEMP TABLE IF NOT EXISTS staging (
       import_id uuid, position integer, transaction_date timestamptz,
       content text, amount bigint, type text
     ) ON COMMIT DELETE ROWS`,
  );
  await pipeline(
    Readable.from([Buffer.from(toCopyText(importId, rows))]),
    client.query(copyFrom(`COPY staging (${COLUMNS}) FROM STDIN`)),
  );
  const result = await client.query(
    `INSERT INTO transactions (${COLUMNS}) SELECT ${COLUMNS} FROM staging
     ON CONFLICT (import_id, position) DO NOTHING`,
  );
  return result.rowCount ?? 0;
}

async function insertErrors(
  client: PoolClient,
  importId: string,
  rows: RejectedRow[],
): Promise<void> {
  if (rows.length === 0) return;
  await client.query(
    `INSERT INTO import_row_errors (import_id, position, sheet, row_number, raw, errors)
     SELECT $1, p, s, n, r::jsonb, e::jsonb
     FROM unnest($2::int[], $3::text[], $4::int[], $5::text[], $6::text[]) AS t (p, s, n, r, e)
     ON CONFLICT (import_id, position) DO NOTHING`,
    [
      importId,
      rows.map((row) => row.position),
      rows.map((row) => row.sheet),
      rows.map((row) => row.rowNumber),
      rows.map((row) => JSON.stringify(row.raw, truncate)),
      rows.map((row) => JSON.stringify(row.errors)),
    ],
  );
}

/** toWellFormed: cutting an emoji in half would produce JSON that Postgres rejects. */
const truncate = (_key: string, value: unknown): unknown =>
  typeof value === 'string' ? value.slice(0, MAX_RAW_LENGTH).toWellFormed() : value;

const toCounters = (row: JobRow): ImportCounters => ({
  importId: row.import_id,
  processedRows: row.processed_rows,
  insertedRows: row.inserted_rows,
  failedRows: row.failed_rows,
});

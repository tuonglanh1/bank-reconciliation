import { Injectable } from '@nestjs/common';
import { DomainEvent, EventType, ImportCounters, ImportFailed } from '@app/contracts';
import { Database } from '@app/database';
import { DuplicateImportError, ImportView, NewImport } from '../domain/import';

@Injectable()
export class ImportRepository {
  constructor(private readonly db: Database) {}

  /** The import and its event are committed together, so neither can exist without the other. */
  async createWithEvent(item: NewImport): Promise<void> {
    const event: DomainEvent = {
      type: EventType.ImportRequested,
      payload: { importId: item.id, objectKey: item.objectKey, format: item.format },
    };
    await this.db.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO imports (id, client_id, file_name, object_key, checksum, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (client_id, checksum) WHERE status <> 'FAILED' DO NOTHING`,
        [item.id, item.clientId, item.fileName, item.objectKey, item.checksum, item.sizeBytes],
      );
      if (inserted.rowCount === 0) {
        const { rows } = await client.query<{ id: string }>(
          `SELECT id FROM imports WHERE client_id = $1 AND checksum = $2
           ORDER BY (status <> 'FAILED') DESC, created_at DESC LIMIT 1`,
          [item.clientId, item.checksum],
        );
        throw new DuplicateImportError(rows[0].id);
      }
      await client.query('INSERT INTO outbox (event) VALUES ($1)', [JSON.stringify(event)]);
    });
  }

  /** Scoped to the owner: another client's import looks exactly like a missing one. */
  async findForClient(id: string, clientId: string): Promise<ImportView | null> {
    const { rows } = await this.db.query<ImportView>(
      `SELECT id, file_name AS "fileName", size_bytes::float8 AS "sizeBytes", status,
              processed_rows AS "processedRows", inserted_rows AS "insertedRows",
              failed_rows AS "failedRows", failure_reason AS "failureReason",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM imports WHERE id = $1 AND client_id = $2`,
      [id, clientId],
    );
    return rows[0] ?? null;
  }

  /** Ignores late or repeated events: counters only grow and a finished import stays finished. */
  async applyCounters(counters: ImportCounters, status: 'PROCESSING' | 'COMPLETED'): Promise<void> {
    await this.db.query(
      `UPDATE imports
       SET status = $2, processed_rows = $3, inserted_rows = $4, failed_rows = $5, updated_at = now()
       WHERE id = $1 AND status IN ('QUEUED', 'PROCESSING') AND processed_rows <= $3`,
      [
        counters.importId,
        status,
        counters.processedRows,
        counters.insertedRows,
        counters.failedRows,
      ],
    );
  }

  async markFailed({ importId, reason }: ImportFailed): Promise<void> {
    await this.db.query(
      `UPDATE imports
       SET status = 'FAILED', failure_reason = $2, inserted_rows = 0, updated_at = now()
       WHERE id = $1 AND status IN ('QUEUED', 'PROCESSING')`,
      [importId, reason],
    );
  }
}

import { Injectable } from '@nestjs/common';
import { RowErrorPage } from '@app/contracts';
import { Database } from '@app/database';

@Injectable()
export class RowErrorQuery {
  constructor(private readonly db: Database) {}

  /** Keyset pagination: page 1000 costs the same as page 1. */
  async page(importId: string, after: number, limit: number): Promise<RowErrorPage> {
    const { rows } = await this.db.query<RowErrorPage['items'][number] & { position: number }>(
      `SELECT position, sheet, row_number AS "rowNumber", raw, errors FROM import_row_errors
       WHERE import_id = $1 AND position > $2 ORDER BY position LIMIT $3`,
      [importId, after, limit + 1],
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map(({ position: _, ...item }) => item),
      nextCursor: rows.length > limit ? page[page.length - 1].position : null,
    };
  }
}

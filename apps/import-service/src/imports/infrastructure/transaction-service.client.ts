import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { RowErrorPage, rowErrorPageSchema } from '@app/contracts';
import { config } from '../../config';

const TIMEOUT_MS = 3_000;

/** Synchronous call: row errors belong to transaction-service, so they are asked for, not copied. */
@Injectable()
export class TransactionServiceClient {
  private readonly logger = new Logger(TransactionServiceClient.name);

  async getRowErrors(importId: string, after: number, limit: number): Promise<RowErrorPage> {
    const url = new URL(`/internal/imports/${importId}/errors`, config.TRANSACTION_SERVICE_URL);
    url.searchParams.set('after', String(after));
    url.searchParams.set('limit', String(limit));
    try {
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${config.INTERNAL_API_KEY}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return rowErrorPageSchema.parse(await response.json());
    } catch (error) {
      this.logger.error(`transaction-service call failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException('Row errors are temporarily unavailable');
    }
  }
}

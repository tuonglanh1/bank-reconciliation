import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { eventSchema } from '@app/contracts';
import { Database } from '@app/database';
import { MessagingService } from '@app/messaging';

const POLL_INTERVAL_MS = 500;
const BATCH_SIZE = 50;

/**
 * Publishes committed outbox events. SKIP LOCKED lets several instances run side by side.
 * A crash between publish and commit re-sends the event; consumers are idempotent.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private current: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly db: Database,
    private readonly messaging: MessagingService,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.current;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.current = this.relayPending()
        .catch((e: Error) => this.logger.error(`Relay failed, will retry: ${e.message}`))
        .finally(() => this.schedule());
    }, POLL_INTERVAL_MS);
  }

  private relayPending(): Promise<void> {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<{ id: string; event: unknown }>(
        `SELECT id, event FROM outbox WHERE published_at IS NULL
         ORDER BY id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED`,
      );
      for (const row of rows) {
        await this.messaging.publish(eventSchema.parse(row.event));
        await client.query('UPDATE outbox SET published_at = now() WHERE id = $1', [row.id]);
      }
    });
  }
}

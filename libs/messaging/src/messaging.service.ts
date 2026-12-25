import { Logger, OnApplicationShutdown } from '@nestjs/common';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { DomainEvent, eventSchema, EVENTS_EXCHANGE, QUEUE_BINDINGS } from '@app/contracts';

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;
const ATTEMPT_HEADER = 'x-attempt';

export interface EventHandler {
  handle(event: DomainEvent): Promise<void>;
  /** Called once retries are used up, just before the message goes to the dead-letter queue. */
  onExhausted?(event: DomainEvent, error: Error): Promise<void>;
}

/**
 * Thin RabbitMQ wrapper: automatic reconnect, publisher confirms, delayed retry, dead-lettering.
 * Delivery is at-least-once, so every handler must be idempotent.
 *
 *   main queue --failure--> <queue>.retry --(TTL)--> main queue --attempts used up--> <queue>.dlq
 */
export class MessagingService implements OnApplicationShutdown {
  private readonly logger = new Logger(MessagingService.name);
  private readonly connection: AmqpConnectionManager;
  private readonly publisher: ChannelWrapper;

  constructor(url: string) {
    this.connection = connect([url]);
    this.connection.on('connect', () => this.logger.log('Connected to RabbitMQ'));
    this.connection.on('disconnect', ({ err }) =>
      this.logger.warn(`RabbitMQ disconnected: ${err?.message}`),
    );
    this.publisher = this.connection.createChannel({
      name: 'publisher',
      publishTimeout: 10_000,
      setup: declareTopology,
    });
  }

  /** Resolves only after the broker has confirmed it stored the message. */
  async publish(event: DomainEvent): Promise<void> {
    await this.publisher.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
      persistent: true,
      contentType: 'application/json',
    });
  }

  /** One message at a time per instance; run more instances to work in parallel. */
  subscribe(queue: string, handler: EventHandler): void {
    this.connection.createChannel({
      name: `consumer:${queue}`,
      setup: async (channel: ConfirmChannel) => {
        await declareTopology(channel);
        await channel.prefetch(1);
        await channel.consume(queue, (message) => {
          if (message) void this.dispatch(channel, queue, message, handler);
        });
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.connection.close();
  }

  /**
   * Acks go to the channel that delivered the message. If it died meanwhile the ack throws and
   * the broker redelivers, which is safe because handlers are idempotent.
   */
  private async dispatch(
    channel: ConfirmChannel,
    queue: string,
    message: ConsumeMessage,
    handler: EventHandler,
  ): Promise<void> {
    try {
      const event = this.parse(message);
      if (!event) {
        channel.nack(message, false, false); // malformed: retrying cannot help
        return;
      }
      try {
        await handler.handle(event);
        channel.ack(message);
      } catch (cause) {
        await this.handleFailure(channel, queue, message, event, handler, toError(cause));
      }
    } catch (cause) {
      this.logger.error(`Could not settle message on ${queue}: ${toError(cause).message}`);
    }
  }

  private async handleFailure(
    channel: ConfirmChannel,
    queue: string,
    message: ConsumeMessage,
    event: DomainEvent,
    handler: EventHandler,
    error: Error,
  ): Promise<void> {
    const attempt = Number(message.properties.headers?.[ATTEMPT_HEADER] ?? 1);
    this.logger.error(`${event.type} attempt ${attempt}/${MAX_ATTEMPTS} failed: ${error.message}`);

    if (attempt < MAX_ATTEMPTS) {
      channel.sendToQueue(`${queue}.retry`, message.content, {
        persistent: true,
        headers: { [ATTEMPT_HEADER]: attempt + 1 },
      });
      await channel.waitForConfirms();
      channel.ack(message);
      return;
    }
    try {
      await handler.onExhausted?.(event, error);
    } catch (cause) {
      this.logger.error(`onExhausted failed for ${event.type}: ${toError(cause).message}`);
    }
    channel.nack(message, false, false);
  }

  private parse(message: ConsumeMessage): DomainEvent | null {
    try {
      return eventSchema.parse(JSON.parse(message.content.toString('utf8')));
    } catch (cause) {
      this.logger.error(`Discarding malformed message: ${toError(cause).message}`);
      return null;
    }
  }
}

async function declareTopology(channel: ConfirmChannel): Promise<void> {
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  for (const [queue, eventTypes] of Object.entries(QUEUE_BINDINGS)) {
    await channel.assertQueue(`${queue}.dlq`, { durable: true });
    await channel.assertQueue(`${queue}.retry`, {
      durable: true,
      messageTtl: RETRY_DELAY_MS,
      deadLetterExchange: '',
      deadLetterRoutingKey: queue,
    });
    await channel.assertQueue(queue, {
      durable: true,
      deadLetterExchange: '',
      deadLetterRoutingKey: `${queue}.dlq`,
    });
    for (const type of eventTypes) await channel.bindQueue(queue, EVENTS_EXCHANGE, type);
  }
}

const toError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

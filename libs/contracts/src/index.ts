import { z } from 'zod';

/**
 * The only thing the two services share: the events they exchange.
 * Both sides validate against these schemas, so a contract break fails loudly.
 */
export const EVENTS_EXCHANGE = 'bank.events';

export const EventType = {
  ImportRequested: 'import.requested',
  ImportProgressed: 'import.progressed',
  ImportCompleted: 'import.completed',
  ImportFailed: 'import.failed',
} as const;
export type EventType = (typeof EventType)[keyof typeof EventType];

export const Queue = {
  /** Consumed by transaction-service. */
  ImportRequested: 'transaction-service.import-requested',
  /** Consumed by import-service. */
  ImportStatus: 'import-service.import-status',
} as const;

/**
 * Declared by every service on connect. If only the consumer declared its queue, an event
 * published before that consumer had ever started would be silently dropped by the broker.
 */
export const QUEUE_BINDINGS: Record<string, EventType[]> = {
  [Queue.ImportRequested]: [EventType.ImportRequested],
  [Queue.ImportStatus]: [
    EventType.ImportProgressed,
    EventType.ImportCompleted,
    EventType.ImportFailed,
  ],
};

const importRequestedPayload = z.object({
  importId: z.uuid(),
  objectKey: z.string().min(1),
  format: z.enum(['CSV', 'XLSX']),
});

/** Counters are cumulative, never deltas, so replaying an event is harmless. */
const importCountersPayload = z.object({
  importId: z.uuid(),
  processedRows: z.number().int().nonnegative(),
  insertedRows: z.number().int().nonnegative(),
  failedRows: z.number().int().nonnegative(),
});

const importFailedPayload = z.object({ importId: z.uuid(), reason: z.string() });

export type FileFormat = z.infer<typeof importRequestedPayload>['format'];

export const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal(EventType.ImportRequested), payload: importRequestedPayload }),
  z.object({ type: z.literal(EventType.ImportProgressed), payload: importCountersPayload }),
  z.object({ type: z.literal(EventType.ImportCompleted), payload: importCountersPayload }),
  z.object({ type: z.literal(EventType.ImportFailed), payload: importFailedPayload }),
]);

export type DomainEvent = z.infer<typeof eventSchema>;
export type ImportRequested = z.infer<typeof importRequestedPayload>;
export type ImportCounters = z.infer<typeof importCountersPayload>;
export type ImportFailed = z.infer<typeof importFailedPayload>;

/** Response of transaction-service `GET /internal/imports/:id/errors`. */
export const rowErrorPageSchema = z.object({
  items: z.array(
    z.object({
      sheet: z.string().nullable(),
      rowNumber: z.number().int(),
      raw: z.record(z.string(), z.string()),
      errors: z.array(z.object({ field: z.string(), code: z.string(), message: z.string() })),
    }),
  ),
  /** Opaque: pass it back as `after`. */
  nextCursor: z.number().int().nullable(),
});
export type RowErrorPage = z.infer<typeof rowErrorPageSchema>;

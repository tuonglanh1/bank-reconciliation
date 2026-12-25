import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventType, ImportRequested } from '@app/contracts';
import { MessagingService } from '@app/messaging';
import { StorageService } from '@app/storage';
import { config } from '../../config';
import { InvalidFileError, RawRow, RejectedRow, TransactionRow } from '../domain/transaction-row';
import { validateRow } from '../domain/validate-row';
import { ImportJob, ImportJobRepository, PARSERS, type ParserRegistry } from './ports';

/**
 * Safe to run any number of times for the same import:
 *  - a finished import only announces its result again;
 *  - an interrupted one resumes after its last checkpoint.
 */
@Injectable()
export class ProcessImportUseCase {
  private readonly logger = new Logger(ProcessImportUseCase.name);

  constructor(
    private readonly storage: StorageService,
    private readonly jobs: ImportJobRepository,
    private readonly messaging: MessagingService,
    @Inject(PARSERS) private readonly parsers: ParserRegistry,
  ) {}

  async execute(request: ImportRequested): Promise<void> {
    const { importId } = request;
    const job = await this.jobs.startOrResume(importId);
    if (job.status === 'FAILED') return this.publishFailed(importId, job.failureReason ?? 'Failed');

    if (job.status === 'PROCESSING') {
      if (job.lastPosition > 0) this.logger.log(`Resuming ${importId} after position ${job.lastPosition}`);
      try {
        await this.importRows(request, job);
      } catch (error) {
        if (error instanceof InvalidFileError) return this.fail(importId, error.message);
        throw error; // infrastructure problem: let messaging retry
      }
    }
    const counters = await this.jobs.complete(importId);
    await this.messaging.publish({ type: EventType.ImportCompleted, payload: counters });
    this.logger.log(`Completed ${importId}: ${JSON.stringify(counters)}`);
  }

  async fail(importId: string, reason: string): Promise<void> {
    this.logger.warn(`Import ${importId} failed: ${reason}`);
    await this.jobs.fail(importId, reason);
    await this.publishFailed(importId, reason);
  }

  private async importRows({ importId, objectKey, format }: ImportRequested, job: ImportJob) {
    const source = await this.storage.open(objectKey);
    let accepted: TransactionRow[] = [];
    let rejected: RejectedRow[] = [];
    let lastPosition = 0;

    const flush = async () => {
      if (accepted.length + rejected.length === 0) return;
      const counters = await this.jobs.saveBatch(importId, { accepted, rejected, lastPosition });
      await this.messaging.publish({ type: EventType.ImportProgressed, payload: counters });
      accepted = [];
      rejected = [];
    };

    try {
      // Backpressure comes for free: nothing more is read while a batch is being written.
      for await (const raw of this.parsers[format].parse(source)) {
        lastPosition = raw.position;
        if (lastPosition <= job.lastPosition) continue;
        const result = validateRow(raw);
        if (result.ok) accepted.push(result.row);
        else rejected.push({ ...describe(raw), errors: result.errors });
        if (accepted.length + rejected.length >= config.BATCH_SIZE) await flush();
      }
      await flush();
    } finally {
      source.destroy();
    }
    if (lastPosition === 0) throw new InvalidFileError('File has no data rows');
  }

  private publishFailed(importId: string, reason: string): Promise<void> {
    return this.messaging.publish({ type: EventType.ImportFailed, payload: { importId, reason } });
  }
}

const describe = ({ position, sheet, rowNumber, date, content, amount, type }: RawRow) => ({
  position,
  sheet,
  rowNumber,
  raw: { date, content, amount, type },
});

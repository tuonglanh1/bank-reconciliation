import { Readable } from 'node:stream';
import { DomainEvent, ImportCounters } from '@app/contracts';
import { MessagingService } from '@app/messaging';
import { StorageService } from '@app/storage';
import { CsvTransactionParser } from '../infrastructure/csv.parser';
import { Batch, ImportJob, ImportJobRepository } from './ports';
import { ProcessImportUseCase } from './process-import.usecase';

const importId = '6f0d2a6e-1111-4222-8333-444455556666';
const FILE = [
  'date,content,amount,type',
  '21/03/2020 10:20:11,first,+100.000,Deposit',
  '20/03/2020 20:20:11,second,-50.000,Withdraw',
  '20/03/2020 20:20:11,broken,-50.000,Deposit',
].join('\n');

class InMemoryJobs extends ImportJobRepository {
  batches: Batch[] = [];
  constructor(readonly job: ImportJob) {
    super();
  }
  async startOrResume() {
    return this.job;
  }
  async saveBatch(_id: string, batch: Batch): Promise<ImportCounters> {
    this.batches.push(batch);
    this.job.counters.insertedRows += batch.accepted.length;
    this.job.counters.failedRows += batch.rejected.length;
    this.job.counters.processedRows += batch.accepted.length + batch.rejected.length;
    return { ...this.job.counters };
  }
  async complete() {
    this.job.status = 'COMPLETED';
    return this.job.counters;
  }
  async fail(_id: string, reason: string) {
    this.job.status = 'FAILED';
    this.job.failureReason = reason;
  }
}

function setup(options: { file?: string; job?: Partial<ImportJob>; storageError?: Error } = {}) {
  const jobs = new InMemoryJobs({
    status: 'PROCESSING',
    lastPosition: 0,
    counters: { importId, processedRows: 0, insertedRows: 0, failedRows: 0 },
    failureReason: null,
    ...options.job,
  });
  const events: DomainEvent[] = [];
  const open = jest.fn(async () => {
    if (options.storageError) throw options.storageError;
    return Readable.from([Buffer.from(options.file ?? FILE)]);
  });
  const useCase = new ProcessImportUseCase(
    { open } as unknown as StorageService,
    jobs,
    { publish: async (e: DomainEvent) => void events.push(e) } as unknown as MessagingService,
    { CSV: new CsvTransactionParser(), XLSX: new CsvTransactionParser() },
  );
  const run = () => useCase.execute({ importId, objectKey: 'key', format: 'CSV' });
  return { run, jobs, events, open };
}

describe('ProcessImportUseCase', () => {
  it('stores valid rows, reports invalid ones and announces completion', async () => {
    const { run, jobs, events } = setup();
    await run();
    expect(jobs.batches[0].accepted.map((row) => row.amount)).toEqual(['100000', '-50000']);
    expect(jobs.batches[0].rejected.map((row) => row.rowNumber)).toEqual([4]);
    expect(events.map((event) => event.type)).toEqual(['import.progressed', 'import.completed']);
    expect(events[1].payload).toMatchObject({ processedRows: 3, insertedRows: 2, failedRows: 1 });
  });

  it('resumes after the checkpoint', async () => {
    const { run, jobs } = setup({ job: { lastPosition: 2 } });
    await run();
    expect(jobs.batches[0].accepted.map((row) => row.position)).toEqual([3]);
  });

  it('completes when the crash happened after the last batch', async () => {
    const { run, jobs, events } = setup({ job: { lastPosition: 4 } });
    await run();
    expect(jobs.batches).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(['import.completed']);
  });

  it('only repeats the announcement for a finished import', async () => {
    const { run, events, open } = setup({ job: { status: 'COMPLETED' } });
    await run();
    expect(open).not.toHaveBeenCalled();
    expect(events.map((event) => event.type)).toEqual(['import.completed']);
  });

  it('fails an unusable file without asking for a retry', async () => {
    const { run, jobs, events } = setup({ file: 'date,content,amount,type\n' });
    await run();
    expect(jobs.job.status).toBe('FAILED');
    expect(events).toEqual([
      { type: 'import.failed', payload: { importId, reason: 'File has no data rows' } },
    ]);
  });

  it('rethrows infrastructure errors so that messaging retries', async () => {
    const { run, jobs, events } = setup({ storageError: new Error('storage down') });
    await expect(run()).rejects.toThrow('storage down');
    expect(jobs.job.status).toBe('PROCESSING');
    expect(events).toEqual([]);
  });
});

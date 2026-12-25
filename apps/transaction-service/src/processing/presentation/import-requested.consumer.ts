import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { DomainEvent, EventType, Queue } from '@app/contracts';
import { EventHandler, MessagingService } from '@app/messaging';
import { ProcessImportUseCase } from '../application/process-import.usecase';

@Injectable()
export class ImportRequestedConsumer implements EventHandler, OnApplicationBootstrap {
  constructor(
    private readonly messaging: MessagingService,
    private readonly processImport: ProcessImportUseCase,
  ) {}

  onApplicationBootstrap(): void {
    this.messaging.subscribe(Queue.ImportRequested, this);
  }

  async handle(event: DomainEvent): Promise<void> {
    if (event.type === EventType.ImportRequested) await this.processImport.execute(event.payload);
  }

  /** The client gets a generic reason; the technical one is in our logs. */
  async onExhausted(event: DomainEvent): Promise<void> {
    await this.processImport.fail(
      event.payload.importId,
      'Internal processing error, please upload the file again',
    );
  }
}

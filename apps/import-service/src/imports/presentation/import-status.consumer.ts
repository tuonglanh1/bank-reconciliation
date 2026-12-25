import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { DomainEvent, EventType, Queue } from '@app/contracts';
import { EventHandler, MessagingService } from '@app/messaging';
import { ImportRepository } from '../infrastructure/import.repository';

@Injectable()
export class ImportStatusConsumer implements EventHandler, OnApplicationBootstrap {
  constructor(
    private readonly messaging: MessagingService,
    private readonly imports: ImportRepository,
  ) {}

  onApplicationBootstrap(): void {
    this.messaging.subscribe(Queue.ImportStatus, this);
  }

  async handle(event: DomainEvent): Promise<void> {
    switch (event.type) {
      case EventType.ImportProgressed:
        return this.imports.applyCounters(event.payload, 'PROCESSING');
      case EventType.ImportCompleted:
        return this.imports.applyCounters(event.payload, 'COMPLETED');
      case EventType.ImportFailed:
        return this.imports.markFailed(event.payload);
    }
  }
}

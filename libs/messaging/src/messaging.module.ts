import { DynamicModule, Module } from '@nestjs/common';
import { MessagingService } from './messaging.service';

@Module({})
export class MessagingModule {
  static forRoot(url: string): DynamicModule {
    return {
      module: MessagingModule,
      global: true,
      providers: [{ provide: MessagingService, useFactory: () => new MessagingService(url) }],
      exports: [MessagingService],
    };
  }
}

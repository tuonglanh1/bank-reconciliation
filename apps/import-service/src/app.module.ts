import { Controller, Get, Module, OnModuleInit } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { DatabaseModule } from '@app/database';
import { MessagingModule } from '@app/messaging';
import { StorageModule, StorageService } from '@app/storage';
import { ApiClientRegistry } from './auth/api-client.registry';
import { AuthController } from './auth/auth.controller';
import { config } from './config';
import { CreateImportUseCase } from './imports/application/create-import.usecase';
import { ImportRepository } from './imports/infrastructure/import.repository';
import { OutboxRelay } from './imports/infrastructure/outbox.relay';
import { TransactionServiceClient } from './imports/infrastructure/transaction-service.client';
import { ImportStatusConsumer } from './imports/presentation/import-status.consumer';
import { ImportsController } from './imports/presentation/imports.controller';

@Controller('health')
class HealthController {
  @Get()
  check() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [
    DatabaseModule.forRoot(config.IMPORT_DB_URL, 'apps/import-service/migrations'),
    MessagingModule.forRoot(config.RABBITMQ_URL),
    StorageModule.forRoot({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      bucket: config.S3_BUCKET,
      accessKey: config.S3_ACCESS_KEY,
      secretKey: config.S3_SECRET_KEY,
    }),
    JwtModule.register({
      secret: config.JWT_SECRET,
      signOptions: { algorithm: 'HS256', expiresIn: config.JWT_TTL_SECONDS },
    }),
  ],
  controllers: [HealthController, AuthController, ImportsController],
  providers: [
    { provide: ApiClientRegistry, useFactory: () => new ApiClientRegistry(config.API_CLIENTS) },
    CreateImportUseCase,
    ImportRepository,
    TransactionServiceClient,
    OutboxRelay,
    ImportStatusConsumer,
  ],
})
export class AppModule implements OnModuleInit {
  constructor(private readonly storage: StorageService) {}

  async onModuleInit(): Promise<void> {
    await this.storage.ensureBucket();
  }
}

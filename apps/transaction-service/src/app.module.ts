import { Controller, Get, Module } from '@nestjs/common';
import { DatabaseModule } from '@app/database';
import { MessagingModule } from '@app/messaging';
import { StorageModule } from '@app/storage';
import { config } from './config';
import { ImportJobRepository, PARSERS, ParserRegistry } from './processing/application/ports';
import { ProcessImportUseCase } from './processing/application/process-import.usecase';
import { CsvTransactionParser } from './processing/infrastructure/csv.parser';
import { PgImportJobRepository } from './processing/infrastructure/pg-import-job.repository';
import { RowErrorQuery } from './processing/infrastructure/row-error.query';
import { XlsxTransactionParser } from './processing/infrastructure/xlsx.parser';
import { ImportRequestedConsumer } from './processing/presentation/import-requested.consumer';
import { InternalImportsController } from './processing/presentation/internal-imports.controller';

const parsers: ParserRegistry = {
  CSV: new CsvTransactionParser(),
  XLSX: new XlsxTransactionParser(),
};

@Controller('health')
class HealthController {
  @Get()
  check() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [
    DatabaseModule.forRoot(config.TRANSACTION_DB_URL, 'apps/transaction-service/migrations'),
    MessagingModule.forRoot(config.RABBITMQ_URL),
    StorageModule.forRoot({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      bucket: config.S3_BUCKET,
      accessKey: config.S3_ACCESS_KEY,
      secretKey: config.S3_SECRET_KEY,
    }),
  ],
  controllers: [HealthController, InternalImportsController],
  providers: [
    { provide: PARSERS, useValue: parsers },
    { provide: ImportJobRepository, useClass: PgImportJobRepository },
    ProcessImportUseCase,
    RowErrorQuery,
    ImportRequestedConsumer,
  ],
})
export class AppModule {}

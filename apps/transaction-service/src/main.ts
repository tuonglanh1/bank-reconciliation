import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { config } from './config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(config.TRANSACTION_SERVICE_PORT);
  Logger.log(`transaction-service listening on :${config.TRANSACTION_SERVICE_PORT}`, 'Bootstrap');
}
void bootstrap();

import { DynamicModule, Module } from '@nestjs/common';
import { Database } from './database';

@Module({})
export class DatabaseModule {
  static forRoot(url: string, migrationsDir: string): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: Database,
          // Awaited by Nest, so the service never serves traffic on an outdated schema.
          useFactory: async () => {
            const database = new Database(url);
            await database.migrate(migrationsDir);
            return database;
          },
        },
      ],
      exports: [Database],
    };
  }
}

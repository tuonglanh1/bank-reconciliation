import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FileFormat } from '@app/contracts';
import { StorageService } from '@app/storage';
import { EmptyFileError, UnsupportedFileError } from '../domain/import';
import { ImportRepository } from '../infrastructure/import.repository';
import { FileInspector } from './file-inspector';

const FORMATS = new Map<string, FileFormat>([
  ['.csv', 'CSV'],
  ['.xlsx', 'XLSX'],
]);

export interface UploadedFile {
  fileName: string;
  stream: Readable;
}

@Injectable()
export class CreateImportUseCase {
  private readonly logger = new Logger(CreateImportUseCase.name);

  constructor(
    private readonly storage: StorageService,
    private readonly imports: ImportRepository,
  ) {}

  async execute(clientId: string, file: UploadedFile): Promise<{ importId: string }> {
    const format = FORMATS.get(extname(file.fileName).toLowerCase());
    if (!format) throw new UnsupportedFileError('Only .csv and .xlsx files are supported');
    const id = randomUUID();
    const objectKey = `imports/${id}.${format.toLowerCase()}`; // never derived from the client's file name

    try {
      const inspector = new FileInspector(format);
      await Promise.all([pipeline(file.stream, inspector), this.storage.put(objectKey, inspector)]);
      if (inspector.sizeBytes === 0) throw new EmptyFileError('File is empty');

      await this.imports.createWithEvent({
        id,
        format,
        clientId,
        fileName: file.fileName,
        objectKey,
        checksum: inspector.checksum(),
        sizeBytes: inspector.sizeBytes,
      });
      return { importId: id };
    } catch (error) {
      file.stream.destroy();
      await this.storage
        .delete(objectKey)
        .catch((e: Error) => this.logger.warn(`Could not delete ${objectKey}: ${e.message}`));
      throw error;
    }
  }
}

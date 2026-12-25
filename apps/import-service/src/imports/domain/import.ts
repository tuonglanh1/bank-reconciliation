import type { FileFormat } from '@app/contracts';

export type ImportStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface NewImport {
  id: string;
  format: FileFormat;
  clientId: string;
  fileName: string;
  objectKey: string;
  checksum: string;
  sizeBytes: number;
}

export interface ImportView {
  id: string;
  fileName: string;
  sizeBytes: number;
  status: ImportStatus;
  processedRows: number;
  insertedRows: number;
  failedRows: number;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class DuplicateImportError extends Error {
  constructor(readonly existingImportId: string) {
    super('This file has already been imported');
  }
}

export class UnsupportedFileError extends Error {}
export class EmptyFileError extends Error {}
export class FileTooLargeError extends Error {}

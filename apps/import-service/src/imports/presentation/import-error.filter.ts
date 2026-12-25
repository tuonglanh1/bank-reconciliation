import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import {
  DuplicateImportError,
  EmptyFileError,
  FileTooLargeError,
  UnsupportedFileError,
} from '../domain/import';

/** Keeps HTTP status codes out of the domain. */
@Catch(DuplicateImportError, EmptyFileError, FileTooLargeError, UnsupportedFileError)
export class ImportErrorFilter implements ExceptionFilter {
  catch(error: Error, host: ArgumentsHost): void {
    const statusCode = this.statusOf(error);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(statusCode)
      .json({
        statusCode,
        message: error.message,
        ...(error instanceof DuplicateImportError && { importId: error.existingImportId }),
      });
  }

  private statusOf(error: Error): number {
    if (error instanceof DuplicateImportError) return 409;
    if (error instanceof FileTooLargeError) return 413;
    if (error instanceof UnsupportedFileError) return 415;
    return 400;
  }
}

import { BadRequestException } from '@nestjs/common';
import busboy from 'busboy';
import type { Request } from 'express';
import { FileTooLargeError } from '../domain/import';
import type { UploadedFile } from '../application/create-import.usecase';

/**
 * Hands the `file` part to `handle` as a stream while it is still arriving, so the upload is
 * never buffered in memory or on local disk.
 */
export function receiveFile<T>(
  request: Request,
  maxBytes: number,
  handle: (file: UploadedFile) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: request.headers,
        defParamCharset: 'utf8',
        limits: { files: 1, fileSize: maxBytes },
      });
    } catch {
      reject(new BadRequestException('Expected a multipart/form-data request'));
      return;
    }

    let fileStream: NodeJS.ReadableStream & { destroy(error?: Error): unknown };
    let accepted = false;
    const fail = (error: Error) => {
      request.unpipe(parser);
      request.resume(); // drain the rest so the client can read our response
      reject(error);
    };

    parser.on('file', (field, stream, info) => {
      if (field !== 'file' || !info.filename) {
        stream.resume();
        return;
      }
      accepted = true;
      fileStream = stream;
      stream.on('error', () => undefined); // reported through handle(); avoids an unhandled event
      stream.on('limit', () =>
        stream.destroy(new FileTooLargeError(`File exceeds the ${maxBytes} byte limit`)),
      );
      handle({ fileName: info.filename, stream }).then(resolve, fail);
    });
    parser.on('error', (error) => {
      if (accepted) fileStream.destroy(error as Error);
      fail(new BadRequestException('Malformed multipart body'));
    });
    parser.on('close', () => {
      if (!accepted) fail(new BadRequestException('Multipart field "file" is required'));
    });
    request.on('close', () => {
      if (!request.complete && accepted) fileStream.destroy(new Error('Client aborted the upload'));
    });
    request.pipe(parser);
  });
}

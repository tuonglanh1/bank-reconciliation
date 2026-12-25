import { createHash } from 'node:crypto';
import { Transform, TransformCallback } from 'node:stream';
import type { FileFormat } from '@app/contracts';
import { UnsupportedFileError } from '../domain/import';

const ZIP_SIGNATURE = Buffer.from('PK\u0003\u0004');

/** Measures, hashes and sniffs a file while it streams through; the extension is not trusted. */
export class FileInspector extends Transform {
  private readonly hash = createHash('sha256');
  private head = Buffer.alloc(0);
  sizeBytes = 0;

  constructor(private readonly format: FileFormat) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    const problem = this.format === 'CSV' ? this.checkText(chunk) : this.checkZip(chunk);
    if (problem) {
      callback(new UnsupportedFileError(problem));
      return;
    }
    this.hash.update(chunk);
    this.sizeBytes += chunk.length;
    callback(null, chunk);
  }

  checksum(): string {
    return this.hash.digest('hex');
  }

  /** UTF-8 text has no NUL bytes; spreadsheets, archives and UTF-16 files do. */
  private checkText(chunk: Buffer): string | null {
    return chunk.includes(0) ? 'File content is not UTF-8 CSV text' : null;
  }

  /** An .xlsx is a zip archive. Old .xls and password-protected workbooks are not. */
  private checkZip(chunk: Buffer): string | null {
    if (this.head.length >= ZIP_SIGNATURE.length) return null;
    this.head = Buffer.concat([this.head, chunk.subarray(0, ZIP_SIGNATURE.length)]);
    return this.head.subarray(0, 4).equals(ZIP_SIGNATURE.subarray(0, this.head.length))
      ? null
      : 'File content is not an .xlsx workbook, or it is password-protected';
  }
}

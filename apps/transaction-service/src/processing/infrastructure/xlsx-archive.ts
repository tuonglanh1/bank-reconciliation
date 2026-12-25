import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import { SaxesParser } from 'saxes';
import { Entry, open, ZipFile } from 'yauzl';
import { InvalidFileError } from '../domain/transaction-row';

const MAX_ENTRIES = 10_000;
/** A small zip can expand to terabytes. Sheets are streamed; shared strings must fit in memory. */
export const MAX_PART_BYTES = 2 * 1024 ** 3;
export const MAX_IN_MEMORY_PART_BYTES = 200 * 1024 ** 2;

export interface XmlHandlers {
  open?(name: string, attributes: Record<string, string>): void;
  close?(name: string): void;
  text?(value: string): void;
}

/** Random access to the XML parts of a workbook on disk. */
export class XlsxArchive {
  private constructor(
    private readonly zip: ZipFile,
    private readonly entries: Map<string, Entry>,
  ) {}

  static async open(path: string): Promise<XlsxArchive> {
    const zip = await new Promise<ZipFile>((resolve, reject) =>
      // yauzl checks that each part really has the size it declares, so the limits below hold.
      open(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, file) =>
        error ? reject(error) : resolve(file),
      ),
    );
    try {
      const entries = await new Promise<Map<string, Entry>>((resolve, reject) => {
        const found = new Map<string, Entry>();
        if (zip.entryCount > MAX_ENTRIES) reject(new InvalidFileError('Workbook has too many parts'));
        zip.on('entry', (entry: Entry) => {
          found.set(entry.fileName.toLowerCase(), entry);
          zip.readEntry();
        });
        zip.on('end', () => resolve(found));
        zip.on('error', reject);
        zip.readEntry();
      });
      return new XlsxArchive(zip, entries);
    } catch (error) {
      zip.close();
      throw error;
    }
  }

  has(name: string): boolean {
    return this.entries.has(name.toLowerCase());
  }

  close(): void {
    this.zip.close();
  }

  /** Parses a part chunk by chunk, yielding after each so the caller can drain what it collected. */
  async *walk(name: string, maxBytes: number, handlers: XmlHandlers): AsyncGenerator<void> {
    const entry = this.entries.get(name.toLowerCase());
    if (!entry) throw new InvalidFileError(`Workbook part ${name} is missing`);
    if (entry.uncompressedSize > maxBytes) {
      throw new InvalidFileError('Workbook is too large when unpacked; please upload it as CSV');
    }
    const stream = await new Promise<Readable>((resolve, reject) =>
      this.zip.openReadStream(entry, (error, file) => (error ? reject(error) : resolve(file))),
    );
    // saxes never expands custom entities, so "billion laughs" and XXE payloads are just errors.
    const parser = new SaxesParser();
    const { open: onOpen, close: onClose, text: onText } = handlers;
    if (onOpen) {
      parser.on('opentag', (tag) => onOpen(localName(tag.name), tag.attributes));
    }
    if (onClose) parser.on('closetag', (tag) => onClose(localName(tag.name)));
    if (onText) {
      parser.on('text', onText);
      parser.on('cdata', onText);
    }
    const decoder = new StringDecoder('utf8');
    try {
      for await (const chunk of stream) {
        parser.write(decoder.write(chunk as Buffer));
        yield;
      }
      parser.close();
      yield;
    } finally {
      stream.destroy();
    }
  }

  async read(name: string, maxBytes: number, handlers: XmlHandlers): Promise<void> {
    for await (const _ of this.walk(name, maxBytes, handlers)) void _;
  }
}

/** Some writers prefix every element ("x:row"). */
const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

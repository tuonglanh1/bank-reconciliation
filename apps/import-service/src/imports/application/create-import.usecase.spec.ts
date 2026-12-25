import { Readable } from 'node:stream';
import { StorageService } from '@app/storage';
import { DuplicateImportError, EmptyFileError, UnsupportedFileError } from '../domain/import';
import { ImportRepository } from '../infrastructure/import.repository';
import { CreateImportUseCase } from './create-import.usecase';

function setup(createWithEvent = jest.fn(async () => undefined)) {
  const storage = {
    put: jest.fn(async (_key: string, body: Readable) => {
      for await (const chunk of body) void chunk;
    }),
    delete: jest.fn(async () => undefined),
  };
  const useCase = new CreateImportUseCase(
    storage as unknown as StorageService,
    { createWithEvent } as unknown as ImportRepository,
  );
  const upload = (content: string, fileName = 'a.csv') =>
    useCase.execute('client', {
      fileName,
      stream: content ? Readable.from([Buffer.from(content)]) : Readable.from([]),
    });
  return { upload, storage, createWithEvent };
}

describe('CreateImportUseCase', () => {
  it('stores the file and records its checksum and size', async () => {
    const { upload, storage, createWithEvent } = setup();
    const { importId } = await upload('abc');
    expect(createWithEvent).toHaveBeenCalledWith({
      id: importId,
      format: 'CSV',
      clientId: 'client',
      fileName: 'a.csv',
      objectKey: `imports/${importId}.csv`,
      checksum: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      sizeBytes: 3,
    });
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('rejects other extensions before storing anything', async () => {
    const { upload, storage } = setup();
    await expect(upload('abc', 'a.exe')).rejects.toThrow(UnsupportedFileError);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('accepts a workbook', async () => {
    const { upload, createWithEvent } = setup();
    await upload('PK\u0003\u0004\u0000', 'A.XLSX');
    expect(createWithEvent).toHaveBeenCalledWith(expect.objectContaining({ format: 'XLSX' }));
  });

  it.each([
    ['binary content renamed to .csv', 'a.csv', 'PK\u0003\u0004\u0000', UnsupportedFileError],
    ['text renamed to .xlsx', 'a.xlsx', 'date,content', UnsupportedFileError],
    ['an empty file', 'a.csv', '', EmptyFileError],
  ])('rejects %s and cleans up', async (_name, fileName, content, expected) => {
    const { upload, storage, createWithEvent } = setup();
    await expect(upload(content, fileName)).rejects.toThrow(expected);
    expect(createWithEvent).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('removes the stored copy of a duplicate', async () => {
    const { upload, storage } = setup(
      jest.fn(async () => {
        throw new DuplicateImportError('existing');
      }),
    );
    await expect(upload('abc')).rejects.toThrow(DuplicateImportError);
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });
});

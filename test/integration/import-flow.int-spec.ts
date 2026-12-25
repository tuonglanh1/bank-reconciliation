import { connect } from 'amqplib';
import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { EVENTS_EXCHANGE, EventType, RowErrorPage } from '@app/contracts';
import { Infrastructure, startInfrastructure } from './infrastructure';
import { freePort, ServiceProcess, sleep } from './service-process';

interface ImportStatus {
  status: string;
  processedRows: number;
  insertedRows: number;
  failedRows: number;
  failureReason: string | null;
}

const HEADER = 'date,content,amount,type\n';
const SECRET = 'integration-secret';
const salt = randomBytes(16);
const secretHash = `${salt.toString('hex')}:${scryptSync(SECRET, salt, 32).toString('hex')}`;

let infrastructure: Infrastructure;
let importService: ServiceProcess;
let transactionService: ServiceProcess;
let db: Pool;
let token: string;
let workDir: string;

const login = async (clientId: string): Promise<string> => {
  const response = await fetch(`${importService.url}/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId, clientSecret: SECRET }),
  });
  return ((await response.json()) as { accessToken: string }).accessToken;
};

const get = (path: string, as = token) =>
  fetch(importService.url + path, { headers: { authorization: `Bearer ${as}` } });

const upload = async (content: string | Buffer, fileName = 'file.csv') => {
  const form = new FormData();
  form.append('file', new Blob([content]), fileName);
  const response = await fetch(`${importService.url}/imports`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return {
    statusCode: response.status,
    importId: ((await response.json()) as { importId: string }).importId,
  };
};

const statusOf = async (id: string) => (await (await get(`/imports/${id}`)).json()) as ImportStatus;

const waitFor = async (id: string, until: (status: ImportStatus) => boolean) => {
  for (const deadline = Date.now() + 90_000; Date.now() < deadline; await sleep(50)) {
    const status = await statusOf(id);
    if (until(status)) return status;
  }
  throw new Error(`Timed out: ${JSON.stringify(await statusOf(id))}`);
};
const waitUntilDone = (id: string) =>
  waitFor(id, ({ status }) => status === 'COMPLETED' || status === 'FAILED');

const storedRows = async (id: string) => {
  const { rows } = await db.query<{ total: number; amount: string }>(
    `SELECT count(*)::int AS total, coalesce(sum(amount), 0) AS amount
     FROM transactions WHERE import_id = $1`,
    [id],
  );
  return rows[0];
};

const generate = (rows: number, fileName: string, invalidEvery = 0): Buffer => {
  const path = join(workDir, fileName);
  execFileSync(process.execPath, [
    'scripts/generate-file.mjs',
    String(rows),
    path,
    String(invalidEvery),
  ]);
  return readFileSync(path);
};

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'integration-'));
  infrastructure = await startInfrastructure();
  const [importPort, transactionPort] = [await freePort(), await freePort()];
  const scopes = ['imports:read', 'imports:write'];
  const env = {
    IMPORT_SERVICE_PORT: String(importPort),
    TRANSACTION_SERVICE_PORT: String(transactionPort),
    TRANSACTION_SERVICE_URL: `http://localhost:${transactionPort}`,
    IMPORT_DB_URL: infrastructure.importDbUrl,
    TRANSACTION_DB_URL: infrastructure.transactionDbUrl,
    RABBITMQ_URL: infrastructure.rabbitmqUrl,
    S3_ENDPOINT: infrastructure.s3Endpoint,
    S3_BUCKET: 'integration-tests',
    S3_ACCESS_KEY: 'minioadmin',
    S3_SECRET_KEY: 'minioadmin',
    JWT_SECRET: randomBytes(32).toString('hex'),
    INTERNAL_API_KEY: randomBytes(32).toString('hex'),
    API_CLIENTS: JSON.stringify([
      { clientId: 'bank-a', secretHash, scopes },
      { clientId: 'bank-b', secretHash, scopes },
    ]),
    BATCH_SIZE: '1000',
  };
  importService = new ServiceProcess('import-service', `http://localhost:${importPort}`, env);
  transactionService = new ServiceProcess(
    'transaction-service',
    `http://localhost:${transactionPort}`,
    env,
  );
  await Promise.all([importService.start(), transactionService.start()]);
  db = new Pool({ connectionString: infrastructure.transactionDbUrl });
  token = await login('bank-a');
});

afterAll(async () => {
  await db?.end();
  await Promise.all([importService?.stop(), transactionService?.stop()]);
  await infrastructure?.stop();
  rmSync(workDir, { recursive: true, force: true });
});

it('imports a CSV file, stores valid rows and reports the others', async () => {
  const { statusCode, importId } = await upload(
    `${HEADER}21/03/2020 10:20:11,"Chuyển khoản, A",+100.000,Deposit\n` +
      '20/03/2020 20:20:11,B,-50.000,Withdraw\n20/03/2020 20:20:11,C,-1,Deposit\n',
  );
  expect(statusCode).toBe(202);
  expect(await waitUntilDone(importId)).toMatchObject({
    status: 'COMPLETED',
    processedRows: 3,
    insertedRows: 2,
    failedRows: 1,
  });

  const { rows } = await db.query(
    'SELECT transaction_date, content, amount, type FROM transactions WHERE import_id = $1 ORDER BY position',
    [importId],
  );
  expect(rows).toEqual([
    {
      transaction_date: new Date('2020-03-21T03:20:11Z'),
      content: 'Chuyển khoản, A',
      amount: '100000',
      type: 'DEPOSIT',
    },
    {
      transaction_date: new Date('2020-03-20T13:20:11Z'),
      content: 'B',
      amount: '-50000',
      type: 'WITHDRAW',
    },
  ]);
  const page = (await (await get(`/imports/${importId}/errors`)).json()) as RowErrorPage;
  expect(page.items).toMatchObject([
    { sheet: null, rowNumber: 4, errors: [{ code: 'SIGN_TYPE_MISMATCH' }] },
  ]);
});

it('imports an XLSX workbook and pages through its row errors', async () => {
  const { importId } = await upload(generate(5_000, 'small.xlsx', 1_000), 'small.xlsx');
  expect(await waitUntilDone(importId)).toMatchObject({
    status: 'COMPLETED',
    insertedRows: 4_995,
    failedRows: 5,
  });
  const seen: string[] = [];
  let after: number | null = 0;
  while (after !== null) {
    const response = await get(`/imports/${importId}/errors?limit=2&after=${after}`);
    const page = (await response.json()) as RowErrorPage;
    seen.push(...page.items.map((item) => `${item.sheet}!${item.rowNumber}`));
    after = page.nextCursor;
  }
  expect(seen).toEqual(['Part 1!1001', 'Part 1!2001', 'Part 1!3001', 'Part 1!4001', 'Part 1!5001']);
});

it('refuses the same file twice but allows a retry after a failure', async () => {
  const good = `${HEADER}21/03/2020 10:20:11,once,+1,Deposit\n`;
  const first = await upload(good);
  expect(await upload(good)).toEqual({ statusCode: 409, importId: first.importId });

  const bad = 'date,content\nx,y\n';
  const failed = await upload(bad);
  expect(await waitUntilDone(failed.importId)).toMatchObject({
    status: 'FAILED',
    failureReason: 'Missing column(s): amount, type',
  });
  expect((await upload(bad)).statusCode).toBe(202);
});

it('hides imports from other clients and from anonymous callers', async () => {
  const { importId } = await upload(`${HEADER}21/03/2020 10:20:11,private,+1,Deposit\n`);
  const other = await login('bank-b');
  expect((await get(`/imports/${importId}`, other)).status).toBe(404);
  expect((await get(`/imports/${importId}/errors`, other)).status).toBe(404);
  expect((await fetch(`${importService.url}/imports/${importId}`)).status).toBe(401);
});

it.each(['csv', 'xlsx'])('resumes a %s import after the worker is killed', async (extension) => {
  const rows = 60_000;
  const { importId } = await upload(generate(rows, `big.${extension}`), `big.${extension}`);
  await waitFor(importId, ({ processedRows }) => processedRows >= 5_000);
  await transactionService.stop('SIGKILL');
  const { total } = await storedRows(importId);
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThan(rows); // otherwise the kill came too late to prove anything

  await transactionService.start();
  expect(await waitUntilDone(importId)).toMatchObject({ status: 'COMPLETED', insertedRows: rows });
  let expected = 0;
  for (let i = 1; i <= rows; i++) expected += (i % 2 ? -1 : 1) * ((i % 5_000) + 1) * 1_000;
  expect(await storedRows(importId)).toEqual({ total: rows, amount: String(expected) });
});

it('keeps an upload made while the worker is down', async () => {
  await transactionService.stop();
  const { statusCode, importId } = await upload(`${HEADER}21/03/2020 10:20:11,later,+7,Deposit\n`);
  expect(statusCode).toBe(202);
  expect((await get(`/imports/${importId}/errors`)).status).toBe(503);
  await transactionService.start();
  expect(await waitUntilDone(importId)).toMatchObject({ status: 'COMPLETED', insertedRows: 1 });
});

it('ignores a repeated import.requested event', async () => {
  const { importId } = await upload(`${HEADER}21/03/2020 10:20:11,repeat,+9,Deposit\n`);
  await waitUntilDone(importId);

  const event = {
    type: EventType.ImportRequested,
    payload: { importId, objectKey: `imports/${importId}.csv`, format: 'CSV' },
  };
  const connection = await connect(infrastructure.rabbitmqUrl);
  const channel = await connection.createConfirmChannel();
  channel.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)));
  await channel.waitForConfirms();
  await connection.close();

  // The queue is processed in order, so once this import is done the repeat has been handled too.
  const next = await upload(`${HEADER}21/03/2020 10:20:11,after repeat,+9,Deposit\n`);
  await waitUntilDone(next.importId);
  expect(await storedRows(importId)).toEqual({ total: 1, amount: '9' });
  expect(await statusOf(importId)).toMatchObject({ status: 'COMPLETED', insertedRows: 1 });
});

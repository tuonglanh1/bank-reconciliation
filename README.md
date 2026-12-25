# Bank Reconciliation System

Bank ABC's back office uploads an Excel (`.xlsx`) or CSV file of transactions over HTTP; each valid
row becomes one database record. Files with more than one million rows are supported.

## Architecture

```mermaid
flowchart LR
  client([Back office client]) -- "JWT + multipart upload" --> imp[import-service]
  imp -- "stream file" --> s3[(MinIO / S3)]
  imp -- "import + outbox event<br/>one transaction" --> idb[(import_service DB)]
  imp -- "import.requested" --> mq{{RabbitMQ}}
  mq --> txn[transaction-service]
  s3 -- "stream file" --> txn
  txn -- "COPY in batches" --> tdb[(transaction_service DB)]
  txn -- "import.progressed / completed / failed" --> mq
  mq --> imp
  imp -- "HTTP: row errors" --> txn
```

| Service | Owns | Responsibility |
|---|---|---|
| `import-service` | clients, imports, outbox | Public API, authorization, upload, import status |
| `transaction-service` | transactions, row errors, checkpoints | Parse, validate and store rows |

They communicate in two ways, each for a reason:

- **Asynchronously (RabbitMQ)** for the import itself. It takes seconds to minutes, so it must not
  hold an HTTP request open, and it must survive a restart. The message carries a *reference* to the
  file, not a million rows.
- **Synchronously (HTTP)** for reading row errors. The caller needs the answer now, and the data
  belongs to `transaction-service`. If it is down, the API answers `503`; uploads and status still work.

```mermaid
sequenceDiagram
  participant C as Client
  participant I as import-service
  participant Q as RabbitMQ
  participant T as transaction-service
  C->>I: POST /imports (file)
  I->>I: stream to storage, hash, save import + outbox
  I-->>C: 202 { importId }
  I->>Q: import.requested
  Q->>T: import.requested
  loop every 10,000 rows
    T->>T: validate, COPY, move checkpoint (one transaction)
    T->>Q: import.progressed
  end
  T->>Q: import.completed
  Q->>I: update status
  C->>I: GET /imports/:id
```

## Run it locally

Requires Docker, and Node.js 22+ for the helper scripts.

```bash
cp .env.example .env
docker compose up --build -d      # databases are created and migrated automatically
bash scripts/smoke.sh             # token -> upload -> poll -> row errors
```

To run the services outside Docker instead:

```bash
npm ci
cp .env.example .env
docker compose up -d postgres rabbitmq minio
npm run build
npm run start:import              # terminal 1, port 3000
npm run start:transaction         # terminal 2, port 3001
```

### Tests

```bash
npm ci
npm test                          # unit tests, no infrastructure needed
npm run test:integration          # both services as real processes; needs Docker (Testcontainers)
```

The integration tests cover CSV and XLSX imports, tenant isolation, killing the worker mid-import,
uploading while it is down, and duplicate messages. To use running servers instead of containers, set
`TEST_POSTGRES_URL`, `TEST_RABBITMQ_URL` and `TEST_S3_ENDPOINT` (see `test/integration/infrastructure.ts`).

The RabbitMQ console is at http://localhost:15672 (`bank` / `bank`) and MinIO's at
http://localhost:9001 (`minioadmin` / `minioadmin`).

## Try the API with cURL

**1. Get an access token**

```bash
curl -X POST http://localhost:3000/auth/token \
  -H 'Content-Type: application/json' \
  -d '{"clientId":"bank-abc-backoffice","clientSecret":"demo-secret-change-me"}'

export TOKEN=<accessToken from the response>
```

**2. Upload a file** (`202 Accepted`)

```bash
curl -X POST http://localhost:3000/imports \
  -H "Authorization: Bearer $TOKEN" \
  -F 'file=@samples/transactions-with-errors.csv;type=text/csv'

export IMPORT_ID=<importId from the response>
```

For Excel, send the workbook the same way:

```bash
curl -X POST http://localhost:3000/imports \
  -H "Authorization: Bearer $TOKEN" \
  -F 'file=@samples/transactions-two-sheets.xlsx'
```

**3. Follow progress** (`QUEUED` → `PROCESSING` → `COMPLETED` or `FAILED`)

```bash
curl http://localhost:3000/imports/$IMPORT_ID \
  -H "Authorization: Bearer $TOKEN"
```

**4. List rejected rows.** Pass `nextCursor` back as `after` to get the next page.

```bash
curl "http://localhost:3000/imports/$IMPORT_ID/errors?after=0&limit=100" \
  -H "Authorization: Bearer $TOKEN"
```

| Status | Meaning |
|---|---|
| `400` | No `file` field, or an empty file |
| `401` / `403` | Missing or invalid token / missing scope |
| `404` | Unknown import, or one that belongs to another client |
| `409` | This exact file was already imported; the response has the existing `importId` |
| `413` / `415` | File too large (500 MB by default) / not a UTF-8 CSV or an `.xlsx` |
| `503` | Row errors unavailable because `transaction-service` is down |

## Assumptions

The assignment leaves these open:

- `+100.000` means one hundred thousand VND (dots group thousands). `100.50` is rejected, not guessed.
  Amounts are stored as `BIGINT`, never as floats.
- Dates are in Vietnam time (UTC+7) and stored as `timestamptz`.
- A row whose sign contradicts its type (`-50.000`, Deposit) is an error.
- Valid rows are imported even when others are rejected. If the *file* is unusable (missing column,
  broken quoting), nothing is kept.
- In a workbook every non-empty sheet is imported and must have the header row. A sheet without it
  fails the import with the sheet's name, rather than being skipped silently.
- Excel cells may be text or real dates and numbers; both work. One case cannot be detected: under
  English regional settings Excel turns a typed `+100.000` into the number `100`, and only `100` is in
  the file. Format the column as text, or use CSV.
- Rows have no transaction ID, so two identical rows may both be genuine and both are stored. Only
  re-uploading the same file is treated as a duplicate.
- "Reconciliation" is the system's name; the assignment asks for importing only.

## Handling a million rows

- **Streaming.** The file is streamed from the request to storage and from storage to the parser.
  Reading pauses while a batch is being written.
- **XLSX.** A zip needs random access, so the worker copies it to a temporary file and streams the
  sheets from there. Excel keeps texts in a separate table, which must be held in memory, so XLSX needs
  more memory than CSV. Unpacked sizes are limited to stop zip bombs.
- **More than 1,048,576 rows** do not fit in one Excel sheet; they can be split over several.
- **Batched `COPY`.** Each batch goes into a temporary table with `COPY`, then into `transactions`
  with `ON CONFLICT DO NOTHING`, because `COPY` alone cannot skip conflicts.

Measured on a 2-core, 8 GB machine that also ran PostgreSQL, RabbitMQ and an S3 emulator:

| 1,000,000 rows | CSV (67 MB) | XLSX (23 MB) |
|---|---|---|
| Processing | 16 s | 25 s |
| Peak memory, `transaction-service` | 223 MB | 354 MB |

The CSV upload was answered in 0.9 s, with `import-service` peaking at 218 MB. A workbook of 1.2 million
rows on two sheets, with every text unique (the worst case), took 36 s and 594 MB.

Try it with `npm run generate -- 1000000 data/1m.csv 1000` (or `data/1m.xlsx`; run `npm ci` first), then
`bash scripts/smoke.sh data/1m.csv`.

## Reliability

| Failure | What happens |
|---|---|
| `import-service` crashes after saving an import | The event is in the **outbox** and is sent after restart |
| `transaction-service` crashes mid-file | RabbitMQ redelivers; work **resumes from the checkpoint**, which is saved in the same transaction as the rows |
| The same message is processed twice | A row lock, the checkpoint and `UNIQUE (import_id, position)` prevent duplicates |
| Storage or database is down | 3 attempts, 5 s apart, then the **dead-letter queue**; the import becomes `FAILED` and can be uploaded again |
| Events arrive late or twice | Counters are cumulative and final states never change |

Only `import-service` needs an outbox: an HTTP request is not redelivered after a crash. A RabbitMQ
message is, so `transaction-service` publishes its result *before* acknowledging.

There is no Saga, because no business transaction spans the two services.

## Principles, patterns and practices

- **Ports and adapters, dependency inversion** in `transaction-service`: the use case depends on
  `ImportJobRepository` and `TransactionFileParser`, so it is tested without a database.
- **Strategy** for file formats: CSV and XLSX are two parsers behind one interface, and both feed the
  same validation.
- **Repository** keeps SQL in one place. Plain SQL instead of an ORM, because `COPY`, row locks and
  partial indexes are the core of this problem.
- **Transactional outbox**, **idempotent consumer**, **retry with dead-letter queue**: see above.
- **Database per service**, with separate users that cannot connect to each other's database.
- **Shared contracts**: both services validate events against the same schemas.
- **Security**: scrypt-hashed client secrets, short-lived JWTs with scopes, imports visible to their
  owner only, size limit, content check, storage keys that never use the client's file name, and an
  API key between services.

## Folder structure

```
apps/
  import-service/
    migrations/
    src/auth/                  client credentials, JWT guard, scopes
    src/imports/
      domain/                  types and business errors
      application/             upload use case
      infrastructure/          repository, outbox relay, transaction-service client
      presentation/            controller, multipart streaming, status consumer
  transaction-service/
    migrations/
    src/processing/
      domain/                  row validation (pure functions)
      application/             import use case and the ports it needs
      infrastructure/          CSV and XLSX parsers, PostgreSQL repository
      presentation/            message consumer, internal HTTP API
libs/
  contracts/                   events and queues shared by both services
  messaging/                   RabbitMQ: confirms, reconnect, retry, dead-letter
  storage/                     S3-compatible object storage
  database/                    pool, transactions, SQL migrations
scripts/                       smoke test, test file generator, secret hashing
test/integration/              tests that run both services
```

| Library | Used for |
|---|---|
| NestJS | Modules, dependency injection, HTTP |
| `pg`, `pg-copy-streams` | PostgreSQL and `COPY` |
| `amqplib`, `amqp-connection-manager` | RabbitMQ with automatic reconnect |
| `@aws-sdk/client-s3`, `lib-storage` | Streaming multipart upload |
| `busboy`, `csv-parse` | Streaming multipart and CSV parsing |
| `yauzl`, `saxes` | Streaming XLSX. `exceljs` was tried first: 724 MB just to read 1M rows, and dependencies with known vulnerabilities |
| `zod` | Validating configuration, events and requests |

## Not included

For production this would still need TLS and rate limiting at a gateway, a real identity provider, secrets in a
vault, partitioning of `transactions`, metrics, tracing, and alerts on the dead-letter queues. Old `.xls`
and password-protected workbooks are rejected with a clear message.

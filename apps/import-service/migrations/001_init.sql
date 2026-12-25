CREATE TABLE imports (
  id             uuid PRIMARY KEY,
  client_id      text        NOT NULL,
  file_name      text        NOT NULL,
  object_key     text        NOT NULL,
  checksum       text        NOT NULL,
  size_bytes     bigint      NOT NULL,
  status         text        NOT NULL DEFAULT 'QUEUED'
                 CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')),
  processed_rows integer     NOT NULL DEFAULT 0,
  inserted_rows  integer     NOT NULL DEFAULT 0,
  failed_rows    integer     NOT NULL DEFAULT 0,
  failure_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- The same file cannot be imported twice, but it may be retried after a failed import.
CREATE UNIQUE INDEX imports_client_checksum_key
  ON imports (client_id, checksum) WHERE status <> 'FAILED';

CREATE TABLE outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event        jsonb       NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_pending_idx ON outbox (id) WHERE published_at IS NULL;

-- One row per import being processed; last_row is the checkpoint used to resume after a crash.
CREATE TABLE import_jobs (
  import_id      uuid PRIMARY KEY,
  status         text        NOT NULL DEFAULT 'PROCESSING'
                 CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
  last_row       integer     NOT NULL DEFAULT 0,
  processed_rows integer     NOT NULL DEFAULT 0,
  inserted_rows  integer     NOT NULL DEFAULT 0,
  failed_rows    integer     NOT NULL DEFAULT 0,
  failure_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE transactions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  import_id        uuid        NOT NULL REFERENCES import_jobs (import_id),
  row_number       integer     NOT NULL,
  transaction_date timestamptz NOT NULL,
  content          text        NOT NULL,
  amount           bigint      NOT NULL,  -- signed, whole VND
  type             text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (import_id, row_number),
  CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))
);

CREATE TABLE import_row_errors (
  import_id  uuid    NOT NULL REFERENCES import_jobs (import_id),
  row_number integer NOT NULL,
  raw        jsonb   NOT NULL,
  errors     jsonb   NOT NULL,
  PRIMARY KEY (import_id, row_number)
);

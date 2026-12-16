-- 0012 Imports, notifications, tax-authority submissions (merged from docs/migrations.md 0012).
--
-- Merge note: integration.outbox_event and integration.idempotency_key already exist (0001) and
-- are kept as they are; the team's re-definitions are not ported. Their outbox partitioning by
-- month is a follow-up once volume needs it.
-- Authority connector rules (RAMIS, CBMS) are placeholders: verify with a local adviser.

SET LOCAL lock_timeout = '5s';

CREATE TABLE integration.import_job (
  tenant_id     uuid NOT NULL REFERENCES cfg.company,
  id            uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('ChartOfAccounts','Hierarchy','Services','Customers','Vendors',
                                              'OpeningBalances','OpenItems','BankStatement')),
  file_object_key text NOT NULL,
  file_sha256   bytea NOT NULL CHECK (length(file_sha256) = 32),
  status        text NOT NULL DEFAULT 'Uploaded'
                CHECK (status IN ('Uploaded','Validating','Invalid','Valid','Posting','Posted','Failed')),
  row_count     integer,
  error_count   integer,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- Edge 68: the same file uploaded twice for opening balances would double them.
CREATE UNIQUE INDEX import_job_file_uq ON integration.import_job (tenant_id, kind, file_sha256)
  WHERE status NOT IN ('Invalid','Failed');
SELECT app.make_mutable('integration.import_job');

CREATE TABLE integration.import_row_error (
  tenant_id uuid NOT NULL,
  job_id    uuid NOT NULL,
  row_no    integer NOT NULL,
  field     text,
  message   text NOT NULL,
  PRIMARY KEY (tenant_id, job_id, row_no, message),
  FOREIGN KEY (tenant_id, job_id) REFERENCES integration.import_job (tenant_id, id)
);

CREATE TABLE integration.notification (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  principal_id uuid NOT NULL,
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
CREATE INDEX notification_unread_ix ON integration.notification (tenant_id, principal_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE TABLE compliance.connector_setting (
  tenant_id          uuid PRIMARY KEY REFERENCES cfg.company,
  enabled            boolean NOT NULL DEFAULT false,
  connector          text NOT NULL,                       -- RAMIS, CBMS
  sync_policy        text NOT NULL DEFAULT 'Immediately' CHECK (sync_policy IN ('Immediately','Scheduled','Manual')),
  server_url         text NOT NULL CHECK (server_url ~ '^https://'),
  credentials_ciphertext bytea NOT NULL,                  -- never returned to any client (PRD 4.11)
  key_id             text NOT NULL,
  sync_from          date NOT NULL,
  extra              jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1
);
SELECT app.make_mutable('compliance.connector_setting');

CREATE TABLE compliance.authority_submission (
  tenant_id          uuid NOT NULL,
  id                 uuid NOT NULL,
  document_id        uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('Issue','CreditNote','DebitNote','Void')),
  connector          text NOT NULL,
  payload_object_key text NOT NULL,
  payload_sha256     bytea NOT NULL CHECK (length(payload_sha256) = 32),
  status             text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Sent','Acknowledged','Failed')),
  ack_reference      text,
  acknowledged_at    timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id, kind),                    -- one submission per document event
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Acknowledged') = (ack_reference IS NOT NULL))
);
-- "Failed tax submissions" task list and the soft-close checklist (FR-PC-1).
CREATE INDEX authority_submission_open_ix ON compliance.authority_submission (tenant_id, status, created_at)
  WHERE status <> 'Acknowledged';
-- Edge 69: an acknowledged submission is final; only the status machine may move it.
CREATE FUNCTION compliance.submission_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'Acknowledged'
     OR (NEW.document_id, NEW.kind, NEW.payload_sha256) IS DISTINCT FROM (OLD.document_id, OLD.kind, OLD.payload_sha256) THEN
    RAISE EXCEPTION 'authority submissions only move forward' USING ERRCODE = 'BL001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER submission_guard BEFORE UPDATE OR DELETE ON compliance.authority_submission
  FOR EACH ROW EXECUTE FUNCTION compliance.submission_guard();

CREATE TABLE compliance.authority_attempt (
  tenant_id           uuid NOT NULL,
  submission_id       uuid NOT NULL,
  attempt_no          integer NOT NULL CHECK (attempt_no >= 1),
  at                  timestamptz NOT NULL DEFAULT now(),
  http_status         smallint,
  error               text CHECK (length(error) <= 2000),
  response_object_key text,
  manual              boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, submission_id, attempt_no),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES compliance.authority_submission (tenant_id, id)
);
SELECT app.make_insert_only('compliance.authority_attempt');

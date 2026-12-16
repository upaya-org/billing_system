-- 0014 Bank reconciliation (merged from docs/migrations.md 0014). Pilot: CSV import, rule-based
-- and manual matching (G5, OQ-5). Matches point at ledger.voucher_line, which is unique on
-- (tenant_id, posting_date, voucher_id, line_no); bank ledgers are ledger.account rows.

SET LOCAL lock_timeout = '5s';

CREATE TABLE recon.statement (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  bank_ledger_id  uuid NOT NULL,
  source          text NOT NULL CHECK (source IN ('CSV','MT940','API')),
  file_sha256     bytea NOT NULL CHECK (length(file_sha256) = 32),
  period_from     date NOT NULL,
  period_to       date NOT NULL,
  opening_balance app.total,
  closing_balance app.total,
  import_job_id   uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_ledger_id, file_sha256),          -- same file twice
  FOREIGN KEY (tenant_id, bank_ledger_id) REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, import_job_id)  REFERENCES integration.import_job (tenant_id, id),
  CHECK (period_to >= period_from)
);
SELECT app.make_insert_only('recon.statement');

CREATE TABLE recon.statement_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  statement_id   uuid NOT NULL,
  bank_ledger_id uuid NOT NULL,
  line_no        integer NOT NULL,
  value_date     date NOT NULL,
  amount         app.amount NOT NULL CHECK (amount <> 0),     -- positive = money in
  description    text CHECK (length(description) <= 500),
  reference      text CHECK (length(reference) <= 100),
  -- Edge 72: overlapping exports (1-15 then 10-31) repeat lines; two genuine identical transfers on
  -- one day must still both import. Fingerprint = hash(ledger, date, amount, reference, n-th occurrence).
  fingerprint    bytea NOT NULL CHECK (length(fingerprint) = 32),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, statement_id, line_no),
  UNIQUE (tenant_id, bank_ledger_id, fingerprint),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES recon.statement (tenant_id, id)
);
CREATE INDEX statement_line_match_ix ON recon.statement_line (tenant_id, bank_ledger_id, amount, value_date);
SELECT app.make_insert_only('recon.statement_line');

-- Many-to-many: one deposit can match several receipts. Insert-only; unmatch is a reversing row.
CREATE TABLE recon.match (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  statement_line_id uuid NOT NULL,
  posting_date      date NOT NULL,
  voucher_id        uuid NOT NULL,
  line_no           integer NOT NULL,
  amount            app.amount NOT NULL CHECK (amount <> 0),
  rule_code         text,                  -- NULL = manual
  unmatch_of        uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, unmatch_of),
  FOREIGN KEY (tenant_id, statement_line_id) REFERENCES recon.statement_line (tenant_id, id),
  FOREIGN KEY (tenant_id, posting_date, voucher_id, line_no)
    REFERENCES ledger.voucher_line (tenant_id, posting_date, voucher_id, line_no),
  FOREIGN KEY (tenant_id, unmatch_of) REFERENCES recon.match (tenant_id, id)
);
CREATE INDEX match_statement_line_ix ON recon.match (tenant_id, statement_line_id);
CREATE INDEX match_voucher_line_ix   ON recon.match (tenant_id, voucher_id, line_no);
SELECT app.make_insert_only('recon.match');

CREATE TABLE recon.finalisation (
  tenant_id         uuid NOT NULL,
  bank_ledger_id    uuid NOT NULL,
  period_id         uuid NOT NULL,
  statement_balance app.total NOT NULL,
  book_balance      app.total NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, bank_ledger_id, period_id),
  FOREIGN KEY (tenant_id, bank_ledger_id) REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES ledger.fiscal_period (tenant_id, id)
);
SELECT app.make_insert_only('recon.finalisation');

-- Edge 73: matching or unmatching inside a finalised period would change a signed-off reconciliation.
CREATE FUNCTION recon.match_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM recon.statement_line sl
               JOIN recon.finalisation f ON f.tenant_id = sl.tenant_id AND f.bank_ledger_id = sl.bank_ledger_id
               JOIN ledger.fiscal_period p ON (p.tenant_id, p.id) = (f.tenant_id, f.period_id)
              WHERE sl.tenant_id = NEW.tenant_id AND sl.id = NEW.statement_line_id
                AND sl.value_date BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'reconciliation for this period is finalised' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER match_guard BEFORE INSERT ON recon.match FOR EACH ROW EXECUTE FUNCTION recon.match_guard();

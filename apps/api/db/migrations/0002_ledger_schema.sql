-- 0002 Ledger schema: tables, keys, constraints, row-level security.
--
-- The ledger module owns everything in schema `ledger` and nothing else. Other
-- modules never read or write these tables; they call the ledger's service
-- interface (apps/api/src/modules/ledger/index.ts) or its REST API.
--
-- Rules that keep the books true are enforced here, not only in TypeScript:
--   balanced vouchers, rounded positive one-sided amounts, sub-ledger type match,
--   one branch/segment/date per voucher, insert-only vouchers, gap-free numbers,
--   reversal at most once, period state, tenant isolation.
-- Design: docs/data-model.md sections 3 to 5, 9, 10, 19, 20 and docs/ledger-engine.md.

CREATE SCHEMA ledger;
REVOKE ALL ON SCHEMA ledger FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA ledger REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ===========================================================================
-- Voucher types (global reference data, not per tenant)
-- ===========================================================================
CREATE TABLE ledger.voucher_type (
  code             text    PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z_]{1,39}$'),
  name             text    NOT NULL,
  source_module    text    NOT NULL,          -- the only module allowed to post this type
  is_manual        boolean NOT NULL,          -- typed by a person: manual-posting rules apply
  reversal_allowed boolean NOT NULL,          -- may be reversed (journals, receipts, ...)
  void_allowed     boolean NOT NULL,          -- may be voided (tax invoices and notes only)
  is_correction    boolean NOT NULL DEFAULT false  -- REVERSAL and VOID themselves
);

-- Posting rules 12 and data-model 12: invoices and notes are corrected by credit note
-- or void, never by a plain reversal (PR-19).
INSERT INTO ledger.voucher_type (code, name, source_module, is_manual, reversal_allowed, void_allowed, is_correction) VALUES
  ('JOURNAL',                'Journal voucher',           'ledger',    true,  true,  false, false),
  ('CONTRA',                 'Contra',                    'ledger',    true,  true,  false, false),
  ('OPENING_BALANCE',        'Opening balance',           'ledger',    false, true,  false, false),
  ('YEAR_END_CLOSE',         'Year-end close',            'ledger',    false, true,  false, false),
  ('DEFERRAL_RELEASE',       'Deferred income release',   'ledger',    false, false, false, false),
  ('SALES_INVOICE',          'Sales invoice',             'sales',     false, false, true,  false),
  ('CREDIT_NOTE',            'Credit note',               'sales',     false, false, true,  false),
  ('ATTACHED_JOURNAL',       'Journal attached to invoice','sales',    false, true,  false, false),
  ('PURCHASE_INVOICE',       'Purchase invoice',          'purchases', false, false, false, false),
  ('DEBIT_NOTE',             'Debit note',                'purchases', false, false, false, false),
  ('RECEIPT',                'Receipt',                   'treasury',  false, true,  false, false),
  ('PAYMENT',                'Payment',                   'treasury',  false, true,  false, false),
  ('POST_DIFFERENCE',        'Post difference',           'treasury',  false, true,  false, false),
  ('WITHHOLDING_REMITTANCE', 'Withholding remittance',    'treasury',  false, true,  false, false),
  ('REVERSAL',               'Reversal',                  'ledger',    false, false, false, true),
  ('VOID',                   'Void',                      'ledger',    false, false, false, true);

-- ===========================================================================
-- Books: one row per tenant (one company per deployment, so company = tenant)
-- ===========================================================================
CREATE TABLE ledger.book (
  tenant_id        uuid        PRIMARY KEY,
  name             text        NOT NULL,
  base_currency    char(3)     NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  money_scale      smallint    NOT NULL DEFAULT 2 CHECK (money_scale BETWEEN 0 AND 4),
  first_posting_at timestamptz,
  row_version      int         NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid        NOT NULL,
  updated_at       timestamptz,
  updated_by       uuid
);

-- ===========================================================================
-- Reference data owned by the Configuration module, mirrored here so the ledger
-- can validate postings without reading another module's tables. Configuration
-- registers branches, segments and dimension values through the ledger API.
-- ===========================================================================
CREATE TABLE ledger.segment (
  tenant_id    uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id           uuid        NOT NULL,           -- the hierarchy node id in Configuration
  code         text        NOT NULL,
  name         text        NOT NULL,
  path         ltree       NOT NULL,           -- node path, for scope and roll-up
  active       boolean     NOT NULL DEFAULT true,
  has_postings boolean     NOT NULL DEFAULT false,
  row_version  int         NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid        NOT NULL,
  updated_at   timestamptz,
  updated_by   uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE INDEX segment_path_idx ON ledger.segment USING gist (path);

CREATE TABLE ledger.branch (
  tenant_id          uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id                 uuid        NOT NULL,
  code               text        NOT NULL CHECK (code ~ '^[^\s]{1,15}$'),   -- QQQQ part of LK numbers
  name               text        NOT NULL,
  default_segment_id uuid,
  active             boolean     NOT NULL DEFAULT true,
  row_version        int         NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid        NOT NULL,
  updated_at         timestamptz,
  updated_by         uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, default_segment_id) REFERENCES ledger.segment (tenant_id, id)
);

CREATE TABLE ledger.dimension (
  tenant_id       uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id              uuid        NOT NULL,
  code            text        NOT NULL,
  name            text        NOT NULL,
  tied_to_segment boolean     NOT NULL,        -- values belong to one segment (FR-GL-7)
  active          boolean     NOT NULL DEFAULT true,
  row_version     int         NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid        NOT NULL,
  updated_at      timestamptz,
  updated_by      uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE ledger.dimension_value (
  tenant_id    uuid        NOT NULL,
  id           uuid        NOT NULL,
  dimension_id uuid        NOT NULL,
  code         text        NOT NULL,
  name         text        NOT NULL,
  segment_id   uuid,                           -- required when the dimension is tied to segments
  active       boolean     NOT NULL DEFAULT true,
  has_postings boolean     NOT NULL DEFAULT false,
  row_version  int         NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid        NOT NULL,
  updated_at   timestamptz,
  updated_by   uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dimension_id, code),
  FOREIGN KEY (tenant_id, dimension_id) REFERENCES ledger.dimension (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id)   REFERENCES ledger.segment (tenant_id, id)
);

-- ===========================================================================
-- Chart of accounts. The PRD calls a postable account a "ledger"; the table is
-- `account` to avoid ledger.ledger. Groups never take postings: voucher lines
-- reference ledger.account only.
-- ===========================================================================
CREATE TABLE ledger.sub_ledger_type (
  tenant_id   uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id          uuid        NOT NULL DEFAULT platform.uuid_v7(),
  code        text        NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,29}$'),
  name        text        NOT NULL,
  is_system   boolean     NOT NULL DEFAULT false,   -- CUSTOMER, VENDOR, EMPLOYEE, BRANCH, OTHER
  row_version int         NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid        NOT NULL,
  updated_at  timestamptz,
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE ledger.sub_ledger (
  tenant_id    uuid        NOT NULL,
  id           uuid        NOT NULL DEFAULT platform.uuid_v7(),
  type_id      uuid        NOT NULL,
  code         text        NOT NULL CHECK (code ~ '^[^\s]{1,30}$'),
  name         text        NOT NULL,
  external_ref text,                          -- e.g. the party id in the Parties module
  active       boolean     NOT NULL DEFAULT true,
  has_postings boolean     NOT NULL DEFAULT false,
  row_version  int         NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid        NOT NULL,
  updated_at   timestamptz,
  updated_by   uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, type_id) REFERENCES ledger.sub_ledger_type (tenant_id, id)
);
CREATE INDEX sub_ledger_type_idx ON ledger.sub_ledger (tenant_id, type_id, active);

CREATE TABLE ledger.account_group (
  tenant_id   uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id          uuid        NOT NULL DEFAULT platform.uuid_v7(),
  code        text        NOT NULL CHECK (code ~ '^[^\s]{1,20}$'),
  name        text        NOT NULL,
  parent_id   uuid,
  nature      text        NOT NULL CHECK (nature IN ('Asset', 'Liability', 'Equity', 'Income', 'Expense')),
  is_system   boolean     NOT NULL DEFAULT false,
  active      boolean     NOT NULL DEFAULT true,
  row_version int         NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid        NOT NULL,
  updated_at  timestamptz,
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES ledger.account_group (tenant_id, id),
  CHECK (parent_id IS DISTINCT FROM id)
);

CREATE TABLE ledger.account (
  tenant_id              uuid        NOT NULL,
  id                     uuid        NOT NULL DEFAULT platform.uuid_v7(),
  code                   text        NOT NULL CHECK (code ~ '^[^\s]{1,20}$'),
  name                   text        NOT NULL,
  group_id               uuid        NOT NULL,
  nature                 text        NOT NULL,          -- copied from the group by trigger
  sub_ledger_type_id     uuid,                          -- postings must name a sub-ledger of this type
  is_control             boolean     NOT NULL DEFAULT false,
  is_cash                boolean     NOT NULL DEFAULT false,
  is_bank                boolean     NOT NULL DEFAULT false,
  is_contra              boolean     NOT NULL DEFAULT false,
  manual_posting_allowed boolean     NOT NULL DEFAULT true,
  allow_negative         boolean     NOT NULL DEFAULT true,  -- false: running balance may not go below zero (FR-RP-7)
  is_system              boolean     NOT NULL DEFAULT false,
  active                 boolean     NOT NULL DEFAULT true,
  has_postings           boolean     NOT NULL DEFAULT false,
  row_version            int         NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid        NOT NULL,
  updated_at             timestamptz,
  updated_by             uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, group_id)           REFERENCES ledger.account_group (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_type_id) REFERENCES ledger.sub_ledger_type (tenant_id, id),
  CHECK (NOT (is_cash AND is_bank))
);
CREATE INDEX account_group_idx ON ledger.account (tenant_id, group_id);

-- Which account plays each posting role (posting rules 1.6). Document modules ask
-- the ledger "which account is TRADE_RECEIVABLES?" instead of hard-coding codes.
CREATE TABLE ledger.account_role (
  tenant_id   uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  role        text        NOT NULL CHECK (role IN (
                'TRADE_RECEIVABLES', 'TRADE_PAYABLES', 'OUTPUT_VAT', 'INPUT_VAT', 'SSCL_PAYABLE',
                'INPUT_SSCL', 'WITHHOLDING_PAYABLE', 'WITHHOLDING_RECEIVABLE', 'ROUNDING_OFF',
                'EXCHANGE_GAIN_LOSS', 'BANK_CHARGES', 'RETAINED_EARNINGS', 'SUSPENSE',
                'DEFERRED_INCOME', 'DEFAULT_INCOME', 'OPENING_BALANCE_EQUITY')),
  account_id  uuid        NOT NULL,
  row_version int         NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid        NOT NULL,
  updated_at  timestamptz,
  updated_by  uuid,
  PRIMARY KEY (tenant_id, role),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.account (tenant_id, id)
);

-- ===========================================================================
-- Fiscal years and monthly periods (PRD 3.8, FR-GL-6, FR-PC-0..2)
-- ===========================================================================
CREATE TABLE ledger.fiscal_year (
  tenant_id  uuid        NOT NULL REFERENCES ledger.book (tenant_id),
  id         uuid        NOT NULL DEFAULT platform.uuid_v7(),
  code       text        NOT NULL CHECK (code ~ '^[^\s]{1,20}$'),   -- e.g. 2026, 2083/84
  start_date date        NOT NULL,
  end_date   date        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid        NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (end_date > start_date AND end_date < start_date + 400),
  CONSTRAINT fiscal_year_no_overlap
    EXCLUDE USING gist (tenant_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);

CREATE TABLE ledger.fiscal_period (
  tenant_id        uuid        NOT NULL,
  id               uuid        NOT NULL DEFAULT platform.uuid_v7(),
  fiscal_year_id   uuid        NOT NULL,
  period_no        smallint    NOT NULL CHECK (period_no BETWEEN 1 AND 13),
  start_date       date        NOT NULL,
  end_date         date        NOT NULL,
  state            text        NOT NULL DEFAULT 'Open' CHECK (state IN ('Open', 'SoftClosed', 'Closed')),
  state_changed_at timestamptz,
  state_changed_by uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid        NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fiscal_year_id, period_no),
  FOREIGN KEY (tenant_id, fiscal_year_id) REFERENCES ledger.fiscal_year (tenant_id, id),
  CHECK (end_date >= start_date),
  CONSTRAINT fiscal_period_no_overlap
    EXCLUDE USING gist (tenant_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
CREATE INDEX fiscal_period_date_idx ON ledger.fiscal_period (tenant_id, start_date, end_date);

CREATE TABLE ledger.period_event (
  tenant_id  uuid        NOT NULL,
  id         uuid        NOT NULL DEFAULT platform.uuid_v7(),
  period_id  uuid        NOT NULL,
  from_state text        NOT NULL,
  to_state   text        NOT NULL,
  reason     text,
  at         timestamptz NOT NULL DEFAULT now(),
  by         uuid        NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES ledger.fiscal_period (tenant_id, id)
);

-- ===========================================================================
-- Numbering (PRD 3.8, data-model 9). No sequences: they are not transactional
-- and leave gaps. The counter row is locked by the posting transaction until
-- commit, so a rolled-back posting gives its number back.
-- ===========================================================================
CREATE TABLE ledger.number_series (
  tenant_id      uuid        NOT NULL,
  id             uuid        NOT NULL DEFAULT platform.uuid_v7(),
  voucher_type   text        NOT NULL REFERENCES ledger.voucher_type (code),
  branch_id      uuid        NOT NULL,
  fiscal_year_id uuid,                       -- NULL: one series for every year
  name           text        NOT NULL,
  -- Tokens: {YYYY} {YY} {MMM} {MM} {FY} {BRANCH} {SEQ}. Example LK: {YY}{MMM}_{BRANCH}_{SEQ}
  pattern        text        NOT NULL CHECK (
                   length(pattern) <= 100
                   AND pattern LIKE '%{SEQ}%'
                   AND pattern !~ '\s'
                   AND regexp_replace(pattern, '\{(YYYY|YY|MMM|MM|FY|BRANCH|SEQ)\}', '', 'g') !~ '[{}]'),
  seq_padding    smallint    NOT NULL DEFAULT 0 CHECK (seq_padding BETWEEN 0 AND 12),
  restart_cycle  text        NOT NULL CHECK (restart_cycle IN ('Never', 'Monthly', 'Yearly', 'FiscalYear')),
  max_length     smallint    NOT NULL DEFAULT 40 CHECK (max_length BETWEEN 8 AND 100),
  active         boolean     NOT NULL DEFAULT true,
  row_version    int         NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid        NOT NULL,
  updated_at     timestamptz,
  updated_by     uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)      REFERENCES ledger.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, fiscal_year_id) REFERENCES ledger.fiscal_year (tenant_id, id)
);
-- At most one active series per type, branch and year.
CREATE UNIQUE INDEX number_series_one_active
  ON ledger.number_series (tenant_id, voucher_type, branch_id, fiscal_year_id) NULLS NOT DISTINCT
  WHERE active;

CREATE TABLE ledger.number_counter (
  tenant_id  uuid   NOT NULL,
  series_id  uuid   NOT NULL,
  cycle_key  text   NOT NULL,                -- ALL, 2026, 2026-P07, 2083/84 ...
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  PRIMARY KEY (tenant_id, series_id, cycle_key),
  FOREIGN KEY (tenant_id, series_id) REFERENCES ledger.number_series (tenant_id, id)
);

-- ===========================================================================
-- Vouchers (insert-only). One voucher per source document.
-- ===========================================================================
CREATE TABLE ledger.voucher (
  tenant_id           uuid          NOT NULL REFERENCES ledger.book (tenant_id),
  id                  uuid          NOT NULL,
  voucher_type        text          NOT NULL REFERENCES ledger.voucher_type (code),
  kind                text          NOT NULL CHECK (kind IN ('Normal', 'Reversal', 'Void')),
  number              text          NOT NULL,
  number_series_id    uuid          NOT NULL,
  number_cycle        text          NOT NULL,   -- counter cycle the number came from
  number_seq          bigint        NOT NULL,
  posting_date        date          NOT NULL,
  period_id           uuid          NOT NULL,
  branch_id           uuid          NOT NULL,
  segment_id          uuid          NOT NULL,
  source_module       text          NOT NULL,
  source_type         text          NOT NULL,
  source_id           uuid          NOT NULL,
  reverses_voucher_id uuid,
  reason              text,
  narration           text,
  external_reference  text,
  money_scale         smallint      NOT NULL,
  line_count          int           NOT NULL CHECK (line_count >= 2),
  total_debit         numeric(20,8) NOT NULL,
  total_credit        numeric(20,8) NOT NULL,
  created_xid         xid8          NOT NULL DEFAULT pg_current_xact_id(),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  created_by          uuid          NOT NULL,
  correlation_id      text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, voucher_type, number),
  UNIQUE (tenant_id, number_series_id, number_cycle, number_seq),
  UNIQUE (tenant_id, source_module, source_type, source_id),
  CONSTRAINT voucher_reversed_once UNIQUE (tenant_id, reverses_voucher_id),
  FOREIGN KEY (tenant_id, number_series_id)    REFERENCES ledger.number_series (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id)           REFERENCES ledger.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)           REFERENCES ledger.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id)          REFERENCES ledger.segment (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_voucher_id) REFERENCES ledger.voucher (tenant_id, id),
  CONSTRAINT voucher_totals_balanced CHECK (total_debit = total_credit AND total_debit > 0),
  CHECK ((kind = 'Normal') = (reverses_voucher_id IS NULL)),
  CHECK (kind = 'Normal' OR reason IS NOT NULL)
);
CREATE INDEX voucher_date_idx ON ledger.voucher (tenant_id, posting_date, id);
CREATE INDEX voucher_type_date_idx ON ledger.voucher (tenant_id, voucher_type, posting_date);

-- Lines: amounts on one side only, positive, rounded to the book's precision
-- (the precision check needs the header, so it is in the line trigger, 0003).
-- Partitioned by month on posting_date (PRD 9.2). Partitions: ledger.ensure_partitions().
CREATE TABLE ledger.voucher_line (
  tenant_id        uuid          NOT NULL,
  posting_date     date          NOT NULL,
  id               uuid          NOT NULL,
  voucher_id       uuid          NOT NULL,
  line_no          int           NOT NULL CHECK (line_no >= 1),
  account_id       uuid          NOT NULL,
  sub_ledger_id    uuid,
  branch_id        uuid          NOT NULL,
  segment_id       uuid          NOT NULL,
  debit            numeric(20,8) NOT NULL DEFAULT 0,
  credit           numeric(20,8) NOT NULL DEFAULT 0,
  source_line_id   uuid,                     -- the document line this came from (drill-down, FR-RE-3)
  reverses_line_id uuid,                     -- set on reversal and void lines
  narration        text,
  PRIMARY KEY (tenant_id, posting_date, id),
  UNIQUE (tenant_id, posting_date, voucher_id, line_no),
  FOREIGN KEY (tenant_id, voucher_id)    REFERENCES ledger.voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id)    REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  CONSTRAINT voucher_line_positive CHECK (debit >= 0 AND credit >= 0),
  CONSTRAINT voucher_line_one_side CHECK ((debit = 0) <> (credit = 0))
) PARTITION BY RANGE (posting_date);
CREATE INDEX voucher_line_account_idx ON ledger.voucher_line (tenant_id, account_id, sub_ledger_id, posting_date);
CREATE INDEX voucher_line_voucher_idx ON ledger.voucher_line (tenant_id, voucher_id);
CREATE INDEX voucher_line_segment_idx ON ledger.voucher_line (tenant_id, segment_id, posting_date);

-- One value per dimension per line. Partitioned like the lines.
CREATE TABLE ledger.voucher_line_dimension (
  tenant_id          uuid NOT NULL,
  posting_date       date NOT NULL,
  voucher_line_id    uuid NOT NULL,
  dimension_id       uuid NOT NULL,
  dimension_value_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, posting_date, voucher_line_id, dimension_id),
  FOREIGN KEY (tenant_id, dimension_value_id) REFERENCES ledger.dimension_value (tenant_id, id)
) PARTITION BY RANGE (posting_date);
CREATE INDEX voucher_line_dimension_value_idx ON ledger.voucher_line_dimension (tenant_id, dimension_value_id, posting_date);

-- ===========================================================================
-- Balances. The lines are the truth; everything below is derived and rebuildable.
--   balance_delta   queue appended by every posting; drained by the roll-up job
--   period_balance  rolled-up totals by period, account, sub-ledger, branch, segment
--   cash_balance    running balance kept in the posting transaction, only for
--                   accounts that may not go negative (cash, FR-RP-7)
-- Reports read period_balance plus whatever is still queued, so they are exact
-- without waiting for the roll-up.
-- ===========================================================================
CREATE TABLE ledger.balance_delta (
  tenant_id     uuid          NOT NULL,
  id            bigint        GENERATED ALWAYS AS IDENTITY,
  period_id     uuid          NOT NULL,
  account_id    uuid          NOT NULL,
  sub_ledger_id uuid,
  branch_id     uuid          NOT NULL,
  segment_id    uuid          NOT NULL,
  debit         numeric(20,8) NOT NULL,
  credit        numeric(20,8) NOT NULL,
  voucher_id    uuid          NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX balance_delta_period_idx ON ledger.balance_delta (tenant_id, period_id);

CREATE TABLE ledger.period_balance (
  tenant_id     uuid          NOT NULL,
  period_id     uuid          NOT NULL,
  account_id    uuid          NOT NULL,
  sub_ledger_id uuid,
  branch_id     uuid          NOT NULL,
  segment_id    uuid          NOT NULL,
  debit         numeric(20,8) NOT NULL DEFAULT 0,
  credit        numeric(20,8) NOT NULL DEFAULT 0,
  updated_at    timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT period_balance_key UNIQUE NULLS NOT DISTINCT
    (tenant_id, period_id, account_id, sub_ledger_id, branch_id, segment_id),
  FOREIGN KEY (tenant_id, period_id)  REFERENCES ledger.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.account (tenant_id, id)
);
CREATE INDEX period_balance_account_idx ON ledger.period_balance (tenant_id, account_id, period_id);

CREATE TABLE ledger.cash_balance (
  tenant_id  uuid          NOT NULL,
  account_id uuid          NOT NULL,
  balance    numeric(20,8) NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.account (tenant_id, id)
);

-- ===========================================================================
-- Row-level security: every tenant table, FORCE so the owner is filtered too.
-- ===========================================================================
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'book', 'segment', 'branch', 'dimension', 'dimension_value', 'sub_ledger_type', 'sub_ledger',
    'account_group', 'account', 'account_role', 'fiscal_year', 'fiscal_period', 'period_event',
    'number_series', 'number_counter', 'voucher', 'voucher_line', 'voucher_line_dimension',
    'balance_delta', 'period_balance', 'cash_balance']
  LOOP
    EXECUTE format('ALTER TABLE ledger.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE ledger.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON ledger.%I
         USING (tenant_id = platform.current_tenant())
         WITH CHECK (tenant_id = platform.current_tenant())', tbl);
  END LOOP;
END $$;

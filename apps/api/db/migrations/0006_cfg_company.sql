-- 0006 Company, currency, country packs, settings, branches, pack calendars.
--
-- Fiscal years and periods are the ledger's (ledger.fiscal_year, ledger.fiscal_period,
-- created by ledger.create_fiscal_year). Branches here are the configuration master;
-- the ledger keeps its own copy (ledger.branch, same id) registered through its API.
SET LOCAL lock_timeout = '5s';

CREATE TABLE cfg.currency (
  code         char(3)  PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name         text     NOT NULL,
  minor_units  smallint NOT NULL CHECK (minor_units BETWEEN 0 AND 4),
  major_name   text     NOT NULL,     -- Rupees (amount in words, PRD 3.8)
  minor_name   text     NOT NULL      -- Cents / Paisa
);

-- Country packs are reference data loaded from YAML (Technical Plan 8). Global, no tenant.
CREATE TABLE tax.pack (
  id       uuid PRIMARY KEY,
  country  char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  name     text NOT NULL,
  UNIQUE (country)
);
CREATE TABLE tax.pack_version (
  id             uuid PRIMARY KEY,
  pack_id        uuid NOT NULL REFERENCES tax.pack,
  version        text NOT NULL,
  effective_from date NOT NULL,
  checksum       bytea NOT NULL CHECK (length(checksum) = 32),
  citations      jsonb NOT NULL DEFAULT '[]',
  loaded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_id, version)
);
SELECT app.make_insert_only('tax.pack_version');   -- a pack version never changes; a fix is a new version

-- One row per tenant (company = tenant, DM-10). Base currency and money precision for
-- the books live in ledger.book; base_currency here must match it (checked by the guard).
CREATE TABLE cfg.company (
  tenant_id              uuid PRIMARY KEY,
  name                   app.label NOT NULL,
  registration_no        text,
  address                app.note  NOT NULL,
  tax_registration_no    text      NOT NULL,          -- pattern from the pack (TIN 9 digits, PAN)
  excise_no              text,                        -- OQ-9
  phone                  text,
  landline               text,
  email                  text,
  bill_prefix            app.code  NOT NULL,
  country                char(2)   NOT NULL,
  base_currency          char(3)   NOT NULL REFERENCES cfg.currency,
  -- "Today" for a Sri Lanka (UTC+05:30) or Nepal (UTC+05:45) user is not the server's UTC
  -- date between 18:15 and midnight UTC. Defaults and "no future posting" checks use cfg.local_today().
  timezone               text      NOT NULL,                  -- IANA name, e.g. Asia/Colombo
  calendar               text      NOT NULL DEFAULT 'GREGORIAN' CHECK (calendar IN ('GREGORIAN','BIKRAM_SAMBAT')),
  qty_decimals           smallint  NOT NULL DEFAULT 0 CHECK (qty_decimals BETWEEN 0 AND 8),
  rate_decimals          smallint  NOT NULL DEFAULT 2 CHECK (rate_decimals BETWEEN 0 AND 8),
  opening_days           smallint  NOT NULL DEFAULT 127 CHECK (opening_days BETWEEN 0 AND 127), -- bit 0 = Sunday
  multi_branch           boolean   NOT NULL DEFAULT false,
  branch_wise_customer   boolean   NOT NULL DEFAULT false,
  ledger_sub_ledgers     boolean   NOT NULL DEFAULT true,
  business_wise_customer boolean   NOT NULL DEFAULT false,   -- OQ-9, G11: leave off
  onboarding_fiscal_year_id uuid,
  pack_version_id        uuid REFERENCES tax.pack_version,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, onboarding_fiscal_year_id) REFERENCES ledger.fiscal_year (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.make_mutable('cfg.company');

CREATE TABLE cfg.branch (
  tenant_id            uuid NOT NULL REFERENCES cfg.company,
  id                   uuid NOT NULL,
  -- '_' is the separator in YYMMM_QQQQ_X; a branch code containing it makes numbers ambiguous.
  code                 text NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{1,15}$'),
  name                 app.label NOT NULL,
  address              app.note,
  tax_registration_no  text,
  sub_ledger_id        uuid,                 -- the branch's own sub-ledger (inter-branch accounts)
  default_segment_id   uuid,                 -- FK added in 0008
  active               boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id)
);
-- BR03 and br03 are the same branch to a human; codes are unique case-insensitively.
CREATE UNIQUE INDEX branch_code_uq ON cfg.branch (tenant_id, upper(code));
SELECT app.make_mutable('cfg.branch');

-- Currency, calendar and country are locked after the first posting (PRD 3.3, 3.8).
CREATE FUNCTION cfg.company_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posted boolean; book_ccy char(3);
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'the company is never deleted' USING ERRCODE = 'BL001';
  END IF;
  SELECT b.first_posting_at IS NOT NULL, b.base_currency INTO posted, book_ccy
    FROM ledger.book b WHERE b.tenant_id = NEW.tenant_id;
  IF book_ccy IS NOT NULL AND book_ccy <> NEW.base_currency THEN
    RAISE EXCEPTION 'base currency must match the books (%)', book_ccy USING ERRCODE = 'BL090';
  END IF;
  IF TG_OP = 'UPDATE' AND coalesce(posted, false)
     AND (NEW.base_currency, NEW.calendar, NEW.country, NEW.qty_decimals, NEW.rate_decimals)
         IS DISTINCT FROM (OLD.base_currency, OLD.calendar, OLD.country, OLD.qty_decimals, OLD.rate_decimals) THEN
    RAISE EXCEPTION 'currency, decimals, calendar and country are locked after the first posting'
      USING ERRCODE = 'BL090';
  END IF;
  -- Switching multi-branch off while two branches are active would orphan documents' branch filter.
  IF TG_OP = 'UPDATE' AND OLD.multi_branch AND NOT NEW.multi_branch
     AND (SELECT count(*) FROM cfg.branch b WHERE b.tenant_id = NEW.tenant_id AND b.active) > 1 THEN
    RAISE EXCEPTION 'deactivate all but one branch before turning multiple branches off' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER company_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.company
  FOR EACH ROW EXECUTE FUNCTION cfg.company_guard();

CREATE FUNCTION cfg.local_today(p_tenant uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE c.timezone)::date FROM cfg.company c WHERE c.tenant_id = p_tenant
$$;

-- Effective-dated settings: deferral_enabled, sscl_enabled, post_difference_tolerance, pack.void_allowed...
-- MG-9: a setting may start only on or after the earliest Open period (checked by the app for now).
CREATE TABLE cfg.company_setting (
  tenant_id      uuid NOT NULL REFERENCES cfg.company,
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.]{1,63}$'),
  effective_from date NOT NULL,
  effective_to   date,
  value          jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, key, effective_from),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (tenant_id WITH =, key WITH =, daterange(effective_from, effective_to, '[]') WITH &&)
);
SELECT app.make_effective_dated('cfg.company_setting');

CREATE FUNCTION cfg.setting_at(p_tenant uuid, p_key text, p_date date) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT value FROM cfg.company_setting
   WHERE tenant_id = p_tenant AND key = p_key
     AND daterange(effective_from, effective_to, '[]') @> p_date
$$;

-- Bikram Sambat (and any pack calendar) month boundaries in AD. Read-only pack data; the app
-- passes them as explicit periods to ledger.create_fiscal_year.
CREATE TABLE cfg.calendar_month (
  pack_version_id uuid     NOT NULL REFERENCES tax.pack_version,
  calendar        text     NOT NULL,
  year            integer  NOT NULL,
  month           smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  start_date_ad   date     NOT NULL,
  end_date_ad     date     NOT NULL,
  PRIMARY KEY (pack_version_id, calendar, year, month),
  CHECK (end_date_ad >= start_date_ad),
  EXCLUDE USING gist (pack_version_id WITH =, calendar WITH =,
                      daterange(start_date_ad, end_date_ad, '[]') WITH &&)
);

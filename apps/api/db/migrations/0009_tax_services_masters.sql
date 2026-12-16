-- 0009 Tax, services and document masters (merged from docs/migrations.md 0007 and 0008).
--
-- Merge notes:
--   * Every *_ledger_id points at ledger.account (the ledger's chart), not a second cfg.ledger.
--   * The team's cfg.number_series / number_counter / take_number / format_number / cycle_key
--     are NOT ported. Documents take their number from the voucher the ledger posts
--     (ledger.number_series, 0002/0003), so there is one gap-free counter per number, not two.
--   * service_guard checks cfg.first_use instead of the team's ledger.first_posting.
-- Rates, thresholds and withholding classes are configuration only. Values per country come
-- from the tax pack and must be verified with a local adviser.

SET LOCAL lock_timeout = '5s';

CREATE TABLE tax.tax_type (
  tenant_id         uuid NOT NULL REFERENCES cfg.company,
  id                uuid NOT NULL,
  code              app.code NOT NULL,     -- VAT, LEVY, WITHHOLDING, or pack-defined
  label             app.label NOT NULL,    -- "WHT" in Sri Lanka, "TDS" in Nepal
  application_point text NOT NULL CHECK (application_point IN ('Document','Settlement')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('tax.tax_type');

CREATE TABLE tax.tax_code (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 64),
  name             app.label NOT NULL,
  print_label      app.label NOT NULL,
  tax_type_id      uuid NOT NULL,
  calc_order       smallint NOT NULL CHECK (calc_order BETWEEN 1 AND 99),
  is_compound      boolean NOT NULL DEFAULT false,
  is_exempt        boolean NOT NULL DEFAULT false,
  is_zero_rated    boolean NOT NULL DEFAULT false,
  is_recoverable   boolean NOT NULL DEFAULT true,     -- PR-13, FIN-3: input tax as asset or cost
  input_ledger_id  uuid,
  output_ledger_id uuid,
  active           boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (tenant_id, tax_type_id)      REFERENCES tax.tax_type (tenant_id, id),
  FOREIGN KEY (tenant_id, input_ledger_id)  REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, output_ledger_id) REFERENCES ledger.account (tenant_id, id),
  CHECK (NOT (is_exempt AND is_zero_rated))
);
SELECT app.make_mutable('tax.tax_code');

CREATE FUNCTION tax.tax_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug <> OLD.slug THEN
    RAISE EXCEPTION 'a tax code slug never changes (PRD 3.7)' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_code_guard BEFORE UPDATE ON tax.tax_code FOR EACH ROW EXECUTE FUNCTION tax.tax_code_guard();

CREATE TABLE tax.tax_rate (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  tax_code_id     uuid NOT NULL,
  rate            app.pct NOT NULL,
  effective_from  date NOT NULL,
  effective_to    date,
  pack_version_id uuid REFERENCES tax.pack_version,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tax_code_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (tenant_id WITH =, tax_code_id WITH =,
                      daterange(effective_from, effective_to, '[]') WITH &&)
);

-- A rate row is fixed once written, except that an open-ended row may be closed (effective_to set)
-- when the next rate starts. Edge 31: closing it before a date that already has issued tax lines
-- on this rate would make those documents' rate "not effective on their date".
CREATE FUNCTION tax.tax_rate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (NEW.rate, NEW.effective_from, NEW.tax_code_id) IS DISTINCT FROM (OLD.rate, OLD.effective_from, OLD.tax_code_id)
     OR OLD.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'a tax rate row is fixed; add a new row with a new effective date' USING ERRCODE = 'BL001';
  END IF;
  IF EXISTS (SELECT 1 FROM doc.document_tax_line t
               JOIN doc.document d ON (d.tenant_id, d.id) = (t.tenant_id, t.document_id)
              WHERE t.tenant_id = OLD.tenant_id AND t.tax_rate_id = OLD.id
                AND d.status IN ('Issued','Reversed','Voided') AND d.document_date > NEW.effective_to) THEN
    RAISE EXCEPTION 'documents after % already use this rate', NEW.effective_to USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_rate_guard BEFORE UPDATE OR DELETE ON tax.tax_rate FOR EACH ROW EXECUTE FUNCTION tax.tax_rate_guard();

CREATE FUNCTION tax.rate_at(p_tenant uuid, p_tax_code uuid, p_date date) RETURNS tax.tax_rate
LANGUAGE sql STABLE AS $$
  SELECT * FROM tax.tax_rate
   WHERE tenant_id = p_tenant AND tax_code_id = p_tax_code
     AND daterange(effective_from, effective_to, '[]') @> p_date
$$;

CREATE TABLE tax.tax_category (
  tenant_id uuid NOT NULL REFERENCES cfg.company,
  id        uuid NOT NULL,
  code      app.code NOT NULL,     -- STANDARD, ZERO_RATED, EXEMPT, LEVY_LIABLE, WITHHOLDING_CLASS...
  name      app.label NOT NULL,
  active    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('tax.tax_category');

CREATE TABLE tax.party_rule (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  tax_code_id         uuid NOT NULL,
  registration_status text,
  residency           text,
  effect              text NOT NULL CHECK (effect IN ('Apply','Exempt','ZeroRate')),
  effective_from      date NOT NULL,
  effective_to        date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id)
);
SELECT app.make_effective_dated('tax.party_rule');

CREATE TABLE tax.threshold (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  tax_code_id    uuid NOT NULL,
  scope          text NOT NULL CHECK (scope IN ('Document','PartyPeriod')),
  period         text CHECK (period IN ('Month','FiscalYear')),
  amount         app.amount NOT NULL CHECK (amount >= 0),
  effective_from date NOT NULL,
  effective_to   date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK ((scope = 'PartyPeriod') = (period IS NOT NULL))
);
SELECT app.make_effective_dated('tax.threshold');

CREATE TABLE tax.withholding_class (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  code         app.code NOT NULL,
  tax_code_id  uuid NOT NULL,
  base_rule    text NOT NULL CHECK (base_rule IN ('Gross','NetOfVat','Pack')),
  threshold_id uuid,
  active       boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, tax_code_id)  REFERENCES tax.tax_code (tenant_id, id),
  FOREIGN KEY (tenant_id, threshold_id) REFERENCES tax.threshold (tenant_id, id)
);
SELECT app.make_mutable('tax.withholding_class');
ALTER TABLE cfg.vendor ADD FOREIGN KEY (tenant_id, default_withholding_class_id)
  REFERENCES tax.withholding_class (tenant_id, id);

CREATE TABLE cfg.service_type (
  tenant_id                uuid NOT NULL REFERENCES cfg.company,
  id                       uuid NOT NULL,
  code                     app.code NOT NULL,
  name                     app.label NOT NULL,
  description              app.note,
  default_income_ledger_id uuid,
  active                   boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, default_income_ledger_id) REFERENCES ledger.account (tenant_id, id)
);
CREATE UNIQUE INDEX service_type_code_uq ON cfg.service_type (tenant_id, upper(code));
SELECT app.make_mutable('cfg.service_type');

CREATE TABLE tax.service_type_tax_code (
  tenant_id       uuid NOT NULL,
  service_type_id uuid NOT NULL,
  tax_code_id     uuid NOT NULL,
  ord             smallint NOT NULL,
  PRIMARY KEY (tenant_id, service_type_id, tax_code_id),
  FOREIGN KEY (tenant_id, service_type_id) REFERENCES cfg.service_type (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id)     REFERENCES tax.tax_code (tenant_id, id),
  UNIQUE (tenant_id, service_type_id, ord) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE cfg.service (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  node_id                uuid NOT NULL,           -- DM-11: every service sits under a node
  branch_id              uuid,                    -- optional restriction (C-11)
  name                   app.label NOT NULL,
  description            app.note,
  type_id                uuid NOT NULL,
  unit                   text,
  default_rate           app.rate NOT NULL DEFAULT 0 CHECK (default_rate >= 0),  -- 0 = entered on the invoice
  tax_category_id        uuid,
  sales_ledger_id        uuid NOT NULL,
  sales_return_ledger_id uuid,
  purchase_ledger_id     uuid,
  withholding_class_id   uuid,
  is_deferrable          boolean NOT NULL DEFAULT false,
  active                 boolean NOT NULL DEFAULT true,
  search_text            text GENERATED ALWAYS AS (lower(name || ' ' || coalesce(description, ''))) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, node_id)   REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, type_id)   REFERENCES cfg.service_type (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_category_id) REFERENCES tax.tax_category (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_ledger_id)        REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_return_ledger_id) REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_ledger_id)     REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_class_id)   REFERENCES tax.withholding_class (tenant_id, id)
);
-- PRD 3.6: unique by name plus branch. Edge 32: with a plain UNIQUE, two services named "Freight"
-- with no branch would both be allowed, because NULL <> NULL. NULLS NOT DISTINCT closes that.
CREATE UNIQUE INDEX service_name_branch_uq ON cfg.service (tenant_id, lower(name), branch_id) NULLS NOT DISTINCT;
CREATE INDEX service_search_trgm ON cfg.service USING gin (search_text gin_trgm_ops);
CREATE INDEX service_node_ix ON cfg.service (tenant_id, node_id) WHERE active;
SELECT app.make_mutable('cfg.service');

-- The service's node must be at or below the segment level, else FR-GL-7 cannot be checked.
CREATE FUNCTION cfg.service_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'services are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cfg.hierarchy_node n
                   JOIN cfg.hierarchy_node seg ON seg.tenant_id = n.tenant_id AND n.path <@ seg.path
                   JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (seg.tenant_id, seg.level_id) AND l.is_segment_level
                  WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.node_id) THEN
    RAISE EXCEPTION 'a service must sit at or below a segment node' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.node_id <> OLD.node_id
     AND EXISTS (SELECT 1 FROM cfg.first_use fu
                  WHERE fu.tenant_id = OLD.tenant_id AND fu.ref_kind = 'service' AND fu.ref_id = OLD.id) THEN
    RAISE EXCEPTION 'a posted service cannot move to another node' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.service
  FOR EACH ROW EXECUTE FUNCTION cfg.service_guard();

CREATE TABLE tax.service_tax_code (
  tenant_id   uuid NOT NULL,
  service_id  uuid NOT NULL,
  tax_code_id uuid NOT NULL,
  ord         smallint NOT NULL,
  PRIMARY KEY (tenant_id, service_id, tax_code_id),
  FOREIGN KEY (tenant_id, service_id)  REFERENCES cfg.service (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  UNIQUE (tenant_id, service_id, ord) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE cfg.bill_term (
  tenant_id   uuid NOT NULL REFERENCES cfg.company,
  id          uuid NOT NULL,
  code        app.code NOT NULL,
  name        app.label NOT NULL,
  level       text NOT NULL CHECK (level IN ('Line','Bill')),
  kind        text NOT NULL CHECK (kind IN ('Discount','Charge','Tax')),
  rate_source text NOT NULL DEFAULT 'None' CHECK (rate_source IN ('None','Service','TaxCode')),
  tax_code_id uuid,
  active      boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK ((rate_source = 'TaxCode') = (tax_code_id IS NOT NULL))
);
SELECT app.make_mutable('cfg.bill_term');

CREATE TABLE cfg.bill_term_sequence (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  doc_type     text NOT NULL,              -- FK added in 0009
  ord          smallint NOT NULL,
  bill_term_id uuid NOT NULL,
  ledger_id    uuid,
  sign         smallint NOT NULL CHECK (sign IN (1, -1)),
  base         text NOT NULL CHECK (base IN ('Basic','Taxable','Follow','Subtotal')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_term_id) REFERENCES cfg.bill_term (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)    REFERENCES ledger.account (tenant_id, id),
  -- Edge 33: drag-and-drop reorder swaps two ord values; an immediate UNIQUE would fail mid-swap.
  UNIQUE (tenant_id, doc_type, ord) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id, doc_type, bill_term_id)
);
SELECT app.make_mutable('cfg.bill_term_sequence');

-- PR-3: every discount or charge term carries a ledger, so it is visible in the books.
CREATE FUNCTION cfg.bill_term_sequence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ledger_id IS NULL AND EXISTS (SELECT 1 FROM cfg.bill_term t
       WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.bill_term_id AND t.kind IN ('Discount','Charge')) THEN
    RAISE EXCEPTION 'a discount or charge term needs a ledger (PR-3)' USING ERRCODE = 'BL041';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bill_term_sequence_guard BEFORE INSERT OR UPDATE ON cfg.bill_term_sequence
  FOR EACH ROW EXECUTE FUNCTION cfg.bill_term_sequence_guard();

CREATE TABLE cfg.payment_mode (
  tenant_id       uuid NOT NULL REFERENCES cfg.company,
  id              uuid NOT NULL,
  name            app.label NOT NULL,
  type            text NOT NULL,       -- Cash, Credit, Bank Transfer, Card, Mobile, Online, Gateway (configurable)
  channel         text,
  wallet          text,
  logo_object_key text,
  active          boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX payment_mode_name_uq ON cfg.payment_mode (tenant_id, lower(name));
SELECT app.make_mutable('cfg.payment_mode');

CREATE TABLE cfg.reason_code (
  tenant_id  uuid NOT NULL REFERENCES cfg.company,
  id         uuid NOT NULL,
  code       app.code NOT NULL,
  name       app.label NOT NULL,
  applies_to text[] NOT NULL CHECK (cardinality(applies_to) > 0 AND applies_to <@
               ARRAY['CREDIT_NOTE','DEBIT_NOTE','CHEQUE_BOUNCE','VOID','REVERSAL','PERIOD_REOPEN']),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('cfg.reason_code');

CREATE TABLE cfg.document_template (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  doc_type   text NOT NULL,
  language   text NOT NULL CHECK (language IN ('en','si','ta','ne')),
  version    integer NOT NULL,
  object_key text NOT NULL,
  sha256     bytea NOT NULL CHECK (length(sha256) = 32),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, doc_type, language, version),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES cfg.branch (tenant_id, id)
);
CREATE UNIQUE INDEX document_template_active_uq ON cfg.document_template (tenant_id, branch_id, doc_type, language) WHERE active;

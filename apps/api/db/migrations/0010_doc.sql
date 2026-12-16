-- 0010 Documents (merged from docs/migrations.md 0009, plus the deferral schedule from its 0010).
--
-- Merge notes:
--   * Documents never number themselves. doc.issue_document calls ledger.post_voucher, which
--     takes the number from ledger.number_series; the document stores number + voucher_id.
--     The team's number_series_id / number_seq / number_cycle_key columns are dropped, and so
--     is the nightly gap check on documents (the ledger checks voucher numbering instead).
--   * Chart and sub-ledger references point at ledger.account and ledger.sub_ledger.
--   * Guards that the team wrote for current_user = 'ledger_owner' use 'doc_owner': document
--     functions run as doc_owner; ledger_owner stays private to the ledger (extractable).
--   * ledger.deferral_schedule moves to doc.deferral_schedule: it is planned from document
--     lines and released by documents; the ledger only sees the release vouchers.

SET LOCAL lock_timeout = '5s';

-- Global reference: what each document type does. Seeded in 0018.
CREATE TABLE doc.document_type (
  code              text PRIMARY KEY,
  -- Ledger role (ledger.account_role.role) of the party control account.
  control_role      text CHECK (control_role IN ('TRADE_RECEIVABLES','TRADE_PAYABLES')),
  -- Voucher type the ledger posts for this document (ledger.voucher_type). A journal attached
  -- to an invoice posts as ATTACHED_JOURNAL; doc.issue_one picks that.
  voucher_type      text REFERENCES ledger.voucher_type (code),
  control_side      char(1) CHECK (control_side IN ('D','C')),
  creates_open_item boolean NOT NULL DEFAULT false,
  reportable        boolean NOT NULL DEFAULT false,      -- sent to the tax authority
  numbered_by_series boolean NOT NULL DEFAULT true,
  CHECK ((control_role IS NULL) = (control_side IS NULL)),
  CHECK (NOT creates_open_item OR control_role IS NOT NULL)
);
CREATE TABLE doc.document_subtype (
  doc_type text NOT NULL REFERENCES doc.document_type,
  subtype  text NOT NULL,
  PRIMARY KEY (doc_type, subtype)
);
CREATE TABLE doc.document_type_status (
  doc_type text NOT NULL REFERENCES doc.document_type,
  status   text NOT NULL CHECK (status IN ('Draft','Submitted','Rejected','Discarded','Issued','Reversed','Voided')),
  PRIMARY KEY (doc_type, status)
);
CREATE TABLE doc.status_transition (
  doc_type    text NOT NULL,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (doc_type, from_status, to_status),
  FOREIGN KEY (doc_type, from_status) REFERENCES doc.document_type_status,
  FOREIGN KEY (doc_type, to_status)   REFERENCES doc.document_type_status
);

ALTER TABLE iam.approval_rule      ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;
ALTER TABLE cfg.bill_term_sequence ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;
ALTER TABLE cfg.document_template  ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;

CREATE TABLE doc.document (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  doc_type             text NOT NULL,
  doc_subtype          text,
  status               text NOT NULL DEFAULT 'Draft',
  -- First day of the month the document was created: partition key of its lines. Never changes.
  doc_month            date NOT NULL DEFAULT date_trunc('month', now())::date
                       CHECK (doc_month = date_trunc('month', doc_month)::date),
  -- Number and voucher come from ledger.post_voucher at issue: one gap-free counter
  -- (ledger.number_series), so the document number IS the voucher number.
  number               text,
  voucher_id           uuid,
  document_date        date NOT NULL,
  posting_date         date NOT NULL,
  branch_id            uuid NOT NULL,
  segment_id           uuid NOT NULL,
  sub_ledger_id        uuid,                         -- customer or vendor on the header
  cash_bank_ledger_id  uuid,
  ref_document_id      uuid,                         -- credit/debit note: original; reversal/void: original
  due_date             date,
  date_of_supply       date,
  place_of_supply      text,
  supplier_invoice_no  text,
  -- Edge 38: "INV-001", "inv 001 " and "INV001" from the same vendor are one bill (PRD 4.8 acceptance).
  supplier_invoice_norm text GENERATED ALWAYS AS (
                         nullif(upper(regexp_replace(supplier_invoice_no, '[^0-9A-Za-z]', '', 'g')), '')) STORED,
  payment_mode_id      uuid,
  external_reference   text CHECK (length(external_reference) <= 100),
  narration            app.note,
  price_includes_tax   boolean NOT NULL DEFAULT false,
  sscl_removed         boolean NOT NULL DEFAULT false,         -- PRD 3.7: removes only SSCL
  fx_reference_currency char(3),
  fx_reference_amount  app.rate,
  fx_reference_rate    app.rate,
  net_total            app.amount NOT NULL DEFAULT 0 CHECK (net_total >= 0),
  tax_total            app.amount NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  terms_total          app.amount NOT NULL DEFAULT 0,          -- discounts negative, charges positive
  rounding_amount      app.amount NOT NULL DEFAULT 0 CHECK (abs(rounding_amount) < 100),
  -- For receipts and payments: the amount settled on the party, withholding included.
  gross_total          app.amount NOT NULL DEFAULT 0 CHECK (gross_total >= 0),
  reason_code_id       uuid,
  void_allowed         boolean,
  system_generated     boolean NOT NULL DEFAULT false,
  pdf_object_key       text,
  pdf_sha256           bytea CHECK (pdf_sha256 IS NULL OR length(pdf_sha256) = 32),
  issued_at            timestamptz,
  issued_by            uuid,
  idempotency_key      text,
  search_key           text GENERATED ALWAYS AS (lower(
                         coalesce(number, '') || ' ' || coalesce(external_reference, '') || ' ' ||
                         coalesce(supplier_invoice_no, ''))) STORED,
  search_vector        tsvector GENERATED ALWAYS AS (
                         to_tsvector('simple', coalesce(narration, '') || ' ' || coalesce(external_reference, ''))) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (doc_type, status)      REFERENCES doc.document_type_status,  -- invoices cannot be Reversed (C-13)
  FOREIGN KEY (doc_type, doc_subtype) REFERENCES doc.document_subtype,
  FOREIGN KEY (tenant_id, branch_id)  REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_bank_ledger_id) REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, ref_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES ledger.voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_mode_id) REFERENCES cfg.payment_mode (tenant_id, id),
  FOREIGN KEY (tenant_id, reason_code_id) REFERENCES cfg.reason_code (tenant_id, id),
  CHECK ((status IN ('Draft','Submitted','Rejected','Discarded')) = (number IS NULL)),
  CHECK ((number IS NULL) = (issued_at IS NULL)),
  CHECK ((number IS NULL) = (voucher_id IS NULL)),          -- historic numbers live in external_reference (DM-13)
  CHECK (posting_date = document_date),               -- MVP rule (posting rules 1.1); drop when a pack needs it
  CHECK (due_date IS NULL OR due_date >= document_date),
  CHECK (num_nulls(fx_reference_currency, fx_reference_amount, fx_reference_rate) IN (0, 3)),
  CHECK (ref_document_id IS DISTINCT FROM id),
  -- Edge 39: header totals must add up; a client that sends inconsistent totals is refused even on a draft.
  CHECK (gross_total = net_total + tax_total + terms_total + rounding_amount
         OR doc_type IN ('RECEIPT','PAYMENT','JOURNAL','CONTRA','REVERSAL','VOID','POST_DIFFERENCE',
                         'DEFERRAL_RELEASE','YEAR_END_CLOSE','OPENING_BALANCE','WITHHOLDING_REMITTANCE'))
);
-- Fetch and list (keyset paging: WHERE (document_date, id) < ($last_date, $last_id) ORDER BY ... LIMIT 50)
CREATE INDEX document_list_ix    ON doc.document (tenant_id, doc_type, document_date DESC, id DESC);
CREATE INDEX document_party_ix   ON doc.document (tenant_id, sub_ledger_id, document_date DESC) WHERE sub_ledger_id IS NOT NULL;
CREATE INDEX document_segment_ix ON doc.document (tenant_id, segment_id, document_date);
CREATE INDEX document_ref_ix     ON doc.document (tenant_id, ref_document_id) WHERE ref_document_id IS NOT NULL;
-- Amount search (users and the bank matcher look documents up by amount)
CREATE INDEX document_amount_ix  ON doc.document (tenant_id, gross_total, document_date) WHERE status = 'Issued';
-- Work queues: drafts, submitted, rejected. Small however large the table gets.
CREATE INDEX document_queue_ix   ON doc.document (tenant_id, doc_type, updated_at DESC)
  WHERE status IN ('Draft','Submitted','Rejected');
-- Search
CREATE INDEX document_search_trgm ON doc.document USING gin (search_key gin_trgm_ops);
CREATE INDEX document_search_fts  ON doc.document USING gin (search_vector);
-- Uniqueness
CREATE UNIQUE INDEX document_number_uq ON doc.document (tenant_id, doc_type, number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX document_voucher_uq ON doc.document (tenant_id, voucher_id) WHERE voucher_id IS NOT NULL;
CREATE UNIQUE INDEX document_supplier_invoice_uq ON doc.document (tenant_id, sub_ledger_id, supplier_invoice_norm)
  WHERE doc_type = 'PURCHASE_INVOICE' AND status NOT IN ('Discarded','Rejected');
-- Edge 40: a retried API create with the same idempotency key must not make a second draft,
-- even if the idempotency row was purged (keys kept 7 days, DM-9).
CREATE UNIQUE INDEX document_idempotency_uq ON doc.document (tenant_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
SELECT app.make_mutable('doc.document');

ALTER TABLE iam.approval_request ADD FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id);

-- Header guard: insert as Draft only; status only through functions; frozen after issue.
CREATE FUNCTION doc.document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed constant text[] := ARRAY['status','updated_at','updated_by','row_version',
                                   'pdf_object_key','pdf_sha256','search_key','search_vector'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents are never deleted; discard the draft' USING ERRCODE = 'BL030';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'Draft' OR NEW.number IS NOT NULL OR NEW.issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'documents are created as drafts' USING ERRCODE = 'BL030';
    END IF;
    IF NEW.system_generated AND current_user <> 'doc_owner' THEN
      RAISE EXCEPTION 'only document functions create system documents' USING ERRCODE = 'BL030';
    END IF;
    IF NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id) THEN
      RAISE EXCEPTION 'segment must be a node at the segment level' USING ERRCODE = 'BL040';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF current_user <> 'doc_owner' THEN
      RAISE EXCEPTION 'status changes only through document functions' USING ERRCODE = 'BL031';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM doc.status_transition
                    WHERE doc_type = OLD.doc_type AND from_status = OLD.status AND to_status = NEW.status) THEN
      RAISE EXCEPTION '% cannot go from % to %', OLD.doc_type, OLD.status, NEW.status USING ERRCODE = 'BL031';
    END IF;
  END IF;

  IF OLD.status IN ('Issued','Reversed','Voided') THEN
    IF (to_jsonb(NEW) - allowed) <> (to_jsonb(OLD) - allowed) THEN
      RAISE EXCEPTION 'issued document % cannot be changed', OLD.id USING ERRCODE = 'BL030';
    END IF;
    IF (NEW.pdf_object_key, NEW.pdf_sha256) IS DISTINCT FROM (OLD.pdf_object_key, OLD.pdf_sha256)
       AND (current_user <> 'doc_owner' OR OLD.pdf_sha256 IS NOT NULL) THEN
      RAISE EXCEPTION 'the PDF hash is set once, by doc.set_pdf' USING ERRCODE = 'BL030';
    END IF;
  ELSIF OLD.status IN ('Discarded') OR (OLD.status = 'Submitted' AND current_user <> 'doc_owner') THEN
    -- Edge 41: editing a submitted document while the approver reviews it would approve something unseen.
    RAISE EXCEPTION '% documents cannot be edited', OLD.status USING ERRCODE = 'BL030';
  ELSIF current_user <> 'doc_owner' AND
        (NEW.number, NEW.voucher_id, NEW.issued_at, NEW.void_allowed, NEW.system_generated, NEW.doc_type, NEW.doc_month)
        IS DISTINCT FROM
        (OLD.number, OLD.voucher_id, OLD.issued_at, OLD.void_allowed, OLD.system_generated, OLD.doc_type, OLD.doc_month) THEN
    RAISE EXCEPTION 'these fields are set only at issue' USING ERRCODE = 'BL030';
  END IF;

  IF NEW.segment_id IS DISTINCT FROM OLD.segment_id
     AND NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id) THEN
    RAISE EXCEPTION 'segment must be a node at the segment level' USING ERRCODE = 'BL040';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document
  FOR EACH ROW EXECUTE FUNCTION doc.document_guard();

-- Lines, partitioned by doc_month (data model 20).
CREATE TABLE doc.document_line (
  tenant_id        uuid NOT NULL,
  doc_month        date NOT NULL,
  id               uuid NOT NULL,
  document_id      uuid NOT NULL,
  line_no          smallint NOT NULL CHECK (line_no BETWEEN 1 AND 9999),
  service_id       uuid,
  ledger_id        uuid,                     -- journals, purchase lines
  sub_ledger_id    uuid,
  description      app.note,
  quantity         app.qty,
  rate             app.rate CHECK (rate >= 0),
  discount         app.amount NOT NULL DEFAULT 0 CHECK (discount >= 0),
  net_amount       app.amount CHECK (net_amount >= 0),
  is_deferred      boolean NOT NULL DEFAULT false,
  service_start    date,
  service_end      date,
  capitalise       boolean NOT NULL DEFAULT false,
  side             char(1) CHECK (side IN ('D','C')),
  amount           app.amount CHECK (amount > 0),
  ref_line_month   date,                     -- credit/debit note: the original line
  ref_line_id      uuid,
  PRIMARY KEY (tenant_id, doc_month, id),
  UNIQUE (tenant_id, doc_month, document_id, line_no),
  FOREIGN KEY (tenant_id, document_id)   REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id)    REFERENCES cfg.service (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)     REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, ref_line_month, ref_line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  CHECK ((side IS NULL) = (amount IS NULL)),                       -- journal lines: side + positive amount (PR-21)
  CHECK (side IS NOT NULL OR (quantity > 0 AND net_amount IS NOT NULL)),
  CHECK (discount <= coalesce(quantity * rate, discount)),
  CHECK (NOT is_deferred OR (service_start IS NOT NULL AND service_end >= service_start)),
  CHECK ((ref_line_month IS NULL) = (ref_line_id IS NULL))
) PARTITION BY RANGE (doc_month);
CREATE INDEX document_line_doc_ix ON doc.document_line (tenant_id, document_id);
CREATE INDEX document_line_ref_ix ON doc.document_line (tenant_id, ref_line_id) WHERE ref_line_id IS NOT NULL;

CREATE TABLE doc.document_line_dimension (
  tenant_id          uuid NOT NULL,
  doc_month          date NOT NULL,
  line_id            uuid NOT NULL,
  document_id        uuid NOT NULL,          -- denormalised for the draft guard
  dimension_id       uuid NOT NULL,
  dimension_value_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, doc_month, line_id, dimension_id),     -- one value per dimension per line
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  FOREIGN KEY (tenant_id, dimension_id, dimension_value_id) REFERENCES cfg.dimension_value (tenant_id, dimension_id, id)
) PARTITION BY RANGE (doc_month);

CREATE TABLE doc.document_tax_line (
  tenant_id       uuid NOT NULL,
  doc_month       date NOT NULL,
  id              uuid NOT NULL,
  document_id     uuid NOT NULL,
  line_id         uuid,                       -- NULL = document-level tax
  tax_code_id     uuid NOT NULL,
  tax_rate_id     uuid NOT NULL,
  pack_version_id uuid REFERENCES tax.pack_version,
  calc_order      smallint NOT NULL,
  base            app.amount NOT NULL CHECK (base >= 0),
  rate            app.pct NOT NULL,
  amount          app.amount NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, doc_month, id),
  -- Edge 32: one row per tax code per line, and only one document-level row per code.
  UNIQUE NULLS NOT DISTINCT (tenant_id, doc_month, document_id, line_id, tax_code_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  -- Edge 42: the rate row must belong to the tax code named on the line.
  FOREIGN KEY (tenant_id, tax_code_id, tax_rate_id) REFERENCES tax.tax_rate (tenant_id, tax_code_id, id)
) PARTITION BY RANGE (doc_month);
CREATE INDEX document_tax_line_doc_ix ON doc.document_tax_line (tenant_id, document_id);
CREATE INDEX document_tax_line_rate_ix ON doc.document_tax_line (tenant_id, tax_rate_id);

CREATE TABLE doc.document_term (
  tenant_id    uuid NOT NULL,
  doc_month    date NOT NULL,
  document_id  uuid NOT NULL,
  ord          smallint NOT NULL,
  bill_term_id uuid NOT NULL,
  line_id      uuid,
  base         text NOT NULL CHECK (base IN ('Basic','Taxable','Follow','Subtotal')),
  sign         smallint NOT NULL CHECK (sign IN (1, -1)),
  ledger_id    uuid,
  rate         app.rate,
  amount       app.amount NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, doc_month, document_id, ord),
  FOREIGN KEY (tenant_id, document_id)  REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_term_id) REFERENCES cfg.bill_term (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)    REFERENCES ledger.account (tenant_id, id)
) PARTITION BY RANGE (doc_month);

CREATE TABLE doc.document_link (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  from_document_id uuid NOT NULL,
  to_document_id   uuid NOT NULL,
  link_type        text NOT NULL CHECK (link_type IN
                     ('CREDITS','ATTACHED_JOURNAL','REVERSES','VOIDS','POST_DIFFERENCE_FOR','BOUNCE_OF','ALLOCATION_BATCH')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, from_document_id, to_document_id, link_type),
  FOREIGN KEY (tenant_id, from_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, to_document_id)   REFERENCES doc.document (tenant_id, id),
  CHECK (from_document_id <> to_document_id)
);
CREATE INDEX document_link_to_ix ON doc.document_link (tenant_id, to_document_id, link_type);
-- An invoice has at most one attached journal, and a journal is attached to at most one invoice.
CREATE UNIQUE INDEX document_link_attached_uq ON doc.document_link (tenant_id, to_document_id)
  WHERE link_type = 'ATTACHED_JOURNAL';
SELECT app.make_insert_only('doc.document_link');

CREATE TABLE doc.linked_journal_decision (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL,
  journal_id            uuid NOT NULL,
  status                text NOT NULL CHECK (status IN ('Pending','Reversed','Kept')),
  raised_by_document_id uuid,
  reversal_document_id  uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, raised_by_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_document_id)  REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Reversed') = (reversal_document_id IS NOT NULL))
);
CREATE INDEX linked_journal_decision_ix ON doc.linked_journal_decision (tenant_id, journal_id, created_at DESC);
SELECT app.make_insert_only('doc.linked_journal_decision');
-- Current state = latest row: SELECT DISTINCT ON (journal_id) ... ORDER BY journal_id, created_at DESC.

CREATE TABLE doc.journal_template (
  tenant_id  uuid NOT NULL REFERENCES cfg.company,
  id         uuid NOT NULL,
  name       app.label NOT NULL,
  segment_id uuid,
  lines      jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),   -- pre-fills a draft only; never posted
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id)
);
SELECT app.make_mutable('doc.journal_template');

-- Child rows change only while the document is editable.
-- Edge 43: without the row lock, a line inserted while doc.issue_document runs could read the
-- header as Draft and land on an issued document. FOR KEY SHARE waits for the issue's FOR UPDATE,
-- then re-reads the committed status and refuses.
CREATE FUNCTION doc.child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; s text;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.document_id, NEW.doc_month) IS DISTINCT FROM (OLD.tenant_id, OLD.document_id, OLD.doc_month) THEN
    RAISE EXCEPTION 'a line cannot move to another document' USING ERRCODE = 'BL030';
  END IF;
  SELECT status INTO s FROM doc.document WHERE tenant_id = r.tenant_id AND id = r.document_id FOR KEY SHARE;
  IF s NOT IN ('Draft','Rejected') AND current_user <> 'doc_owner' THEN
    RAISE EXCEPTION 'lines of a % document cannot change', s USING ERRCODE = 'BL030';
  END IF;
  IF s IN ('Issued','Reversed','Voided') THEN
    RAISE EXCEPTION 'lines of an issued document never change' USING ERRCODE = 'BL030';
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_line
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_line_dimension
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_tax_line
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_term
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();

-- One definition of "is this line valid", used by the row trigger and again at issue (data model 8.4).
CREATE FUNCTION doc.line_problem(p_tenant uuid, p_doc_month date, p_line uuid) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE l doc.document_line; d doc.document; g ledger.account; seg_path ltree; o record;
BEGIN
  SELECT * INTO l FROM doc.document_line WHERE tenant_id = p_tenant AND doc_month = p_doc_month AND id = p_line;
  IF NOT FOUND THEN RETURN NULL; END IF;                       -- deleted in the same statement
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = l.document_id;
  SELECT path INTO seg_path FROM cfg.hierarchy_node WHERE tenant_id = p_tenant AND id = d.segment_id;

  IF l.service_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM cfg.service s JOIN cfg.hierarchy_node n ON (n.tenant_id, n.id) = (s.tenant_id, s.node_id)
        WHERE s.tenant_id = p_tenant AND s.id = l.service_id AND s.active
          AND n.path <@ seg_path AND (s.branch_id IS NULL OR s.branch_id = d.branch_id)) THEN
    RETURN format('line %s: service is inactive, outside segment, or restricted to another branch (FR-GL-7)', l.line_no);
  END IF;

  IF l.ledger_id IS NOT NULL THEN
    SELECT * INTO g FROM ledger.account WHERE tenant_id = p_tenant AND id = l.ledger_id;
    IF NOT g.active THEN RETURN format('line %s: ledger %s is inactive', l.line_no, g.code); END IF;
    IF (g.sub_ledger_type_id IS NULL) <> (l.sub_ledger_id IS NULL) THEN
      RETURN format('line %s: ledger %s %s a sub-ledger (FR-GL-5)', l.line_no, g.code,
                    CASE WHEN g.sub_ledger_type_id IS NULL THEN 'takes no' ELSE 'needs' END);
    END IF;
    IF l.sub_ledger_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ledger.sub_ledger sl
         WHERE sl.tenant_id = p_tenant AND sl.id = l.sub_ledger_id AND sl.type_id = g.sub_ledger_type_id AND sl.active) THEN
      RETURN format('line %s: sub-ledger is inactive or of the wrong type', l.line_no);
    END IF;
    IF d.doc_type = 'JOURNAL' AND NOT d.system_generated AND NOT g.manual_posting_allowed THEN
      RETURN format('line %s: ledger %s is closed to manual journals (PR-20)', l.line_no, g.code);
    END IF;
  END IF;

  IF l.ref_line_id IS NOT NULL THEN
    SELECT ol.quantity, ol.net_amount, od.id AS doc_id INTO o
      FROM doc.document_line ol JOIN doc.document od ON (od.tenant_id, od.id) = (ol.tenant_id, ol.document_id)
     WHERE ol.tenant_id = p_tenant AND ol.doc_month = l.ref_line_month AND ol.id = l.ref_line_id;
    IF o.doc_id IS DISTINCT FROM d.ref_document_id THEN
      RETURN format('line %s: referenced line is not on the original document', l.line_no);
    END IF;
    -- Edge 44: several partial returns of one line must not add up to more than was sold.
    IF (SELECT coalesce(sum(cl.quantity), 0) + l.quantity
          FROM doc.document_line cl JOIN doc.document cd ON (cd.tenant_id, cd.id) = (cl.tenant_id, cl.document_id)
         WHERE cl.tenant_id = p_tenant AND cl.ref_line_id = l.ref_line_id AND cl.id <> l.id
           AND cd.status = 'Issued') > o.quantity THEN
      RETURN format('line %s: returns would exceed the original quantity', l.line_no);
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM doc.document_line_dimension ld
               JOIN cfg.dimension_value v ON (v.tenant_id, v.id) = (ld.tenant_id, ld.dimension_value_id)
              WHERE ld.tenant_id = p_tenant AND ld.doc_month = p_doc_month AND ld.line_id = p_line
                AND (NOT v.active OR (v.segment_id IS NOT NULL AND v.segment_id <> d.segment_id))) THEN
    RETURN format('line %s: a dimension value is inactive or belongs to another segment (FR-GL-7)', l.line_no);
  END IF;
  RETURN NULL;
END $$;

-- Edge 90: on a partitioned table the trigger fires with TG_TABLE_NAME = the partition
-- (document_line_202612), never the parent. The line-id column is passed as a trigger argument.
CREATE FUNCTION doc.line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  msg := doc.line_problem(NEW.tenant_id, NEW.doc_month, (to_jsonb(NEW) ->> TG_ARGV[0])::uuid);
  IF msg IS NOT NULL THEN RAISE EXCEPTION '%', msg USING ERRCODE = 'BL040'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER line_check AFTER INSERT OR UPDATE ON doc.document_line
  FOR EACH ROW EXECUTE FUNCTION doc.line_check('id');
CREATE TRIGGER line_check AFTER INSERT OR UPDATE ON doc.document_line_dimension
  FOR EACH ROW EXECUTE FUNCTION doc.line_check('line_id');

CREATE FUNCTION doc.assert_lines_valid(p_tenant uuid, p_document uuid) RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE r record; msg text; d doc.document;
BEGIN
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = p_document;
  FOR r IN SELECT doc_month, id FROM doc.document_line
            WHERE tenant_id = p_tenant AND doc_month = d.doc_month AND document_id = p_document LOOP
    msg := doc.line_problem(p_tenant, r.doc_month, r.id);
    IF msg IS NOT NULL THEN RAISE EXCEPTION '%', msg USING ERRCODE = 'BL040'; END IF;
  END LOOP;
  -- Required dimensions (cfg.dimension.required_on_lines) on every line that has a service or ledger.
  IF EXISTS (SELECT 1 FROM doc.document_line l CROSS JOIN cfg.dimension dm
              WHERE l.tenant_id = p_tenant AND l.doc_month = d.doc_month AND l.document_id = p_document
                AND dm.tenant_id = p_tenant AND dm.required_on_lines AND dm.active
                AND NOT EXISTS (SELECT 1 FROM doc.document_line_dimension x
                                 WHERE x.tenant_id = p_tenant AND x.doc_month = l.doc_month
                                   AND x.line_id = l.id AND x.dimension_id = dm.id)) THEN
    RAISE EXCEPTION 'a required dimension is missing on a line' USING ERRCODE = 'BL040';
  END IF;
END $$;

-- Edge 45: changing the header's segment or branch after lines exist must re-check every line.
CREATE FUNCTION doc.header_recheck() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM doc.assert_lines_valid(NEW.tenant_id, NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER header_recheck AFTER UPDATE OF segment_id, branch_id, ref_document_id ON doc.document
  FOR EACH ROW WHEN (OLD.status IN ('Draft','Rejected')) EXECUTE FUNCTION doc.header_recheck();

-- No self-approval (Technical Plan 10). Edge 46: the "maker" is the creator and the last editor;
-- someone who edits a colleague's draft and then approves it has approved their own work.
-- And one person may not decide two levels of the same request.
CREATE FUNCTION iam.approval_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r iam.approval_request; d record; p record;
BEGIN
  SELECT * INTO r FROM iam.approval_request WHERE tenant_id = NEW.tenant_id AND id = NEW.request_id FOR UPDATE;
  IF r.status <> 'Pending' OR NEW.level <> r.current_level THEN
    RAISE EXCEPTION 'request is not waiting for level %', NEW.level USING ERRCODE = 'BL071';
  END IF;
  SELECT kind, active INTO p FROM iam.principal WHERE tenant_id = NEW.tenant_id AND id = NEW.principal_id;
  IF p.kind = 'System' OR NOT p.active THEN
    RAISE EXCEPTION 'this principal cannot approve' USING ERRCODE = 'BL070';
  END IF;
  IF NEW.principal_id = r.requested_by THEN
    RAISE EXCEPTION 'self-approval is not allowed' USING ERRCODE = 'BL070';
  END IF;
  IF r.document_id IS NOT NULL THEN
    SELECT created_by, updated_by, row_version INTO d FROM doc.document WHERE tenant_id = r.tenant_id AND id = r.document_id;
    IF NEW.principal_id IN (d.created_by, d.updated_by) THEN
      RAISE EXCEPTION 'self-approval is not allowed' USING ERRCODE = 'BL070';
    END IF;
    IF d.row_version <> r.document_row_version THEN
      RAISE EXCEPTION 'the document changed after it was submitted' USING ERRCODE = 'BL071';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM iam.approval_action a
              WHERE a.tenant_id = NEW.tenant_id AND a.request_id = NEW.request_id AND a.principal_id = NEW.principal_id) THEN
    RAISE EXCEPTION 'one person cannot decide two levels of the same request' USING ERRCODE = 'BL070';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_action_guard BEFORE INSERT ON iam.approval_action
  FOR EACH ROW EXECUTE FUNCTION iam.approval_action_guard();

-- Deferred income schedule (PR-10, data model 12). Moved from the team's ledger schema.
CREATE TABLE doc.deferral_schedule (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  document_id         uuid NOT NULL,
  doc_month           date NOT NULL,
  line_id             uuid NOT NULL,
  period_id           uuid NOT NULL,
  segment_id          uuid NOT NULL,
  income_ledger_id    uuid NOT NULL,  -- ledger.account
  amount              app.amount NOT NULL CHECK (amount > 0),
  status              text NOT NULL DEFAULT 'Planned' CHECK (status IN ('Planned','Released','Cancelled')),
  release_document_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, line_id, period_id),
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES ledger.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, income_ledger_id) REFERENCES ledger.account (tenant_id, id),
  FOREIGN KEY (tenant_id, release_document_id) REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Released') = (release_document_id IS NOT NULL))
);
-- Release job and soft-close checklist: "Planned rows due in period X".
CREATE INDEX deferral_schedule_due_ix ON doc.deferral_schedule (tenant_id, period_id, segment_id) WHERE status = 'Planned';

CREATE TABLE doc.deferral_schedule_event (
  tenant_id   uuid NOT NULL,
  schedule_id uuid NOT NULL,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  document_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES doc.deferral_schedule (tenant_id, id)
);
SELECT app.make_insert_only('doc.deferral_schedule_event');

-- Schedule rows change only through document functions, and only forward.
CREATE FUNCTION doc.deferral_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'doc_owner' OR OLD.status <> 'Planned'
     OR (NEW.amount, NEW.period_id, NEW.line_id) IS DISTINCT FROM (OLD.amount, OLD.period_id, OLD.line_id) THEN
    RAISE EXCEPTION 'deferral schedule rows only move from Planned, through document functions' USING ERRCODE = 'BL001';
  END IF;
  INSERT INTO doc.deferral_schedule_event (tenant_id, schedule_id, from_status, to_status, document_id, created_by)
  VALUES (OLD.tenant_id, OLD.id, OLD.status, NEW.status, NEW.release_document_id, platform.current_principal());
  RETURN NEW;
END $$;
CREATE TRIGGER deferral_schedule_guard BEFORE UPDATE OR DELETE ON doc.deferral_schedule
  FOR EACH ROW EXECUTE FUNCTION doc.deferral_schedule_guard();

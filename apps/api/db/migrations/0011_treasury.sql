-- 0011 Treasury: open items, allocations, cheques, withholding (merged from docs/migrations.md 0011).
--
-- Merge notes:
--   * Party references point at ledger.sub_ledger; periods at ledger.fiscal_period.
--   * Matching never posts (posting rules 5): allocations move open_amount only, the ledger
--     balance of the control account is untouched.
--   * SECURITY DEFINER trigger functions are handed to doc_owner in 0016 (the team draft's
--     ALTER ... OWNER TO ledger_owner here failed for a non-superuser migrator: review problem 2).
--   * Withholding rates, thresholds and certificate rules are pack configuration; verify the
--     Sri Lanka WHT and Nepal TDS rules with a local adviser.

SET LOCAL lock_timeout = '5s';

-- One row per issued settlement-relevant document and party. Edge 61: a group receipt settles several
-- customers, so the key is (document, sub-ledger), not document alone.
CREATE TABLE treasury.open_item (
  tenant_id       uuid NOT NULL,
  document_id     uuid NOT NULL,
  sub_ledger_id   uuid NOT NULL,
  side            char(1) NOT NULL CHECK (side IN ('D','C')),   -- D = they owe us / we paid ahead
  original_amount app.total NOT NULL CHECK (original_amount > 0),
  open_amount     app.total NOT NULL,
  document_date   date NOT NULL,
  due_date        date,
  branch_id       uuid NOT NULL,
  segment_id      uuid NOT NULL,
  closed_reason   text CHECK (closed_reason IN ('Settled','Voided','Reversed')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, document_id)   REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  CHECK (open_amount >= 0 AND open_amount <= original_amount)
) WITH (fillfactor = 80);
-- Ageing, outstanding, allocation pickers: only open rows, index-only.
CREATE INDEX open_item_open_ix ON treasury.open_item (tenant_id, sub_ledger_id, side, due_date)
  INCLUDE (open_amount, document_date, segment_id) WHERE open_amount > 0;

-- Allocation: matching is not a posting (posting rules 5). Insert-only; a change is a reversing row.
CREATE TABLE treasury.allocation (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  settling_document_id   uuid NOT NULL,
  target_document_id     uuid NOT NULL,
  sub_ledger_id          uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0),
  allocated_on           date NOT NULL,
  method                 text NOT NULL CHECK (method IN ('OldestFirst','Manual','Auto','System')),
  reverses_allocation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reverses_allocation_id),                     -- reversed at most once
  FOREIGN KEY (tenant_id, settling_document_id, sub_ledger_id) REFERENCES treasury.open_item (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, target_document_id, sub_ledger_id)   REFERENCES treasury.open_item (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, reverses_allocation_id) REFERENCES treasury.allocation (tenant_id, id),
  CHECK (settling_document_id <> target_document_id)
);
CREATE INDEX allocation_target_ix   ON treasury.allocation (tenant_id, target_document_id);
CREATE INDEX allocation_settling_ix ON treasury.allocation (tenant_id, settling_document_id);
SELECT app.make_insert_only('treasury.allocation');

-- Runs as doc_owner (ownership handed over in 0016), so the app can write allocations but never touch open_amount directly.
CREATE FUNCTION treasury.allocation_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE o record; a treasury.allocation; sgn int := -1; dates date;
BEGIN
  IF NEW.reverses_allocation_id IS NOT NULL THEN
    SELECT * INTO a FROM treasury.allocation WHERE tenant_id = NEW.tenant_id AND id = NEW.reverses_allocation_id;
    IF a.reverses_allocation_id IS NOT NULL
       OR (a.settling_document_id, a.target_document_id, a.sub_ledger_id, a.amount)
          IS DISTINCT FROM (NEW.settling_document_id, NEW.target_document_id, NEW.sub_ledger_id, NEW.amount) THEN
      RAISE EXCEPTION 'a reversing allocation must mirror the original exactly' USING ERRCODE = 'BL050';
    END IF;
    sgn := 1;
  END IF;

  -- Edge 62: two cashiers allocating to the same invoice at once must not both see the full open
  -- amount. Lock both open items, always in document id order so they cannot deadlock.
  FOR o IN SELECT oi.*, d.status
             FROM treasury.open_item oi JOIN doc.document d ON (d.tenant_id, d.id) = (oi.tenant_id, oi.document_id)
            WHERE oi.tenant_id = NEW.tenant_id AND oi.sub_ledger_id = NEW.sub_ledger_id
              AND oi.document_id IN (NEW.settling_document_id, NEW.target_document_id)
            ORDER BY oi.document_id FOR UPDATE OF oi
  LOOP
    IF sgn = -1 AND (o.status <> 'Issued' OR o.open_amount < NEW.amount) THEN
      RAISE EXCEPTION 'allocation of % exceeds the open amount % of document %', NEW.amount, o.open_amount, o.document_id
        USING ERRCODE = 'BL050';
    END IF;
    dates := greatest(dates, o.document_date);
  END LOOP;

  IF (SELECT count(DISTINCT side) FROM treasury.open_item
       WHERE tenant_id = NEW.tenant_id AND sub_ledger_id = NEW.sub_ledger_id
         AND document_id IN (NEW.settling_document_id, NEW.target_document_id)) <> 2 THEN
    RAISE EXCEPTION 'allocation needs one debit-side and one credit-side item of the same party' USING ERRCODE = 'BL050';
  END IF;
  -- Edge 63: an allocation dated before either document would make historic ageing show a settlement
  -- that could not have happened yet.
  IF NEW.allocated_on < dates THEN
    RAISE EXCEPTION 'allocation date is before one of its documents' USING ERRCODE = 'BL050';
  END IF;

  UPDATE treasury.open_item
     SET open_amount = open_amount + sgn * NEW.amount,
         closed_reason = CASE WHEN open_amount + sgn * NEW.amount = 0 THEN 'Settled' END,
         updated_at = now()
   WHERE tenant_id = NEW.tenant_id AND sub_ledger_id = NEW.sub_ledger_id
     AND document_id IN (NEW.settling_document_id, NEW.target_document_id);
  RETURN NEW;
END $$;
CREATE TRIGGER allocation_apply BEFORE INSERT ON treasury.allocation
  FOR EACH ROW EXECUTE FUNCTION treasury.allocation_apply();

CREATE FUNCTION treasury.open_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'doc_owner' THEN
    RAISE EXCEPTION 'open items change only through allocations and document functions' USING ERRCODE = 'BL001';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER open_item_guard BEFORE INSERT OR UPDATE OR DELETE ON treasury.open_item
  FOR EACH ROW EXECUTE FUNCTION treasury.open_item_guard();

-- Post-dated cheques (FR-RP-3).
CREATE TABLE treasury.cheque (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('Received','Issued')),
  sub_ledger_id       uuid NOT NULL,
  bank_name           text NOT NULL,
  cheque_no           text NOT NULL CHECK (cheque_no ~ '^[0-9A-Za-z-]{1,20}$'),
  cheque_date         date NOT NULL,
  amount              app.amount NOT NULL CHECK (amount > 0),
  -- Denormalised current state for the PDC register (fast fetch); history is in cheque_event.
  state               text NOT NULL DEFAULT 'Recorded'
                      CHECK (state IN ('Recorded','Deposited','Cleared','Bounced','Cancelled')),
  receipt_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_document_id) REFERENCES doc.document (tenant_id, id)
);
-- Edge 64: a bounced cheque re-presented is the same cheque (a new Deposited event), not a new row,
-- so this uniqueness holds and duplicates from double entry are refused.
CREATE UNIQUE INDEX cheque_uq ON treasury.cheque (tenant_id, direction, sub_ledger_id, upper(bank_name), cheque_no)
  WHERE state <> 'Cancelled';
CREATE INDEX cheque_register_ix ON treasury.cheque (tenant_id, state, cheque_date);
SELECT app.make_mutable('treasury.cheque');

CREATE TABLE treasury.cheque_event (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  cheque_id            uuid NOT NULL,
  event                text NOT NULL CHECK (event IN ('Recorded','Deposited','Cleared','Bounced','Cancelled')),
  event_date           date NOT NULL,
  reason_code_id       uuid,
  bank_charges         app.amount CHECK (bank_charges >= 0),
  reversal_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cheque_id) REFERENCES treasury.cheque (tenant_id, id),
  FOREIGN KEY (tenant_id, reason_code_id) REFERENCES cfg.reason_code (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_document_id) REFERENCES doc.document (tenant_id, id),
  CHECK (event <> 'Bounced' OR reason_code_id IS NOT NULL)
);
CREATE INDEX cheque_event_ix ON treasury.cheque_event (tenant_id, cheque_id, created_at);
SELECT app.make_insert_only('treasury.cheque_event');

CREATE FUNCTION treasury.cheque_event_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE cur text;
BEGIN
  SELECT state INTO cur FROM treasury.cheque WHERE tenant_id = NEW.tenant_id AND id = NEW.cheque_id FOR UPDATE;
  IF NOT ((cur, NEW.event) IN (('Recorded','Deposited'), ('Recorded','Cancelled'),
                               ('Deposited','Cleared'), ('Deposited','Bounced'),
                               ('Bounced','Deposited'), ('Bounced','Cancelled'))) THEN
    RAISE EXCEPTION 'cheque cannot go from % to %', cur, NEW.event USING ERRCODE = 'BL031';
  END IF;
  UPDATE treasury.cheque SET state = NEW.event WHERE tenant_id = NEW.tenant_id AND id = NEW.cheque_id;
  RETURN NEW;
END $$;
CREATE TRIGGER cheque_event_apply BEFORE INSERT ON treasury.cheque_event
  FOR EACH ROW EXECUTE FUNCTION treasury.cheque_event_apply();

-- State moves only through events; the receipt link is set once.
CREATE FUNCTION treasury.cheque_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND current_user <> 'doc_owner' THEN
    RAISE EXCEPTION 'cheque state changes only through cheque events' USING ERRCODE = 'BL031';
  END IF;
  IF OLD.receipt_document_id IS NOT NULL AND NEW.receipt_document_id IS DISTINCT FROM OLD.receipt_document_id THEN
    RAISE EXCEPTION 'the cheque''s receipt is set once' USING ERRCODE = 'BL030';
  END IF;
  IF OLD.state <> 'Recorded' AND (NEW.amount, NEW.cheque_no, NEW.sub_ledger_id, NEW.cheque_date)
     IS DISTINCT FROM (OLD.amount, OLD.cheque_no, OLD.sub_ledger_id, OLD.cheque_date) THEN
    RAISE EXCEPTION 'a deposited cheque cannot be edited' USING ERRCODE = 'BL030';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cheque_guard BEFORE UPDATE ON treasury.cheque FOR EACH ROW EXECUTE FUNCTION treasury.cheque_guard();
-- The initial 'Recorded' state comes from the cheque row's default; the app writes no 'Recorded' event.

CREATE TABLE treasury.withholding_certificate (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('Issued','Received')),
  number        text NOT NULL,
  cert_date     date NOT NULL,
  sub_ledger_id uuid NOT NULL,
  period_id     uuid,
  total         app.amount NOT NULL CHECK (total >= 0),
  pack_fields   jsonb NOT NULL DEFAULT '{}',
  pdf_object_key text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, direction, sub_ledger_id, number),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES ledger.fiscal_period (tenant_id, id)
);

CREATE TABLE treasury.withholding_line (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  settlement_document_id uuid NOT NULL,
  direction              text NOT NULL CHECK (direction IN ('Payable','Receivable')),
  sub_ledger_id          uuid NOT NULL,
  target_document_id     uuid,
  withholding_class_id   uuid NOT NULL,
  base_amount            app.amount NOT NULL CHECK (base_amount > 0),
  tax_rate_id            uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0 AND amount <= base_amount),
  certificate_id         uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, settlement_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, target_document_id)     REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id)          REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_class_id)   REFERENCES tax.withholding_class (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id)            REFERENCES tax.tax_rate (tenant_id, id),
  FOREIGN KEY (tenant_id, certificate_id)         REFERENCES treasury.withholding_certificate (tenant_id, id)
);
CREATE INDEX withholding_line_party_ix ON treasury.withholding_line (tenant_id, sub_ledger_id, direction);
CREATE INDEX withholding_line_doc_ix   ON treasury.withholding_line (tenant_id, settlement_document_id);
-- Same draft rule as document lines; certificate_id may be set once after issue (certificates come later).
CREATE FUNCTION treasury.withholding_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO s FROM doc.document WHERE tenant_id = OLD.tenant_id AND id = OLD.settlement_document_id FOR KEY SHARE;
    IF s NOT IN ('Draft','Rejected') THEN RAISE EXCEPTION 'withholding lines of an issued document never change' USING ERRCODE = 'BL030'; END IF;
    RETURN OLD;
  END IF;
  SELECT status INTO s FROM doc.document WHERE tenant_id = NEW.tenant_id AND id = NEW.settlement_document_id FOR KEY SHARE;
  IF s IN ('Draft','Rejected') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.certificate_id IS NULL
     AND (to_jsonb(NEW) - 'certificate_id') = (to_jsonb(OLD) - 'certificate_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'withholding lines of an issued document never change' USING ERRCODE = 'BL030';
END $$;
CREATE TRIGGER withholding_line_guard BEFORE INSERT OR UPDATE OR DELETE ON treasury.withholding_line
  FOR EACH ROW EXECUTE FUNCTION treasury.withholding_line_guard();

CREATE TABLE treasury.withholding_remittance_item (
  tenant_id              uuid NOT NULL,
  remittance_document_id uuid NOT NULL,
  withholding_line_id    uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, remittance_document_id, withholding_line_id),
  FOREIGN KEY (tenant_id, remittance_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_line_id)    REFERENCES treasury.withholding_line (tenant_id, id)
);
CREATE INDEX withholding_remittance_line_ix ON treasury.withholding_remittance_item (tenant_id, withholding_line_id);
-- Edge 65: the same withheld amount must not be remitted twice across two remittances.
CREATE FUNCTION treasury.remittance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE wl treasury.withholding_line;
BEGIN
  SELECT * INTO wl FROM treasury.withholding_line WHERE tenant_id = NEW.tenant_id AND id = NEW.withholding_line_id FOR UPDATE;
  IF wl.direction <> 'Payable' OR
     (SELECT coalesce(sum(i.amount), 0) FROM treasury.withholding_remittance_item i
        JOIN doc.document d ON (d.tenant_id, d.id) = (i.tenant_id, i.remittance_document_id)
       WHERE i.tenant_id = NEW.tenant_id AND i.withholding_line_id = NEW.withholding_line_id
         AND d.status NOT IN ('Discarded','Reversed')) + NEW.amount > wl.amount THEN
    RAISE EXCEPTION 'remittance exceeds the amount withheld' USING ERRCODE = 'BL050';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER remittance_guard BEFORE INSERT ON treasury.withholding_remittance_item
  FOR EACH ROW EXECUTE FUNCTION treasury.remittance_guard();

CREATE TABLE treasury.post_difference_detail (
  tenant_id              uuid NOT NULL,
  post_difference_doc_id uuid NOT NULL,
  target_document_id     uuid NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('ExchangeGainLoss','BankCharges')),
  amount                 app.amount NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, post_difference_doc_id, target_document_id),
  FOREIGN KEY (tenant_id, post_difference_doc_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, target_document_id)     REFERENCES doc.document (tenant_id, id)
);

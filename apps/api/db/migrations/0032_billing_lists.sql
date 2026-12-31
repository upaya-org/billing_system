-- 0032 Billing lists, ledger and party rules, Sri Lankan issue rules (setup plan phase 2,
-- steps 2.2, 2.3 and 2.4).
--
--   * cfg.seed_billing_lists(tenant): the 4 reason codes and the country's 6 payment modes
--     (spec step 10). Idempotent: by reason code and by payment mode name.
--   * cfg.payment_mode.type is a fixed list: Cash, Bank, Cheque, Card, Wallet, Online, Credit.
--     Existing free-text values are mapped; one that can't be mapped is reported in a NOTICE and
--     kept (the check is NOT VALID, so it binds new and changed rows only).
--   * ledger.guard_account (same signature): code and name are fixed once the ledger has
--     postings, and a ledger that plays a role can't be switched off (spec step 6).
--   * ledger.guard_account_role: each role takes only a ledger of the matching kind, never a
--     cash or bank ledger (spec step 6, "check role choices").
--   * cfg.party: phone always, address when VAT-registered. Checked on insert and when those
--     fields change, as 0026 does for TINs, so old rows don't block unrelated edits. BL048.
--   * cfg.branch: a Sri Lankan code is letters and digits only; a second active branch turns
--     cfg.company.multi_branch on.
--   * doc.snapshot_parties (same signature, 0029): a Registered buyer on a tax invoice also needs
--     an address (BL045, spec 9), and a Sri Lankan tax invoice needs its date of supply (BL047).
--
-- Safe on a live database: new functions, triggers and a NOT VALID check; CREATE OR REPLACE
-- with the same signatures.
SET LOCAL lock_timeout = '5s';

-- 1. Payment mode types --------------------------------------------------------------------------
ALTER TABLE cfg.payment_mode NO FORCE ROW LEVEL SECURITY;
UPDATE cfg.payment_mode SET type = CASE
    WHEN lower(type) ~ 'cash'                 THEN 'Cash'
    WHEN lower(type) ~ 'cheque|check'         THEN 'Cheque'
    WHEN lower(type) ~ 'card'                 THEN 'Card'
    WHEN lower(type) ~ 'wallet|mobile|qr'     THEN 'Wallet'
    WHEN lower(type) ~ 'online|gateway|web'   THEN 'Online'
    WHEN lower(type) ~ 'bank|transfer'        THEN 'Bank'
    WHEN lower(type) ~ 'credit'               THEN 'Credit'
    ELSE type END
 WHERE type NOT IN ('Cash', 'Bank', 'Cheque', 'Card', 'Wallet', 'Online', 'Credit');
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tenant_id, name, type FROM cfg.payment_mode
            WHERE type NOT IN ('Cash', 'Bank', 'Cheque', 'Card', 'Wallet', 'Online', 'Credit') LOOP
    RAISE NOTICE 'payment mode "%" (tenant %) has type "%", not in the fixed list: change it on Payment Modes', r.name, r.tenant_id, r.type;
  END LOOP;
END $$;
ALTER TABLE cfg.payment_mode FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.payment_mode ADD CONSTRAINT payment_mode_type_check
  CHECK (type IN ('Cash', 'Bank', 'Cheque', 'Card', 'Wallet', 'Online', 'Credit')) NOT VALID;

-- 2. Starter lists -------------------------------------------------------------------------------
CREATE FUNCTION cfg.seed_billing_lists(p_tenant uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  country text := (SELECT c.country FROM cfg.company c WHERE c.tenant_id = p_tenant);
  who CONSTANT uuid := '00000000-0000-7000-8000-000000000000';
BEGIN
  INSERT INTO cfg.reason_code (tenant_id, id, code, name, applies_to, created_by)
  SELECT p_tenant, platform.uuid_v7(), v.code, v.name, v.applies_to, who
    FROM (VALUES
      ('WRONG_RATE',    'Wrong rate charged',    ARRAY['CREDIT_NOTE', 'DEBIT_NOTE']),
      ('NOT_DELIVERED', 'Service not delivered', ARRAY['CREDIT_NOTE', 'DEBIT_NOTE']),
      ('CANCELLED',     'Shipment cancelled',    ARRAY['CREDIT_NOTE', 'DEBIT_NOTE']),
      ('MISTAKE',       'Entered by mistake',    ARRAY['CREDIT_NOTE', 'DEBIT_NOTE', 'VOID', 'REVERSAL'])
    ) AS v(code, name, applies_to)
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO cfg.payment_mode (tenant_id, id, name, type, created_by)
  SELECT p_tenant, platform.uuid_v7(), v.name, v.type, who
    FROM (VALUES
      (1, 'Cash', 'Cash'), (2, 'Bank Transfer', 'Bank'), (3, 'Cheque', 'Cheque'), (4, 'Credit/Debit Card', 'Card'),
      (5, CASE country WHEN 'NP' THEN 'QR Payment' ELSE 'Mobile Payment' END, 'Wallet'), (6, 'Online Payment', 'Online')
    ) AS v(ord, name, type)
   WHERE NOT EXISTS (SELECT 1 FROM cfg.payment_mode m WHERE m.tenant_id = p_tenant AND lower(m.name) = lower(v.name))
   ORDER BY v.ord;   -- the print lists modes in creation order
END $$;
GRANT EXECUTE ON FUNCTION cfg.seed_billing_lists(uuid) TO app_rw;

-- 3. Ledgers -------------------------------------------------------------------------------------
-- 0003's checks, then: code and name fixed once posted; a ledger in a role stays active.
CREATE OR REPLACE FUNCTION ledger.guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE group_nature text; role_name text;
BEGIN
  SELECT g.nature INTO group_nature FROM ledger.account_group g
   WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.group_id;
  NEW.nature := group_nature;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.has_postings AND NEW.nature IS DISTINCT FROM OLD.nature THEN
      PERFORM ledger.fail('LD071', format('account %s has postings and cannot move to another nature (needs a reclassification journal)', OLD.code));
    END IF;
    IF OLD.has_postings AND NEW.sub_ledger_type_id IS DISTINCT FROM OLD.sub_ledger_type_id THEN
      PERFORM ledger.fail('LD071', format('account %s has postings; its sub-ledger type cannot change', OLD.code));
    END IF;
    IF OLD.is_system AND (NOT NEW.active OR NOT NEW.is_system) THEN
      PERFORM ledger.fail('LD071', format('system account %s cannot be deactivated', OLD.code));
    END IF;
    IF OLD.has_postings AND (NEW.code, NEW.name) IS DISTINCT FROM (OLD.code, OLD.name) THEN
      PERFORM ledger.fail('LD071', format('ledger %s has postings: its code and name are fixed. Switch it off and add a new one instead', OLD.code));
    END IF;
    IF OLD.active AND NOT NEW.active THEN
      SELECT r.role INTO role_name FROM ledger.account_role r
       WHERE r.tenant_id = OLD.tenant_id AND r.account_id = OLD.id ORDER BY r.role LIMIT 1;
      IF role_name IS NOT NULL THEN
        PERFORM ledger.fail('LD071', format('ledger %s is the %s ledger: map that role to another ledger before switching it off', OLD.code, role_name));
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- The kind of ledger each role takes (posting rules 1.6): its nature, never cash or bank, and
-- default income not a contra (returns) ledger.
CREATE FUNCTION ledger.guard_account_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a ledger.account; allowed text[];
BEGIN
  SELECT * INTO a FROM ledger.account WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  allowed := CASE NEW.role
    WHEN 'TRADE_RECEIVABLES'      THEN ARRAY['Asset']
    WHEN 'WITHHOLDING_RECEIVABLE' THEN ARRAY['Asset']
    WHEN 'INPUT_VAT'              THEN ARRAY['Asset']
    WHEN 'INPUT_SSCL'             THEN ARRAY['Asset']
    WHEN 'TRADE_PAYABLES'         THEN ARRAY['Liability']
    WHEN 'WITHHOLDING_PAYABLE'    THEN ARRAY['Liability']
    WHEN 'OUTPUT_VAT'             THEN ARRAY['Liability']
    WHEN 'SSCL_PAYABLE'           THEN ARRAY['Liability']
    WHEN 'DEFERRED_INCOME'        THEN ARRAY['Liability']
    WHEN 'SUSPENSE'               THEN ARRAY['Asset', 'Liability']
    WHEN 'RETAINED_EARNINGS'      THEN ARRAY['Equity']
    WHEN 'OPENING_BALANCE_EQUITY' THEN ARRAY['Equity']
    WHEN 'DEFAULT_INCOME'         THEN ARRAY['Income']
    WHEN 'BANK_CHARGES'           THEN ARRAY['Expense']
    WHEN 'ROUNDING_OFF'           THEN ARRAY['Expense', 'Income']
    WHEN 'EXCHANGE_GAIN_LOSS'     THEN ARRAY['Income', 'Expense']
  END;
  IF a.id IS NULL OR NOT a.active THEN
    PERFORM ledger.fail('LD072', format('%s needs an active ledger', NEW.role));
  END IF;
  IF a.is_cash OR a.is_bank THEN
    PERFORM ledger.fail('LD072', format('%s cannot be a cash or bank ledger (%s)', NEW.role, a.code));
  END IF;
  IF allowed IS NOT NULL AND NOT a.nature = ANY (allowed) THEN
    PERFORM ledger.fail('LD072', format('%s takes only %s ledgers; %s is %s', NEW.role,
      lower(array_to_string(allowed, ' or ')), a.code, lower(a.nature)));
  END IF;
  IF NEW.role = 'DEFAULT_INCOME' AND a.is_contra THEN
    PERFORM ledger.fail('LD072', format('DEFAULT_INCOME cannot be a returns (contra) ledger (%s)', a.code));
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION ledger.guard_account_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.guard_account_role() TO app_rw, ledger_owner;
CREATE TRIGGER account_role_guard BEFORE INSERT OR UPDATE ON ledger.account_role
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_account_role();

-- 4. Parties -------------------------------------------------------------------------------------
CREATE FUNCTION cfg.party_contact_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.phone IS DISTINCT FROM OLD.phone) AND nullif(btrim(NEW.phone), '') IS NULL THEN
    RAISE EXCEPTION 'enter a phone number for %', NEW.legal_name USING ERRCODE = 'BL048';
  END IF;
  IF NEW.registration_status = 'Registered' AND nullif(btrim(NEW.address), '') IS NULL
     AND (TG_OP = 'INSERT' OR NEW.address IS DISTINCT FROM OLD.address
          OR NEW.registration_status IS DISTINCT FROM OLD.registration_status) THEN
    RAISE EXCEPTION '% is VAT-registered: enter their address', NEW.legal_name USING ERRCODE = 'BL048';
  END IF;
  RETURN NEW;
END $$;
GRANT EXECUTE ON FUNCTION cfg.party_contact_guard() TO app_rw;
CREATE TRIGGER party_contact_guard BEFORE INSERT OR UPDATE OF phone, address, registration_status ON cfg.party
  FOR EACH ROW EXECUTE FUNCTION cfg.party_contact_guard();

-- 5. Sri Lankan issue rules (spec 9) -------------------------------------------------------------
CREATE OR REPLACE FUNCTION doc.snapshot_parties() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE buyer doc.document_party;
BEGIN
  IF NEW.number IS NULL OR NEW.doc_type NOT IN ('SALES_INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE')
     OR (TG_OP = 'UPDATE' AND OLD.number IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM doc.write_document_party(NEW.tenant_id, NEW.id, false);
  -- A tax invoice: the TAX counter, or with no variant series, any tax charged (as the print decides).
  IF NEW.doc_type = 'SALES_INVOICE' AND (NEW.number_variant = 'TAX' OR (NEW.number_variant = '' AND NEW.tax_total <> 0)) THEN
    SELECT * INTO buyer FROM doc.document_party
     WHERE tenant_id = NEW.tenant_id AND document_id = NEW.id AND role = 'Purchaser';
    IF buyer.vat_status = 'Registered'
       AND (buyer.tax_id IS NULL OR buyer.tax_id !~ coalesce(cfg.tax_id_pattern(NEW.tenant_id), '')) THEN
      PERFORM doc.fail('BL045', format('%s is VAT-registered: a tax invoice needs their valid TIN; add it on the customer',
                                       buyer.legal_name));
    END IF;
    IF buyer.vat_status = 'Registered' AND nullif(btrim(buyer.address), '') IS NULL THEN
      PERFORM doc.fail('BL045', format('%s is VAT-registered: a tax invoice needs their address; add it on the customer',
                                       buyer.legal_name));
    END IF;
    IF NEW.date_of_supply IS NULL AND (SELECT c.country FROM cfg.company c WHERE c.tenant_id = NEW.tenant_id) = 'LK' THEN
      PERFORM doc.fail('BL047', 'a tax invoice needs its date of supply');
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- 6. Branches (spec step 5) ----------------------------------------------------------------------
-- A Sri Lankan branch code goes into the invoice number, which the mandate allows letters and
-- digits only: checked on insert and when the code changes. A second active branch turns the
-- company's multi_branch on (the form no longer asks).
CREATE FUNCTION cfg.branch_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.code IS DISTINCT FROM OLD.code THEN
    IF NEW.code !~ '^[A-Za-z0-9]+$' AND (SELECT c.country FROM cfg.company c WHERE c.tenant_id = NEW.tenant_id) = 'LK' THEN
      RAISE EXCEPTION 'branch code %: letters and digits only (it goes into the invoice number)', NEW.code USING ERRCODE = 'BL049';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION cfg.branch_multi() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE cfg.company c SET multi_branch = true
   WHERE c.tenant_id = NEW.tenant_id AND NOT c.multi_branch
     AND (SELECT count(*) FROM cfg.branch b WHERE b.tenant_id = NEW.tenant_id AND b.active) > 1;
  RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION cfg.branch_rules(), cfg.branch_multi() TO app_rw;
CREATE TRIGGER branch_rules BEFORE INSERT OR UPDATE OF code ON cfg.branch
  FOR EACH ROW EXECUTE FUNCTION cfg.branch_rules();
CREATE TRIGGER branch_multi AFTER INSERT OR UPDATE OF active ON cfg.branch
  FOR EACH ROW WHEN (NEW.active) EXECUTE FUNCTION cfg.branch_multi();

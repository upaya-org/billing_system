-- 0026 Customer and vendor tax details (QA plan item 1a; mandates SL-2, SL-4, G-5, T-6).
--
--   * cfg.party.registration_status is now 'Registered' or 'Unregistered' (VAT status, D1).
--   * vat_number on cfg.party and cfg.company: Sri Lanka prints the VAT number (TIN-7000)
--     beside the 9-digit TIN, so the two are kept apart (D3). Free text for now; its pattern
--     is still to be confirmed with the adviser.
--   * TIN check (G-5): a tax id, once normalised (spaces, dashes and dots removed), must match
--     the company setting pack.tax_id_pattern, or ^[0-9]{9}$ for Sri Lanka and Nepal when the
--     setting is absent. A Registered party needs one. Checked on cfg.party always, and on
--     cfg.company and cfg.branch only when their tax number changes, so an old value does
--     not block unrelated edits.
--   * Every CUSTOMER and VENDOR sub-ledger without a party gets one (legal name = sub-ledger
--     name, Unregistered), so the new customer and vendor screens can show and edit them.
--
-- Safe on a live database: two nullable columns, one check, three triggers, an idempotent backfill.
SET LOCAL lock_timeout = '5s';

-- 1. VAT status ---------------------------------------------------------------------------
-- Nothing has written this column so far (no API); clear anything unexpected rather than fail.
UPDATE cfg.party SET registration_status = CASE lower(btrim(registration_status))
                                             WHEN 'registered' THEN 'Registered'
                                             WHEN 'unregistered' THEN 'Unregistered' END
 WHERE registration_status IS NOT NULL AND registration_status NOT IN ('Registered', 'Unregistered');
ALTER TABLE cfg.party ADD CONSTRAINT party_registration_status_check
  CHECK (registration_status IN ('Registered', 'Unregistered'));

ALTER TABLE cfg.party   ADD COLUMN vat_number text CHECK (length(vat_number) BETWEEN 1 AND 30);
ALTER TABLE cfg.company ADD COLUMN vat_number text CHECK (length(vat_number) BETWEEN 1 AND 30);

-- 2. TIN rule -----------------------------------------------------------------------------
CREATE FUNCTION cfg.tax_id_norm(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(upper(regexp_replace(p, '[^0-9A-Za-z]', '', 'g')), '')   -- same as cfg.party.tax_id_norm
$$;

-- The pattern a normalised tax id must match for this company, or NULL for no check.
CREATE FUNCTION cfg.tax_id_pattern(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    cfg.setting_at(p_tenant, 'pack.tax_id_pattern', current_date) #>> '{}',
    (SELECT CASE c.country WHEN 'LK' THEN '^[0-9]{9}$' WHEN 'NP' THEN '^[0-9]{9}$' END
       FROM cfg.company c WHERE c.tenant_id = p_tenant))
$$;

CREATE FUNCTION cfg.check_tax_id(p_tenant uuid, p_tax_id text, p_what text) RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE pattern text := cfg.tax_id_pattern(p_tenant); norm text := cfg.tax_id_norm(p_tax_id);
BEGIN
  IF norm IS NOT NULL AND pattern IS NOT NULL AND norm !~ pattern THEN
    RAISE EXCEPTION '% tax id % is not valid: it must match %', p_what, p_tax_id, pattern
      USING ERRCODE = 'BL043';
  END IF;
END $$;

CREATE FUNCTION cfg.party_tax_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.registration_status = 'Registered' AND cfg.tax_id_norm(NEW.tax_id) IS NULL THEN
    RAISE EXCEPTION 'a VAT-registered party needs a tax id' USING ERRCODE = 'BL043';
  END IF;
  PERFORM cfg.check_tax_id(NEW.tenant_id, NEW.tax_id, 'party');
  RETURN NEW;
END $$;
CREATE TRIGGER party_tax_guard BEFORE INSERT OR UPDATE OF tax_id, registration_status ON cfg.party
  FOR EACH ROW EXECUTE FUNCTION cfg.party_tax_guard();

CREATE FUNCTION cfg.registration_no_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.tax_registration_no IS DISTINCT FROM OLD.tax_registration_no THEN
    PERFORM cfg.check_tax_id(NEW.tenant_id, NEW.tax_registration_no, TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER company_registration_no_guard BEFORE INSERT OR UPDATE OF tax_registration_no ON cfg.company
  FOR EACH ROW EXECUTE FUNCTION cfg.registration_no_guard();
CREATE TRIGGER branch_registration_no_guard BEFORE INSERT OR UPDATE OF tax_registration_no ON cfg.branch
  FOR EACH ROW EXECUTE FUNCTION cfg.registration_no_guard();

-- Trigger functions run as the writing role (0016 grants every cfg function the same way).
GRANT EXECUTE ON FUNCTION cfg.tax_id_norm(text), cfg.tax_id_pattern(uuid), cfg.check_tax_id(uuid, text, text),
                          cfg.party_tax_guard(), cfg.registration_no_guard()
  TO app_rw, report_ro, doc_owner, audit_writer, maint;

-- 3. Parties for customer and vendor sub-ledgers that have none ----------------------------
-- Migrations are not tenant-scoped: let the owner see every tenant (as in 0023).
ALTER TABLE ledger.sub_ledger      NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.sub_ledger_type NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.party              NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.customer           NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.vendor             NO FORCE ROW LEVEL SECURITY;

CREATE TEMP TABLE party_backfill ON COMMIT DROP AS
SELECT s.tenant_id, s.id AS sub_ledger_id, t.code AS role, s.name, platform.uuid_v7() AS party_id
  FROM ledger.sub_ledger s
  JOIN ledger.sub_ledger_type t ON (t.tenant_id, t.id) = (s.tenant_id, s.type_id)
  JOIN cfg.company c ON c.tenant_id = s.tenant_id
 WHERE (t.code = 'CUSTOMER' AND NOT EXISTS (SELECT 1 FROM cfg.customer x WHERE (x.tenant_id, x.sub_ledger_id) = (s.tenant_id, s.id)))
    OR (t.code = 'VENDOR'   AND NOT EXISTS (SELECT 1 FROM cfg.vendor   x WHERE (x.tenant_id, x.sub_ledger_id) = (s.tenant_id, s.id)));

INSERT INTO cfg.party (tenant_id, id, legal_name, registration_status, active)
SELECT b.tenant_id, b.party_id, normalize(b.name, NFC), 'Unregistered', s.active
  FROM party_backfill b JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (b.tenant_id, b.sub_ledger_id);
INSERT INTO cfg.customer (tenant_id, sub_ledger_id, party_id)
SELECT tenant_id, sub_ledger_id, party_id FROM party_backfill WHERE role = 'CUSTOMER';
INSERT INTO cfg.vendor (tenant_id, sub_ledger_id, party_id)
SELECT tenant_id, sub_ledger_id, party_id FROM party_backfill WHERE role = 'VENDOR';

DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM party_backfill;
  RAISE NOTICE '0026: created % parties for customer and vendor sub-ledgers', n;
END $$;

ALTER TABLE ledger.sub_ledger      FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.sub_ledger_type FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company            FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.party              FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.customer           FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.vendor             FORCE ROW LEVEL SECURITY;

-- 0031 Service taxes and the untaxed-line rule (setup plan phase 2, step 2.1; QA plan item 2).
--
--   * tax.setup_pack_taxes(tenant, sscl, from): the taxes of spec step 7 for the company's
--     country, with their rates and ledgers, plus an exempt and a zero-rated VAT code.
--     Idempotent: a code that exists (by slug) is left alone, and a code with a rate keeps it.
--   * Company setting vat_registered (default true: both packs, LK and NP, are VAT packs).
--   * doc.untaxed_check: when a sales invoice, credit note or customer debit note takes its
--     number, a VAT-registered company refuses a line with no VAT-type tax code (normal,
--     exempt or zero-rated): BL046 UNTAXED_LINE, naming the line. A credit note line whose
--     original line had no VAT code either (issued before this rule) is let through, since
--     a note copies the original's taxes and could never be fixed.
--   * app_rw may delete tax.service_tax_code rows: PUT .../services/:id/taxes replaces the set.
--
-- Safe on a live database: new functions, one trigger, one grant.
SET LOCAL lock_timeout = '5s';

-- 1. Pack taxes ----------------------------------------------------------------------------------
CREATE FUNCTION tax.setup_pack_taxes(p_tenant uuid, p_sscl boolean, p_from date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  country text := (SELECT c.country FROM cfg.company c WHERE c.tenant_id = p_tenant);
  who CONSTANT uuid := '00000000-0000-7000-8000-000000000000';
  vat_rate text; vat_order smallint; r record; type_id uuid; code_id uuid;
BEGIN
  IF country = 'LK' THEN vat_rate := '18'; vat_order := 2;
  ELSIF country = 'NP' THEN vat_rate := '13'; vat_order := 1;
  ELSE RAISE EXCEPTION 'no tax pack for country %', coalesce(country, '(no company)') USING ERRCODE = 'BL090';
  END IF;
  IF p_sscl AND country <> 'LK' THEN
    RAISE EXCEPTION 'SSCL is a Sri Lanka levy' USING ERRCODE = 'BL090';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      ('VAT',  'VAT',  'vat-' || vat_rate, 'VAT ' || vat_rate || '%', 'VAT', vat_order, p_sscl, false, false, true, '1105', '2102', vat_rate, true),
      ('VAT',  'VAT',  'vat-exempt', 'VAT exempt', 'VAT', vat_order, false, true, false, true, '1105', '2102', '0', true),
      ('VAT',  'VAT',  'vat-zero', 'VAT zero-rated', 'VAT', vat_order, false, false, true, true, '1105', '2102', '0', true),
      -- SSCL is a cost on purchases until the adviser says otherwise (open point 3).
      ('LEVY', 'SSCL', 'sscl-2-5', 'SSCL 2.5%', 'SSCL', 1::smallint, false, false, false, false, '1106', '2104', '2.5', p_sscl)
    ) AS s(type_code, type_label, slug, name, print_label, calc_order, compound, exempt, zero, recoverable, input_code, output_code, rate, wanted)
    WHERE s.wanted
  LOOP
    INSERT INTO tax.tax_type (tenant_id, id, code, label, application_point, created_by)
    VALUES (p_tenant, platform.uuid_v7(), r.type_code, r.type_label, 'Document', who)
    ON CONFLICT (tenant_id, code) DO NOTHING;
    SELECT id INTO type_id FROM tax.tax_type WHERE tenant_id = p_tenant AND code = r.type_code;

    INSERT INTO tax.tax_code (tenant_id, id, slug, name, print_label, tax_type_id, calc_order, is_compound, is_exempt,
                              is_zero_rated, is_recoverable, input_ledger_id, output_ledger_id, created_by)
    SELECT p_tenant, platform.uuid_v7(), r.slug, r.name, r.print_label, type_id, r.calc_order, r.compound, r.exempt, r.zero,
           r.recoverable,
           (SELECT a.id FROM ledger.account a WHERE a.tenant_id = p_tenant AND a.code = r.input_code),
           (SELECT a.id FROM ledger.account a WHERE a.tenant_id = p_tenant AND a.code = r.output_code), who
    ON CONFLICT (tenant_id, slug) DO NOTHING;
    SELECT id INTO code_id FROM tax.tax_code WHERE tenant_id = p_tenant AND slug = r.slug;

    INSERT INTO tax.tax_rate (tenant_id, id, tax_code_id, rate, effective_from, created_by)
    SELECT p_tenant, platform.uuid_v7(), code_id, r.rate::numeric, p_from, who
     WHERE NOT EXISTS (SELECT 1 FROM tax.tax_rate t WHERE t.tenant_id = p_tenant AND t.tax_code_id = code_id);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION tax.setup_pack_taxes(uuid, boolean, date) TO app_rw;

-- 2. The untaxed-line rule -----------------------------------------------------------------------
-- Is the company VAT-registered on this date? The setting, else yes (LK and NP are VAT packs).
CREATE FUNCTION cfg.vat_registered(p_tenant uuid, p_date date) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce((cfg.setting_at(p_tenant, 'vat_registered', p_date) #>> '{}')::boolean, true)
$$;
GRANT EXECUTE ON FUNCTION cfg.vat_registered(uuid, date) TO app_rw, report_ro, doc_owner;

-- Lines of a document with no VAT-type tax code, in line order. A credit note line whose original
-- line had none either is not listed (see the header). Used by the issue trigger and the draft screen.
CREATE FUNCTION doc.untaxed_lines(p_tenant uuid, p_document uuid) RETURNS SETOF smallint
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.line_no::smallint
    FROM doc.document d
    JOIN doc.document_line l ON l.tenant_id = d.tenant_id AND l.doc_month = d.doc_month AND l.document_id = d.id
   WHERE d.tenant_id = p_tenant AND d.id = p_document
     AND d.doc_type IN ('SALES_INVOICE', 'CREDIT_NOTE', 'CUSTOMER_DEBIT_NOTE')
     AND cfg.vat_registered(p_tenant, d.document_date)
     AND NOT EXISTS (SELECT 1 FROM doc.document_tax_line t
                       JOIN tax.tax_code c ON (c.tenant_id, c.id) = (t.tenant_id, t.tax_code_id)
                       JOIN tax.tax_type ty ON (ty.tenant_id, ty.id) = (c.tenant_id, c.tax_type_id)
                      WHERE t.tenant_id = l.tenant_id AND t.doc_month = l.doc_month AND t.line_id = l.id AND ty.code = 'VAT')
     AND NOT (l.ref_line_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM doc.document_tax_line t
                  JOIN tax.tax_code c ON (c.tenant_id, c.id) = (t.tenant_id, t.tax_code_id)
                  JOIN tax.tax_type ty ON (ty.tenant_id, ty.id) = (c.tenant_id, c.tax_type_id)
                 WHERE t.tenant_id = l.tenant_id AND t.doc_month = l.ref_line_month AND t.line_id = l.ref_line_id
                   AND ty.code = 'VAT'))
   ORDER BY l.line_no
$$;
GRANT EXECUTE ON FUNCTION doc.untaxed_lines(uuid, uuid) TO app_rw, report_ro, doc_owner;

-- Fires when doc.issue_one sets the number, the same shape as doc.snapshot_parties (0029).
CREATE FUNCTION doc.untaxed_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE first_line smallint;
BEGIN
  IF NEW.number IS NULL OR (TG_OP = 'UPDATE' AND OLD.number IS NOT NULL)
     OR NEW.doc_type NOT IN ('SALES_INVOICE', 'CREDIT_NOTE', 'CUSTOMER_DEBIT_NOTE') THEN
    RETURN NULL;
  END IF;
  SELECT n INTO first_line FROM doc.untaxed_lines(NEW.tenant_id, NEW.id) n LIMIT 1;
  IF first_line IS NOT NULL THEN
    PERFORM doc.fail('BL046', format('line %s has no VAT code: pick the VAT rate, or mark the line exempt or zero-rated', first_line));
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION doc.untaxed_check() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION doc.untaxed_check() TO app_rw, doc_owner;
CREATE TRIGGER untaxed_check AFTER INSERT OR UPDATE OF number ON doc.document
  FOR EACH ROW EXECUTE FUNCTION doc.untaxed_check();

-- 3. Service tax links are replaced as a set ----------------------------------------------------
GRANT DELETE ON tax.service_tax_code TO app_rw;

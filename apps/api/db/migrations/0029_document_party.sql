-- 0029 Supplier and purchaser details frozen on the document at issue (QA plan 1c; mandate G-1, G-6, OQ-2).
--
-- Until now the print read the customer, vendor and company live, so a reprint after an address
-- change showed the new address. Now:
--   * doc.document_party (insert-only) holds a copy of both sides for every issued sales invoice,
--     credit note and debit note: legal and trade name, TIN, VAT number, VAT status, address,
--     phone, email, and on the company side the branch tax number. Roles are Supplier and
--     Purchaser; a debit note goes to the vendor, so the vendor is its supplier.
--   * The copy is written by a trigger on the issue itself (the number being set), so it is in the
--     issue transaction and doc.issue_one is not copied again.
--   * A tax invoice to a VAT-registered buyer without a valid TIN is refused at issue (D2, BL045).
--     An unregistered buyer is fine; the print says "Not registered".
--   * Documents issued before this migration get a copy from today's live details, marked
--     backfilled = true.
--
-- Safe on a live database: one new table, two new functions, one trigger, an idempotent backfill.
SET LOCAL lock_timeout = '5s';

CREATE TABLE doc.document_party (
  tenant_id     uuid NOT NULL,
  document_id   uuid NOT NULL,
  role          text NOT NULL CHECK (role IN ('Supplier', 'Purchaser')),
  legal_name    text NOT NULL,
  trade_name    text,
  tax_id        text,                 -- normalised (cfg.party.tax_id_norm); the company's as entered
  vat_number    text,
  vat_status    text CHECK (vat_status IN ('Registered', 'Unregistered')),   -- NULL on the company side
  address       text,
  phone         text,
  email         text,
  branch_tax_id text,                 -- company side: the issuing branch's own tax number, if any
  backfilled    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, role),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id)
);
SELECT app.make_insert_only('doc.document_party');

-- Same visibility as the document: the tenant, then whatever data scope lets the reader see the document.
ALTER TABLE doc.document_party ENABLE ROW LEVEL SECURITY;
ALTER TABLE doc.document_party FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON doc.document_party
  USING (tenant_id = (SELECT platform.current_tenant()))
  WITH CHECK (tenant_id = (SELECT platform.current_tenant()));
CREATE POLICY data_scope ON doc.document_party AS RESTRICTIVE FOR SELECT
  USING (EXISTS (SELECT 1 FROM doc.document d WHERE (d.tenant_id, d.id) = (document_party.tenant_id, document_party.document_id)));

GRANT SELECT ON doc.document_party TO app_rw, doc_owner, report_ro;
GRANT INSERT ON doc.document_party TO doc_owner;

-- Both sides of one document as they are now, from the live company, branch and party. The copy at
-- issue is this; draft screens show it directly. No party (a cash sale): no purchaser row.
CREATE FUNCTION doc.live_document_party(p_tenant uuid, p_document uuid) RETURNS SETOF doc.document_party
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_tenant, d.id, CASE d.doc_type WHEN 'DEBIT_NOTE' THEN 'Purchaser' ELSE 'Supplier' END,
         c.name::text, NULL, c.tax_registration_no, c.vat_number, NULL, c.address::text, coalesce(c.phone, c.landline), c.email,
         b.tax_registration_no, false, now()
    FROM doc.document d
    JOIN cfg.company c ON c.tenant_id = d.tenant_id
    LEFT JOIN cfg.branch b ON (b.tenant_id, b.id) = (d.tenant_id, d.branch_id)
   WHERE d.tenant_id = p_tenant AND d.id = p_document
  UNION ALL
  SELECT p_tenant, d.id, CASE d.doc_type WHEN 'DEBIT_NOTE' THEN 'Supplier' ELSE 'Purchaser' END,
         coalesce(p.legal_name, s.name)::text, p.trade_name, p.tax_id_norm, p.vat_number,
         coalesce(p.registration_status, 'Unregistered'), p.address::text, p.phone, p.email, NULL, false, now()
    FROM doc.document d
    JOIN ledger.sub_ledger s      ON (s.tenant_id, s.id) = (d.tenant_id, d.sub_ledger_id)
    LEFT JOIN cfg.customer cu ON (cu.tenant_id, cu.sub_ledger_id) = (s.tenant_id, s.id)
    LEFT JOIN cfg.vendor v    ON (v.tenant_id, v.sub_ledger_id) = (s.tenant_id, s.id)
    LEFT JOIN cfg.party p     ON (p.tenant_id, p.id) = (s.tenant_id, coalesce(cu.party_id, v.party_id))
   WHERE d.tenant_id = p_tenant AND d.id = p_document
$$;

CREATE FUNCTION doc.write_document_party(p_tenant uuid, p_document uuid, p_backfilled boolean) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO doc.document_party
  SELECT tenant_id, document_id, role, legal_name, trade_name, tax_id, vat_number, vat_status, address, phone, email,
         branch_tax_id, p_backfilled, now()
    FROM doc.live_document_party(p_tenant, p_document)
$$;

-- Fires when doc.issue_one (running as doc_owner) sets the number: copy, then the TIN rule (D2).
CREATE FUNCTION doc.snapshot_parties() RETURNS trigger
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
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER snapshot_parties AFTER INSERT OR UPDATE OF number ON doc.document
  FOR EACH ROW EXECUTE FUNCTION doc.snapshot_parties();

REVOKE EXECUTE ON FUNCTION doc.live_document_party(uuid, uuid), doc.write_document_party(uuid, uuid, boolean),
                           doc.snapshot_parties() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION doc.live_document_party(uuid, uuid) TO app_rw, report_ro, doc_owner;
GRANT EXECUTE ON FUNCTION doc.write_document_party(uuid, uuid, boolean), doc.snapshot_parties() TO app_rw, doc_owner;

-- Backfill documents issued before today. Migrations are not tenant-scoped (as in 0026).
ALTER TABLE doc.document       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE doc.document_party NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.sub_ledger  NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company        NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.branch         NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.party          NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.customer       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.vendor         NO FORCE ROW LEVEL SECURITY;

DO $$ DECLARE r record; n int := 0; BEGIN
  FOR r IN SELECT d.tenant_id, d.id FROM doc.document d
            WHERE d.number IS NOT NULL AND d.doc_type IN ('SALES_INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE')
              AND NOT EXISTS (SELECT 1 FROM doc.document_party x WHERE (x.tenant_id, x.document_id) = (d.tenant_id, d.id))
  LOOP
    PERFORM doc.write_document_party(r.tenant_id, r.id, true);
    n := n + 1;
  END LOOP;
  RAISE NOTICE '0029: copied parties onto % issued documents', n;
END $$;

ALTER TABLE doc.document       FORCE ROW LEVEL SECURITY;
ALTER TABLE doc.document_party FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.sub_ledger  FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company        FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.branch         FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.party          FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.customer       FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.vendor         FORCE ROW LEVEL SECURITY;

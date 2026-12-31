-- 0038 Receipts and payments (setup spec 7; tech plan phase 8).
--
--   * Permissions documents.receipts.view|draft|issue and documents.payments.view|draft|issue.
--     The role seed gives them to ACCOUNTANT and CASHIER; existing companies' seeded roles get
--     them here, and SUPER_ADMIN gets them like every permission.
--   * doc.document.allocation_plan: what a receipt or payment draft will match when it is issued
--     ({"oldestFirst": bool, "items": [{"document_id", "amount"}]}). Issue applies it with
--     doc.allocate or doc.allocate_oldest_first in the same transaction (spec 7.6 rule 4).
--
-- Safe on a live database: seed rows, one nullable column, CREATE OR REPLACE of iam.seed_roles.
SET LOCAL lock_timeout = '5s';

-- 1. Permissions ---------------------------------------------------------------------------------
INSERT INTO iam.permission (id, module, action, name)
SELECT v.id, split_part(v.name, '.', 1) || '.' || split_part(v.name, '.', 2), split_part(v.name, '.', 3), v.name
  FROM (VALUES (134::smallint, 'documents.receipts.view'), (135::smallint, 'documents.receipts.draft'),
               (136::smallint, 'documents.receipts.issue'), (137::smallint, 'documents.payments.view'),
               (138::smallint, 'documents.payments.draft'), (139::smallint, 'documents.payments.issue')) AS v(id, name)
 WHERE NOT EXISTS (SELECT 1 FROM iam.permission p WHERE p.name = v.name);

-- 2. The plan a draft carries until issue ---------------------------------------------------------
ALTER TABLE doc.document ADD COLUMN allocation_plan jsonb,
  ADD CONSTRAINT document_allocation_plan CHECK (allocation_plan IS NULL OR doc_type IN ('RECEIPT', 'PAYMENT'));

-- 3. Role seed: as 0030, with receipts and payments for ACCOUNTANT and CASHIER ---------------------
CREATE OR REPLACE FUNCTION iam.seed_roles(p_tenant uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  views CONSTANT text[] := ARRAY['configuration.masters.view', 'documents.sales.view', 'documents.purchases.view',
    'documents.journals.view', 'ledger.chart.view', 'ledger.periods.view', 'ledger.vouchers.view', 'ledger.reports.view',
    'documents.receipts.view', 'documents.payments.view'];
  money CONSTANT text[] := ARRAY['documents.receipts.draft', 'documents.receipts.issue',
    'documents.payments.draft', 'documents.payments.issue'];
  r record; missing text; why text; rid uuid;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('SUPER_ADMIN', 'Super admin', NULL::text[]),       -- NULL: every permission
      ('APPROVER', 'Approver', views || ARRAY['documents.approvals.decide', 'documents.journal.approve',
         'documents.sales_invoice.approve', 'documents.purchase_invoice.approve', 'treasury.payment.approve']),
      ('ACCOUNTANT', 'Accountant', views || money || ARRAY['documents.sales.draft', 'documents.sales.issue',
         'documents.purchases.draft', 'documents.purchases.issue', 'documents.journals.draft', 'documents.journals.issue',
         'documents.journal_templates.manage', 'configuration.customers.manage', 'configuration.vendors.manage']),
      ('CASHIER', 'Cashier', views || money || ARRAY['treasury.receipt.create']),
      ('VIEWER', 'Viewer', views)
    ) AS s(code, name, perms)
  LOOP
    IF r.perms IS NOT NULL THEN
      SELECT string_agg(n, ', ') INTO missing FROM unnest(r.perms) n WHERE n NOT IN (SELECT name FROM iam.permission);
      IF missing IS NOT NULL THEN
        RAISE EXCEPTION 'role seed %: unknown permission %', r.code, missing USING ERRCODE = 'BL090';
      END IF;
      SELECT c.reason INTO why FROM iam.sod_conflict c
        JOIN iam.permission a ON a.id = c.permission_a JOIN iam.permission b ON b.id = c.permission_b
       WHERE a.name = ANY (r.perms) AND b.name = ANY (r.perms) LIMIT 1;
      IF why IS NOT NULL THEN
        RAISE EXCEPTION 'role seed %: separation of duties: %', r.code, why USING ERRCODE = 'BL072';
      END IF;
    END IF;

    INSERT INTO iam.role (tenant_id, id, code, name, is_system, created_by)
    VALUES (p_tenant, platform.uuid_v7(), r.code, r.name, true, '00000000-0000-7000-8000-000000000000')
    ON CONFLICT (tenant_id, code) DO NOTHING
    RETURNING id INTO rid;
    CONTINUE WHEN rid IS NULL;   -- already there: left alone

    INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
    SELECT p_tenant, rid, p.id FROM iam.permission p WHERE r.perms IS NULL OR p.name = ANY (r.perms);
  END LOOP;
END $$;

-- 4. Existing companies: the seeded roles get the new permissions --------------------------------
ALTER TABLE iam.role            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission NO FORCE ROW LEVEL SECURITY;
INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
  FROM iam.role r
  JOIN iam.permission p ON p.name LIKE 'documents.receipts.%' OR p.name LIKE 'documents.payments.%'
 WHERE r.is_system AND (r.code IN ('SUPER_ADMIN', 'ACCOUNTANT', 'CASHIER')
                        OR (r.code IN ('APPROVER', 'VIEWER') AND p.name LIKE '%.view'))
ON CONFLICT DO NOTHING;
ALTER TABLE iam.role            FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission FORCE ROW LEVEL SECURITY;

-- 5. The number a person knows a document by: an old invoice from opening balances keeps its
--    original number (external_reference), every other document its own.
CREATE FUNCTION doc.shown_number(p_type text, p_number text, p_external text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_type IN ('OPENING_RECEIVABLE', 'OPENING_PAYABLE') THEN coalesce(p_external, p_number) ELSE p_number END
$$;
GRANT EXECUTE ON FUNCTION doc.shown_number(text, text, text) TO app_rw;

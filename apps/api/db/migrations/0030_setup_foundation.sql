-- 0030 Setup foundation (docs/setup_receipts_tech_plan.md phase 1, step 1.1).
--
--   * cfg.setup_state: one row per company, the setup guide's answers that the data itself
--     can't show (spec 4.4). Completed once, completed for good.
--   * ledger.book.setup_complete: the setup lock's switch, read by the ledger (S1, S2). Every
--     book that already has a voucher is marked complete here, with a completed setup_state
--     row, so companies in use keep billing (S6).
--   * cfg.company.bill_prefix is optional: nothing uses it (spec step 1).
--   * iam.seed_roles(tenant): the team's role seed (S5). The install command calls it, and so
--     does create-admin.ts in place of creating SUPER_ADMIN by hand (what 0024 did for every
--     company). Run here for every company, which adds the roles a company lacks.
--   * Permissions configuration.setup.manage (do the guide) and configuration.setup.migrate
--     (post while locked). Permission names have three parts (0028's check), so the plan's
--     setup.manage and setup.migrate live under configuration.
--
-- Safe on a live database: a new table, a defaulted column, a dropped NOT NULL, new
-- functions and seed rows.
SET LOCAL lock_timeout = '5s';

-- 1. Setup answers -------------------------------------------------------------------------------
CREATE TABLE cfg.setup_state (
  tenant_id                  uuid PRIMARY KEY REFERENCES cfg.company,
  company_confirmed_at       timestamptz,
  roles_confirmed_at         timestamptz,
  sscl_answer                text CHECK (sscl_answer IN ('Yes', 'No')),
  numbers_confirmed_at       timestamptz,
  billing_lists_confirmed_at timestamptz,
  works_alone                boolean NOT NULL DEFAULT false,
  balances_answer            text CHECK (balances_answer IN ('No', 'Yes', 'Migrated', 'Later')),
  migration_finished_at      timestamptz,
  completed_at               timestamptz,
  completed_by               uuid,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1
);
SELECT app.make_mutable('cfg.setup_state');

ALTER TABLE cfg.setup_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cfg.setup_state
  USING (tenant_id = (SELECT platform.current_tenant()))
  WITH CHECK (tenant_id = (SELECT platform.current_tenant()));
GRANT SELECT ON cfg.setup_state TO app_rw, doc_owner, report_ro;
GRANT INSERT, UPDATE ON cfg.setup_state TO app_rw;

-- 2. The lock's switch ---------------------------------------------------------------------------
ALTER TABLE ledger.book ADD COLUMN setup_complete boolean NOT NULL DEFAULT false;

-- Once complete, always complete (spec 4.4): billing never locks again.
-- The WHEN clauses do the check: the function only refuses.
CREATE FUNCTION app.setup_stays_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'setup is complete and stays complete' USING ERRCODE = 'BL090';
END $$;
GRANT EXECUTE ON FUNCTION app.setup_stays_complete() TO app_rw, ledger_owner, doc_owner;
CREATE TRIGGER setup_stays_complete BEFORE UPDATE OF setup_complete ON ledger.book
  FOR EACH ROW WHEN (OLD.setup_complete AND NOT NEW.setup_complete)
  EXECUTE FUNCTION app.setup_stays_complete();
CREATE TRIGGER setup_stays_complete BEFORE UPDATE OF completed_at ON cfg.setup_state
  FOR EACH ROW WHEN (OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at)
  EXECUTE FUNCTION app.setup_stays_complete();

-- 3. Bill prefix is optional ---------------------------------------------------------------------
ALTER TABLE cfg.company ALTER COLUMN bill_prefix DROP NOT NULL;

-- 4. New permissions -----------------------------------------------------------------------------
INSERT INTO iam.permission (id, module, action, name)
SELECT v.id, 'configuration.setup', split_part(v.name, '.', 3), v.name
  FROM (VALUES (132::smallint, 'configuration.setup.manage'), (133::smallint, 'configuration.setup.migrate')) AS v(id, name)
 WHERE NOT EXISTS (SELECT 1 FROM iam.permission p WHERE p.name = v.name);

-- 5. Role seed -----------------------------------------------------------------------------------
-- Creates the seeded roles a company lacks, each with its permissions. A role that already
-- exists is left alone, permissions included, so an administrator's edits survive and a second
-- run changes nothing. SUPER_ADMIN holds every permission (0025). The other roles never hold
-- both halves of an iam.sod_conflict pair: the seed fails if one would.
CREATE FUNCTION iam.seed_roles(p_tenant uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  views CONSTANT text[] := ARRAY['configuration.masters.view', 'documents.sales.view', 'documents.purchases.view',
    'documents.journals.view', 'ledger.chart.view', 'ledger.periods.view', 'ledger.vouchers.view', 'ledger.reports.view'];
  r record; missing text; why text; rid uuid;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('SUPER_ADMIN', 'Super admin', NULL::text[]),       -- NULL: every permission
      ('APPROVER', 'Approver', views || ARRAY['documents.approvals.decide', 'documents.journal.approve',
         'documents.sales_invoice.approve', 'documents.purchase_invoice.approve', 'treasury.payment.approve']),
      ('ACCOUNTANT', 'Accountant', views || ARRAY['documents.sales.draft', 'documents.sales.issue',
         'documents.purchases.draft', 'documents.purchases.issue', 'documents.journals.draft', 'documents.journals.issue',
         'documents.journal_templates.manage', 'configuration.customers.manage', 'configuration.vendors.manage']),
      ('CASHIER', 'Cashier', views || ARRAY['treasury.receipt.create']),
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
GRANT EXECUTE ON FUNCTION iam.seed_roles(uuid) TO app_rw;

-- 6. Existing companies --------------------------------------------------------------------------
-- Migrations are not tenant-scoped: let the owner see every tenant for this transaction.
ALTER TABLE cfg.company         NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state     NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.book         NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.voucher      NO FORCE ROW LEVEL SECURITY;

-- SUPER_ADMIN gets the new permissions; then every company gets the roles it lacks.
INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
  FROM iam.role r CROSS JOIN iam.permission p
 WHERE r.code = 'SUPER_ADMIN' AND p.name LIKE 'configuration.setup.%'
ON CONFLICT DO NOTHING;
SELECT iam.seed_roles(tenant_id) FROM cfg.company;

-- Companies in use (S6): a book with any voucher is complete.
UPDATE ledger.book b SET setup_complete = true
 WHERE EXISTS (SELECT 1 FROM ledger.voucher v WHERE v.tenant_id = b.tenant_id);
INSERT INTO cfg.setup_state (tenant_id, completed_at, completed_by, created_by)
SELECT c.tenant_id, CASE WHEN b.setup_complete THEN now() END,
       CASE WHEN b.setup_complete THEN '00000000-0000-7000-8000-000000000000'::uuid END,
       '00000000-0000-7000-8000-000000000000'::uuid
  FROM cfg.company c LEFT JOIN ledger.book b ON b.tenant_id = c.tenant_id
ON CONFLICT (tenant_id) DO NOTHING;

ALTER TABLE cfg.company         FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state     FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role            FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.book         FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.voucher      FORCE ROW LEVEL SECURITY;

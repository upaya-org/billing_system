-- 0024 A SUPER_ADMIN role ("Super admin") for every company that has none.
--
-- It holds every permission except the second half of each separation-of-duties pair
-- (iam.sod_conflict: approve journal, void invoice, approve payment, approve purchase
-- invoice, finalise reconciliation), so it can be assigned without iam.sod_check refusing
-- it. Those actions stay with a second person in another role: nobody approves their own work.
--
-- A starting point, edited like any role in Administration > Roles and permissions. A
-- permission added by a later migration is not added here by itself. Idempotent: a company
-- that already has a SUPER_ADMIN role is left alone, permissions included.
SET LOCAL lock_timeout = '5s';

-- Migrations are not tenant-scoped: let the owner see every tenant for this transaction.
ALTER TABLE cfg.company          NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role             NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission  NO FORCE ROW LEVEL SECURITY;

WITH created AS (
  INSERT INTO iam.role (tenant_id, id, code, name, created_by)
  SELECT c.tenant_id, platform.uuid_v7(), 'SUPER_ADMIN', 'Super admin', '00000000-0000-7000-8000-000000000000'::uuid
    FROM cfg.company c
   WHERE NOT EXISTS (SELECT 1 FROM iam.role r WHERE r.tenant_id = c.tenant_id AND r.code = 'SUPER_ADMIN')
  RETURNING tenant_id, id
)
INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
  FROM created r
 CROSS JOIN iam.permission p
 WHERE p.id NOT IN (SELECT permission_b FROM iam.sod_conflict);

-- Run the deferred separation-of-duties check now: ALTER TABLE below refuses pending trigger events.
SET CONSTRAINTS ALL IMMEDIATE;

ALTER TABLE cfg.company          FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role             FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission  FORCE ROW LEVEL SECURITY;

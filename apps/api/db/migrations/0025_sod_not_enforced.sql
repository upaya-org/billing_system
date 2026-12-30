-- 0025 Separation of duties is no longer enforced (owner's decision, 28 Dec 2026).
--
-- A person may now hold both halves of an iam.sod_conflict pair (create + approve journal,
-- issue + void invoice, change vendor bank details + approve payment, ...): holding the
-- permission is enough. The three constraint triggers from 0007 that refused such roles and
-- assignments (BL072) are dropped. The pair list and iam.sod_violation stay, so the access
-- review (0017) still reports who holds a risky pair.
--
-- To enforce it again, recreate the triggers exactly as in 0007_iam.sql (role_assignment_sod,
-- role_permission_sod, role_sod); existing conflicting grants then have to be removed first.
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS role_assignment_sod ON iam.role_assignment;
DROP TRIGGER IF EXISTS role_permission_sod ON iam.role_permission;
DROP TRIGGER IF EXISTS role_sod ON iam.role;

-- SUPER_ADMIN (0024) held back the second half of each pair; with no check, it gets them too.
ALTER TABLE iam.role             NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission  NO FORCE ROW LEVEL SECURITY;

INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
  FROM iam.role r
 CROSS JOIN iam.permission p
 WHERE r.code = 'SUPER_ADMIN'
ON CONFLICT DO NOTHING;

ALTER TABLE iam.role             FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission  FORCE ROW LEVEL SECURITY;

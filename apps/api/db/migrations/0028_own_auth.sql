-- 0028 Own sign-in, users, roles and permissions; Keycloak removed (QA plan item 4).
--
--   * iam.permission gets a name: the permission names the API checks on every route
--     (documents.sales.issue ...). The 21 old module/action rows keep their ids (role grants
--     and iam.sod_conflict point at them) and get a name; ten of them are the same right as
--     an API name and take that name. API names with no old row are added (ids from 100).
--   * iam.permissions_of: a principal's names, from its active roles. The API reads it for
--     every browser session request and API key call, so role changes apply at once.
--   * iam.principal: a user no longer needs a Keycloak subject; sign-in email unique per tenant.
--   * iam.credential: password hash (scrypt, written by the API), lockout, per-user 2FA.
--   * iam.auth_token: invite and reset links and email 2FA challenges, stored as sha256 only.
--   * iam.api_client: API keys (prefix plus sha256 of the secret) instead of Keycloak clients.
--   * cfg.company.mfa_email: the company switch for email 2FA (default off).
--   * SUPER_ADMIN roles get every new name (0025: separation of duties is not enforced, so
--     SUPER_ADMIN holds every permission).
--
-- Safe on a live database: new tables, nullable or defaulted columns, seed rows.
SET LOCAL lock_timeout = '5s';

-- 1. Permission names ---------------------------------------------------------------------
ALTER TABLE iam.permission ADD COLUMN name text UNIQUE CHECK (name ~ '^[a-z_]+(\.[a-z_]+){2}$');

UPDATE iam.permission p SET name = m.name
  FROM (VALUES
    (1,  'documents.sales.draft'),
    (2,  'documents.sales_invoice.approve'),
    (3,  'documents.sales.issue'),
    (4,  'documents.sales_invoice.void'),
    (5,  'documents.sales_invoice.post_without_approval'),
    (6,  'documents.credit_note.void'),
    (7,  'documents.journals.draft'),
    (8,  'documents.journal.approve'),
    (9,  'ledger.periods.soft_close'),
    (10, 'ledger.periods.post_soft_closed'),
    (11, 'ledger.periods.hard_close'),
    (12, 'ledger.periods.reopen'),
    (13, 'configuration.party.change_bank_details'),
    (14, 'treasury.payment.approve'),
    (15, 'configuration.users.manage'),
    (16, 'configuration.tax.manage'),
    (17, 'treasury.receipt.create'),
    (18, 'recon.reconciliation.finalise'),
    (19, 'configuration.vendors.manage'),
    (20, 'documents.purchase_invoice.approve'),
    (21, 'documents.journal.post_without_approval')
  ) AS m(id, name)
 WHERE p.id = m.id;

-- Every other name in the API's catalogue (apps/api/src/platform/auth/permission-catalog.ts;
-- permission-catalog.spec.ts fails if one is missing). module/action repeat the name's parts.
INSERT INTO iam.permission (id, module, action, name)
SELECT 99 + row_number() OVER (ORDER BY n), split_part(n, '.', 1) || '.' || split_part(n, '.', 2), split_part(n, '.', 3), n
  FROM unnest(ARRAY[
    'configuration.masters.view', 'configuration.company.manage', 'configuration.structure.manage',
    'configuration.services.manage', 'configuration.billing.manage', 'configuration.approvals.manage',
    'configuration.customers.manage',
    'documents.journals.view', 'documents.journals.issue', 'documents.approvals.decide',
    'documents.journal_templates.manage', 'documents.sales.view', 'documents.purchases.view',
    'documents.purchases.draft', 'documents.purchases.issue',
    'ledger.books.setup', 'ledger.chart.view', 'ledger.chart.manage', 'ledger.sub_ledgers.manage',
    'ledger.reference.sync', 'ledger.fiscal_years.manage', 'ledger.periods.view', 'ledger.numbering.manage',
    'ledger.journals.post', 'ledger.vouchers.view', 'ledger.vouchers.reverse', 'ledger.vouchers.void',
    'ledger.postings.system', 'ledger.reports.view', 'ledger.opening_balances.post', 'ledger.year_end.close',
    'ledger.integrity.view'
  ]) AS n
 WHERE NOT EXISTS (SELECT 1 FROM iam.permission p WHERE p.name = n);

ALTER TABLE iam.permission ALTER COLUMN name SET NOT NULL;
-- Void is a special permission, like the old sales_invoice.void and credit_note.void rows.
UPDATE iam.permission SET is_special = true WHERE name = 'ledger.vouchers.void';

-- A principal's permission names from its active role assignments (any scope: data scope
-- narrows rows, not rights).
CREATE FUNCTION iam.permissions_of(p_tenant uuid, p_principal uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_agg(DISTINCT pm.name ORDER BY pm.name), '{}')
    FROM iam.principal pr
    JOIN iam.role_assignment ra ON ra.tenant_id = pr.tenant_id AND ra.principal_id = pr.id AND ra.revoked_at IS NULL
    JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
    JOIN iam.role_permission rp ON (rp.tenant_id, rp.role_id) = (ra.tenant_id, ra.role_id)
    JOIN iam.permission pm ON pm.id = rp.permission_id
   WHERE pr.tenant_id = p_tenant AND pr.id = p_principal AND pr.active
$$;
GRANT EXECUTE ON FUNCTION iam.permissions_of(uuid, uuid) TO app_rw;

-- 2. Principals sign in with an email ---------------------------------------------------------
ALTER TABLE iam.principal DROP CONSTRAINT principal_check;
-- System principals never sign in; users and API clients may have no Keycloak subject now.
ALTER TABLE iam.principal ADD CONSTRAINT principal_system_check CHECK (kind <> 'System' OR keycloak_subject IS NULL);
CREATE UNIQUE INDEX principal_email_uq ON iam.principal (tenant_id, lower(email)) WHERE kind = 'User' AND email IS NOT NULL;

-- 3. Passwords and per-user 2FA ----------------------------------------------------------------
CREATE TABLE iam.credential (
  tenant_id        uuid NOT NULL,
  principal_id     uuid NOT NULL,
  password_hash    text CHECK (password_hash ~ '^scrypt\$'),   -- null until the invite is used
  password_set_at  timestamptz,
  failed_count     smallint NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until     timestamptz,
  mfa_required     boolean NOT NULL DEFAULT false,              -- email 2FA for this user even when the company switch is off
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, principal_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
SELECT app.make_mutable('iam.credential');

-- 4. Invite and reset links, email 2FA challenges ---------------------------------------------
CREATE TABLE iam.auth_token (
  id_hash      bytea PRIMARY KEY CHECK (length(id_hash) = 32),   -- sha256 of the link token or challenge id
  tenant_id    uuid NOT NULL,
  principal_id uuid NOT NULL,
  purpose      text NOT NULL CHECK (purpose IN ('Invite','Reset','Mfa')),
  code_hash    bytea CHECK (length(code_hash) = 32),             -- Mfa: sha256 of the 6-digit code
  attempts     smallint NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((purpose = 'Mfa') = (code_hash IS NOT NULL)),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
CREATE INDEX auth_token_principal_ix ON iam.auth_token (tenant_id, principal_id) WHERE used_at IS NULL;
CREATE INDEX auth_token_expiry_ix ON iam.auth_token (expires_at);

-- 5. API keys -------------------------------------------------------------------------------
ALTER TABLE iam.api_client
  ALTER COLUMN keycloak_client_id DROP NOT NULL,
  ADD COLUMN name         text CHECK (length(name) BETWEEN 1 AND 100),
  ADD COLUMN key_prefix   text UNIQUE CHECK (key_prefix ~ '^[a-z0-9]{8}$'),
  ADD COLUMN key_hash     bytea CHECK (length(key_hash) = 32),
  ADD COLUMN last_used_at timestamptz;

-- 6. Company switch for email 2FA ---------------------------------------------------------------
ALTER TABLE cfg.company ADD COLUMN mfa_email boolean NOT NULL DEFAULT false;

-- 7. RLS and grants (same tenant policy as 0016) -------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['iam.credential', 'iam.auth_token'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %s
                      USING (tenant_id = (SELECT platform.current_tenant()))
                      WITH CHECK (tenant_id = (SELECT platform.current_tenant()))$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON iam.credential, iam.auth_token TO app_rw;
GRANT DELETE, SELECT ON iam.auth_token TO maint;
GRANT DELETE ON iam.role_assignment_scope TO app_rw;

-- 8. SUPER_ADMIN gets the new names -------------------------------------------------------------
ALTER TABLE iam.role            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission NO FORCE ROW LEVEL SECURITY;
INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
  FROM iam.role r
 CROSS JOIN iam.permission p
 WHERE r.code = 'SUPER_ADMIN'
ON CONFLICT DO NOTHING;
ALTER TABLE iam.role            FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permission FORCE ROW LEVEL SECURITY;

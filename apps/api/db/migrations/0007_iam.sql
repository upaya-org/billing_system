-- 0007 Identity, roles, permissions, data scope, separation of duties, approvals.
--
-- Users sign in through Keycloak; these tables hold what the database itself checks:
-- roles and their scope (PRD 5), separation-of-duties pairs (security 3.2) and the
-- maker-checker approval trail (Technical Plan 10).
--
-- Approval requests and actions are written only by SECURITY DEFINER functions owned by
-- doc_owner (0015). The app role can read them but cannot insert, update or approve.
SET LOCAL lock_timeout = '5s';

CREATE TABLE iam.principal (
  tenant_id        uuid NOT NULL REFERENCES cfg.company,
  id               uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('User','ApiClient','System')),
  keycloak_subject text,
  display_name     app.label NOT NULL,
  email            text,
  active           boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  -- System jobs (deferral release, year-end close) need a principal for created_by, and that
  -- principal must never approve anything (no Keycloak subject, checked in approvals).
  CHECK ((kind = 'System') = (keycloak_subject IS NULL))
);
CREATE UNIQUE INDEX principal_subject_uq ON iam.principal (tenant_id, keycloak_subject)
  WHERE keycloak_subject IS NOT NULL;
SELECT app.make_mutable('iam.principal');
COMMENT ON COLUMN iam.principal.email IS 'pii';

-- Global list: action on module (PRD 5).
CREATE TABLE iam.permission (
  id         smallint PRIMARY KEY,
  module     text NOT NULL,
  action     text NOT NULL,
  is_special boolean NOT NULL DEFAULT false,     -- Void
  UNIQUE (module, action)
);

CREATE TABLE iam.role (
  tenant_id uuid NOT NULL REFERENCES cfg.company,
  id        uuid NOT NULL,
  code      app.code NOT NULL,
  name      app.label NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  active    boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('iam.role');

CREATE TABLE iam.role_permission (
  tenant_id     uuid NOT NULL,
  role_id       uuid NOT NULL,
  permission_id smallint NOT NULL REFERENCES iam.permission,
  PRIMARY KEY (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES iam.role (tenant_id, id)
);
-- Removing a permission from a role is a delete here (logged in the system log by the app).

CREATE TABLE iam.role_assignment (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  principal_id uuid NOT NULL,
  role_id      uuid NOT NULL,
  scope_kind   text NOT NULL CHECK (scope_kind IN ('All','Own','Branches','Nodes','DimensionValues')),
  granted_at   timestamptz NOT NULL DEFAULT now(), granted_by uuid,
  revoked_at   timestamptz, revoked_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id)      REFERENCES iam.role (tenant_id, id),
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE INDEX role_assignment_principal_ix ON iam.role_assignment (tenant_id, principal_id)
  WHERE revoked_at IS NULL;

CREATE TABLE iam.role_assignment_scope (
  tenant_id          uuid NOT NULL,
  assignment_id      uuid NOT NULL,
  id                 uuid NOT NULL,
  branch_id          uuid,
  node_id            uuid,
  dimension_value_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assignment_id) REFERENCES iam.role_assignment (tenant_id, id),
  CHECK (num_nonnulls(branch_id, node_id, dimension_value_id) = 1)
);
CREATE INDEX role_assignment_scope_ix ON iam.role_assignment_scope (tenant_id, assignment_id);
-- Foreign keys to branch, node and dimension value are added in 0008.

-- Separation-of-duties pairs (security 3.2), global. Enforced by the triggers below.
CREATE TABLE iam.sod_conflict (
  permission_a smallint NOT NULL REFERENCES iam.permission,
  permission_b smallint NOT NULL REFERENCES iam.permission,
  reason       text NOT NULL,
  PRIMARY KEY (permission_a, permission_b),
  CHECK (permission_a < permission_b)
);

-- The first conflicting pair one principal would hold through active role assignments, or NULL.
CREATE FUNCTION iam.sod_violation(p_tenant uuid, p_principal uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  WITH held AS (
    SELECT DISTINCT rp.permission_id
      FROM iam.role_assignment ra
      JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
      JOIN iam.role_permission rp ON (rp.tenant_id, rp.role_id) = (ra.tenant_id, ra.role_id)
     WHERE ra.tenant_id = p_tenant AND ra.principal_id = p_principal AND ra.revoked_at IS NULL)
  SELECT c.reason FROM iam.sod_conflict c
   WHERE c.permission_a IN (SELECT permission_id FROM held)
     AND c.permission_b IN (SELECT permission_id FROM held)
   LIMIT 1
$$;

-- Checked at commit, so a role can be rebuilt (permissions removed, then added) in one transaction.
CREATE FUNCTION iam.sod_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; why text; rid uuid;
BEGIN
  IF TG_TABLE_NAME = 'role_assignment' THEN
    why := iam.sod_violation(NEW.tenant_id, NEW.principal_id);
    IF why IS NOT NULL THEN
      RAISE EXCEPTION 'separation of duties: %', why USING ERRCODE = 'BL072';
    END IF;
  ELSE   -- role_permission or role: every principal holding the role
    -- NEW has no "id" on role_permission (and no "role_id" on role): read it by name.
    rid := (to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'role' THEN 'id' ELSE 'role_id' END)::uuid;
    FOR r IN SELECT DISTINCT ra.principal_id FROM iam.role_assignment ra
              WHERE ra.tenant_id = NEW.tenant_id AND ra.revoked_at IS NULL AND ra.role_id = rid LOOP
      why := iam.sod_violation(NEW.tenant_id, r.principal_id);
      IF why IS NOT NULL THEN
        RAISE EXCEPTION 'separation of duties: %', why USING ERRCODE = 'BL072';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER role_assignment_sod AFTER INSERT OR UPDATE ON iam.role_assignment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.sod_check();
CREATE CONSTRAINT TRIGGER role_permission_sod AFTER INSERT ON iam.role_permission
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.sod_check();
CREATE CONSTRAINT TRIGGER role_sod AFTER UPDATE OF active ON iam.role
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.sod_check();

CREATE TABLE iam.approval_rule (
  tenant_id        uuid NOT NULL REFERENCES cfg.company,
  id               uuid NOT NULL,
  module           text NOT NULL,
  doc_type         text,                       -- FK added in 0010
  amount_from      app.total NOT NULL DEFAULT 0,
  amount_to        app.total,
  ledger_id        uuid,                       -- applies if any line posts to this account
  node_id          uuid,                       -- applies to the node and everything below it
  levels           smallint NOT NULL DEFAULT 1 CHECK (levels BETWEEN 1 AND 5),
  approver_role_id uuid NOT NULL,
  priority         smallint NOT NULL DEFAULT 100,
  active           boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, approver_role_id) REFERENCES iam.role (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)        REFERENCES ledger.account (tenant_id, id),
  CHECK (amount_to IS NULL OR amount_to >= amount_from)
);
SELECT app.make_mutable('iam.approval_rule');

CREATE TABLE iam.approval_request (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL,
  document_id           uuid,                  -- FK added in 0010
  -- Master changes (bank detail, tax id): {"kind": "...", "id": "..."}; the change it approves.
  change_ref            jsonb CHECK (change_ref IS NULL OR (change_ref ? 'kind' AND change_ref ? 'id')),
  rule_id               uuid NOT NULL,
  -- Approval binds to the exact version reviewed. An edit after approval makes it stale.
  document_row_version  integer,
  status                text NOT NULL DEFAULT 'Pending'
                        CHECK (status IN ('Pending','Approved','Rejected','Cancelled')),
  current_level         smallint NOT NULL DEFAULT 1,
  requested_by          uuid NOT NULL,
  requested_at          timestamptz NOT NULL DEFAULT now(),
  decided_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES iam.approval_rule (tenant_id, id),
  CHECK (num_nonnulls(document_id, change_ref) = 1),
  CHECK ((document_id IS NULL) = (document_row_version IS NULL)),
  CHECK ((status = 'Pending') = (decided_at IS NULL))
);
-- One open request per document, and per master change, at a time.
CREATE UNIQUE INDEX approval_request_open_uq ON iam.approval_request (tenant_id, document_id)
  WHERE status = 'Pending' AND document_id IS NOT NULL;
CREATE UNIQUE INDEX approval_request_change_open_uq ON iam.approval_request (tenant_id, (change_ref ->> 'kind'), (change_ref ->> 'id'))
  WHERE status = 'Pending' AND change_ref IS NOT NULL;
-- Approval queue (only Pending rows are in the index).
CREATE INDEX approval_request_queue_ix ON iam.approval_request (tenant_id, rule_id, requested_at)
  WHERE status = 'Pending';

-- Requests are written only by the approval functions (doc_owner). A Pending request can move
-- forward once; a decided one never changes.
CREATE FUNCTION iam.approval_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'doc_owner' THEN
    RAISE EXCEPTION 'approval requests change only through the approval functions' USING ERRCODE = 'BL071';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approval requests are never deleted' USING ERRCODE = 'BL001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'Pending' OR NEW.current_level <> 1 THEN
      RAISE EXCEPTION 'a request starts Pending at level 1' USING ERRCODE = 'BL071';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'Pending'
     OR (NEW.tenant_id, NEW.id, NEW.document_id, NEW.change_ref, NEW.rule_id, NEW.document_row_version,
         NEW.requested_by, NEW.requested_at)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.document_id, OLD.change_ref, OLD.rule_id, OLD.document_row_version,
         OLD.requested_by, OLD.requested_at)
     OR NEW.current_level < OLD.current_level THEN
    RAISE EXCEPTION 'a decided request never changes' USING ERRCODE = 'BL071';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_request_guard BEFORE INSERT OR UPDATE OR DELETE ON iam.approval_request
  FOR EACH ROW EXECUTE FUNCTION iam.approval_request_guard();

CREATE TABLE iam.approval_action (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  request_id   uuid NOT NULL,
  level        smallint NOT NULL,
  principal_id uuid NOT NULL,
  decision     text NOT NULL CHECK (decision IN ('Approve','Reject')),
  reason       app.note,
  step_up_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id)   REFERENCES iam.approval_request (tenant_id, id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id),
  UNIQUE (tenant_id, request_id, level)          -- one decision per level
);
SELECT app.make_insert_only('iam.approval_action');
-- The no-self-approval trigger is created in 0010, once doc.document exists.

CREATE TABLE iam.session (
  id_hash             bytea PRIMARY KEY CHECK (length(id_hash) = 32),   -- sha256 of the 256-bit session id
  tenant_id           uuid NOT NULL,
  principal_id        uuid NOT NULL,
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  last_mfa_at         timestamptz,              -- step-up within 5 minutes (security 2.4)
  revoked_at          timestamptz,
  ip                  inet,
  user_agent          text CHECK (length(user_agent) <= 512),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
) WITH (fillfactor = 70);
-- Writing last_seen_at on every request doubles write load; the app updates it only when it is
-- more than 60 seconds old. fillfactor 70 keeps that update HOT. The BFF sets app.tenant_id from
-- deployment configuration before the session lookup (one tenant per deployment).
CREATE INDEX session_principal_ix ON iam.session (tenant_id, principal_id) WHERE revoked_at IS NULL;
CREATE INDEX session_expiry_ix ON iam.session (absolute_expires_at);

CREATE TABLE iam.api_client (
  tenant_id          uuid NOT NULL,
  principal_id       uuid NOT NULL,
  keycloak_client_id text NOT NULL,
  scopes             text[] NOT NULL DEFAULT '{}',
  ip_allowlist       cidr[] NOT NULL DEFAULT '{}',
  rotated_at         timestamptz,
  active             boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, principal_id),
  UNIQUE (tenant_id, keycloak_client_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
SELECT app.make_mutable('iam.api_client');

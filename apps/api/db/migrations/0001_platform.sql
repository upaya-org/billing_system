-- 0001 Platform kernel: roles, tenant context, UUID v7, audit log, outbox, idempotency.
--
-- Everything here is shared by every module. Module schemas (ledger, doc, ...) come after.
-- Design: docs/data-model.md sections 1, 17, 18, 19 and docs/security.md section 6.

CREATE EXTENSION IF NOT EXISTS btree_gist;  -- exclusion constraints on (tenant_id, date range)
CREATE EXTENSION IF NOT EXISTS ltree;       -- hierarchy paths for segments

-- ---------------------------------------------------------------------------
-- Database roles (security 6.1). Login roles are created by infrastructure and
-- granted one of these group roles; no group role can log in.
--   app_rw        the API and worker login is a member of this role
--   ledger_owner  owns the SECURITY DEFINER ledger functions; the only role that
--                 can write vouchers, counters and period state. Never granted to a login.
--   report_ro     read-only reporting (read replica, exports)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_owner') THEN
    CREATE ROLE ledger_owner NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'report_ro') THEN
    CREATE ROLE report_ro NOLOGIN;
  END IF;
END $$;

-- The migration role must be able to hand function ownership to ledger_owner.
GRANT ledger_owner TO CURRENT_USER;

CREATE SCHEMA platform;
CREATE SCHEMA audit;
CREATE SCHEMA integration;

-- Nothing in these schemas is executable by PUBLIC unless granted below.
REVOKE ALL ON SCHEMA platform, audit, integration FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA platform, audit, integration REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Request context. The API sets these with set_config(..., true) at the start of
-- every transaction (platform/database/database.service.ts). Missing settings
-- read as NULL, so row-level security matches no rows: the system fails closed.
-- ---------------------------------------------------------------------------
CREATE FUNCTION platform.current_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE FUNCTION platform.current_principal() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.principal_id', true), '')::uuid
$$;

CREATE FUNCTION platform.current_correlation_id() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.correlation_id', true), '')
$$;

-- Permissions of the caller for this transaction, set from the verified access token.
-- This is defence against application bugs, not against a compromised API (security 3.1).
CREATE FUNCTION platform.has_permission(p_permission text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(
    p_permission = ANY (string_to_array(nullif(current_setting('app.permissions', true), ''), ',')),
    false)
$$;

CREATE FUNCTION platform.require_tenant() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE t uuid := platform.current_tenant();
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'LD001', MESSAGE = 'tenant context is not set for this transaction';
  END IF;
  RETURN t;
END $$;

CREATE FUNCTION platform.require_principal() RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE p uuid := platform.current_principal();
BEGIN
  IF p IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'LD001', MESSAGE = 'principal context is not set for this transaction';
  END IF;
  RETURN p;
END $$;

-- UUID v7 (time-ordered, RFC 9562) so primary key indexes stay compact (DM-1).
-- The application may also supply its own v7 ids; this is the database default.
CREATE FUNCTION platform.uuid_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
                PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                FROM 1 FOR 6),
        52, 1),
      53, 1),
    'hex')::uuid
$$;

-- Generic guards used by many tables.
CREATE FUNCTION platform.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = 'LD070',
    MESSAGE = format('%s.%s is append-only: %s is not allowed', TG_TABLE_SCHEMA, TG_TABLE_NAME, lower(TG_OP));
END $$;

-- Standard bookkeeping on mutable master rows: keeps identity and creation columns
-- fixed and stamps every update (data-model 1.3).
CREATE FUNCTION platform.touch_master() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR (to_jsonb(NEW) -> 'id') IS DISTINCT FROM (to_jsonb(OLD) -> 'id')
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION USING ERRCODE = 'LD071',
      MESSAGE = format('%s.%s: tenant, id and creation columns never change', TG_TABLE_SCHEMA, TG_TABLE_NAME);
  END IF;
  NEW.updated_at  := now();
  NEW.updated_by  := coalesce(platform.current_principal(), NEW.updated_by);
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Audit log (data-model 17). Written in the same transaction as the change it
-- records. Insert-only. The hash chain (audit.chain) is written after commit by a
-- worker and is added with the audit module; it does not change this table.
-- ---------------------------------------------------------------------------
CREATE TABLE audit.entry (
  tenant_id      uuid        NOT NULL,
  seq            bigint      GENERATED ALWAYS AS IDENTITY,
  at             timestamptz NOT NULL DEFAULT now(),
  log            text        NOT NULL CHECK (log IN ('Entry', 'System')),
  principal_id   uuid,
  action         text        NOT NULL,
  object_type    text        NOT NULL,
  object_id      uuid,
  before         jsonb,
  after          jsonb,
  reason         text,
  correlation_id text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE INDEX entry_object_idx ON audit.entry (tenant_id, object_type, object_id);

CREATE TRIGGER entry_append_only BEFORE UPDATE OR DELETE ON audit.entry
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE FUNCTION audit.record(
  p_log text, p_action text, p_object_type text, p_object_id uuid,
  p_before jsonb DEFAULT NULL, p_after jsonb DEFAULT NULL, p_reason text DEFAULT NULL
) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO audit.entry (tenant_id, log, principal_id, action, object_type, object_id,
                           before, after, reason, correlation_id)
  VALUES (platform.require_tenant(), p_log, platform.current_principal(), p_action, p_object_type,
          p_object_id, p_before, p_after, p_reason, platform.current_correlation_id())
$$;

-- ---------------------------------------------------------------------------
-- Outbox (data-model 18). An event row and its Graphile Worker job commit in the
-- same transaction as the change, so there is no broker and no lost event.
-- ---------------------------------------------------------------------------
CREATE TABLE integration.outbox_event (
  tenant_id      uuid        NOT NULL,
  id             uuid        NOT NULL DEFAULT platform.uuid_v7(),
  event_type     text        NOT NULL CHECK (event_type ~ '^[a-z]+(\.[a-z_]+)+$'),
  aggregate_type text        NOT NULL,
  aggregate_id   uuid        NOT NULL,
  payload        jsonb       NOT NULL,
  correlation_id text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX outbox_event_created_idx ON integration.outbox_event (tenant_id, created_at);

CREATE TRIGGER outbox_event_immutable BEFORE UPDATE ON integration.outbox_event
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Graphile Worker installs its own schema (see db/migrate.ts). Resolved at run time.
CREATE FUNCTION integration.enqueue(
  p_task text, p_payload json, p_job_key text DEFAULT NULL, p_run_at timestamptz DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_job_key IS NULL THEN
    PERFORM graphile_worker.add_job(p_task, p_payload, run_at => coalesce(p_run_at, now()));
  ELSE
    -- Coalesce bursts: one pending job per key, keeping the earliest run time.
    PERFORM graphile_worker.add_job(p_task, p_payload, run_at => coalesce(p_run_at, now()),
                                    job_key => p_job_key, job_key_mode => 'preserve_run_at');
  END IF;
END $$;

CREATE FUNCTION integration.publish(
  p_event_type text, p_aggregate_type text, p_aggregate_id uuid, p_payload jsonb
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  t  uuid := platform.require_tenant();
  id uuid;
BEGIN
  INSERT INTO integration.outbox_event (tenant_id, event_type, aggregate_type, aggregate_id, payload, correlation_id)
  VALUES (t, p_event_type, p_aggregate_type, p_aggregate_id, p_payload, platform.current_correlation_id())
  RETURNING outbox_event.id INTO id;

  PERFORM integration.enqueue('outbox.dispatch', json_build_object('tenantId', t, 'eventId', id));
  RETURN id;
END $$;

-- ---------------------------------------------------------------------------
-- Idempotency keys (security 4). The key row is inserted in the same transaction
-- as the write, so a failed write leaves no key, and a concurrent duplicate waits
-- on the unique index and then replays the stored response.
-- ---------------------------------------------------------------------------
CREATE TABLE integration.idempotency_key (
  tenant_id       uuid        NOT NULL,
  principal_id    uuid        NOT NULL,
  key             text        NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  operation       text        NOT NULL,
  request_hash    text        NOT NULL,
  response_status int,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, principal_id, key)
);
CREATE INDEX idempotency_key_created_idx ON integration.idempotency_key (created_at);

-- ---------------------------------------------------------------------------
-- Row-level security on every tenant table in this file.
-- ---------------------------------------------------------------------------
ALTER TABLE audit.entry                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.entry                  FORCE ROW LEVEL SECURITY;
ALTER TABLE integration.outbox_event     ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.outbox_event     FORCE ROW LEVEL SECURITY;
ALTER TABLE integration.idempotency_key  ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration.idempotency_key  FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON audit.entry
  USING (tenant_id = platform.current_tenant()) WITH CHECK (tenant_id = platform.current_tenant());
CREATE POLICY tenant_isolation ON integration.outbox_event
  USING (tenant_id = platform.current_tenant()) WITH CHECK (tenant_id = platform.current_tenant());
CREATE POLICY tenant_isolation ON integration.idempotency_key
  USING (tenant_id = platform.current_tenant()) WITH CHECK (tenant_id = platform.current_tenant());

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA platform, audit, integration TO app_rw, ledger_owner, report_ro;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA platform TO app_rw, ledger_owner, report_ro;
GRANT EXECUTE ON FUNCTION audit.record(text, text, text, uuid, jsonb, jsonb, text) TO app_rw, ledger_owner;
GRANT EXECUTE ON FUNCTION integration.publish(text, text, uuid, jsonb) TO app_rw, ledger_owner;
GRANT EXECUTE ON FUNCTION integration.enqueue(text, json, text, timestamptz) TO app_rw, ledger_owner;

GRANT INSERT, SELECT ON audit.entry TO app_rw, ledger_owner;
GRANT INSERT, SELECT ON integration.outbox_event TO app_rw, ledger_owner;
GRANT SELECT, INSERT, UPDATE ON integration.idempotency_key TO app_rw;
GRANT SELECT ON audit.entry TO report_ro;

-- 0005 Module schemas, function-owner roles, shared domains and table helpers.
--
-- From here on the migrations hold everything outside the ledger: configuration,
-- identity and approvals, tax, documents, treasury, reconciliation, compliance,
-- the audit hash chain and operations. They were first written in docs/migrations.md
-- and are merged here on top of the ledger engine (0001 to 0004).
--
-- Dependency rule: these modules may reference ledger tables (foreign keys INTO the
-- ledger) and call its SECURITY DEFINER functions. The ledger never references them,
-- so it can still be lifted out (docs/ledger-engine.md section 9).
SET LOCAL lock_timeout = '5s';

CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- "contains" and fuzzy search on names and numbers

-- ---------------------------------------------------------------------------
-- Function-owner roles. Nobody logs in as these; SECURITY DEFINER functions run as them.
--   doc_owner     document status, issue, reverse/void, approvals, open items, cheques
--   audit_writer  the audit hash chain
--   maint         retention purges
--   ops_ro        operators: masked views only (security 6.1). Login roles are granted
--                 this by infrastructure for a time-limited session.
-- app_rw, ledger_owner and report_ro come from 0001.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['doc_owner', 'audit_writer', 'maint', 'ops_ro'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', r);
    END IF;
  END LOOP;
END $$;
-- The migration role hands function ownership to these roles.
GRANT doc_owner, audit_writer, maint TO CURRENT_USER;

CREATE SCHEMA app;          -- shared domains and table helpers (no business rules)
CREATE SCHEMA iam;
CREATE SCHEMA cfg;
CREATE SCHEMA tax;
CREATE SCHEMA doc;
CREATE SCHEMA treasury;
CREATE SCHEMA recon;
CREATE SCHEMA compliance;
CREATE SCHEMA ops;          -- invariant checks, masked views, partition maintenance

DO $$
DECLARE s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['app','iam','cfg','tax','doc','treasury','recon','compliance'] LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC', s);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO app_rw, report_ro, ledger_owner, doc_owner, audit_writer, maint', s);
    -- A SECURITY DEFINER function that anyone can call is a privilege escalation.
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', s);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA ops FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA ops REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT USAGE ON SCHEMA ops TO ops_ro, app_rw, report_ro;
-- Document functions read the ledger and call its posting functions.
GRANT USAGE ON SCHEMA ledger, platform, audit, integration TO doc_owner, audit_writer, maint;

-- ---------------------------------------------------------------------------
-- Domains
-- ---------------------------------------------------------------------------
-- Money on documents: NUMERIC(20,8) (DM-2). The domain allows up to 4 decimals, the widest
-- ledger.book.money_scale permits (0-4). The book's own scale (2 for LKR and NPR) is enforced
-- where money is posted: doc.issue_one checks document totals and ledger.post_voucher refuses
-- lines with more decimals (LD012). Merge fix for review problem 6: the team draft fixed the
-- domain at 2 decimals, which contradicted a configurable book scale.
CREATE DOMAIN app.amount AS numeric(20,8) CHECK (VALUE = round(VALUE, 4));
-- Sums over many lines can exceed 10^12; balances and totals use 28 digits.
CREATE DOMAIN app.total  AS numeric(28,8) CHECK (VALUE = round(VALUE, 4));
CREATE DOMAIN app.rate   AS numeric(20,8);          -- unit prices: full 8 decimals (PRD 3.8)
CREATE DOMAIN app.qty    AS numeric(20,8);
CREATE DOMAIN app.pct    AS numeric(9,6) CHECK (VALUE >= 0 AND VALUE <= 100);

-- Codes: no whitespace anywhere (Sri Lanka number parts, CSV exports, URLs).
CREATE DOMAIN app.code  AS text CHECK (VALUE ~ '^[^[:space:]]{1,40}$');
-- Sinhala, Tamil and Devanagari typed on different keyboards give different code-point
-- sequences for the same text. NFC keeps uniqueness and search consistent.
CREATE DOMAIN app.label AS text
  CHECK (VALUE = btrim(VALUE) AND length(VALUE) BETWEEN 1 AND 200 AND VALUE IS NFC NORMALIZED);
CREATE DOMAIN app.note  AS text CHECK (length(VALUE) <= 2000 AND VALUE IS NFC NORMALIZED);

-- ---------------------------------------------------------------------------
-- Session readers for data scope (PRD 5). Tenant and principal come from
-- platform.current_tenant() / platform.current_principal() (0001).
-- After SET LOCAL ends, current_setting(x, true) returns '' (not NULL); nullif keeps
-- the casts from raising inside row-level security policies.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.setting_uuids(p_name text) RETURNS uuid[] LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT coalesce(nullif(current_setting(p_name, true), ''), '{}')::uuid[] $$;

CREATE FUNCTION app.setting_bool(p_name text) RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT coalesce(nullif(current_setting(p_name, true), '')::boolean, false) $$;

-- ---------------------------------------------------------------------------
-- Table helpers
-- ---------------------------------------------------------------------------
-- Mutable tables: bump row_version and stamp updated_*. The app updates with
-- "WHERE id = $1 AND row_version = $2" and treats 0 rows as a conflict.
CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  NEW.updated_at  := now();
  NEW.updated_by  := coalesce(platform.current_principal(), OLD.updated_by);
  RETURN NEW;
END $$;

-- Insert-only tables. TRUNCATE skips row triggers, so a statement trigger covers it too.
CREATE FUNCTION app.insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on %.% is not allowed: the table is insert-only',
    TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'BL001';
END $$;

CREATE FUNCTION app.make_insert_only(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER zz_insert_only BEFORE UPDATE OR DELETE ON %s
                  FOR EACH ROW EXECUTE FUNCTION app.insert_only()', p_table);
  EXECUTE format('CREATE TRIGGER zz_no_truncate BEFORE TRUNCATE ON %s
                  FOR EACH STATEMENT EXECUTE FUNCTION app.insert_only()', p_table);
END $$;

-- Effective-dated tables (rates, settings): a row is fixed, except that an open-ended
-- row may be closed once (effective_to set) when the next row starts.
CREATE FUNCTION app.close_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.effective_to IS NOT NULL
     OR (to_jsonb(NEW) - 'effective_to') <> (to_jsonb(OLD) - 'effective_to')
     OR NEW.effective_to < OLD.effective_from THEN
    RAISE EXCEPTION 'effective-dated rows are fixed; only an open row may be closed' USING ERRCODE = 'BL001';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app.make_effective_dated(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER zz_close_only BEFORE UPDATE OR DELETE ON %s
                  FOR EACH ROW EXECUTE FUNCTION app.close_only()', p_table);
  EXECUTE format('CREATE TRIGGER zz_no_truncate BEFORE TRUNCATE ON %s
                  FOR EACH STATEMENT EXECUTE FUNCTION app.insert_only()', p_table);
END $$;

CREATE FUNCTION app.make_mutable(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER a_touch BEFORE UPDATE ON %s
                  FOR EACH ROW EXECUTE FUNCTION app.touch()', p_table);
END $$;

-- Business-rule errors outside the ledger use SQLSTATE class BL (the ledger uses LD).
-- The list is in docs/migrations.md section 3.

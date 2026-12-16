-- Database bootstrap: run ONCE per database by the platform admin (a superuser or the cloud's
-- admin role), BEFORE `npm run migrate`. Not a migration: it creates login roles and
-- database-level settings that migrations must not own. Adapted from the team's
-- docs/migrations.md 0000_bootstrap.sql. Passwords are set by Terraform from the secret store,
-- never here.
--
-- Group roles (app_rw, ledger_owner, report_ro, doc_owner, audit_writer, maint, ops_ro) are
-- created by migrations 0001 and 0005. Login roles are granted a group role after the first
-- migrate (step 3).

-- 1. Login roles ---------------------------------------------------------------------------
CREATE ROLE migrator  LOGIN CREATEROLE;   -- MIGRATION_DATABASE_URL: owns schemas, runs migrations
CREATE ROLE app_login LOGIN;              -- DATABASE_URL: NestJS API and Graphile Worker
CREATE ROLE report_login LOGIN;           -- read replica, exports
DO $$ BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO migrator', current_database());
END $$;

-- Edge 51: a stuck transaction holding a number-counter lock blocks every invoice on that series.
ALTER ROLE app_login SET statement_timeout = '30s';
ALTER ROLE app_login SET lock_timeout = '5s';
ALTER ROLE app_login SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app_login SET jit = off;                                   -- Edge 48
ALTER ROLE report_login SET default_transaction_read_only = on;
ALTER ROLE report_login SET statement_timeout = '5min';

-- 2. Extensions and database settings -----------------------------------------------------
-- Extensions need a privileged role on managed PostgreSQL; migrations only CREATE ... IF NOT EXISTS.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- exclusion constraints on (tenant_id, date range)
CREATE EXTENSION IF NOT EXISTS ltree;        -- hierarchy paths
CREATE EXTENSION IF NOT EXISTS pg_trgm;      -- contains / fuzzy search
-- pg_stat_statements is enabled at server level (shared_preload_libraries) by Terraform.

-- Edge 52: timestamps are stored and compared in UTC; the company time zone is applied explicitly.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'UTC');
END $$;

-- 3. After the first `npm run migrate` -----------------------------------------------------
-- GRANT app_rw    TO app_login;
-- GRANT report_ro TO report_login;
-- Operator (ops_ro) and break-glass access follow the decision on operator access under TTA
-- (security S-n); no login is created for them here.

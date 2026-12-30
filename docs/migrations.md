# Database migrations (PostgreSQL)

Status: design record; merged into `apps/api/db/migrations` on 16 Dec 2026 (see Merge status below). The SQL in section 4 applied cleanly, in order, to an empty PostgreSQL 17.2 database as a superuser (as a non-superuser, `ALTER FUNCTION ... OWNER TO` fails; fixed in the merge). A smoke test passed on it: it issued an invoice and a receipt, allocated the receipt, voided the invoice, rolled up balances and chained the audit log, and every `ops.chk_*` view came back empty. The test also proved the main refusals: an edit to an issued document, an unbalanced voucher, a missing sub-ledger, negative cash, over-allocation, another tenant's rows, a direct read of a partition, and a direct call to `cfg.take_number`. It has not been load tested.
Source: `docs/data-model.md` (the target design), `beta_prd_updated.md` (sections 3, 4, 5, 7, 8, 9, 11), `docs/posting-rules.md`, `docs/security.md`, `docs/menu-structure.md` and `docs/open-questions.md`. Where this document departs from the data model, section 9 lists the change and why. New questions are **MG-n** (section 10).

## Merge status (16 Dec 2026): read this first

**This document is now a design record. The runnable schema is `apps/api/db/migrations/0001` to `0018`.** The team's 19 migrations below were merged with the ledger migrations from PR 8 (`0001` to `0004`), which were already on `main` with the same file numbers. The PR 8 ledger is kept as it is. Everything else in section 4 is ported as `0005` to `0018` on top of it. Section 4 is left unchanged so reviewers can compare. Where the two differ, the files in `apps/api/db/migrations` are the source of truth.

The merge follows one rule: **other modules may reference the ledger and call its functions, but the ledger never references them.** That keeps the ledger extractable, as decided on 11 Dec.

| Team file (section 4) | Merged into | What changed |
|---|---|---|
| 0000 bootstrap | `apps/api/db/bootstrap.sql` (run once by the admin; not a migration) | Login roles renamed to match `.env.example` (`migrator`, `app_login`). Function-owner roles moved into migrations |
| 0001 schemas, 0002 helpers | 0005 | Our `platform` kernel (0001) is kept. `app.tenant_id()` becomes `platform.current_tenant()`. The `app.amount` domain allows 4 decimals; the book's scale is checked at issue (problem 6) |
| 0003 company, calendar | 0006 | Fiscal years and periods are the ledger's (`ledger.fiscal_year`, `ledger.fiscal_period`). `cfg.fiscal_year`, `cfg.fiscal_period` and `cfg.create_fiscal_year` are not ported (problem 4) |
| 0004 iam | 0007 | SoD enforced by deferred triggers (problem 3). Approval requests are written only by the approval functions (problem 1) |
| 0005 hierarchy, 0006 accounts and parties | 0008 | `cfg.ledger`, `cfg.account_group`, `cfg.sub_ledger*` and `cfg.ledger_role*` are dropped: the chart is `ledger.account`, `ledger.account_group`, `ledger.sub_ledger*` and `ledger.account_role`. `ledger.first_posting` becomes `cfg.first_use` |
| 0007 tax and services, 0008 masters and numbering | 0009 | Numbering is not ported. A document's number is its voucher's number, from `ledger.number_series`: one gap-free counter, not two |
| 0009 doc | 0010 | `doc.document` stores `number` and `voucher_id` (FK to `ledger.voucher`). Guards test `current_user = 'doc_owner'`. The deferral schedule moves to `doc` |
| 0010 ledger | not ported | Replaced by our 0002 to 0004 (same tables, plus contra rule, reversal date and reason checks, void permission, invariants) |
| 0011 treasury | 0011 | FKs point to `ledger.sub_ledger` and `ledger.fiscal_period`. Ownership is handed over in 0016 |
| 0012 integration, compliance | 0012 | Outbox and idempotency already exist (our 0001), so they are not recreated |
| 0013 audit | 0013 | Hash chain added to our `audit.entry`, which is keyed `(tenant_id, seq)` and not partitioned |
| 0014 recon | 0014 | Bank accounts are `ledger.account` rows. Matches reference `ledger.voucher_line` |
| 0015 doc functions | 0015 | Issue calls `ledger.post_voucher`; reverse and void call `ledger.reverse_voucher`. Tenant and principal come from the session, not from a `p_tenant` argument. Period close uses `ledger.set_period_state`; `doc.soft_close_blockers` reports the checklist |
| 0016 RLS and grants | 0016 | `app_rw` cannot write approval requests or actions. Ownership is handed over with a temporary `CREATE` grant (problem 2). Data scope covers documents and open items, not ledger tables yet |
| 0017 partitions and ops | 0017 | Document line partitions only (the ledger keeps its own). Checks: open items, document-to-voucher, SoD |
| 0018 seed | 0018 | Account natures and ledger roles come from the ledger. Each document type names its voucher type. A seed-time check stops a document type from allowing a reversal or void that its voucher type refuses |

**Review problems fixed** (from the comparison report). Each fix was checked on scratch PostgreSQL 16 as a non-superuser migrator and a non-owner app login:

1. **Approval bypass.** The app can no longer insert or update `iam.approval_request` or `iam.approval_action` (permission denied). Bank accounts become Active only through `cfg.activate_bank_account`, with an approved request for that account. Approvers must hold the rule's approver role. Self-approval is refused.
2. **`ALTER FUNCTION ... OWNER TO` failing for a non-superuser.** Ownership is handed over with a temporary `CREATE` grant on the schema, then revoked. All 18 files apply as a non-superuser.
3. **SoD not enforced.** (Dropped again in 0025 at the owner's request; the pair list and access review remain.) Deferred constraint triggers on role assignments, role permissions and role activation raise `BL072` at commit. Granting a role both "issue invoice" and "void" was refused in the test.
4. **Fiscal year writable by the app.** Years and periods exist only in the ledger, and only its functions write them (permission denied for the app).
5. **Missing contra, reversal-date and reason checks.** These are enforced by the ledger (`LD024`, `LD063`, `LD064`). Document corrections also need an active reason code that applies to them (`BL032`).
6. **2-decimal amount domain against a 0-4 book scale.** The domain allows up to 4 decimals. The issue check uses the book's `money_scale`, and the ledger refuses lines with more decimals (`LD012`).

**Smoke test (PostgreSQL 16, by hand).** The test issued a sales invoice (`26DEC_BR03_1`) and a receipt, allocated the receipt, then voided the invoice as a second user. Results: the VOID voucher mirrored the invoice, the allocation was reversed, the receipt reopened at 1,180, and the invoice open item closed as Voided. `ledger.invariant_violations()` and every `ops.chk_*` view came back empty. Seven audit entries were hash-chained. An approval flow also passed: issue refused without approval, maker approval refused, controller approved, then issued. The refusals proven are those listed above, plus: invoice reversal (PR-19), editing an issued document, changing status directly, writing open items, calling internal functions, a party total that differs from the document total, another tenant's rows, and reads with no data scope set. There is no automated test suite yet.

**Follow-ups the merge leaves open.** These are registered in `docs/open-questions.md` as MG-11 to MG-17:

- MG-11: whether permissions come from the token (`app.permissions`, which the ledger checks) or from the `iam` tables (which `doc` functions check). Void currently needs both.
- MG-12: `app_rw` can still call `ledger.post_voucher` for sales, purchase and treasury voucher types directly, as in PR 8. Once the API issues documents through `doc` functions, revoke that grant and keep only a journal path.
- MG-13: the API must set `app.scope_all`, `app.scope_branches`, `app.scope_segments` and `app.scope_own`. Until it does, document and open-item reads return nothing (fail closed).
- MG-14: voiding a document whose deferred income has been partly released is refused until a release-reversal step exists.
- MG-15: the API error map knows `LD` codes only; it needs the `BL` codes.
- MG-16: hard-close snapshot, reopen approval and date-order close rules (the team's `cfg.set_period_state`) belong in `ledger.set_period_state`.
- MG-17: masked operator views need an operator role that can read across tenants. That waits on the operator-access decision (security S-n).

## Recommendation in one page

1. **Target PostgreSQL 17 or later**, one database per customer deployment. Everything here uses features that exist in 17: `NULLS NOT DISTINCT`, `IS NFC NORMALIZED`, `xid8`, row triggers on partitioned tables, foreign keys to partitioned tables, lz4 TOAST compression. On 18, swap `app.uuid_v7()` for the built-in `uuidv7()`.
2. **The "engine" for fast search and fast fetch is chosen per table and per query, not per database.** PostgreSQL has one row store (heap); speed comes from the index access method, partitioning and storage settings that fit each access pattern. Section 1 gives the choice for every table: B-tree covering indexes for fetch and keyset paging, GIN + `pg_trgm` for "contains" search, GIN `tsvector` for narration search, GiST for ranges and the hierarchy, BRIN for append-only time columns, partial indexes for work queues, monthly range partitions for the ledger, the document lines and the audit log.
3. **The database stays the referee.** Balance, immutability, gap-free numbers, period state, segment, sub-ledger type, reversal once, over-allocation and no self-approval are all constraints, triggers or `SECURITY DEFINER` functions, as the data model says. The app's posting rules (TypeScript) build the voucher lines; the database refuses any set of lines that breaks an invariant.
4. **Forward-only, expand-then-contract migrations.** No down migrations on ledger tables. Every migration sets `lock_timeout`, builds big indexes `CONCURRENTLY`, adds foreign keys `NOT VALID` then validates, and never rewrites a populated table.
5. **Edge cases are written into the schema, not into comments.** Section 8 lists about 60 of them with the line of SQL that handles each. The ones that would have caused real bugs: empty-string tenant settings that crash RLS, roll-up watermarks that skip rows committed out of order, unique keys that let `NULL` duplicates through, `ltree` labels that reject branch or node codes, timestamp partition bounds that move with the session time zone, `SELECT ... FOR SHARE` without `UPDATE` privilege, and partitions reachable without the parent's RLS.

## How to read this

- Section 4 is the migrations, in run order. Each block is one file. Copy the SQL as-is; comments marked **Edge** name the case they handle (numbered in section 8).
- Table and column choices follow the data model. Columns the data model names are not explained again here.
- **Recommendation** marks a choice for review. Tax and legal points are **verify with local adviser**; the schema makes them configuration and states no rule of law.
- Error codes: business-rule failures raise SQLSTATE class `BL` (unused by PostgreSQL), so the API can map them without parsing messages. The list is in section 4.2.

## 1. Engine choice: fast search and fast fetch

PostgreSQL has one general-purpose table access method (heap). Columnar extensions (Citus columnar, Hydra) do not fit an OLTP ledger: they handle updates, row triggers and foreign keys poorly or not at all. So "the engine" here is the combination below, chosen per access pattern.

| Access pattern | Engine choice | Used on |
|---|---|---|
| Fetch by key, list by date with keyset paging | B-tree, `tenant_id` first, sort columns last, `INCLUDE` for index-only scans | Every table; `doc.document (tenant_id, doc_type, document_date DESC, id DESC)` |
| Ledger statement, sub-ledger report, cash and bank book | B-tree covering index `(tenant_id, ledger_id, sub_ledger_id, posting_date) INCLUDE (debit, credit)` on monthly partitions, so a period query touches one or a few partitions and never the heap | `ledger.voucher_line` |
| "Contains" search on names, numbers, references (`ILIKE '%26OCT_BR03%'`, typo-tolerant party search) | GIN with `pg_trgm` (`gin_trgm_ops`) on one combined, lower-cased search column per table | `cfg.party`, `cfg.sub_ledger`, `doc.document`, `cfg.service`, `cfg.ledger` |
| Free-text narration search in English, Sinhala, Tamil, Nepali | GIN on a stored `tsvector` built with the `simple` configuration (no stemming, so it works for every script) | `doc.document.search_vector` |
| Date ranges, effective-dated rows, no-overlap rules | GiST exclusion constraints; the same GiST index answers "which period or rate covers this date" | Fiscal periods, tax rates, settings, ledger role map |
| Hierarchy and scope ("everything under FTL") | `ltree` with a GiST index | `cfg.hierarchy_node.path`, `cfg.account_group.path` |
| Append-only time series (audit log, outbox) | Monthly range partitions plus a BRIN index on the time column (a few kilobytes instead of gigabytes) | `audit.entry`, `integration.outbox_event` |
| Work queues (drafts, pending approvals, failed submissions, open items, unread notifications) | Partial B-tree indexes that hold only the rows still in the queue, so they stay small however large the table grows | `doc.document`, `iam.approval_request`, `compliance.authority_submission`, `treasury.open_item` |
| Hot counters updated in place | `fillfactor` 50 to 70 so updates stay HOT (no index writes), aggressive autovacuum | `cfg.number_counter`, `ledger.cash_balance`, `ledger.period_balance`, `treasury.open_item` |
| Large JSON (audit before and after, authority payload metadata) | `lz4` TOAST compression (faster to read back than the default `pglz`) | `audit.entry`, `integration.outbox_event` |
| Reports (trial balance, P&L, ageing) | Pre-aggregated `ledger.period_balance` and `treasury.open_item`, read from the replica; never a scan of voucher lines | Reports module |

Rules that keep it fast as data grows:

- Every lookup on a partitioned table names the partition key (`posting_date`, `doc_month`, `at`, `created_at`). The voucher header carries `posting_date` and the document header carries `doc_month` for this reason. A query without it probes every partition's index (84 after 7 years). **Edge 30.**
- Insert-only partitions get `autovacuum_vacuum_insert_scale_factor = 0.02`, so the visibility map stays current and covering indexes give real index-only scans. **Edge 47.**
- The app role runs with `jit = off`: JIT compile time (tens of milliseconds) shows up on short OLTP queries over partitioned tables. Reports keep JIT on. **Edge 48.**
- One trigram index per table on a combined column, not one per searched column: each GIN index costs on every insert, and `doc.document` takes about 150,000 rows a day at the PRD's large-tenant target.
- Add an index only when `pg_stat_statements` shows the query. The ones here are the ones the PRD's screens and reports need on day one (section 5).

## 2. Migration conventions

| Rule | Detail |
|---|---|
| Runner | Plain numbered SQL files, run in order by the Kysely migrator (PRD 9.1) as role `owner` in the release pipeline. Applied files are recorded with a checksum in `migration.schema_migration` (a schema the migrator owns, so `public` stays closed); an edited applied file fails the pipeline |
| Naming | `NNNN_short_name.sql`, four digits, never renumbered |
| Transactions | Each file runs in one transaction, except files whose name ends in `_concurrently.sql`, which run statement by statement (`CREATE INDEX CONCURRENTLY` cannot run inside a transaction) |
| Lock safety | Every file starts with `SET lock_timeout = '5s'; SET statement_timeout = '15min';`. A migration that cannot get its lock fails fast instead of queuing behind a long report and blocking every posting behind it. **Edge 49** |
| Forward only | No down migrations for `cfg`, `doc`, `ledger`, `treasury`, `audit`. A mistake is fixed by a new migration. Rolling back a schema under issued documents is not safe |
| Expand then contract | Add the new column or table, backfill in batches, switch the code, then drop the old one in a later release. Never rename a column in place |
| New constraints on populated tables | `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT` in a separate statement (takes a weaker lock). Same for `CHECK` constraints |
| New index on a partitioned table | `CREATE INDEX ... ON ONLY parent`, then `CREATE INDEX CONCURRENTLY` on each partition, then `ALTER INDEX ... ATTACH PARTITION`. A plain `CREATE INDEX` on the parent locks every partition. **Edge 50** |
| Enumerations | `text` with `CHECK` or a lookup table, never `CREATE TYPE ... AS ENUM` (data model 1.2) |
| Tests | Every migration runs in CI against a real PostgreSQL (Testcontainers), followed by the ledger property tests and the RLS isolation suite (security 15). A migration that changes a trigger or function ships with a test that proves the rule still refuses bad input |
| Seeds | Reference data that the schema depends on (natures, document types, statuses, transitions, permissions, ledger roles) is a migration. Pack data (tax codes, starter chart, calendars) is loaded by the pack loader, not by migrations |

## 3. Migration list

| File | Holds |
|---|---|
| `0000_bootstrap.sql` | Roles, role settings, extensions, database settings. Run once by the platform admin (Terraform), not by `owner` |
| `0001_schemas.sql` | Schemas, default privileges |
| `0002_app_helpers.sql` | Domains, session readers, generic triggers, `app.uuid_v7()` |
| `0003_cfg_company_calendar.sql` | Currency, packs, company, settings, branches, calendar months, fiscal years and periods |
| `0004_iam.sql` | Principals, roles, permissions, assignments, sessions, API clients, approvals |
| `0005_cfg_hierarchy.sql` | Hierarchy levels and nodes, dimensions |
| `0006_cfg_accounts_parties.sql` | Natures, groups, ledgers, sub-ledgers, parties, customers, vendors, employees, ledger roles |
| `0007_tax_services.sql` | Tax types, codes, rates, categories, rules, withholding classes, service types, services |
| `0008_cfg_masters_numbering.sql` | Bill terms, payment modes, reason codes, templates, number series, counters, `cfg.take_number` |
| `0009_doc.sql` | Document types, documents, lines, tax lines, terms, links, linked-journal decisions, journal templates, document triggers |
| `0010_ledger.sql` | Vouchers, voucher lines, deltas, balances, cash balance, first postings, deferral, snapshots, `ledger.post_voucher` |
| `0011_treasury.sql` | Open items, allocations, cheques, withholding, post difference |
| `0012_integration_compliance.sql` | Outbox, idempotency, imports, notifications, connector settings, authority submissions |
| `0013_audit.sql` | Entry log, hash chain, anchors |
| `0014_recon.sql` | Bank statements, statement lines, matches, finalisation |
| `0015_doc_functions.sql` | Issue, submit, approve, reverse, void, PDF, period state functions |
| `0016_rls_grants.sql` | Row-level security and grants |
| `0017_partitions_ops.sql` | Partition maintenance, retention purge, invariant checks |
| `0018_seed_reference.sql` | Reference rows the triggers depend on |

## 4. Migrations

### 4.1 `0000_bootstrap.sql`

Run once per database by the platform admin. Passwords are set by Terraform from the secret store, never in SQL.

```sql
-- Login roles
CREATE ROLE owner        LOGIN;            -- migrations only (security 6.1)
CREATE ROLE app          LOGIN;            -- NestJS API and Graphile Worker
CREATE ROLE report_ro    LOGIN;            -- read replica, reports
CREATE ROLE ops_ro       LOGIN;            -- time-limited operator access, masked views
CREATE ROLE break_glass  NOLOGIN;          -- switched to LOGIN only during an incident

-- Function-owner roles: nobody logs in as these. SECURITY DEFINER functions run as them.
CREATE ROLE ledger_owner  NOLOGIN;         -- document state, numbering, posting
CREATE ROLE ledger_worker NOLOGIN;         -- balance roll-up
CREATE ROLE audit_writer  NOLOGIN;         -- hash chain
CREATE ROLE maint         NOLOGIN;         -- retention purges

GRANT ledger_owner, ledger_worker, audit_writer, maint TO owner;  -- so owner can ALTER FUNCTION ... OWNER TO

-- Edge 51: a stuck transaction holding the number counter lock blocks every invoice on that series.
ALTER ROLE app SET statement_timeout = '30s';
ALTER ROLE app SET lock_timeout = '5s';
ALTER ROLE app SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE app SET jit = off;                                      -- Edge 48
ALTER ROLE report_ro SET default_transaction_read_only = on;
ALTER ROLE report_ro SET statement_timeout = '5min';
ALTER ROLE ops_ro SET default_transaction_read_only = on;
ALTER ROLE ops_ro SET statement_timeout = '2min';

-- Extensions live in public; nobody but owner can create objects there (PostgreSQL 15+ default, made explicit).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- uuid = in GiST exclusion constraints
CREATE EXTENSION IF NOT EXISTS ltree;        -- hierarchy paths
CREATE EXTENSION IF NOT EXISTS pg_trgm;      -- contains / fuzzy search
-- pg_stat_statements is enabled at server level (shared_preload_libraries) by Terraform.

-- Edge 52: every timestamp is stored and compared in UTC; the company time zone is applied explicitly.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'UTC');
  EXECUTE format('ALTER DATABASE %I SET default_toast_compression = %L', current_database(), 'lz4');
END $$;
```

### 4.2 `0001_schemas.sql`

```sql
SET lock_timeout = '5s';

CREATE SCHEMA app;          -- helpers, domains
CREATE SCHEMA iam;
CREATE SCHEMA cfg;
CREATE SCHEMA tax;
CREATE SCHEMA doc;
CREATE SCHEMA treasury;
CREATE SCHEMA ledger;
CREATE SCHEMA recon;
CREATE SCHEMA compliance;
CREATE SCHEMA audit;
CREATE SCHEMA integration;
CREATE SCHEMA ops;          -- invariant checks, masked views, partition maintenance

DO $$
DECLARE s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['app','iam','cfg','tax','doc','treasury','ledger','recon',
                           'compliance','audit','integration'] LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC', s);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO app, report_ro, ledger_owner, ledger_worker, audit_writer, maint', s);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA ops FROM PUBLIC;
GRANT USAGE ON SCHEMA ops TO ops_ro, app, report_ro;

-- Edge 53: functions are executable by PUBLIC by default. A SECURITY DEFINER function
-- that anyone can call is a privilege escalation. Revoke by default; grant per function.
ALTER DEFAULT PRIVILEGES FOR ROLE owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- No default table grants: grants are explicit per parent table (0016), so new partitions
-- are never readable directly. Edge 54.
```

Error codes raised by triggers and functions (class `BL`):

| Code | Meaning |
|---|---|
| `BL001` | Insert-only table: update, delete or truncate refused |
| `BL010` | Period missing or Closed |
| `BL011` | Soft-closed period without the permission |
| `BL020` | Voucher unbalanced or incomplete |
| `BL021` | Party (control ledger) total differs from the document total |
| `BL030` | Issued, submitted or discarded document cannot be changed this way |
| `BL031` | Status transition not allowed for this document type |
| `BL040` | Segment rule (FR-GL-7) or dimension rule broken |
| `BL041` | Ledger or sub-ledger rule (FR-GL-5, PR-20) broken |
| `BL042` | Inactive master picked |
| `BL050` | Allocation over the open amount, or invalid allocation |
| `BL060` | Cash ledger would go negative (FR-RP-7) |
| `BL070` | Self-approval, or one person on two approval levels |
| `BL071` | Approval missing, stale or required |
| `BL080` | Stale `row_version` (someone else changed the row) |
| `BL090` | Locked after first posting |
| `BL091` | Master has postings: cannot move, retype or delete |
| `BL099` | Tenant mismatch in a definer function |

### 4.3 `0002_app_helpers.sql`

```sql
SET lock_timeout = '5s';

-- Money: NUMERIC(20,8), rounded to currency precision (2 for LKR and NPR; data model 1.4, DM-2).
-- Edge 1: 10.123 inserted into app.amount fails instead of being silently rounded.
CREATE DOMAIN app.amount AS numeric(20,8) CHECK (VALUE = round(VALUE, 2));
-- Edge 2: sums over many lines can exceed 10^12; balances and totals use 28 digits.
CREATE DOMAIN app.total  AS numeric(28,8) CHECK (VALUE = round(VALUE, 2));
CREATE DOMAIN app.rate   AS numeric(20,8);          -- unit prices: full 8 decimals (PRD 3.8)
CREATE DOMAIN app.qty    AS numeric(20,8);
CREATE DOMAIN app.pct    AS numeric(9,6) CHECK (VALUE >= 0 AND VALUE <= 100);

-- Codes: no whitespace anywhere (Sri Lanka number parts, CSV exports, URLs).
CREATE DOMAIN app.code  AS text CHECK (VALUE ~ '^[^[:space:]]{1,40}$');
-- Edge 3: Sinhala, Tamil and Devanagari typed on different keyboards give different code-point
-- sequences for the same text. Force NFC so uniqueness and search behave.
CREATE DOMAIN app.label AS text
  CHECK (VALUE = btrim(VALUE) AND length(VALUE) BETWEEN 1 AND 200 AND VALUE IS NFC NORMALIZED);
CREATE DOMAIN app.note  AS text CHECK (length(VALUE) <= 2000 AND VALUE IS NFC NORMALIZED);

-- Session readers. Edge 4: after SET LOCAL ends, current_setting(x, true) returns '' (not NULL)
-- for the rest of the session. ''::uuid raises, which would make every RLS check error out.
CREATE FUNCTION app.tenant_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.principal_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.principal_id', true), '')::uuid $$;

CREATE FUNCTION app.setting_uuids(p_name text) RETURNS uuid[] LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT coalesce(nullif(current_setting(p_name, true), ''), '{}')::uuid[] $$;

CREATE FUNCTION app.setting_bool(p_name text) RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT coalesce(nullif(current_setting(p_name, true), '')::boolean, false) $$;

-- UUID v7 for rows the database creates (vouchers, lines, periods). Time-ordered, so B-tree
-- inserts stay at the right edge of the index. On PostgreSQL 18+, replace the body with uuidv7().
CREATE FUNCTION app.uuid_v7() RETURNS uuid LANGUAGE sql VOLATILE PARALLEL SAFE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
              FROM 1 FOR 6),
      52, 1), 53, 1), 'hex')::uuid
$$;

-- Mutable tables: bump row_version and stamp updated_*. The app updates with
-- "WHERE id = $1 AND row_version = $2" and treats 0 rows as a conflict (Edge 5).
CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  NEW.updated_at  := now();
  NEW.updated_by  := coalesce(app.principal_id(), OLD.updated_by);
  RETURN NEW;
END $$;

-- Insert-only tables. Edge 6: TRUNCATE skips row triggers, so a statement trigger covers it too.
CREATE FUNCTION app.insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on %.% is not allowed: the table is insert-only',
    TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'BL001';
END $$;

-- Helper used by migrations to make a table insert-only in one line.
CREATE FUNCTION app.make_insert_only(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER zz_insert_only BEFORE UPDATE OR DELETE ON %s
                  FOR EACH ROW EXECUTE FUNCTION app.insert_only()', p_table);
  EXECUTE format('CREATE TRIGGER zz_no_truncate BEFORE TRUNCATE ON %s
                  FOR EACH STATEMENT EXECUTE FUNCTION app.insert_only()', p_table);
END $$;

-- Effective-dated tables (rates, settings, role map): a row is fixed, except that an open-ended row
-- may be closed once (effective_to set) when the next row starts.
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

-- Helper for mutable tables.
CREATE FUNCTION app.make_mutable(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER a_touch BEFORE UPDATE ON %s
                  FOR EACH ROW EXECUTE FUNCTION app.touch()', p_table);
END $$;
```

Standard columns, written out in every table below rather than hidden in a macro:

```sql
-- masters and drafts
created_at  timestamptz NOT NULL DEFAULT now(),
created_by  uuid,                         -- iam.principal; no FK (Edge 7)
updated_at  timestamptz NOT NULL DEFAULT now(),
updated_by  uuid,
row_version integer     NOT NULL DEFAULT 1,
-- insert-only tables have created_at, created_by only
```

**Edge 7.** `created_by` and `updated_by` carry no foreign key: the company row is created before any principal exists, and an FK check on every hot insert buys nothing (principals are never deleted). The approval and self-approval checks read these columns directly.

### 4.4 `0003_cfg_company_calendar.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE cfg.currency (
  code         char(3)  PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name         text     NOT NULL,
  minor_units  smallint NOT NULL CHECK (minor_units BETWEEN 0 AND 4),
  major_name   text     NOT NULL,     -- Rupees (amount in words, PRD 3.8)
  minor_name   text     NOT NULL      -- Cents / Paisa
);

-- Country packs are reference data loaded from YAML (Technical Plan 8). Global, no tenant.
CREATE TABLE tax.pack (
  id       uuid PRIMARY KEY,
  country  char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  name     text NOT NULL,
  UNIQUE (country)
);
CREATE TABLE tax.pack_version (
  id             uuid PRIMARY KEY,
  pack_id        uuid NOT NULL REFERENCES tax.pack,
  version        text NOT NULL,
  effective_from date NOT NULL,
  checksum       bytea NOT NULL CHECK (length(checksum) = 32),
  citations      jsonb NOT NULL DEFAULT '[]',
  loaded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_id, version)
);
SELECT app.make_insert_only('tax.pack_version');   -- a pack version never changes; a fix is a new version

CREATE TABLE cfg.company (
  tenant_id            uuid PRIMARY KEY,
  name                 app.label NOT NULL,
  registration_no      text,
  address              app.note  NOT NULL,
  tax_registration_no  text      NOT NULL,          -- pattern from the pack (TIN 9 digits, PAN)
  excise_no            text,                        -- OQ-9
  phone                text, landline text, email text,
  bill_prefix          app.code  NOT NULL,
  country              char(2)   NOT NULL,
  base_currency        char(3)   NOT NULL REFERENCES cfg.currency,
  -- Edge 8: "today" for a Sri Lanka (UTC+05:30) or Nepal (UTC+05:45) user is not the server's UTC date
  -- between 18:15 and midnight UTC. Defaults and "no future posting" checks use cfg.local_today().
  timezone             text      NOT NULL,
  calendar             text      NOT NULL DEFAULT 'GREGORIAN' CHECK (calendar IN ('GREGORIAN','BIKRAM_SAMBAT')),
  qty_decimals         smallint  NOT NULL DEFAULT 0 CHECK (qty_decimals BETWEEN 0 AND 8),
  rate_decimals        smallint  NOT NULL DEFAULT 2 CHECK (rate_decimals BETWEEN 0 AND 8),
  amount_decimals      smallint  NOT NULL DEFAULT 2 CHECK (amount_decimals BETWEEN 0 AND 4),
  opening_days         smallint  NOT NULL DEFAULT 127 CHECK (opening_days BETWEEN 0 AND 127), -- bit 0 = Sunday
  -- company options (data model's cfg.company_option, merged: one row per tenant either way)
  multi_branch         boolean   NOT NULL DEFAULT false,
  branch_wise_customer boolean   NOT NULL DEFAULT false,
  ledger_sub_ledgers   boolean   NOT NULL DEFAULT true,
  business_wise_customer boolean NOT NULL DEFAULT false,   -- OQ-9, G11: leave off
  onboarding_fiscal_year_id uuid,
  pack_version_id      uuid REFERENCES tax.pack_version,
  first_posting_at     timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1
);
SELECT app.make_mutable('cfg.company');

-- Base currency, decimals, calendar and pack country are locked after the first posting (PRD 3.3, 3.8).
CREATE FUNCTION cfg.company_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'the company is never deleted' USING ERRCODE = 'BL001';
  END IF;
  IF OLD.first_posting_at IS NOT NULL AND (
       NEW.first_posting_at IS DISTINCT FROM OLD.first_posting_at
    OR (NEW.base_currency, NEW.calendar, NEW.country, NEW.qty_decimals, NEW.rate_decimals, NEW.amount_decimals)
       IS DISTINCT FROM
       (OLD.base_currency, OLD.calendar, OLD.country, OLD.qty_decimals, OLD.rate_decimals, OLD.amount_decimals)) THEN
    RAISE EXCEPTION 'currency, decimals, calendar and country are locked after the first posting'
      USING ERRCODE = 'BL090';
  END IF;
  -- Edge 9: switching multi-branch off while two branches are active would orphan documents' branch filter.
  IF OLD.multi_branch AND NOT NEW.multi_branch
     AND (SELECT count(*) FROM cfg.branch b WHERE b.tenant_id = NEW.tenant_id AND b.active) > 1 THEN
    RAISE EXCEPTION 'deactivate all but one branch before turning multiple branches off' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION cfg.local_today(p_tenant uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE c.timezone)::date FROM cfg.company c WHERE c.tenant_id = p_tenant
$$;

-- Effective-dated settings: deferral_enabled, sscl_enabled, post_difference_tolerance, bank_charges ledger...
CREATE TABLE cfg.company_setting (
  tenant_id      uuid NOT NULL REFERENCES cfg.company,
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.]{1,63}$'),
  effective_from date NOT NULL,
  effective_to   date,
  value          jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, key, effective_from),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (tenant_id WITH =, key WITH =, daterange(effective_from, effective_to, '[]') WITH &&)
);

SELECT app.make_effective_dated('cfg.company_setting');

CREATE FUNCTION cfg.setting_at(p_tenant uuid, p_key text, p_date date) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT value FROM cfg.company_setting
   WHERE tenant_id = p_tenant AND key = p_key
     AND daterange(effective_from, effective_to, '[]') @> p_date
$$;

CREATE TABLE cfg.branch (
  tenant_id            uuid NOT NULL REFERENCES cfg.company,
  id                   uuid NOT NULL,
  -- Edge 10: '_' is the separator in YYMMM_QQQQ_X; a branch code containing it makes numbers ambiguous.
  code                 text NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{1,15}$'),
  name                 app.label NOT NULL,
  address              app.note,
  tax_registration_no  text,
  sub_ledger_id        uuid,                 -- FK added in 0006 (circular with cfg.sub_ledger)
  default_segment_id   uuid,                 -- FK added in 0005
  active               boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- Edge 11: BR03 and br03 are the same branch to a human; codes are unique case-insensitively.
CREATE UNIQUE INDEX branch_code_uq ON cfg.branch (tenant_id, upper(code));
SELECT app.make_mutable('cfg.branch');

CREATE TRIGGER company_guard BEFORE UPDATE OR DELETE ON cfg.company
  FOR EACH ROW EXECUTE FUNCTION cfg.company_guard();

-- Bikram Sambat (and any pack calendar) month boundaries in AD. Read-only pack data.
CREATE TABLE cfg.calendar_month (
  pack_version_id uuid     NOT NULL REFERENCES tax.pack_version,
  calendar        text     NOT NULL,
  year            integer  NOT NULL,
  month           smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  start_date_ad   date     NOT NULL,
  end_date_ad     date     NOT NULL,
  PRIMARY KEY (pack_version_id, calendar, year, month),
  CHECK (end_date_ad >= start_date_ad),
  EXCLUDE USING gist (pack_version_id WITH =, calendar WITH =,
                      daterange(start_date_ad, end_date_ad, '[]') WITH &&)
);

CREATE TABLE cfg.fiscal_year (
  tenant_id        uuid NOT NULL REFERENCES cfg.company,
  id               uuid NOT NULL,
  code             app.code NOT NULL,                 -- e.g. 2026-27, 2083/2084
  start_date       date NOT NULL,
  end_date         date NOT NULL,
  state            text NOT NULL DEFAULT 'Open' CHECK (state IN ('Open','Closed')),
  migrated_closed  boolean NOT NULL DEFAULT false,    -- PRD 11: never reopened
  closed_at        timestamptz, closed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  -- Edge 12: a transitional year when a company changes its year end can run up to 18 months (MG-7).
  CHECK (end_date > start_date AND end_date < start_date + 550),
  CHECK (NOT migrated_closed OR state = 'Closed'),
  EXCLUDE USING gist (tenant_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
SELECT app.make_mutable('cfg.fiscal_year');

ALTER TABLE cfg.company ADD CONSTRAINT company_onboarding_fy_fk
  FOREIGN KEY (tenant_id, onboarding_fiscal_year_id) REFERENCES cfg.fiscal_year (tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;   -- created in the same setup transaction as the year

CREATE TABLE cfg.fiscal_period (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  fiscal_year_id uuid NOT NULL,
  period_no      smallint NOT NULL CHECK (period_no BETWEEN 1 AND 18),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  state          text NOT NULL DEFAULT 'Open' CHECK (state IN ('Open','SoftClosed','Closed')),
  soft_closed_at timestamptz, soft_closed_by uuid,
  closed_at      timestamptz, closed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fiscal_year_id, period_no),
  FOREIGN KEY (tenant_id, fiscal_year_id) REFERENCES cfg.fiscal_year (tenant_id, id),
  CHECK (end_date >= start_date),
  -- The GiST index behind this constraint also answers "which period holds date X" (fast fetch).
  EXCLUDE USING gist (tenant_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);
SELECT app.make_mutable('cfg.fiscal_period');

-- Insert-only history of every state change, including reopen (FR-PC-2).
CREATE TABLE cfg.fiscal_period_event (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  period_id           uuid NOT NULL,
  from_state          text NOT NULL,
  to_state            text NOT NULL,
  reason              app.note,
  approval_request_id uuid,                       -- FK added in 0004
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES cfg.fiscal_period (tenant_id, id)
);
CREATE INDEX fiscal_period_event_period_ix ON cfg.fiscal_period_event (tenant_id, period_id, created_at);
SELECT app.make_insert_only('cfg.fiscal_period_event');

-- Period state changes only through cfg.set_period_state (0015), which runs as ledger_owner.
CREATE FUNCTION cfg.fiscal_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'periods are never deleted' USING ERRCODE = 'BL001';
  END IF;
  IF (NEW.start_date, NEW.end_date, NEW.fiscal_year_id, NEW.period_no)
     IS DISTINCT FROM (OLD.start_date, OLD.end_date, OLD.fiscal_year_id, OLD.period_no) THEN
    RAISE EXCEPTION 'period dates are fixed once created' USING ERRCODE = 'BL090';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'period state changes only through cfg.set_period_state' USING ERRCODE = 'BL031';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fiscal_period_guard BEFORE UPDATE OR DELETE ON cfg.fiscal_period
  FOR EACH ROW EXECUTE FUNCTION cfg.fiscal_period_guard();

-- Creating a year creates its periods in the same transaction (PRD 3.8).
CREATE FUNCTION cfg.create_fiscal_year(p_tenant uuid, p_id uuid, p_code text, p_start date, p_end date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c record; n int := 0; prev_end date := p_start - 1; r record;
BEGIN
  IF p_tenant IS DISTINCT FROM app.tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = 'BL099';
  END IF;
  SELECT calendar, pack_version_id INTO c FROM cfg.company WHERE tenant_id = p_tenant;
  INSERT INTO cfg.fiscal_year (tenant_id, id, code, start_date, end_date, created_by)
  VALUES (p_tenant, p_id, p_code, p_start, p_end, app.principal_id());

  FOR r IN
    SELECT s::date AS s, least((s + interval '1 month' - interval '1 day')::date, p_end) AS e
      FROM generate_series(p_start, p_end, interval '1 month') s
     WHERE c.calendar = 'GREGORIAN'
    UNION ALL
    SELECT start_date_ad, end_date_ad FROM cfg.calendar_month
     WHERE c.calendar <> 'GREGORIAN' AND pack_version_id = c.pack_version_id
       AND calendar = c.calendar AND start_date_ad BETWEEN p_start AND p_end
    ORDER BY 1
  LOOP
    -- Edge 13: periods must tile the year exactly: no gap, no overlap, no spill past year end.
    IF r.s <> prev_end + 1 OR r.e > p_end THEN
      RAISE EXCEPTION 'periods do not tile fiscal year % (gap or overlap at %)', p_code, r.s;
    END IF;
    n := n + 1;
    INSERT INTO cfg.fiscal_period (tenant_id, id, fiscal_year_id, period_no, start_date, end_date, created_by)
    VALUES (p_tenant, app.uuid_v7(), p_id, n, r.s, r.e, app.principal_id());
    prev_end := r.e;
  END LOOP;

  IF prev_end <> p_end OR n = 0 THEN
    RAISE EXCEPTION 'fiscal year % is not covered by whole periods (Gregorian years start on the 1st and end on a month end)', p_code;
  END IF;
END $$;
```

### 4.5 `0004_iam.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE iam.principal (
  tenant_id        uuid NOT NULL REFERENCES cfg.company,
  id               uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('User','ApiClient','System')),
  keycloak_subject text,
  display_name     app.label NOT NULL,
  email            text,
  active           boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  -- Edge 14: system jobs (deferral release, year-end close) need a principal for created_by,
  -- and that principal must never approve anything (no Keycloak subject, checked in approvals).
  CHECK ((kind = 'System') = (keycloak_subject IS NULL))
);
CREATE UNIQUE INDEX principal_subject_uq ON iam.principal (tenant_id, keycloak_subject)
  WHERE keycloak_subject IS NOT NULL;
SELECT app.make_mutable('iam.principal');

-- Global list: action on module (PRD 5).
CREATE TABLE iam.permission (
  id      smallint PRIMARY KEY,
  module  text NOT NULL,
  action  text NOT NULL,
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
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('iam.role');

CREATE TABLE iam.role_permission (
  tenant_id     uuid NOT NULL,
  role_id       uuid NOT NULL,
  permission_id smallint NOT NULL REFERENCES iam.permission,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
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
-- FKs to branch, node and dimension value are added in 0005.

CREATE TABLE iam.sod_conflict (               -- security 3.2, global
  permission_a smallint NOT NULL REFERENCES iam.permission,
  permission_b smallint NOT NULL REFERENCES iam.permission,
  reason       text NOT NULL,
  PRIMARY KEY (permission_a, permission_b),
  CHECK (permission_a < permission_b)
);

CREATE TABLE iam.approval_rule (
  tenant_id        uuid NOT NULL REFERENCES cfg.company,
  id               uuid NOT NULL,
  module           text NOT NULL,
  doc_type         text,                       -- FK added in 0009
  amount_from      app.total NOT NULL DEFAULT 0,
  amount_to        app.total,
  ledger_id        uuid,                       -- applies if any line posts to this ledger
  node_id          uuid,                       -- applies to the node and everything below it
  levels           smallint NOT NULL DEFAULT 1 CHECK (levels BETWEEN 1 AND 5),
  approver_role_id uuid NOT NULL,
  priority         smallint NOT NULL DEFAULT 100,
  active           boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, approver_role_id) REFERENCES iam.role (tenant_id, id),
  CHECK (amount_to IS NULL OR amount_to >= amount_from)
);
SELECT app.make_mutable('iam.approval_rule');

CREATE TABLE iam.approval_request (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL,
  document_id           uuid,                  -- FK added in 0009
  change_ref            jsonb,                 -- master changes: bank detail, tax id, period reopen
  rule_id               uuid NOT NULL,
  -- Edge 15: approval binds to the exact version reviewed. An edit after approval makes it stale.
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
  CHECK ((document_id IS NULL) = (document_row_version IS NULL))
);
-- One open request per document at a time.
CREATE UNIQUE INDEX approval_request_open_uq ON iam.approval_request (tenant_id, document_id)
  WHERE status = 'Pending' AND document_id IS NOT NULL;
-- Approval queue (fast fetch: only Pending rows are in the index).
CREATE INDEX approval_request_queue_ix ON iam.approval_request (tenant_id, rule_id, requested_at)
  WHERE status = 'Pending';

ALTER TABLE cfg.fiscal_period_event ADD CONSTRAINT fiscal_period_event_approval_fk
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES iam.approval_request (tenant_id, id);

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
-- The no-self-approval trigger is created in 0009, once doc.document exists.

CREATE TABLE iam.session (
  id_hash             bytea PRIMARY KEY CHECK (length(id_hash) = 32),   -- sha256 of the 256-bit session id
  tenant_id           uuid NOT NULL,
  principal_id        uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  last_mfa_at         timestamptz,              -- step-up within 5 minutes (security 2.4)
  revoked_at          timestamptz,
  ip                  inet,
  user_agent          text CHECK (length(user_agent) <= 512),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
) WITH (fillfactor = 70);
-- Edge 16: writing last_seen_at on every request doubles write load; the app updates it only when
-- it is more than 60 seconds old. fillfactor 70 keeps that update HOT.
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
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, principal_id),
  UNIQUE (tenant_id, keycloak_client_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
SELECT app.make_mutable('iam.api_client');
```

**Edge 17.** Session lookups happen before the request knows its principal. One deployment holds one tenant, so the BFF sets `app.tenant_id` from deployment configuration at the start of every transaction, before the session lookup. In pooled mode the tenant comes from the host name; the table already carries `tenant_id`.

### 4.6 `0005_cfg_hierarchy.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE cfg.hierarchy_level (
  tenant_id             uuid NOT NULL REFERENCES cfg.company,
  id                    uuid NOT NULL,
  name                  app.label NOT NULL,
  depth                 smallint NOT NULL CHECK (depth BETWEEN 1 AND 5),
  is_segment_level      boolean NOT NULL DEFAULT false,
  required_on_documents boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, depth)
);
-- At most one segment level (DM-4). "At least one" is checked by the first-posting guard in ledger.post_voucher.
CREATE UNIQUE INDEX hierarchy_level_segment_uq ON cfg.hierarchy_level (tenant_id) WHERE is_segment_level;
SELECT app.make_mutable('cfg.hierarchy_level');

-- Edge 87: moving the segment level, or renumbering depths, after the first posting would change
-- which node every posted document's segment is.
CREATE FUNCTION cfg.hierarchy_level_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'DELETE' OR (NEW.is_segment_level, NEW.depth) IS DISTINCT FROM (OLD.is_segment_level, OLD.depth))
     AND (SELECT first_posting_at FROM cfg.company WHERE tenant_id = OLD.tenant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'hierarchy levels are locked after the first posting' USING ERRCODE = 'BL090';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER hierarchy_level_guard BEFORE UPDATE OR DELETE ON cfg.hierarchy_level
  FOR EACH ROW EXECUTE FUNCTION cfg.hierarchy_level_guard();

CREATE TABLE cfg.hierarchy_node (
  tenant_id                uuid NOT NULL,
  id                       uuid NOT NULL,
  level_id                 uuid NOT NULL,
  parent_id                uuid,
  code                     app.code NOT NULL,
  name                     app.label NOT NULL,
  -- Edge 18: ltree labels allow only [A-Za-z0-9_-]. Codes like "FTL/LK" or Sinhala names would break,
  -- so the path is built from ids, never from codes. A rename never touches the path.
  path                     ltree NOT NULL,
  depth                    smallint NOT NULL,
  default_income_ledger_id uuid,                    -- FK added in 0006
  active                   boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, level_id)  REFERENCES cfg.hierarchy_level (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES cfg.hierarchy_node (tenant_id, id),
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK ((parent_id IS NULL) = (depth = 1))
);
CREATE UNIQUE INDEX hierarchy_node_code_uq ON cfg.hierarchy_node (tenant_id, upper(code));
CREATE INDEX hierarchy_node_path_gist ON cfg.hierarchy_node USING gist (path);
CREATE INDEX hierarchy_node_parent_ix ON cfg.hierarchy_node (tenant_id, parent_id);
SELECT app.make_mutable('cfg.hierarchy_node');

CREATE FUNCTION cfg.node_label(p_id uuid) RETURNS ltree LANGUAGE sql IMMUTABLE AS $$
  SELECT text2ltree('n' || replace(p_id::text, '-', ''))
$$;

-- Maintains path and depth; refuses moves once anything under the node has posted (PRD 3.4).
CREATE FUNCTION cfg.hierarchy_node_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; lvl smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'nodes are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  SELECT depth INTO lvl FROM cfg.hierarchy_level WHERE tenant_id = NEW.tenant_id AND id = NEW.level_id;
  IF NEW.parent_id IS NULL THEN
    NEW.path := cfg.node_label(NEW.id);
  ELSE
    SELECT path, depth INTO p FROM cfg.hierarchy_node WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    -- Edge 19: moving a node under its own descendant would create a cycle.
    IF TG_OP = 'UPDATE' AND p.path <@ OLD.path THEN
      RAISE EXCEPTION 'a node cannot move under its own descendant' USING ERRCODE = 'BL091';
    END IF;
    NEW.path := p.path || cfg.node_label(NEW.id);
  END IF;
  NEW.depth := nlevel(NEW.path);
  IF NEW.depth <> lvl THEN
    RAISE EXCEPTION 'node depth % does not match its level depth %', NEW.depth, lvl;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.path IS DISTINCT FROM OLD.path THEN
    IF EXISTS (SELECT 1 FROM ledger.first_posting fp
                WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'node' AND fp.node_path <@ OLD.path) THEN
      RAISE EXCEPTION 'node % has postings and cannot be moved; create a new node and deactivate this one', OLD.code
        USING ERRCODE = 'BL091';
    END IF;
    -- Unposted subtree: carry descendants along.
    UPDATE cfg.hierarchy_node SET path = NEW.path || subpath(path, nlevel(OLD.path))
     WHERE tenant_id = OLD.tenant_id AND path <@ OLD.path AND id <> OLD.id;
  END IF;
  RETURN NEW;
END $$;
-- ledger.first_posting is created in 0010; plpgsql resolves names at run time, so order is fine.
CREATE TRIGGER hierarchy_node_guard BEFORE INSERT OR UPDATE OF parent_id, level_id OR DELETE
  ON cfg.hierarchy_node FOR EACH ROW EXECUTE FUNCTION cfg.hierarchy_node_guard();

CREATE FUNCTION cfg.is_segment_node(p_tenant uuid, p_node uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM cfg.hierarchy_node n
                   JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id)
                  WHERE n.tenant_id = p_tenant AND n.id = p_node AND l.is_segment_level)
$$;

ALTER TABLE cfg.branch ADD CONSTRAINT branch_default_segment_fk
  FOREIGN KEY (tenant_id, default_segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id);
CREATE FUNCTION cfg.branch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.default_segment_id IS NOT NULL AND NOT cfg.is_segment_node(NEW.tenant_id, NEW.default_segment_id) THEN
    RAISE EXCEPTION 'default segment must be a node at the segment level' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND upper(NEW.code) <> upper(OLD.code)
     AND EXISTS (SELECT 1 FROM ledger.first_posting fp
                  WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'branch' AND fp.ref_id = OLD.id) THEN
    -- Edge 20: the branch code is part of issued invoice numbers; changing it would break the series.
    RAISE EXCEPTION 'branch code is locked after its first posting' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER branch_guard BEFORE INSERT OR UPDATE ON cfg.branch
  FOR EACH ROW EXECUTE FUNCTION cfg.branch_guard();

CREATE TABLE cfg.dimension (
  tenant_id         uuid NOT NULL REFERENCES cfg.company,
  id                uuid NOT NULL,
  code              app.code NOT NULL,
  name              app.label NOT NULL,
  tied_to_segment   boolean NOT NULL DEFAULT false,
  required_on_lines boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dimension_code_uq ON cfg.dimension (tenant_id, upper(code));
SELECT app.make_mutable('cfg.dimension');

CREATE TABLE cfg.dimension_value (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  dimension_id uuid NOT NULL,
  code         app.code NOT NULL,
  name         app.label NOT NULL,
  segment_id   uuid,
  active       boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dimension_id, id),        -- lets line tables prove "value belongs to dimension" by FK
  FOREIGN KEY (tenant_id, dimension_id) REFERENCES cfg.dimension (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id)   REFERENCES cfg.hierarchy_node (tenant_id, id)
);
CREATE UNIQUE INDEX dimension_value_code_uq ON cfg.dimension_value (tenant_id, dimension_id, upper(code));
SELECT app.make_mutable('cfg.dimension_value');

CREATE FUNCTION cfg.dimension_value_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tied boolean;
BEGIN
  SELECT tied_to_segment INTO tied FROM cfg.dimension WHERE tenant_id = NEW.tenant_id AND id = NEW.dimension_id;
  IF tied AND (NEW.segment_id IS NULL OR NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id)) THEN
    RAISE EXCEPTION 'values of a segment-tied dimension need a segment' USING ERRCODE = 'BL040';
  END IF;
  IF NOT tied AND NEW.segment_id IS NOT NULL THEN
    RAISE EXCEPTION 'values of an untied dimension carry no segment' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.segment_id IS DISTINCT FROM OLD.segment_id
     AND EXISTS (SELECT 1 FROM ledger.first_posting fp
                  WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'dimension_value' AND fp.ref_id = OLD.id) THEN
    RAISE EXCEPTION 'a posted dimension value cannot change segment' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_value_guard BEFORE INSERT OR UPDATE ON cfg.dimension_value
  FOR EACH ROW EXECUTE FUNCTION cfg.dimension_value_guard();

-- Edge 21: flipping tied_to_segment after values exist would make existing values invalid.
CREATE FUNCTION cfg.dimension_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tied_to_segment IS DISTINCT FROM OLD.tied_to_segment
     AND EXISTS (SELECT 1 FROM cfg.dimension_value v WHERE v.tenant_id = OLD.tenant_id AND v.dimension_id = OLD.id) THEN
    RAISE EXCEPTION 'tied_to_segment cannot change once the dimension has values' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_guard BEFORE UPDATE ON cfg.dimension
  FOR EACH ROW EXECUTE FUNCTION cfg.dimension_guard();

ALTER TABLE iam.role_assignment_scope
  ADD FOREIGN KEY (tenant_id, branch_id)          REFERENCES cfg.branch (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, node_id)            REFERENCES cfg.hierarchy_node (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, dimension_value_id) REFERENCES cfg.dimension_value (tenant_id, id);
ALTER TABLE iam.approval_rule
  ADD FOREIGN KEY (tenant_id, node_id) REFERENCES cfg.hierarchy_node (tenant_id, id);
```

### 4.7 `0006_cfg_accounts_parties.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE cfg.account_nature (                 -- global, fixed (PRD 3.5)
  code        smallint PRIMARY KEY CHECK (code BETWEEN 1 AND 5),
  name        text NOT NULL UNIQUE,
  statement   text NOT NULL CHECK (statement IN ('BalanceSheet','ProfitAndLoss')),
  normal_side char(1) NOT NULL CHECK (normal_side IN ('D','C'))
);

CREATE TABLE cfg.account_group (
  tenant_id   uuid NOT NULL REFERENCES cfg.company,
  id          uuid NOT NULL,
  code        app.code NOT NULL,
  name        app.label NOT NULL,
  parent_id   uuid,
  nature_code smallint NOT NULL REFERENCES cfg.account_nature,
  path        ltree NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES cfg.account_group (tenant_id, id),
  CHECK (parent_id IS NOT NULL OR is_system)          -- top-level groups are the five natures
);
CREATE UNIQUE INDEX account_group_code_uq ON cfg.account_group (tenant_id, upper(code));
CREATE INDEX account_group_path_gist ON cfg.account_group USING gist (path);
SELECT app.make_mutable('cfg.account_group');

CREATE FUNCTION cfg.account_group_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'groups are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_system AND NOT NEW.active THEN
    RAISE EXCEPTION 'system groups cannot be deactivated' USING ERRCODE = 'BL090';
  END IF;
  IF NEW.parent_id IS NULL THEN
    NEW.path := cfg.node_label(NEW.id);
  ELSE
    SELECT path, nature_code INTO p FROM cfg.account_group WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    IF TG_OP = 'UPDATE' AND p.path <@ OLD.path THEN
      RAISE EXCEPTION 'a group cannot move under its own descendant' USING ERRCODE = 'BL091';
    END IF;
    NEW.nature_code := p.nature_code;                 -- nature inherited (PRD 3.5)
    NEW.path := p.path || cfg.node_label(NEW.id);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.nature_code <> OLD.nature_code THEN
    -- Edge 22: moving a group across natures silently moves every ledger under it between
    -- Balance Sheet and P&L. Only allowed through a ledger remap with an approved reclassification journal.
    RAISE EXCEPTION 'moving a group across natures needs a reclassification journal (FR-UT-2)'
      USING ERRCODE = 'BL091';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.path IS DISTINCT FROM OLD.path THEN
    UPDATE cfg.account_group SET path = NEW.path || subpath(path, nlevel(OLD.path))
     WHERE tenant_id = OLD.tenant_id AND path <@ OLD.path AND id <> OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_group_guard BEFORE INSERT OR UPDATE OF parent_id, nature_code, active OR DELETE ON cfg.account_group
  FOR EACH ROW EXECUTE FUNCTION cfg.account_group_guard();

CREATE TABLE cfg.sub_ledger_type (
  tenant_id    uuid NOT NULL REFERENCES cfg.company,
  id           uuid NOT NULL,
  code         app.code NOT NULL,       -- CUSTOMER, VENDOR, EMPLOYEE, BRANCH, OTHER, or tenant types
  name         app.label NOT NULL,
  is_system    boolean NOT NULL DEFAULT false,
  code_prefix  text NOT NULL DEFAULT '' CHECK (code_prefix ~ '^[^[:space:]]{0,10}$'),
  code_padding smallint NOT NULL DEFAULT 5 CHECK (code_padding BETWEEN 1 AND 10),
  next_code_no bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('cfg.sub_ledger_type');

CREATE TABLE cfg.ledger (
  tenant_id              uuid NOT NULL REFERENCES cfg.company,
  id                     uuid NOT NULL,
  code                   app.code NOT NULL,
  name                   app.label NOT NULL,
  group_id               uuid NOT NULL,
  nature_code            smallint NOT NULL REFERENCES cfg.account_nature,
  sub_ledger_type_id     uuid,
  is_control             boolean NOT NULL DEFAULT false,
  is_cash                boolean NOT NULL DEFAULT false,
  is_bank                boolean NOT NULL DEFAULT false,
  manual_posting_allowed boolean NOT NULL DEFAULT true,
  is_contra              boolean NOT NULL DEFAULT false,
  allow_negative         boolean NOT NULL DEFAULT true,
  is_system              boolean NOT NULL DEFAULT false,
  active                 boolean NOT NULL DEFAULT true,
  search_text            text GENERATED ALWAYS AS (lower(code || ' ' || name)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id)           REFERENCES cfg.account_group (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_type_id) REFERENCES cfg.sub_ledger_type (tenant_id, id),
  CHECK (NOT (is_cash AND is_bank)),
  CHECK (allow_negative OR is_cash)          -- the non-negative rule is for cash ledgers (FR-RP-7, DM-7)
);
CREATE UNIQUE INDEX ledger_code_uq ON cfg.ledger (tenant_id, upper(code));
CREATE INDEX ledger_search_trgm ON cfg.ledger USING gin (search_text gin_trgm_ops);
CREATE INDEX ledger_cash_bank_ix ON cfg.ledger (tenant_id) WHERE (is_cash OR is_bank) AND active;
SELECT app.make_mutable('cfg.ledger');

CREATE FUNCTION cfg.ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posted boolean; g_nature smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledgers are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  SELECT nature_code INTO g_nature FROM cfg.account_group WHERE tenant_id = NEW.tenant_id AND id = NEW.group_id;
  IF TG_OP = 'INSERT' THEN
    NEW.nature_code := g_nature;
    RETURN NEW;
  END IF;
  posted := EXISTS (SELECT 1 FROM ledger.first_posting fp
                     WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'ledger' AND fp.ref_id = OLD.id);
  IF posted AND NEW.sub_ledger_type_id IS DISTINCT FROM OLD.sub_ledger_type_id THEN
    RAISE EXCEPTION 'sub-ledger type is locked after the first posting (PRD 3.5)' USING ERRCODE = 'BL091';
  END IF;
  IF posted AND (NEW.is_cash, NEW.is_bank) IS DISTINCT FROM (OLD.is_cash, OLD.is_bank) THEN
    -- Edge 23: un-flagging a cash ledger would silently drop it from the cash book and the negative check.
    RAISE EXCEPTION 'cash and bank flags are locked after the first posting' USING ERRCODE = 'BL091';
  END IF;
  IF g_nature <> OLD.nature_code AND current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'moving a ledger across natures needs an approved reclassification journal'
      USING ERRCODE = 'BL091';
  END IF;
  NEW.nature_code := g_nature;
  IF OLD.is_system AND NOT NEW.active THEN
    RAISE EXCEPTION 'protected system ledgers cannot be deactivated' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.ledger
  FOR EACH ROW EXECUTE FUNCTION cfg.ledger_guard();

-- Flag changes and moves, insert-only (PR-20 logging).
CREATE TABLE cfg.ledger_event (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  ledger_id           uuid NOT NULL,
  change              text NOT NULL,
  old_value           jsonb,
  new_value           jsonb,
  approval_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES iam.approval_request (tenant_id, id)
);
SELECT app.make_insert_only('cfg.ledger_event');

CREATE TABLE cfg.ledger_role (                       -- global list, posting rules 1.6
  code               text PRIMARY KEY,
  nature_code        smallint NOT NULL REFERENCES cfg.account_nature,
  sub_ledger_type    text,                           -- CUSTOMER, VENDOR or NULL
  required_before_first_posting boolean NOT NULL DEFAULT true
);

CREATE TABLE cfg.ledger_role_map (
  tenant_id      uuid NOT NULL,
  role_code      text NOT NULL REFERENCES cfg.ledger_role,
  effective_from date NOT NULL,
  effective_to   date,
  ledger_id      uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, role_code, effective_from),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (tenant_id WITH =, role_code WITH =, daterange(effective_from, effective_to, '[]') WITH &&)
);

CREATE FUNCTION cfg.role_ledger(p_tenant uuid, p_role text, p_date date) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT ledger_id FROM cfg.ledger_role_map
   WHERE tenant_id = p_tenant AND role_code = p_role
     AND daterange(effective_from, effective_to, '[]') @> p_date
$$;

-- Edge 24: mapping TRADE_RECEIVABLES to a ledger with no Customer sub-ledger type would post
-- invoices with no party, and ageing would be empty. Role and ledger must agree.
CREATE FUNCTION cfg.ledger_role_map_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r cfg.ledger_role; l record;
BEGIN
  SELECT * INTO r FROM cfg.ledger_role WHERE code = NEW.role_code;
  SELECT g.nature_code, t.code AS slt INTO l
    FROM cfg.ledger g LEFT JOIN cfg.sub_ledger_type t ON (t.tenant_id, t.id) = (g.tenant_id, g.sub_ledger_type_id)
   WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.ledger_id;
  IF l.nature_code <> r.nature_code OR l.slt IS DISTINCT FROM r.sub_ledger_type THEN
    RAISE EXCEPTION 'ledger does not fit role % (nature % / sub-ledger type %)',
      NEW.role_code, r.nature_code, coalesce(r.sub_ledger_type, 'none') USING ERRCODE = 'BL041';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_role_map_guard BEFORE INSERT ON cfg.ledger_role_map
  FOR EACH ROW EXECUTE FUNCTION cfg.ledger_role_map_guard();
SELECT app.make_effective_dated('cfg.ledger_role_map');   -- a change closes the old row and adds a new one

-- Parties: legal identity, split from sub-ledgers (data model 5.2).
CREATE TABLE cfg.party (
  tenant_id           uuid NOT NULL REFERENCES cfg.company,
  id                  uuid NOT NULL,
  legal_name          app.label NOT NULL,
  trade_name          app.label,
  tax_id              text,
  -- Edge 25: "123-456-789 " and "123456789" are the same TIN; uniqueness and search use the normalised form.
  tax_id_norm         text GENERATED ALWAYS AS (nullif(upper(regexp_replace(tax_id, '[^0-9A-Za-z]', '', 'g')), '')) STORED,
  registration_status text,
  residency           text CHECK (residency IN ('Resident','NonResident')),
  exemptions          jsonb NOT NULL DEFAULT '{}',          -- pack-defined flags
  address             app.note,
  email               text,
  phone               text,
  search_text         text GENERATED ALWAYS AS (
                        lower(legal_name || ' ' || coalesce(trade_name, '') || ' ' || coalesce(tax_id, ''))) STORED,
  active              boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- Fast search: one trigram index answers name, trade name and TIN "contains" queries.
CREATE INDEX party_search_trgm ON cfg.party USING gin (search_text gin_trgm_ops);
-- Not unique on purpose (Edge 26): government bodies and branches of one legal entity can share a TIN.
-- The app warns on a duplicate, as it does for credit limits.
CREATE INDEX party_tax_id_ix ON cfg.party (tenant_id, tax_id_norm) WHERE tax_id_norm IS NOT NULL;
SELECT app.make_mutable('cfg.party');
COMMENT ON COLUMN cfg.party.email   IS 'pii';     -- export and erasure tooling reads these tags
COMMENT ON COLUMN cfg.party.phone   IS 'pii';
COMMENT ON COLUMN cfg.party.address IS 'pii';

CREATE TABLE cfg.party_bank_account (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  party_id            uuid NOT NULL,
  bank_code           text NOT NULL,
  branch_name         text,
  account_ciphertext  bytea NOT NULL,               -- AES-256-GCM envelope (security 7)
  key_id              text  NOT NULL,
  account_last4       text  NOT NULL CHECK (account_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  -- Edge 27: the same bank account on two vendors is the classic payment-redirection signal.
  -- A keyed HMAC (blind index) finds it without decrypting anything.
  account_hmac        bytea NOT NULL CHECK (length(account_hmac) = 32),
  status              text NOT NULL DEFAULT 'PendingApproval'
                      CHECK (status IN ('PendingApproval','Active','Rejected','Retired')),
  approval_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES cfg.party (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES iam.approval_request (tenant_id, id)
);
CREATE INDEX party_bank_account_hmac_ix ON cfg.party_bank_account (tenant_id, account_hmac);
CREATE INDEX party_bank_account_party_ix ON cfg.party_bank_account (tenant_id, party_id) WHERE status = 'Active';
SELECT app.make_mutable('cfg.party_bank_account');

CREATE TABLE cfg.sub_ledger (
  tenant_id uuid NOT NULL,
  id        uuid NOT NULL,
  type_id   uuid NOT NULL,
  code      app.code NOT NULL,
  name      app.label NOT NULL,
  party_id  uuid,
  branch_id uuid,
  active    boolean NOT NULL DEFAULT true,
  search_text text GENERATED ALWAYS AS (lower(code || ' ' || name)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, type_id, id),           -- lets lines prove the sub-ledger's type by FK
  FOREIGN KEY (tenant_id, type_id)   REFERENCES cfg.sub_ledger_type (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)  REFERENCES cfg.party (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES cfg.branch (tenant_id, id),
  CHECK (num_nonnulls(party_id, branch_id) <= 1)
);
CREATE UNIQUE INDEX sub_ledger_code_uq ON cfg.sub_ledger (tenant_id, upper(code));
-- One Customer (or Vendor, Employee) sub-ledger per party (MG-6). A business that is both
-- customer and vendor has one party and two sub-ledgers (data model 5.2).
CREATE UNIQUE INDEX sub_ledger_party_uq ON cfg.sub_ledger (tenant_id, type_id, party_id) WHERE party_id IS NOT NULL;
CREATE UNIQUE INDEX sub_ledger_branch_uq ON cfg.sub_ledger (tenant_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX sub_ledger_search_trgm ON cfg.sub_ledger USING gin (search_text gin_trgm_ops);
SELECT app.make_mutable('cfg.sub_ledger');

CREATE FUNCTION cfg.sub_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sub-ledgers are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  SELECT code INTO t FROM cfg.sub_ledger_type WHERE tenant_id = NEW.tenant_id AND id = NEW.type_id;
  IF t = 'BRANCH' AND NEW.branch_id IS NULL
     OR t IN ('CUSTOMER','VENDOR','EMPLOYEE') AND NEW.party_id IS NULL
     OR t NOT IN ('BRANCH') AND NEW.branch_id IS NOT NULL THEN
    RAISE EXCEPTION 'sub-ledger of type % has the wrong reference', t USING ERRCODE = 'BL041';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.type_id, NEW.party_id, NEW.branch_id) IS DISTINCT FROM (OLD.type_id, OLD.party_id, OLD.branch_id)
     AND EXISTS (SELECT 1 FROM ledger.first_posting fp
                  WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'sub_ledger' AND fp.ref_id = OLD.id) THEN
    RAISE EXCEPTION 'a posted sub-ledger cannot change type, party or branch' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sub_ledger_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.sub_ledger
  FOR EACH ROW EXECUTE FUNCTION cfg.sub_ledger_guard();

ALTER TABLE cfg.branch ADD CONSTRAINT branch_sub_ledger_fk
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;          -- Edge 28: branch and its sub-ledger point at each other
ALTER TABLE iam.approval_rule ADD FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id);
ALTER TABLE cfg.hierarchy_node ADD CONSTRAINT node_default_income_fk
  FOREIGN KEY (tenant_id, default_income_ledger_id) REFERENCES cfg.ledger (tenant_id, id);

CREATE TABLE cfg.customer (
  tenant_id            uuid NOT NULL,
  sub_ledger_id        uuid NOT NULL,
  party_id             uuid NOT NULL,
  branch_id            uuid,                       -- branch-wise customer option
  credit_limit         app.amount CHECK (credit_limit >= 0),   -- warns only, never blocks (decided)
  credit_days          smallint CHECK (credit_days BETWEEN 0 AND 3650),
  salesperson_value_id uuid,
  default_segment_id   uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)     REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, salesperson_value_id) REFERENCES cfg.dimension_value (tenant_id, id),
  FOREIGN KEY (tenant_id, default_segment_id)   REFERENCES cfg.hierarchy_node (tenant_id, id)
);
SELECT app.make_mutable('cfg.customer');

CREATE TABLE cfg.vendor (
  tenant_id                uuid NOT NULL,
  sub_ledger_id            uuid NOT NULL,
  party_id                 uuid NOT NULL,
  payment_days             smallint CHECK (payment_days BETWEEN 0 AND 3650),
  default_withholding_class_id uuid,             -- FK added in 0007
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id)
);
SELECT app.make_mutable('cfg.vendor');

CREATE TABLE cfg.employee (
  tenant_id     uuid NOT NULL,
  sub_ledger_id uuid NOT NULL,
  party_id      uuid NOT NULL,
  employee_no   app.code NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  UNIQUE (tenant_id, employee_no),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id)
);
SELECT app.make_mutable('cfg.employee');

-- Edge 29: a customer row must sit on a Customer sub-ledger of the same party (and so on).
CREATE FUNCTION cfg.party_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE want text := upper(TG_TABLE_NAME); s record;
BEGIN
  SELECT t.code, sl.party_id INTO s
    FROM cfg.sub_ledger sl JOIN cfg.sub_ledger_type t ON (t.tenant_id, t.id) = (sl.tenant_id, sl.type_id)
   WHERE sl.tenant_id = NEW.tenant_id AND sl.id = NEW.sub_ledger_id;
  IF s.code <> want OR s.party_id <> NEW.party_id THEN
    RAISE EXCEPTION '% must sit on a % sub-ledger of the same party', TG_TABLE_NAME, want USING ERRCODE = 'BL041';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_role_guard BEFORE INSERT OR UPDATE ON cfg.customer FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
CREATE TRIGGER vendor_role_guard   BEFORE INSERT OR UPDATE ON cfg.vendor   FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
CREATE TRIGGER employee_role_guard BEFORE INSERT OR UPDATE ON cfg.employee FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
```

### 4.8 `0007_tax_services.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE tax.tax_type (
  tenant_id         uuid NOT NULL REFERENCES cfg.company,
  id                uuid NOT NULL,
  code              app.code NOT NULL,     -- VAT, LEVY, WITHHOLDING, or pack-defined
  label             app.label NOT NULL,    -- "WHT" in Sri Lanka, "TDS" in Nepal
  application_point text NOT NULL CHECK (application_point IN ('Document','Settlement')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('tax.tax_type');

CREATE TABLE tax.tax_code (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 64),
  name             app.label NOT NULL,
  print_label      app.label NOT NULL,
  tax_type_id      uuid NOT NULL,
  calc_order       smallint NOT NULL CHECK (calc_order BETWEEN 1 AND 99),
  is_compound      boolean NOT NULL DEFAULT false,
  is_exempt        boolean NOT NULL DEFAULT false,
  is_zero_rated    boolean NOT NULL DEFAULT false,
  is_recoverable   boolean NOT NULL DEFAULT true,     -- PR-13, FIN-3: input tax as asset or cost
  input_ledger_id  uuid,
  output_ledger_id uuid,
  active           boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (tenant_id, tax_type_id)      REFERENCES tax.tax_type (tenant_id, id),
  FOREIGN KEY (tenant_id, input_ledger_id)  REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, output_ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  CHECK (NOT (is_exempt AND is_zero_rated))
);
SELECT app.make_mutable('tax.tax_code');

CREATE FUNCTION tax.tax_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug <> OLD.slug THEN
    RAISE EXCEPTION 'a tax code slug never changes (PRD 3.7)' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_code_guard BEFORE UPDATE ON tax.tax_code FOR EACH ROW EXECUTE FUNCTION tax.tax_code_guard();

CREATE TABLE tax.tax_rate (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  tax_code_id     uuid NOT NULL,
  rate            app.pct NOT NULL,
  effective_from  date NOT NULL,
  effective_to    date,
  pack_version_id uuid REFERENCES tax.pack_version,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tax_code_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  EXCLUDE USING gist (tenant_id WITH =, tax_code_id WITH =,
                      daterange(effective_from, effective_to, '[]') WITH &&)
);

-- A rate row is fixed once written, except that an open-ended row may be closed (effective_to set)
-- when the next rate starts. Edge 31: closing it before a date that already has issued tax lines
-- on this rate would make those documents' rate "not effective on their date".
CREATE FUNCTION tax.tax_rate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (NEW.rate, NEW.effective_from, NEW.tax_code_id) IS DISTINCT FROM (OLD.rate, OLD.effective_from, OLD.tax_code_id)
     OR OLD.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'a tax rate row is fixed; add a new row with a new effective date' USING ERRCODE = 'BL001';
  END IF;
  IF EXISTS (SELECT 1 FROM doc.document_tax_line t
               JOIN doc.document d ON (d.tenant_id, d.id) = (t.tenant_id, t.document_id)
              WHERE t.tenant_id = OLD.tenant_id AND t.tax_rate_id = OLD.id
                AND d.status IN ('Issued','Reversed','Voided') AND d.document_date > NEW.effective_to) THEN
    RAISE EXCEPTION 'documents after % already use this rate', NEW.effective_to USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_rate_guard BEFORE UPDATE OR DELETE ON tax.tax_rate FOR EACH ROW EXECUTE FUNCTION tax.tax_rate_guard();

CREATE FUNCTION tax.rate_at(p_tenant uuid, p_tax_code uuid, p_date date) RETURNS tax.tax_rate
LANGUAGE sql STABLE AS $$
  SELECT * FROM tax.tax_rate
   WHERE tenant_id = p_tenant AND tax_code_id = p_tax_code
     AND daterange(effective_from, effective_to, '[]') @> p_date
$$;

CREATE TABLE tax.tax_category (
  tenant_id uuid NOT NULL REFERENCES cfg.company,
  id        uuid NOT NULL,
  code      app.code NOT NULL,     -- STANDARD, ZERO_RATED, EXEMPT, LEVY_LIABLE, WITHHOLDING_CLASS...
  name      app.label NOT NULL,
  active    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('tax.tax_category');

CREATE TABLE tax.party_rule (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  tax_code_id         uuid NOT NULL,
  registration_status text,
  residency           text,
  effect              text NOT NULL CHECK (effect IN ('Apply','Exempt','ZeroRate')),
  effective_from      date NOT NULL,
  effective_to        date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id)
);
SELECT app.make_effective_dated('tax.party_rule');

CREATE TABLE tax.threshold (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  tax_code_id    uuid NOT NULL,
  scope          text NOT NULL CHECK (scope IN ('Document','PartyPeriod')),
  period         text CHECK (period IN ('Month','FiscalYear')),
  amount         app.amount NOT NULL CHECK (amount >= 0),
  effective_from date NOT NULL,
  effective_to   date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK ((scope = 'PartyPeriod') = (period IS NOT NULL))
);
SELECT app.make_effective_dated('tax.threshold');

CREATE TABLE tax.withholding_class (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  code         app.code NOT NULL,
  tax_code_id  uuid NOT NULL,
  base_rule    text NOT NULL CHECK (base_rule IN ('Gross','NetOfVat','Pack')),
  threshold_id uuid,
  active       boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, tax_code_id)  REFERENCES tax.tax_code (tenant_id, id),
  FOREIGN KEY (tenant_id, threshold_id) REFERENCES tax.threshold (tenant_id, id)
);
SELECT app.make_mutable('tax.withholding_class');
ALTER TABLE cfg.vendor ADD FOREIGN KEY (tenant_id, default_withholding_class_id)
  REFERENCES tax.withholding_class (tenant_id, id);

CREATE TABLE cfg.service_type (
  tenant_id                uuid NOT NULL REFERENCES cfg.company,
  id                       uuid NOT NULL,
  code                     app.code NOT NULL,
  name                     app.label NOT NULL,
  description              app.note,
  default_income_ledger_id uuid,
  active                   boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, default_income_ledger_id) REFERENCES cfg.ledger (tenant_id, id)
);
CREATE UNIQUE INDEX service_type_code_uq ON cfg.service_type (tenant_id, upper(code));
SELECT app.make_mutable('cfg.service_type');

CREATE TABLE tax.service_type_tax_code (
  tenant_id       uuid NOT NULL,
  service_type_id uuid NOT NULL,
  tax_code_id     uuid NOT NULL,
  ord             smallint NOT NULL,
  PRIMARY KEY (tenant_id, service_type_id, tax_code_id),
  FOREIGN KEY (tenant_id, service_type_id) REFERENCES cfg.service_type (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id)     REFERENCES tax.tax_code (tenant_id, id),
  UNIQUE (tenant_id, service_type_id, ord) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE cfg.service (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  node_id                uuid NOT NULL,           -- DM-11: every service sits under a node
  branch_id              uuid,                    -- optional restriction (C-11)
  name                   app.label NOT NULL,
  description            app.note,
  type_id                uuid NOT NULL,
  unit                   text,
  default_rate           app.rate NOT NULL DEFAULT 0 CHECK (default_rate >= 0),  -- 0 = entered on the invoice
  tax_category_id        uuid,
  sales_ledger_id        uuid NOT NULL,
  sales_return_ledger_id uuid,
  purchase_ledger_id     uuid,
  withholding_class_id   uuid,
  is_deferrable          boolean NOT NULL DEFAULT false,
  active                 boolean NOT NULL DEFAULT true,
  search_text            text GENERATED ALWAYS AS (lower(name || ' ' || coalesce(description, ''))) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, node_id)   REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, type_id)   REFERENCES cfg.service_type (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_category_id) REFERENCES tax.tax_category (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_ledger_id)        REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_return_ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_ledger_id)     REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_class_id)   REFERENCES tax.withholding_class (tenant_id, id)
);
-- PRD 3.6: unique by name plus branch. Edge 32: with a plain UNIQUE, two services named "Freight"
-- with no branch would both be allowed, because NULL <> NULL. NULLS NOT DISTINCT closes that.
CREATE UNIQUE INDEX service_name_branch_uq ON cfg.service (tenant_id, lower(name), branch_id) NULLS NOT DISTINCT;
CREATE INDEX service_search_trgm ON cfg.service USING gin (search_text gin_trgm_ops);
CREATE INDEX service_node_ix ON cfg.service (tenant_id, node_id) WHERE active;
SELECT app.make_mutable('cfg.service');

-- The service's node must be at or below the segment level, else FR-GL-7 cannot be checked.
CREATE FUNCTION cfg.service_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'services are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cfg.hierarchy_node n
                   JOIN cfg.hierarchy_node seg ON seg.tenant_id = n.tenant_id AND n.path <@ seg.path
                   JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (seg.tenant_id, seg.level_id) AND l.is_segment_level
                  WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.node_id) THEN
    RAISE EXCEPTION 'a service must sit at or below a segment node' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.node_id <> OLD.node_id
     AND EXISTS (SELECT 1 FROM ledger.first_posting fp
                  WHERE fp.tenant_id = OLD.tenant_id AND fp.ref_kind = 'service' AND fp.ref_id = OLD.id) THEN
    RAISE EXCEPTION 'a posted service cannot move to another node' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.service
  FOR EACH ROW EXECUTE FUNCTION cfg.service_guard();

CREATE TABLE tax.service_tax_code (
  tenant_id   uuid NOT NULL,
  service_id  uuid NOT NULL,
  tax_code_id uuid NOT NULL,
  ord         smallint NOT NULL,
  PRIMARY KEY (tenant_id, service_id, tax_code_id),
  FOREIGN KEY (tenant_id, service_id)  REFERENCES cfg.service (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  UNIQUE (tenant_id, service_id, ord) DEFERRABLE INITIALLY DEFERRED
);
```

### 4.9 `0008_cfg_masters_numbering.sql`

```sql
SET lock_timeout = '5s';

CREATE TABLE cfg.bill_term (
  tenant_id   uuid NOT NULL REFERENCES cfg.company,
  id          uuid NOT NULL,
  code        app.code NOT NULL,
  name        app.label NOT NULL,
  level       text NOT NULL CHECK (level IN ('Line','Bill')),
  kind        text NOT NULL CHECK (kind IN ('Discount','Charge','Tax')),
  rate_source text NOT NULL DEFAULT 'None' CHECK (rate_source IN ('None','Service','TaxCode')),
  tax_code_id uuid,
  active      boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax.tax_code (tenant_id, id),
  CHECK ((rate_source = 'TaxCode') = (tax_code_id IS NOT NULL))
);
SELECT app.make_mutable('cfg.bill_term');

CREATE TABLE cfg.bill_term_sequence (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  doc_type     text NOT NULL,              -- FK added in 0009
  ord          smallint NOT NULL,
  bill_term_id uuid NOT NULL,
  ledger_id    uuid,
  sign         smallint NOT NULL CHECK (sign IN (1, -1)),
  base         text NOT NULL CHECK (base IN ('Basic','Taxable','Follow','Subtotal')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_term_id) REFERENCES cfg.bill_term (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)    REFERENCES cfg.ledger (tenant_id, id),
  -- Edge 33: drag-and-drop reorder swaps two ord values; an immediate UNIQUE would fail mid-swap.
  UNIQUE (tenant_id, doc_type, ord) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id, doc_type, bill_term_id)
);
SELECT app.make_mutable('cfg.bill_term_sequence');

-- PR-3: every discount or charge term carries a ledger, so it is visible in the books.
CREATE FUNCTION cfg.bill_term_sequence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ledger_id IS NULL AND EXISTS (SELECT 1 FROM cfg.bill_term t
       WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.bill_term_id AND t.kind IN ('Discount','Charge')) THEN
    RAISE EXCEPTION 'a discount or charge term needs a ledger (PR-3)' USING ERRCODE = 'BL041';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bill_term_sequence_guard BEFORE INSERT OR UPDATE ON cfg.bill_term_sequence
  FOR EACH ROW EXECUTE FUNCTION cfg.bill_term_sequence_guard();

CREATE TABLE cfg.payment_mode (
  tenant_id       uuid NOT NULL REFERENCES cfg.company,
  id              uuid NOT NULL,
  name            app.label NOT NULL,
  type            text NOT NULL,       -- Cash, Credit, Bank Transfer, Card, Mobile, Online, Gateway (configurable)
  channel         text,
  wallet          text,
  logo_object_key text,
  active          boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX payment_mode_name_uq ON cfg.payment_mode (tenant_id, lower(name));
SELECT app.make_mutable('cfg.payment_mode');

CREATE TABLE cfg.reason_code (
  tenant_id  uuid NOT NULL REFERENCES cfg.company,
  id         uuid NOT NULL,
  code       app.code NOT NULL,
  name       app.label NOT NULL,
  applies_to text[] NOT NULL CHECK (cardinality(applies_to) > 0 AND applies_to <@
               ARRAY['CREDIT_NOTE','DEBIT_NOTE','CHEQUE_BOUNCE','VOID','REVERSAL','PERIOD_REOPEN']),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app.make_mutable('cfg.reason_code');

CREATE TABLE cfg.document_template (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL,
  branch_id  uuid NOT NULL,
  doc_type   text NOT NULL,
  language   text NOT NULL CHECK (language IN ('en','si','ta','ne')),
  version    integer NOT NULL,
  object_key text NOT NULL,
  sha256     bytea NOT NULL CHECK (length(sha256) = 32),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, branch_id, doc_type, language, version),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES cfg.branch (tenant_id, id)
);
CREATE UNIQUE INDEX document_template_active_uq ON cfg.document_template (tenant_id, branch_id, doc_type, language) WHERE active;

-- Numbering (PRD 3.8, data model 9).
CREATE TABLE cfg.number_series (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  branch_id      uuid NOT NULL,
  fiscal_year_id uuid NOT NULL,
  doc_type       text NOT NULL,
  doc_subtype    text,
  -- Tokens: {PREFIX} {BRANCH} {YY} {YYYY} {MM} {MMM} {FY} {SEQ}. Sri Lanka: {YY}{MMM}_{BRANCH}_{SEQ}
  pattern        text NOT NULL CHECK (pattern LIKE '%{SEQ}%' AND pattern !~ '[[:space:]]'),
  padding        smallint NOT NULL DEFAULT 1 CHECK (padding BETWEEN 1 AND 12),
  restart_cycle  text NOT NULL CHECK (restart_cycle IN ('Never','Monthly','Yearly','FiscalYear')),
  max_length     smallint NOT NULL DEFAULT 40 CHECK (max_length BETWEEN 8 AND 64),
  active         boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)      REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, fiscal_year_id) REFERENCES cfg.fiscal_year (tenant_id, id),
  -- Edge 34: a monthly restart whose pattern has no month token produces the same number twice
  -- (first invoice of every month = "BR03_1"). The pattern must carry its cycle.
  CHECK (restart_cycle <> 'Monthly' OR pattern ~ '\{(MM|MMM)\}'),
  CHECK (restart_cycle <> 'Yearly'  OR pattern ~ '\{(YY|YYYY)\}'),
  CHECK (restart_cycle <> 'FiscalYear' OR pattern ~ '\{(FY|YY|YYYY)\}')
);
-- One active series per branch, year, type and subtype. NULLS NOT DISTINCT: Edge 32 again.
CREATE UNIQUE INDEX number_series_uq ON cfg.number_series
  (tenant_id, branch_id, fiscal_year_id, doc_type, doc_subtype) NULLS NOT DISTINCT WHERE active;
SELECT app.make_mutable('cfg.number_series');

CREATE TABLE cfg.number_counter (
  tenant_id  uuid NOT NULL,
  series_id  uuid NOT NULL,
  cycle_key  text NOT NULL,
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  PRIMARY KEY (tenant_id, series_id, cycle_key),
  FOREIGN KEY (tenant_id, series_id) REFERENCES cfg.number_series (tenant_id, id)
) WITH (fillfactor = 50, autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 1000);

-- Edge 35: changing a used series' pattern or padding would make old and new numbers collide or
-- break the gap check. Locked once any counter exists.
CREATE FUNCTION cfg.number_series_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     ((NEW.pattern, NEW.padding, NEW.restart_cycle, NEW.branch_id, NEW.fiscal_year_id, NEW.doc_type, NEW.doc_subtype)
      IS DISTINCT FROM
      (OLD.pattern, OLD.padding, OLD.restart_cycle, OLD.branch_id, OLD.fiscal_year_id, OLD.doc_type, OLD.doc_subtype))
  THEN
    IF EXISTS (SELECT 1 FROM cfg.number_counter c WHERE c.tenant_id = OLD.tenant_id AND c.series_id = OLD.id) THEN
      RAISE EXCEPTION 'a used number series cannot change; create a new series' USING ERRCODE = 'BL090';
    END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER number_series_guard BEFORE UPDATE OR DELETE ON cfg.number_series
  FOR EACH ROW EXECUTE FUNCTION cfg.number_series_guard();

-- Edge 36: "Monthly" means the company's monthly period, so Nepal restarts on Bikram Sambat months,
-- not Gregorian ones. Cycle keys come from the fiscal period, never from to_char(date, 'MM').
CREATE FUNCTION cfg.cycle_key(p_tenant uuid, p_series uuid, p_date date) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE s.restart_cycle
           WHEN 'Never'      THEN '-'
           WHEN 'FiscalYear' THEN fy.code
           WHEN 'Yearly'     THEN to_char(p_date, 'YYYY')
           WHEN 'Monthly'    THEN fy.code || '/' || lpad(p.period_no::text, 2, '0')
         END
    FROM cfg.number_series s
    JOIN cfg.fiscal_year fy ON (fy.tenant_id, fy.id) = (s.tenant_id, s.fiscal_year_id)
    LEFT JOIN cfg.fiscal_period p ON p.tenant_id = s.tenant_id
         AND daterange(p.start_date, p.end_date, '[]') @> p_date
   WHERE s.tenant_id = p_tenant AND s.id = p_series
$$;

CREATE FUNCTION cfg.format_number(p_tenant uuid, p_series uuid, p_date date, p_seq bigint) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE s record; out text;
BEGIN
  SELECT ns.pattern, ns.padding, ns.max_length, b.code AS branch_code, fy.code AS fy_code, c.bill_prefix
    INTO s
    FROM cfg.number_series ns
    JOIN cfg.branch b       ON (b.tenant_id, b.id)   = (ns.tenant_id, ns.branch_id)
    JOIN cfg.fiscal_year fy ON (fy.tenant_id, fy.id) = (ns.tenant_id, ns.fiscal_year_id)
    JOIN cfg.company c      ON c.tenant_id = ns.tenant_id
   WHERE ns.tenant_id = p_tenant AND ns.id = p_series;
  -- Edge 37: to_char(d, 'MON') is English and upper-case regardless of lc_time (only the TM prefix
  -- localises), so "OCT" never turns into a Sinhala or Tamil month name.
  out := replace(replace(replace(replace(replace(replace(replace(replace(s.pattern,
           '{PREFIX}', s.bill_prefix),
           '{BRANCH}', s.branch_code),
           '{YYYY}',   to_char(p_date, 'YYYY')),
           '{YY}',     to_char(p_date, 'YY')),
           '{MMM}',    to_char(p_date, 'MON')),
           '{MM}',     to_char(p_date, 'MM')),
           '{FY}',     s.fy_code),
           '{SEQ}',    lpad(p_seq::text, greatest(s.padding, length(p_seq::text)), '0'));
  IF length(out) > s.max_length THEN
    RAISE EXCEPTION 'number % is longer than % characters', out, s.max_length;
  END IF;
  RETURN out;
END $$;

-- Gap-free: the counter row lock is held until commit; any later failure rolls the counter back.
-- Called only from doc.issue_document and friends (no EXECUTE for app).
CREATE FUNCTION cfg.take_number(p_tenant uuid, p_series uuid, p_date date,
                                OUT number text, OUT seq bigint, OUT cycle_key text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  cycle_key := cfg.cycle_key(p_tenant, p_series, p_date);
  IF cycle_key IS NULL THEN
    RAISE EXCEPTION 'no fiscal period covers % for numbering', p_date USING ERRCODE = 'BL010';
  END IF;
  INSERT INTO cfg.number_counter (tenant_id, series_id, cycle_key, next_value)
  VALUES (p_tenant, p_series, take_number.cycle_key, 1)
  -- Edge 89: a column list here would clash with the OUT parameter named cycle_key
  -- ("column reference is ambiguous"); name the constraint instead.
  ON CONFLICT ON CONSTRAINT number_counter_pkey DO NOTHING;

  UPDATE cfg.number_counter c SET next_value = c.next_value + 1
   WHERE c.tenant_id = p_tenant AND c.series_id = p_series AND c.cycle_key = take_number.cycle_key
  RETURNING c.next_value - 1 INTO seq;

  number := cfg.format_number(p_tenant, p_series, p_date, seq);
END $$;
```

### 4.10 `0009_doc.sql`

```sql
SET lock_timeout = '5s';

-- Global reference: what each document type does. Seeded in 0018.
CREATE TABLE doc.document_type (
  code              text PRIMARY KEY,
  control_role      text REFERENCES cfg.ledger_role,     -- TRADE_RECEIVABLES / TRADE_PAYABLES
  control_side      char(1) CHECK (control_side IN ('D','C')),
  creates_open_item boolean NOT NULL DEFAULT false,
  reportable        boolean NOT NULL DEFAULT false,      -- sent to the tax authority
  numbered_by_series boolean NOT NULL DEFAULT true,
  CHECK ((control_role IS NULL) = (control_side IS NULL)),
  CHECK (NOT creates_open_item OR control_role IS NOT NULL)
);
CREATE TABLE doc.document_subtype (
  doc_type text NOT NULL REFERENCES doc.document_type,
  subtype  text NOT NULL,
  PRIMARY KEY (doc_type, subtype)
);
CREATE TABLE doc.document_type_status (
  doc_type text NOT NULL REFERENCES doc.document_type,
  status   text NOT NULL CHECK (status IN ('Draft','Submitted','Rejected','Discarded','Issued','Reversed','Voided')),
  PRIMARY KEY (doc_type, status)
);
CREATE TABLE doc.status_transition (
  doc_type    text NOT NULL,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (doc_type, from_status, to_status),
  FOREIGN KEY (doc_type, from_status) REFERENCES doc.document_type_status,
  FOREIGN KEY (doc_type, to_status)   REFERENCES doc.document_type_status
);

ALTER TABLE iam.approval_rule      ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;
ALTER TABLE cfg.bill_term_sequence ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;
ALTER TABLE cfg.number_series      ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;
ALTER TABLE cfg.document_template  ADD FOREIGN KEY (doc_type) REFERENCES doc.document_type;

CREATE TABLE doc.document (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  doc_type             text NOT NULL,
  doc_subtype          text,
  status               text NOT NULL DEFAULT 'Draft',
  -- First day of the month the document was created: partition key of its lines. Never changes.
  doc_month            date NOT NULL DEFAULT date_trunc('month', now())::date
                       CHECK (doc_month = date_trunc('month', doc_month)::date),
  number               text,
  number_series_id     uuid,
  number_seq           bigint,
  number_cycle_key     text,                         -- for the nightly gap check
  document_date        date NOT NULL,
  posting_date         date NOT NULL,
  branch_id            uuid NOT NULL,
  segment_id           uuid NOT NULL,
  sub_ledger_id        uuid,                         -- customer or vendor on the header
  cash_bank_ledger_id  uuid,
  ref_document_id      uuid,                         -- credit/debit note: original; reversal/void: original
  due_date             date,
  date_of_supply       date,
  place_of_supply      text,
  supplier_invoice_no  text,
  -- Edge 38: "INV-001", "inv 001 " and "INV001" from the same vendor are one bill (PRD 4.8 acceptance).
  supplier_invoice_norm text GENERATED ALWAYS AS (
                         nullif(upper(regexp_replace(supplier_invoice_no, '[^0-9A-Za-z]', '', 'g')), '')) STORED,
  payment_mode_id      uuid,
  external_reference   text CHECK (length(external_reference) <= 100),
  narration            app.note,
  price_includes_tax   boolean NOT NULL DEFAULT false,
  sscl_removed         boolean NOT NULL DEFAULT false,         -- PRD 3.7: removes only SSCL
  fx_reference_currency char(3),
  fx_reference_amount  app.rate,
  fx_reference_rate    app.rate,
  net_total            app.amount NOT NULL DEFAULT 0 CHECK (net_total >= 0),
  tax_total            app.amount NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  terms_total          app.amount NOT NULL DEFAULT 0,          -- discounts negative, charges positive
  rounding_amount      app.amount NOT NULL DEFAULT 0 CHECK (abs(rounding_amount) < 100),
  -- For receipts and payments: the amount settled on the party, withholding included.
  gross_total          app.amount NOT NULL DEFAULT 0 CHECK (gross_total >= 0),
  reason_code_id       uuid,
  void_allowed         boolean,
  system_generated     boolean NOT NULL DEFAULT false,
  pdf_object_key       text,
  pdf_sha256           bytea CHECK (pdf_sha256 IS NULL OR length(pdf_sha256) = 32),
  issued_at            timestamptz,
  issued_by            uuid,
  idempotency_key      text,
  search_key           text GENERATED ALWAYS AS (lower(
                         coalesce(number, '') || ' ' || coalesce(external_reference, '') || ' ' ||
                         coalesce(supplier_invoice_no, ''))) STORED,
  search_vector        tsvector GENERATED ALWAYS AS (
                         to_tsvector('simple', coalesce(narration, '') || ' ' || coalesce(external_reference, ''))) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (doc_type, status)      REFERENCES doc.document_type_status,  -- invoices cannot be Reversed (C-13)
  FOREIGN KEY (doc_type, doc_subtype) REFERENCES doc.document_subtype,
  FOREIGN KEY (tenant_id, branch_id)  REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_bank_ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, ref_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, number_series_id) REFERENCES cfg.number_series (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_mode_id) REFERENCES cfg.payment_mode (tenant_id, id),
  FOREIGN KEY (tenant_id, reason_code_id) REFERENCES cfg.reason_code (tenant_id, id),
  CHECK ((status IN ('Draft','Submitted','Rejected','Discarded')) = (number IS NULL)),
  CHECK ((number IS NULL) = (issued_at IS NULL)),
  CHECK ((number IS NULL) = (number_seq IS NULL)),          -- historic numbers live in external_reference (DM-13)
  CHECK (posting_date = document_date),               -- MVP rule (posting rules 1.1); drop when a pack needs it
  CHECK (due_date IS NULL OR due_date >= document_date),
  CHECK (num_nulls(fx_reference_currency, fx_reference_amount, fx_reference_rate) IN (0, 3)),
  CHECK (ref_document_id IS DISTINCT FROM id),
  -- Edge 39: header totals must add up; a client that sends inconsistent totals is refused even on a draft.
  CHECK (gross_total = net_total + tax_total + terms_total + rounding_amount
         OR doc_type IN ('RECEIPT','PAYMENT','JOURNAL','CONTRA','REVERSAL','VOID','POST_DIFFERENCE',
                         'DEFERRAL_RELEASE','YEAR_END_CLOSE','OPENING_BALANCE','WITHHOLDING_REMITTANCE'))
);
```

```sql
-- Fetch and list (keyset paging: WHERE (document_date, id) < ($last_date, $last_id) ORDER BY ... LIMIT 50)
CREATE INDEX document_list_ix    ON doc.document (tenant_id, doc_type, document_date DESC, id DESC);
CREATE INDEX document_party_ix   ON doc.document (tenant_id, sub_ledger_id, document_date DESC) WHERE sub_ledger_id IS NOT NULL;
CREATE INDEX document_segment_ix ON doc.document (tenant_id, segment_id, document_date);
CREATE INDEX document_ref_ix     ON doc.document (tenant_id, ref_document_id) WHERE ref_document_id IS NOT NULL;
-- Amount search (users and the bank matcher look documents up by amount)
CREATE INDEX document_amount_ix  ON doc.document (tenant_id, gross_total, document_date) WHERE status = 'Issued';
-- Work queues: drafts, submitted, rejected. Small however large the table gets.
CREATE INDEX document_queue_ix   ON doc.document (tenant_id, doc_type, updated_at DESC)
  WHERE status IN ('Draft','Submitted','Rejected');
-- Search
CREATE INDEX document_search_trgm ON doc.document USING gin (search_key gin_trgm_ops);
CREATE INDEX document_search_fts  ON doc.document USING gin (search_vector);
-- Uniqueness
CREATE UNIQUE INDEX document_number_uq ON doc.document (tenant_id, doc_type, number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX document_series_seq_uq ON doc.document (tenant_id, number_series_id, number_cycle_key, number_seq)
  WHERE number_seq IS NOT NULL;
CREATE UNIQUE INDEX document_supplier_invoice_uq ON doc.document (tenant_id, sub_ledger_id, supplier_invoice_norm)
  WHERE doc_type = 'PURCHASE_INVOICE' AND status NOT IN ('Discarded','Rejected');
-- Edge 40: a retried API create with the same idempotency key must not make a second draft,
-- even if the idempotency row was purged (keys kept 7 days, DM-9).
CREATE UNIQUE INDEX document_idempotency_uq ON doc.document (tenant_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
SELECT app.make_mutable('doc.document');

ALTER TABLE iam.approval_request ADD FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id);

-- Header guard: insert as Draft only; status only through functions; frozen after issue.
CREATE FUNCTION doc.document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed constant text[] := ARRAY['status','updated_at','updated_by','row_version',
                                   'pdf_object_key','pdf_sha256','search_key','search_vector'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents are never deleted; discard the draft' USING ERRCODE = 'BL030';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'Draft' OR NEW.number IS NOT NULL OR NEW.issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'documents are created as drafts' USING ERRCODE = 'BL030';
    END IF;
    IF NEW.system_generated AND current_user <> 'ledger_owner' THEN
      RAISE EXCEPTION 'only document functions create system documents' USING ERRCODE = 'BL030';
    END IF;
    IF NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id) THEN
      RAISE EXCEPTION 'segment must be a node at the segment level' USING ERRCODE = 'BL040';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF current_user <> 'ledger_owner' THEN
      RAISE EXCEPTION 'status changes only through document functions' USING ERRCODE = 'BL031';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM doc.status_transition
                    WHERE doc_type = OLD.doc_type AND from_status = OLD.status AND to_status = NEW.status) THEN
      RAISE EXCEPTION '% cannot go from % to %', OLD.doc_type, OLD.status, NEW.status USING ERRCODE = 'BL031';
    END IF;
  END IF;

  IF OLD.status IN ('Issued','Reversed','Voided') THEN
    IF (to_jsonb(NEW) - allowed) <> (to_jsonb(OLD) - allowed) THEN
      RAISE EXCEPTION 'issued document % cannot be changed', OLD.id USING ERRCODE = 'BL030';
    END IF;
    IF (NEW.pdf_object_key, NEW.pdf_sha256) IS DISTINCT FROM (OLD.pdf_object_key, OLD.pdf_sha256)
       AND (current_user <> 'ledger_owner' OR OLD.pdf_sha256 IS NOT NULL) THEN
      RAISE EXCEPTION 'the PDF hash is set once, by doc.set_pdf' USING ERRCODE = 'BL030';
    END IF;
  ELSIF OLD.status IN ('Discarded') OR (OLD.status = 'Submitted' AND current_user <> 'ledger_owner') THEN
    -- Edge 41: editing a submitted document while the approver reviews it would approve something unseen.
    RAISE EXCEPTION '% documents cannot be edited', OLD.status USING ERRCODE = 'BL030';
  ELSIF current_user <> 'ledger_owner' AND
        (NEW.number, NEW.number_seq, NEW.issued_at, NEW.void_allowed, NEW.system_generated, NEW.doc_type, NEW.doc_month)
        IS DISTINCT FROM
        (OLD.number, OLD.number_seq, OLD.issued_at, OLD.void_allowed, OLD.system_generated, OLD.doc_type, OLD.doc_month) THEN
    RAISE EXCEPTION 'these fields are set only at issue' USING ERRCODE = 'BL030';
  END IF;

  IF NEW.segment_id IS DISTINCT FROM OLD.segment_id
     AND NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id) THEN
    RAISE EXCEPTION 'segment must be a node at the segment level' USING ERRCODE = 'BL040';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document
  FOR EACH ROW EXECUTE FUNCTION doc.document_guard();

-- Lines, partitioned by doc_month (data model 20).
CREATE TABLE doc.document_line (
  tenant_id        uuid NOT NULL,
  doc_month        date NOT NULL,
  id               uuid NOT NULL,
  document_id      uuid NOT NULL,
  line_no          smallint NOT NULL CHECK (line_no BETWEEN 1 AND 9999),
  service_id       uuid,
  ledger_id        uuid,                     -- journals, purchase lines
  sub_ledger_id    uuid,
  description      app.note,
  quantity         app.qty,
  rate             app.rate CHECK (rate >= 0),
  discount         app.amount NOT NULL DEFAULT 0 CHECK (discount >= 0),
  net_amount       app.amount CHECK (net_amount >= 0),
  is_deferred      boolean NOT NULL DEFAULT false,
  service_start    date,
  service_end      date,
  capitalise       boolean NOT NULL DEFAULT false,
  side             char(1) CHECK (side IN ('D','C')),
  amount           app.amount CHECK (amount > 0),
  ref_line_month   date,                     -- credit/debit note: the original line
  ref_line_id      uuid,
  PRIMARY KEY (tenant_id, doc_month, id),
  UNIQUE (tenant_id, doc_month, document_id, line_no),
  FOREIGN KEY (tenant_id, document_id)   REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id)    REFERENCES cfg.service (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)     REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, ref_line_month, ref_line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  CHECK ((side IS NULL) = (amount IS NULL)),                       -- journal lines: side + positive amount (PR-21)
  CHECK (side IS NOT NULL OR (quantity > 0 AND net_amount IS NOT NULL)),
  CHECK (discount <= coalesce(quantity * rate, discount)),
  CHECK (NOT is_deferred OR (service_start IS NOT NULL AND service_end >= service_start)),
  CHECK ((ref_line_month IS NULL) = (ref_line_id IS NULL))
) PARTITION BY RANGE (doc_month);
CREATE INDEX document_line_doc_ix ON doc.document_line (tenant_id, document_id);
CREATE INDEX document_line_ref_ix ON doc.document_line (tenant_id, ref_line_id) WHERE ref_line_id IS NOT NULL;

CREATE TABLE doc.document_line_dimension (
  tenant_id          uuid NOT NULL,
  doc_month          date NOT NULL,
  line_id            uuid NOT NULL,
  document_id        uuid NOT NULL,          -- denormalised for the draft guard
  dimension_id       uuid NOT NULL,
  dimension_value_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, doc_month, line_id, dimension_id),     -- one value per dimension per line
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  FOREIGN KEY (tenant_id, dimension_id, dimension_value_id) REFERENCES cfg.dimension_value (tenant_id, dimension_id, id)
) PARTITION BY RANGE (doc_month);

CREATE TABLE doc.document_tax_line (
  tenant_id       uuid NOT NULL,
  doc_month       date NOT NULL,
  id              uuid NOT NULL,
  document_id     uuid NOT NULL,
  line_id         uuid,                       -- NULL = document-level tax
  tax_code_id     uuid NOT NULL,
  tax_rate_id     uuid NOT NULL,
  pack_version_id uuid REFERENCES tax.pack_version,
  calc_order      smallint NOT NULL,
  base            app.amount NOT NULL CHECK (base >= 0),
  rate            app.pct NOT NULL,
  amount          app.amount NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, doc_month, id),
  -- Edge 32: one row per tax code per line, and only one document-level row per code.
  UNIQUE NULLS NOT DISTINCT (tenant_id, doc_month, document_id, line_id, tax_code_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  -- Edge 42: the rate row must belong to the tax code named on the line.
  FOREIGN KEY (tenant_id, tax_code_id, tax_rate_id) REFERENCES tax.tax_rate (tenant_id, tax_code_id, id)
) PARTITION BY RANGE (doc_month);
CREATE INDEX document_tax_line_doc_ix ON doc.document_tax_line (tenant_id, document_id);
CREATE INDEX document_tax_line_rate_ix ON doc.document_tax_line (tenant_id, tax_rate_id);

CREATE TABLE doc.document_term (
  tenant_id    uuid NOT NULL,
  doc_month    date NOT NULL,
  document_id  uuid NOT NULL,
  ord          smallint NOT NULL,
  bill_term_id uuid NOT NULL,
  line_id      uuid,
  base         text NOT NULL CHECK (base IN ('Basic','Taxable','Follow','Subtotal')),
  sign         smallint NOT NULL CHECK (sign IN (1, -1)),
  ledger_id    uuid,
  rate         app.rate,
  amount       app.amount NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (tenant_id, doc_month, document_id, ord),
  FOREIGN KEY (tenant_id, document_id)  REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_term_id) REFERENCES cfg.bill_term (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)    REFERENCES cfg.ledger (tenant_id, id)
) PARTITION BY RANGE (doc_month);

CREATE TABLE doc.document_link (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL,
  from_document_id uuid NOT NULL,
  to_document_id   uuid NOT NULL,
  link_type        text NOT NULL CHECK (link_type IN
                     ('CREDITS','ATTACHED_JOURNAL','REVERSES','VOIDS','POST_DIFFERENCE_FOR','BOUNCE_OF','ALLOCATION_BATCH')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, from_document_id, to_document_id, link_type),
  FOREIGN KEY (tenant_id, from_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, to_document_id)   REFERENCES doc.document (tenant_id, id),
  CHECK (from_document_id <> to_document_id)
);
CREATE INDEX document_link_to_ix ON doc.document_link (tenant_id, to_document_id, link_type);
-- An invoice has at most one attached journal, and a journal is attached to at most one invoice.
CREATE UNIQUE INDEX document_link_attached_uq ON doc.document_link (tenant_id, to_document_id)
  WHERE link_type = 'ATTACHED_JOURNAL';
SELECT app.make_insert_only('doc.document_link');

CREATE TABLE doc.linked_journal_decision (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL,
  journal_id            uuid NOT NULL,
  status                text NOT NULL CHECK (status IN ('Pending','Reversed','Kept')),
  raised_by_document_id uuid,
  reversal_document_id  uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, raised_by_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_document_id)  REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Reversed') = (reversal_document_id IS NOT NULL))
);
CREATE INDEX linked_journal_decision_ix ON doc.linked_journal_decision (tenant_id, journal_id, created_at DESC);
SELECT app.make_insert_only('doc.linked_journal_decision');
-- Current state = latest row: SELECT DISTINCT ON (journal_id) ... ORDER BY journal_id, created_at DESC.

CREATE TABLE doc.journal_template (
  tenant_id  uuid NOT NULL REFERENCES cfg.company,
  id         uuid NOT NULL,
  name       app.label NOT NULL,
  segment_id uuid,
  lines      jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),   -- pre-fills a draft only; never posted
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id)
);
SELECT app.make_mutable('doc.journal_template');

-- Child rows change only while the document is editable.
-- Edge 43: without the row lock, a line inserted while doc.issue_document runs could read the
-- header as Draft and land on an issued document. FOR KEY SHARE waits for the issue's FOR UPDATE,
-- then re-reads the committed status and refuses.
CREATE FUNCTION doc.child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; s text;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.document_id, NEW.doc_month) IS DISTINCT FROM (OLD.tenant_id, OLD.document_id, OLD.doc_month) THEN
    RAISE EXCEPTION 'a line cannot move to another document' USING ERRCODE = 'BL030';
  END IF;
  SELECT status INTO s FROM doc.document WHERE tenant_id = r.tenant_id AND id = r.document_id FOR KEY SHARE;
  IF s NOT IN ('Draft','Rejected') AND current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'lines of a % document cannot change', s USING ERRCODE = 'BL030';
  END IF;
  IF s IN ('Issued','Reversed','Voided') THEN
    RAISE EXCEPTION 'lines of an issued document never change' USING ERRCODE = 'BL030';
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_line
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_line_dimension
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_tax_line
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();
CREATE TRIGGER child_guard BEFORE INSERT OR UPDATE OR DELETE ON doc.document_term
  FOR EACH ROW EXECUTE FUNCTION doc.child_guard();

-- One definition of "is this line valid", used by the row trigger and again at issue (data model 8.4).
CREATE FUNCTION doc.line_problem(p_tenant uuid, p_doc_month date, p_line uuid) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE l doc.document_line; d doc.document; g cfg.ledger; seg_path ltree; o record;
BEGIN
  SELECT * INTO l FROM doc.document_line WHERE tenant_id = p_tenant AND doc_month = p_doc_month AND id = p_line;
  IF NOT FOUND THEN RETURN NULL; END IF;                       -- deleted in the same statement
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = l.document_id;
  SELECT path INTO seg_path FROM cfg.hierarchy_node WHERE tenant_id = p_tenant AND id = d.segment_id;

  IF l.service_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM cfg.service s JOIN cfg.hierarchy_node n ON (n.tenant_id, n.id) = (s.tenant_id, s.node_id)
        WHERE s.tenant_id = p_tenant AND s.id = l.service_id AND s.active
          AND n.path <@ seg_path AND (s.branch_id IS NULL OR s.branch_id = d.branch_id)) THEN
    RETURN format('line %s: service is inactive, outside segment, or restricted to another branch (FR-GL-7)', l.line_no);
  END IF;

  IF l.ledger_id IS NOT NULL THEN
    SELECT * INTO g FROM cfg.ledger WHERE tenant_id = p_tenant AND id = l.ledger_id;
    IF NOT g.active THEN RETURN format('line %s: ledger %s is inactive', l.line_no, g.code); END IF;
    IF (g.sub_ledger_type_id IS NULL) <> (l.sub_ledger_id IS NULL) THEN
      RETURN format('line %s: ledger %s %s a sub-ledger (FR-GL-5)', l.line_no, g.code,
                    CASE WHEN g.sub_ledger_type_id IS NULL THEN 'takes no' ELSE 'needs' END);
    END IF;
    IF l.sub_ledger_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cfg.sub_ledger sl
         WHERE sl.tenant_id = p_tenant AND sl.id = l.sub_ledger_id AND sl.type_id = g.sub_ledger_type_id AND sl.active) THEN
      RETURN format('line %s: sub-ledger is inactive or of the wrong type', l.line_no);
    END IF;
    IF d.doc_type = 'JOURNAL' AND NOT d.system_generated AND NOT g.manual_posting_allowed THEN
      RETURN format('line %s: ledger %s is closed to manual journals (PR-20)', l.line_no, g.code);
    END IF;
  END IF;

  IF l.ref_line_id IS NOT NULL THEN
    SELECT ol.quantity, ol.net_amount, od.id AS doc_id INTO o
      FROM doc.document_line ol JOIN doc.document od ON (od.tenant_id, od.id) = (ol.tenant_id, ol.document_id)
     WHERE ol.tenant_id = p_tenant AND ol.doc_month = l.ref_line_month AND ol.id = l.ref_line_id;
    IF o.doc_id IS DISTINCT FROM d.ref_document_id THEN
      RETURN format('line %s: referenced line is not on the original document', l.line_no);
    END IF;
    -- Edge 44: several partial returns of one line must not add up to more than was sold.
    IF (SELECT coalesce(sum(cl.quantity), 0) + l.quantity
          FROM doc.document_line cl JOIN doc.document cd ON (cd.tenant_id, cd.id) = (cl.tenant_id, cl.document_id)
         WHERE cl.tenant_id = p_tenant AND cl.ref_line_id = l.ref_line_id AND cl.id <> l.id
           AND cd.status = 'Issued') > o.quantity THEN
      RETURN format('line %s: returns would exceed the original quantity', l.line_no);
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM doc.document_line_dimension ld
               JOIN cfg.dimension_value v ON (v.tenant_id, v.id) = (ld.tenant_id, ld.dimension_value_id)
              WHERE ld.tenant_id = p_tenant AND ld.doc_month = p_doc_month AND ld.line_id = p_line
                AND (NOT v.active OR (v.segment_id IS NOT NULL AND v.segment_id <> d.segment_id))) THEN
    RETURN format('line %s: a dimension value is inactive or belongs to another segment (FR-GL-7)', l.line_no);
  END IF;
  RETURN NULL;
END $$;

-- Edge 90: on a partitioned table the trigger fires with TG_TABLE_NAME = the partition
-- (document_line_202612), never the parent. The line-id column is passed as a trigger argument.
CREATE FUNCTION doc.line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  msg := doc.line_problem(NEW.tenant_id, NEW.doc_month, (to_jsonb(NEW) ->> TG_ARGV[0])::uuid);
  IF msg IS NOT NULL THEN RAISE EXCEPTION '%', msg USING ERRCODE = 'BL040'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER line_check AFTER INSERT OR UPDATE ON doc.document_line
  FOR EACH ROW EXECUTE FUNCTION doc.line_check('id');
CREATE TRIGGER line_check AFTER INSERT OR UPDATE ON doc.document_line_dimension
  FOR EACH ROW EXECUTE FUNCTION doc.line_check('line_id');

CREATE FUNCTION doc.assert_lines_valid(p_tenant uuid, p_document uuid) RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE r record; msg text; d doc.document;
BEGIN
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = p_document;
  FOR r IN SELECT doc_month, id FROM doc.document_line
            WHERE tenant_id = p_tenant AND doc_month = d.doc_month AND document_id = p_document LOOP
    msg := doc.line_problem(p_tenant, r.doc_month, r.id);
    IF msg IS NOT NULL THEN RAISE EXCEPTION '%', msg USING ERRCODE = 'BL040'; END IF;
  END LOOP;
  -- Required dimensions (cfg.dimension.required_on_lines) on every line that has a service or ledger.
  IF EXISTS (SELECT 1 FROM doc.document_line l CROSS JOIN cfg.dimension dm
              WHERE l.tenant_id = p_tenant AND l.doc_month = d.doc_month AND l.document_id = p_document
                AND dm.tenant_id = p_tenant AND dm.required_on_lines AND dm.active
                AND NOT EXISTS (SELECT 1 FROM doc.document_line_dimension x
                                 WHERE x.tenant_id = p_tenant AND x.doc_month = l.doc_month
                                   AND x.line_id = l.id AND x.dimension_id = dm.id)) THEN
    RAISE EXCEPTION 'a required dimension is missing on a line' USING ERRCODE = 'BL040';
  END IF;
END $$;

-- Edge 45: changing the header's segment or branch after lines exist must re-check every line.
CREATE FUNCTION doc.header_recheck() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM doc.assert_lines_valid(NEW.tenant_id, NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER header_recheck AFTER UPDATE OF segment_id, branch_id, ref_document_id ON doc.document
  FOR EACH ROW WHEN (OLD.status IN ('Draft','Rejected')) EXECUTE FUNCTION doc.header_recheck();

-- No self-approval (Technical Plan 10). Edge 46: the "maker" is the creator and the last editor;
-- someone who edits a colleague's draft and then approves it has approved their own work.
-- And one person may not decide two levels of the same request.
CREATE FUNCTION iam.approval_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r iam.approval_request; d record; p record;
BEGIN
  SELECT * INTO r FROM iam.approval_request WHERE tenant_id = NEW.tenant_id AND id = NEW.request_id FOR UPDATE;
  IF r.status <> 'Pending' OR NEW.level <> r.current_level THEN
    RAISE EXCEPTION 'request is not waiting for level %', NEW.level USING ERRCODE = 'BL071';
  END IF;
  SELECT kind, active INTO p FROM iam.principal WHERE tenant_id = NEW.tenant_id AND id = NEW.principal_id;
  IF p.kind = 'System' OR NOT p.active THEN
    RAISE EXCEPTION 'this principal cannot approve' USING ERRCODE = 'BL070';
  END IF;
  IF NEW.principal_id = r.requested_by THEN
    RAISE EXCEPTION 'self-approval is not allowed' USING ERRCODE = 'BL070';
  END IF;
  IF r.document_id IS NOT NULL THEN
    SELECT created_by, updated_by, row_version INTO d FROM doc.document WHERE tenant_id = r.tenant_id AND id = r.document_id;
    IF NEW.principal_id IN (d.created_by, d.updated_by) THEN
      RAISE EXCEPTION 'self-approval is not allowed' USING ERRCODE = 'BL070';
    END IF;
    IF d.row_version <> r.document_row_version THEN
      RAISE EXCEPTION 'the document changed after it was submitted' USING ERRCODE = 'BL071';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM iam.approval_action a
              WHERE a.tenant_id = NEW.tenant_id AND a.request_id = NEW.request_id AND a.principal_id = NEW.principal_id) THEN
    RAISE EXCEPTION 'one person cannot decide two levels of the same request' USING ERRCODE = 'BL070';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_action_guard BEFORE INSERT ON iam.approval_action
  FOR EACH ROW EXECUTE FUNCTION iam.approval_action_guard();
```

### 4.11 `0010_ledger.sql`

```sql
SET lock_timeout = '5s';

-- Every master that ever posted, so guards never scan the ledger (replaces data model's posted_node).
CREATE TABLE ledger.first_posting (
  tenant_id       uuid NOT NULL,
  ref_kind        text NOT NULL CHECK (ref_kind IN ('ledger','sub_ledger','node','branch','service','dimension_value')),
  ref_id          uuid NOT NULL,
  node_path       ltree,                        -- for 'node' (subtree guard)
  first_posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, ref_kind, ref_id),
  CHECK ((ref_kind = 'node') = (node_path IS NOT NULL))
);
CREATE INDEX first_posting_node_gist ON ledger.first_posting USING gist (node_path) WHERE ref_kind = 'node';
SELECT app.make_insert_only('ledger.first_posting');

CREATE TABLE ledger.voucher (
  tenant_id          uuid NOT NULL,
  id                 uuid NOT NULL,
  document_id        uuid NOT NULL,
  posting_date       date NOT NULL,
  period_id          uuid NOT NULL,
  branch_id          uuid NOT NULL,
  segment_id         uuid NOT NULL,
  voucher_kind       text NOT NULL CHECK (voucher_kind IN ('Normal','Reversal','Void')),
  reverses_voucher_id uuid,
  line_count         integer NOT NULL CHECK (line_count >= 2),
  total_debit        app.total NOT NULL,
  total_credit       app.total NOT NULL,
  created_xid        xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id),                       -- one voucher per document
  UNIQUE (tenant_id, reverses_voucher_id),               -- reversed or voided at most once
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id)   REFERENCES cfg.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)   REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id)  REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_voucher_id) REFERENCES ledger.voucher (tenant_id, id),
  CHECK ((voucher_kind = 'Normal') = (reverses_voucher_id IS NULL)),
  CHECK (total_debit = total_credit AND total_debit > 0)
);
CREATE INDEX voucher_date_ix ON ledger.voucher (tenant_id, posting_date, id);      -- day book
SELECT app.make_insert_only('ledger.voucher');

CREATE TABLE ledger.voucher_line (
  tenant_id        uuid NOT NULL,
  posting_date     date NOT NULL,
  voucher_id       uuid NOT NULL,
  line_no          smallint NOT NULL CHECK (line_no BETWEEN 1 AND 9999),
  ledger_id        uuid NOT NULL,
  sub_ledger_id    uuid,
  branch_id        uuid NOT NULL,
  segment_id       uuid NOT NULL,
  debit            app.amount NOT NULL DEFAULT 0,
  credit           app.amount NOT NULL DEFAULT 0,
  source_doc_month date,
  source_line_id   uuid,
  narration        text CHECK (length(narration) <= 500),
  -- No id column: (voucher, line_no) is the natural key and doubles as the drill-down index (section 9).
  PRIMARY KEY (tenant_id, posting_date, voucher_id, line_no),
  FOREIGN KEY (tenant_id, voucher_id)    REFERENCES ledger.voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)     REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  CHECK (debit >= 0 AND credit >= 0),
  CHECK ((debit = 0) <> (credit = 0))                    -- exactly one side, non-zero
) PARTITION BY RANGE (posting_date);
-- General ledger, sub-ledger report, statements, cash and bank book: index-only on one partition.
CREATE INDEX voucher_line_ledger_ix ON ledger.voucher_line
  (tenant_id, ledger_id, sub_ledger_id, posting_date) INCLUDE (debit, credit, voucher_id);
CREATE INDEX voucher_line_segment_ix ON ledger.voucher_line (tenant_id, segment_id, posting_date);
-- Branch and segment are FK-checked on the header; the line trigger proves lines equal the header,
-- so the lines skip two FK lookups each on the hottest insert path.

CREATE TABLE ledger.voucher_line_dimension (
  tenant_id          uuid NOT NULL,
  posting_date       date NOT NULL,
  voucher_id         uuid NOT NULL,
  line_no            smallint NOT NULL,
  dimension_id       uuid NOT NULL,
  dimension_value_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, posting_date, voucher_id, line_no, dimension_id),
  FOREIGN KEY (tenant_id, posting_date, voucher_id, line_no)
    REFERENCES ledger.voucher_line (tenant_id, posting_date, voucher_id, line_no),
  FOREIGN KEY (tenant_id, dimension_id, dimension_value_id)
    REFERENCES cfg.dimension_value (tenant_id, dimension_id, id)
) PARTITION BY RANGE (posting_date);
CREATE INDEX voucher_line_dimension_value_ix ON ledger.voucher_line_dimension
  (tenant_id, dimension_value_id, posting_date);

-- Lines only into a voucher created in this transaction, matching its header (data model 10.2, 10.3).
CREATE FUNCTION ledger.voucher_line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v ledger.voucher; g record;
BEGIN
  SELECT * INTO v FROM ledger.voucher WHERE tenant_id = NEW.tenant_id AND id = NEW.voucher_id;
  IF v.created_xid <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'lines can only be added to a voucher created in the same transaction' USING ERRCODE = 'BL001';
  END IF;
  IF (NEW.posting_date, NEW.branch_id, NEW.segment_id) IS DISTINCT FROM (v.posting_date, v.branch_id, v.segment_id) THEN
    RAISE EXCEPTION 'line date, branch and segment must equal the voucher header (FR-GL-4)' USING ERRCODE = 'BL040';
  END IF;
  SELECT l.active, l.sub_ledger_type_id, sl.type_id AS sl_type, sl.active AS sl_active INTO g
    FROM cfg.ledger l LEFT JOIN cfg.sub_ledger sl ON (sl.tenant_id, sl.id) = (NEW.tenant_id, NEW.sub_ledger_id)
   WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.ledger_id;
  IF NOT g.active AND v.voucher_kind = 'Normal' THEN       -- Edge 55: reversals mirror history
    RAISE EXCEPTION 'ledger % is inactive', NEW.ledger_id USING ERRCODE = 'BL042';
  END IF;
  IF g.sub_ledger_type_id IS DISTINCT FROM g.sl_type THEN
    RAISE EXCEPTION 'sub-ledger missing, not allowed, or of the wrong type (FR-GL-5)' USING ERRCODE = 'BL041';
  END IF;
  IF NEW.sub_ledger_id IS NOT NULL AND NOT g.sl_active AND v.voucher_kind = 'Normal' THEN
    -- Reversals mirror history, so they may name a sub-ledger deactivated since.
    RAISE EXCEPTION 'sub-ledger is inactive' USING ERRCODE = 'BL042';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_line_check BEFORE INSERT ON ledger.voucher_line
  FOR EACH ROW EXECUTE FUNCTION ledger.voucher_line_check();
```

**Edge 55.** A reversal of an old voucher can hit a ledger or sub-ledger deactivated since. The active checks above apply to `Normal` vouchers only, so a reversal always mirrors exactly (MG-10).

```sql
CREATE FUNCTION ledger.voucher_line_dimension_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cfg.dimension_value dv JOIN ledger.voucher v
                ON v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id
              WHERE dv.tenant_id = NEW.tenant_id AND dv.id = NEW.dimension_value_id
                AND dv.segment_id IS NOT NULL AND dv.segment_id <> v.segment_id) THEN
    RAISE EXCEPTION 'dimension value belongs to another segment (FR-GL-7)' USING ERRCODE = 'BL040';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_line_dimension_check BEFORE INSERT ON ledger.voucher_line_dimension
  FOR EACH ROW EXECUTE FUNCTION ledger.voucher_line_dimension_check();

DO $$ BEGIN
  PERFORM app.make_insert_only('ledger.voucher_line');
  PERFORM app.make_insert_only('ledger.voucher_line_dimension');
END $$;

-- Deferred balance check on the (unpartitioned) header, at commit (data model 10.3).
CREATE FUNCTION ledger.check_voucher_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n int;
BEGIN
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) INTO d, c, n
    FROM ledger.voucher_line
   WHERE tenant_id = NEW.tenant_id AND posting_date = NEW.posting_date AND voucher_id = NEW.id;
  IF n < 2 OR d <> c OR d <> NEW.total_debit OR c <> NEW.total_credit OR n <> NEW.line_count THEN
    RAISE EXCEPTION 'voucher % unbalanced or incomplete: Dr % Cr % lines % (declared % lines)',
      NEW.id, d, c, n, NEW.line_count USING ERRCODE = 'BL020';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER voucher_balanced AFTER INSERT ON ledger.voucher
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger.check_voucher_balanced();

-- Balance roll-up queue. Edge 56: a roll-up that remembers "last id processed" skips rows whose
-- transaction took a lower id but committed later. Deleting processed rows instead means a row is
-- rolled up exactly once, whenever its transaction becomes visible.
CREATE TABLE ledger.balance_delta (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  period_id     uuid NOT NULL,
  ledger_id     uuid NOT NULL,
  branch_id     uuid NOT NULL,
  segment_id    uuid NOT NULL,
  sub_ledger_id uuid,
  debit         app.total NOT NULL,
  credit        app.total NOT NULL,
  voucher_id    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
) WITH (autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 10000);
CREATE INDEX balance_delta_tenant_ix ON ledger.balance_delta (tenant_id, id);

CREATE TABLE ledger.period_balance (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  period_id     uuid NOT NULL,
  ledger_id     uuid NOT NULL,
  branch_id     uuid NOT NULL,
  segment_id    uuid NOT NULL,
  sub_ledger_id uuid,
  debit         app.total NOT NULL DEFAULT 0,
  credit        app.total NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Edge 32: without NULLS NOT DISTINCT, rows with no sub-ledger would never conflict, and every
  -- roll-up would insert a new row instead of adding to the existing one.
  CONSTRAINT period_balance_key UNIQUE NULLS NOT DISTINCT
    (tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES cfg.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id)
) WITH (fillfactor = 70);
-- Trial balance, P&L, balance sheet by ledger across periods.
CREATE INDEX period_balance_ledger_ix ON ledger.period_balance (tenant_id, ledger_id, period_id)
  INCLUDE (sub_ledger_id, segment_id, branch_id, debit, credit);

CREATE FUNCTION ledger.rollup_balances(p_tenant uuid, p_batch int DEFAULT 5000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n integer;
BEGIN
  WITH taken AS (
    DELETE FROM ledger.balance_delta d
     WHERE d.id IN (SELECT id FROM ledger.balance_delta
                     WHERE tenant_id = p_tenant ORDER BY id LIMIT p_batch FOR UPDATE SKIP LOCKED)
    RETURNING d.*
  ), agg AS (
    SELECT tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id,
           sum(debit) AS debit, sum(credit) AS credit
      FROM taken GROUP BY 1, 2, 3, 4, 5, 6
  )
  INSERT INTO ledger.period_balance AS pb
         (tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit)
  SELECT * FROM agg
   ORDER BY period_id, ledger_id, branch_id, segment_id, sub_ledger_id   -- Edge 57: same lock order in every worker
  ON CONFLICT ON CONSTRAINT period_balance_key
  DO UPDATE SET debit = pb.debit + EXCLUDED.debit, credit = pb.credit + EXCLUDED.credit, updated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
ALTER FUNCTION ledger.rollup_balances(uuid, int) OWNER TO ledger_worker;

-- Edge 58: reports that read only period_balance lag the roll-up by seconds. This view adds the
-- deltas not yet rolled up, so a trial balance right after posting is exact.
CREATE VIEW ledger.v_balance_live WITH (security_invoker = true) AS
  SELECT tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, sum(debit) AS debit, sum(credit) AS credit
    FROM (SELECT tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit FROM ledger.period_balance
          UNION ALL
          SELECT tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit FROM ledger.balance_delta) x
   GROUP BY 1, 2, 3, 4, 5, 6;

-- The only synchronously maintained balance (FR-RP-7, DM-7).
CREATE TABLE ledger.cash_balance (
  tenant_id  uuid NOT NULL,
  ledger_id  uuid NOT NULL,
  balance    app.total NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, ledger_id),
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id)
) WITH (fillfactor = 50);

-- Hard-close snapshot (FR-PC-2), insert-only.
CREATE TABLE ledger.period_snapshot (
  tenant_id     uuid NOT NULL,
  period_id     uuid NOT NULL,
  ledger_id     uuid NOT NULL,
  branch_id     uuid NOT NULL,
  segment_id    uuid NOT NULL,
  sub_ledger_id uuid,
  debit         app.total NOT NULL,
  credit        app.total NOT NULL,
  taken_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, taken_at)
);
SELECT app.make_insert_only('ledger.period_snapshot');

CREATE TABLE ledger.deferral_schedule (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  document_id         uuid NOT NULL,
  doc_month           date NOT NULL,
  line_id             uuid NOT NULL,
  period_id           uuid NOT NULL,
  segment_id          uuid NOT NULL,
  income_ledger_id    uuid NOT NULL,
  amount              app.amount NOT NULL CHECK (amount > 0),
  status              text NOT NULL DEFAULT 'Planned' CHECK (status IN ('Planned','Released','Cancelled')),
  release_document_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, line_id, period_id),
  FOREIGN KEY (tenant_id, doc_month, line_id) REFERENCES doc.document_line (tenant_id, doc_month, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES cfg.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, release_document_id) REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Released') = (release_document_id IS NOT NULL))
);
-- Release job and soft-close checklist: "Planned rows due in period X".
CREATE INDEX deferral_schedule_due_ix ON ledger.deferral_schedule (tenant_id, period_id, segment_id) WHERE status = 'Planned';

CREATE TABLE ledger.deferral_schedule_event (
  tenant_id   uuid NOT NULL,
  schedule_id uuid NOT NULL,
  from_status text NOT NULL,
  to_status   text NOT NULL,
  document_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES ledger.deferral_schedule (tenant_id, id)
);
SELECT app.make_insert_only('ledger.deferral_schedule_event');

-- Schedule rows change only through ledger functions, and only forward.
CREATE FUNCTION ledger.deferral_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ledger_owner' OR OLD.status <> 'Planned'
     OR (NEW.amount, NEW.period_id, NEW.line_id) IS DISTINCT FROM (OLD.amount, OLD.period_id, OLD.line_id) THEN
    RAISE EXCEPTION 'deferral schedule rows only move from Planned, through ledger functions' USING ERRCODE = 'BL001';
  END IF;
  INSERT INTO ledger.deferral_schedule_event (tenant_id, schedule_id, from_status, to_status, document_id, created_by)
  VALUES (OLD.tenant_id, OLD.id, OLD.status, NEW.status, NEW.release_document_id, app.principal_id());
  RETURN NEW;
END $$;
CREATE TRIGGER deferral_schedule_guard BEFORE UPDATE OR DELETE ON ledger.deferral_schedule
  FOR EACH ROW EXECUTE FUNCTION ledger.deferral_schedule_guard();

-- Period gate (data model 10.4). Edge 59: FOR SHARE needs UPDATE privilege on the table; ledger_owner
-- has it (0016). Edge 60: a plain UPDATE of the period row takes FOR NO KEY UPDATE, which does NOT
-- conflict with FOR KEY SHARE, so postings use FOR SHARE and closing uses SELECT ... FOR UPDATE first.
CREATE FUNCTION ledger.assert_period_open(p_tenant uuid, p_date date, p_branch uuid, p_segment uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p record;
BEGIN
  SELECT id, state INTO p FROM cfg.fiscal_period
   WHERE tenant_id = p_tenant AND daterange(start_date, end_date, '[]') @> p_date
   FOR SHARE;
  IF NOT FOUND OR p.state = 'Closed' THEN
    RAISE EXCEPTION 'no open period for %', p_date USING ERRCODE = 'BL010';
  END IF;
  IF p.state = 'SoftClosed' AND NOT iam.has_permission(p_tenant, app.principal_id(), 'period', 'post_soft_closed',
                                                        p_branch, p_segment) THEN
    RAISE EXCEPTION 'posting into a soft-closed period needs permission' USING ERRCODE = 'BL011';
  END IF;
  RETURN p.id;
END $$;

CREATE FUNCTION iam.has_permission(p_tenant uuid, p_principal uuid, p_module text, p_action text,
                                   p_branch uuid, p_segment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
      FROM iam.principal pr
      JOIN iam.role_assignment ra ON ra.tenant_id = pr.tenant_id AND ra.principal_id = pr.id AND ra.revoked_at IS NULL
      JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
      JOIN iam.role_permission rp ON (rp.tenant_id, rp.role_id) = (ra.tenant_id, ra.role_id)
      JOIN iam.permission pm ON pm.id = rp.permission_id AND pm.module = p_module AND pm.action = p_action
     WHERE pr.tenant_id = p_tenant AND pr.id = p_principal AND pr.active
       AND (ra.scope_kind = 'All'
            OR (ra.scope_kind = 'Branches' AND EXISTS (
                 SELECT 1 FROM iam.role_assignment_scope s
                  WHERE s.tenant_id = ra.tenant_id AND s.assignment_id = ra.id AND s.branch_id = p_branch))
            OR (ra.scope_kind = 'Nodes' AND EXISTS (
                 SELECT 1 FROM iam.role_assignment_scope s
                   JOIN cfg.hierarchy_node n   ON (n.tenant_id, n.id) = (s.tenant_id, s.node_id)
                   JOIN cfg.hierarchy_node seg ON seg.tenant_id = s.tenant_id AND seg.id = p_segment
                  WHERE s.tenant_id = ra.tenant_id AND s.assignment_id = ra.id AND seg.path <@ n.path)))
  )
$$;

-- The only writer of ledger tables (data model 10.3). p_lines is built by the app's posting rules:
-- [{ledger_id, sub_ledger_id, debit, credit, source_doc_month, source_line_id, narration,
--   dimensions: [{dimension_id, dimension_value_id}]}]
CREATE FUNCTION ledger.post_voucher(p_tenant uuid, p_document_id uuid, p_kind text,
                                    p_reverses uuid, p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  d record; v uuid := app.uuid_v7(); per uuid; n int; td numeric; tc numeric; r record; bal numeric;
BEGIN
  SELECT tenant_id, id, posting_date, branch_id, segment_id, doc_month INTO d
    FROM doc.document WHERE tenant_id = p_tenant AND id = p_document_id;
  per := ledger.assert_period_open(p_tenant, d.posting_date, d.branch_id, d.segment_id);

  SELECT count(*), coalesce(sum(coalesce(x.debit, 0)), 0), coalesce(sum(coalesce(x.credit, 0)), 0)
    INTO n, td, tc
    FROM jsonb_to_recordset(p_lines) AS x(debit numeric, credit numeric);

  INSERT INTO ledger.voucher (tenant_id, id, document_id, posting_date, period_id, branch_id, segment_id,
                              voucher_kind, reverses_voucher_id, line_count, total_debit, total_credit, created_by)
  VALUES (p_tenant, v, p_document_id, d.posting_date, per, d.branch_id, d.segment_id,
          p_kind, p_reverses, n, td, tc, app.principal_id());

  INSERT INTO ledger.voucher_line (tenant_id, posting_date, voucher_id, line_no, ledger_id, sub_ledger_id,
                                   branch_id, segment_id, debit, credit, source_doc_month, source_line_id, narration)
  SELECT p_tenant, d.posting_date, v, e.ord, x.ledger_id, x.sub_ledger_id, d.branch_id, d.segment_id,
         coalesce(x.debit, 0), coalesce(x.credit, 0), x.source_doc_month, x.source_line_id, x.narration
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS e(j, ord)
   CROSS JOIN LATERAL jsonb_to_record(e.j) AS x(ledger_id uuid, sub_ledger_id uuid, debit numeric, credit numeric,
                                               source_doc_month date, source_line_id uuid, narration text);

  INSERT INTO ledger.voucher_line_dimension (tenant_id, posting_date, voucher_id, line_no, dimension_id, dimension_value_id)
  SELECT p_tenant, d.posting_date, v, e.ord, x.dimension_id, x.dimension_value_id
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS e(j, ord)
   CROSS JOIN LATERAL jsonb_to_recordset(coalesce(e.j -> 'dimensions', '[]'))
         AS x(dimension_id uuid, dimension_value_id uuid);

  INSERT INTO ledger.balance_delta (tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit, voucher_id)
  SELECT p_tenant, per, ledger_id, branch_id, segment_id, sub_ledger_id, sum(debit), sum(credit), v
    FROM ledger.voucher_line
   WHERE tenant_id = p_tenant AND posting_date = d.posting_date AND voucher_id = v
   GROUP BY ledger_id, branch_id, segment_id, sub_ledger_id;

  -- Cash cannot go negative. Lock order by ledger id (Edge 57). See MG-2 for backdated payments.
  FOR r IN SELECT l.ledger_id, sum(l.debit - l.credit) AS delta
             FROM ledger.voucher_line l
             JOIN cfg.ledger g ON (g.tenant_id, g.id) = (l.tenant_id, l.ledger_id)
            WHERE l.tenant_id = p_tenant AND l.posting_date = d.posting_date AND l.voucher_id = v
              AND NOT g.allow_negative
            GROUP BY l.ledger_id ORDER BY l.ledger_id
  LOOP
    INSERT INTO ledger.cash_balance AS cb (tenant_id, ledger_id, balance) VALUES (p_tenant, r.ledger_id, r.delta)
    ON CONFLICT (tenant_id, ledger_id) DO UPDATE SET balance = cb.balance + EXCLUDED.balance, updated_at = now()
    RETURNING cb.balance INTO bal;
    IF bal < 0 THEN
      RAISE EXCEPTION 'cash ledger would go negative (balance after posting %)', bal USING ERRCODE = 'BL060';
    END IF;
  END LOOP;

  -- First postings: cheap inserts that do nothing after the first time (no lock on the master row).
  INSERT INTO ledger.first_posting (tenant_id, ref_kind, ref_id, node_path)
  SELECT p_tenant, 'ledger', ledger_id, NULL::ltree FROM ledger.voucher_line
   WHERE tenant_id = p_tenant AND posting_date = d.posting_date AND voucher_id = v
  UNION SELECT p_tenant, 'sub_ledger', sub_ledger_id, NULL FROM ledger.voucher_line
   WHERE tenant_id = p_tenant AND posting_date = d.posting_date AND voucher_id = v AND sub_ledger_id IS NOT NULL
  UNION SELECT p_tenant, 'branch', d.branch_id, NULL
  UNION SELECT p_tenant, 'node', n2.id, n2.path FROM cfg.hierarchy_node n2 WHERE n2.tenant_id = p_tenant AND n2.id = d.segment_id
  UNION SELECT p_tenant, 'service', dl.service_id, NULL FROM doc.document_line dl
   WHERE dl.tenant_id = p_tenant AND dl.doc_month = d.doc_month AND dl.document_id = p_document_id
     AND dl.service_id IS NOT NULL
  UNION SELECT p_tenant, 'node', sn.id, sn.path FROM doc.document_line dl
          JOIN cfg.service s ON (s.tenant_id, s.id) = (dl.tenant_id, dl.service_id)
          JOIN cfg.hierarchy_node sn ON (sn.tenant_id, sn.id) = (s.tenant_id, s.node_id)
   WHERE dl.tenant_id = p_tenant AND dl.doc_month = d.doc_month AND dl.document_id = p_document_id
  UNION SELECT p_tenant, 'dimension_value', dimension_value_id, NULL FROM ledger.voucher_line_dimension
   WHERE tenant_id = p_tenant AND posting_date = d.posting_date AND voucher_id = v
  ON CONFLICT DO NOTHING;

  UPDATE cfg.company SET first_posting_at = now() WHERE tenant_id = p_tenant AND first_posting_at IS NULL;
  RETURN v;
END $$;
```

### 4.12 `0011_treasury.sql`

```sql
SET lock_timeout = '5s';

-- One row per issued settlement-relevant document and party. Edge 61: a group receipt settles several
-- customers, so the key is (document, sub-ledger), not document alone.
CREATE TABLE treasury.open_item (
  tenant_id       uuid NOT NULL,
  document_id     uuid NOT NULL,
  sub_ledger_id   uuid NOT NULL,
  side            char(1) NOT NULL CHECK (side IN ('D','C')),   -- D = they owe us / we paid ahead
  original_amount app.total NOT NULL CHECK (original_amount > 0),
  open_amount     app.total NOT NULL,
  document_date   date NOT NULL,
  due_date        date,
  branch_id       uuid NOT NULL,
  segment_id      uuid NOT NULL,
  closed_reason   text CHECK (closed_reason IN ('Settled','Voided','Reversed')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, document_id)   REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  CHECK (open_amount >= 0 AND open_amount <= original_amount)
) WITH (fillfactor = 80);
-- Ageing, outstanding, allocation pickers: only open rows, index-only.
CREATE INDEX open_item_open_ix ON treasury.open_item (tenant_id, sub_ledger_id, side, due_date)
  INCLUDE (open_amount, document_date, segment_id) WHERE open_amount > 0;

-- Allocation: matching is not a posting (posting rules 5). Insert-only; a change is a reversing row.
CREATE TABLE treasury.allocation (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  settling_document_id   uuid NOT NULL,
  target_document_id     uuid NOT NULL,
  sub_ledger_id          uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0),
  allocated_on           date NOT NULL,
  method                 text NOT NULL CHECK (method IN ('OldestFirst','Manual','Auto','System')),
  reverses_allocation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reverses_allocation_id),                     -- reversed at most once
  FOREIGN KEY (tenant_id, settling_document_id, sub_ledger_id) REFERENCES treasury.open_item (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, target_document_id, sub_ledger_id)   REFERENCES treasury.open_item (tenant_id, document_id, sub_ledger_id),
  FOREIGN KEY (tenant_id, reverses_allocation_id) REFERENCES treasury.allocation (tenant_id, id),
  CHECK (settling_document_id <> target_document_id)
);
CREATE INDEX allocation_target_ix   ON treasury.allocation (tenant_id, target_document_id);
CREATE INDEX allocation_settling_ix ON treasury.allocation (tenant_id, settling_document_id);
SELECT app.make_insert_only('treasury.allocation');

-- Runs as ledger_owner, so the app can write allocations but never touch open_amount directly.
CREATE FUNCTION treasury.allocation_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE o record; a treasury.allocation; sgn int := -1; dates date;
BEGIN
  IF NEW.reverses_allocation_id IS NOT NULL THEN
    SELECT * INTO a FROM treasury.allocation WHERE tenant_id = NEW.tenant_id AND id = NEW.reverses_allocation_id;
    IF a.reverses_allocation_id IS NOT NULL
       OR (a.settling_document_id, a.target_document_id, a.sub_ledger_id, a.amount)
          IS DISTINCT FROM (NEW.settling_document_id, NEW.target_document_id, NEW.sub_ledger_id, NEW.amount) THEN
      RAISE EXCEPTION 'a reversing allocation must mirror the original exactly' USING ERRCODE = 'BL050';
    END IF;
    sgn := 1;
  END IF;

  -- Edge 62: two cashiers allocating to the same invoice at once must not both see the full open
  -- amount. Lock both open items, always in document id order so they cannot deadlock.
  FOR o IN SELECT oi.*, d.status
             FROM treasury.open_item oi JOIN doc.document d ON (d.tenant_id, d.id) = (oi.tenant_id, oi.document_id)
            WHERE oi.tenant_id = NEW.tenant_id AND oi.sub_ledger_id = NEW.sub_ledger_id
              AND oi.document_id IN (NEW.settling_document_id, NEW.target_document_id)
            ORDER BY oi.document_id FOR UPDATE OF oi
  LOOP
    IF sgn = -1 AND (o.status <> 'Issued' OR o.open_amount < NEW.amount) THEN
      RAISE EXCEPTION 'allocation of % exceeds the open amount % of document %', NEW.amount, o.open_amount, o.document_id
        USING ERRCODE = 'BL050';
    END IF;
    dates := greatest(dates, o.document_date);
  END LOOP;

  IF (SELECT count(DISTINCT side) FROM treasury.open_item
       WHERE tenant_id = NEW.tenant_id AND sub_ledger_id = NEW.sub_ledger_id
         AND document_id IN (NEW.settling_document_id, NEW.target_document_id)) <> 2 THEN
    RAISE EXCEPTION 'allocation needs one debit-side and one credit-side item of the same party' USING ERRCODE = 'BL050';
  END IF;
  -- Edge 63: an allocation dated before either document would make historic ageing show a settlement
  -- that could not have happened yet.
  IF NEW.allocated_on < dates THEN
    RAISE EXCEPTION 'allocation date is before one of its documents' USING ERRCODE = 'BL050';
  END IF;

  UPDATE treasury.open_item
     SET open_amount = open_amount + sgn * NEW.amount,
         closed_reason = CASE WHEN open_amount + sgn * NEW.amount = 0 THEN 'Settled' END,
         updated_at = now()
   WHERE tenant_id = NEW.tenant_id AND sub_ledger_id = NEW.sub_ledger_id
     AND document_id IN (NEW.settling_document_id, NEW.target_document_id);
  RETURN NEW;
END $$;
ALTER FUNCTION treasury.allocation_apply() OWNER TO ledger_owner;
CREATE TRIGGER allocation_apply BEFORE INSERT ON treasury.allocation
  FOR EACH ROW EXECUTE FUNCTION treasury.allocation_apply();

CREATE FUNCTION treasury.open_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'open items change only through allocations and document functions' USING ERRCODE = 'BL001';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER open_item_guard BEFORE INSERT OR UPDATE OR DELETE ON treasury.open_item
  FOR EACH ROW EXECUTE FUNCTION treasury.open_item_guard();

-- Post-dated cheques (FR-RP-3).
CREATE TABLE treasury.cheque (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('Received','Issued')),
  sub_ledger_id       uuid NOT NULL,
  bank_name           text NOT NULL,
  cheque_no           text NOT NULL CHECK (cheque_no ~ '^[0-9A-Za-z-]{1,20}$'),
  cheque_date         date NOT NULL,
  amount              app.amount NOT NULL CHECK (amount > 0),
  -- Denormalised current state for the PDC register (fast fetch); history is in cheque_event.
  state               text NOT NULL DEFAULT 'Recorded'
                      CHECK (state IN ('Recorded','Deposited','Cleared','Bounced','Cancelled')),
  receipt_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_document_id) REFERENCES doc.document (tenant_id, id)
);
-- Edge 64: a bounced cheque re-presented is the same cheque (a new Deposited event), not a new row,
-- so this uniqueness holds and duplicates from double entry are refused.
CREATE UNIQUE INDEX cheque_uq ON treasury.cheque (tenant_id, direction, sub_ledger_id, upper(bank_name), cheque_no)
  WHERE state <> 'Cancelled';
CREATE INDEX cheque_register_ix ON treasury.cheque (tenant_id, state, cheque_date);
SELECT app.make_mutable('treasury.cheque');

CREATE TABLE treasury.cheque_event (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL,
  cheque_id            uuid NOT NULL,
  event                text NOT NULL CHECK (event IN ('Recorded','Deposited','Cleared','Bounced','Cancelled')),
  event_date           date NOT NULL,
  reason_code_id       uuid,
  bank_charges         app.amount CHECK (bank_charges >= 0),
  reversal_document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cheque_id) REFERENCES treasury.cheque (tenant_id, id),
  FOREIGN KEY (tenant_id, reason_code_id) REFERENCES cfg.reason_code (tenant_id, id),
  FOREIGN KEY (tenant_id, reversal_document_id) REFERENCES doc.document (tenant_id, id),
  CHECK (event <> 'Bounced' OR reason_code_id IS NOT NULL)
);
CREATE INDEX cheque_event_ix ON treasury.cheque_event (tenant_id, cheque_id, created_at);
SELECT app.make_insert_only('treasury.cheque_event');

CREATE FUNCTION treasury.cheque_event_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE cur text;
BEGIN
  SELECT state INTO cur FROM treasury.cheque WHERE tenant_id = NEW.tenant_id AND id = NEW.cheque_id FOR UPDATE;
  IF NOT ((cur, NEW.event) IN (('Recorded','Deposited'), ('Recorded','Cancelled'),
                               ('Deposited','Cleared'), ('Deposited','Bounced'),
                               ('Bounced','Deposited'), ('Bounced','Cancelled'))) THEN
    RAISE EXCEPTION 'cheque cannot go from % to %', cur, NEW.event USING ERRCODE = 'BL031';
  END IF;
  UPDATE treasury.cheque SET state = NEW.event WHERE tenant_id = NEW.tenant_id AND id = NEW.cheque_id;
  RETURN NEW;
END $$;
ALTER FUNCTION treasury.cheque_event_apply() OWNER TO ledger_owner;
CREATE TRIGGER cheque_event_apply BEFORE INSERT ON treasury.cheque_event
  FOR EACH ROW EXECUTE FUNCTION treasury.cheque_event_apply();

-- State moves only through events; the receipt link is set once.
CREATE FUNCTION treasury.cheque_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'cheque state changes only through cheque events' USING ERRCODE = 'BL031';
  END IF;
  IF OLD.receipt_document_id IS NOT NULL AND NEW.receipt_document_id IS DISTINCT FROM OLD.receipt_document_id THEN
    RAISE EXCEPTION 'the cheque''s receipt is set once' USING ERRCODE = 'BL030';
  END IF;
  IF OLD.state <> 'Recorded' AND (NEW.amount, NEW.cheque_no, NEW.sub_ledger_id, NEW.cheque_date)
     IS DISTINCT FROM (OLD.amount, OLD.cheque_no, OLD.sub_ledger_id, OLD.cheque_date) THEN
    RAISE EXCEPTION 'a deposited cheque cannot be edited' USING ERRCODE = 'BL030';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cheque_guard BEFORE UPDATE ON treasury.cheque FOR EACH ROW EXECUTE FUNCTION treasury.cheque_guard();
-- The initial 'Recorded' state comes from the cheque row's default; the app writes no 'Recorded' event.

CREATE TABLE treasury.withholding_certificate (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('Issued','Received')),
  number        text NOT NULL,
  cert_date     date NOT NULL,
  sub_ledger_id uuid NOT NULL,
  period_id     uuid,
  total         app.amount NOT NULL CHECK (total >= 0),
  pack_fields   jsonb NOT NULL DEFAULT '{}',
  pdf_object_key text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, direction, sub_ledger_id, number),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES cfg.fiscal_period (tenant_id, id)
);

CREATE TABLE treasury.withholding_line (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL,
  settlement_document_id uuid NOT NULL,
  direction              text NOT NULL CHECK (direction IN ('Payable','Receivable')),
  sub_ledger_id          uuid NOT NULL,
  target_document_id     uuid,
  withholding_class_id   uuid NOT NULL,
  base_amount            app.amount NOT NULL CHECK (base_amount > 0),
  tax_rate_id            uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0 AND amount <= base_amount),
  certificate_id         uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, settlement_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, target_document_id)     REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id)          REFERENCES cfg.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_class_id)   REFERENCES tax.withholding_class (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id)            REFERENCES tax.tax_rate (tenant_id, id),
  FOREIGN KEY (tenant_id, certificate_id)         REFERENCES treasury.withholding_certificate (tenant_id, id)
);
CREATE INDEX withholding_line_party_ix ON treasury.withholding_line (tenant_id, sub_ledger_id, direction);
CREATE INDEX withholding_line_doc_ix   ON treasury.withholding_line (tenant_id, settlement_document_id);
-- Same draft rule as document lines; certificate_id may be set once after issue (certificates come later).
CREATE FUNCTION treasury.withholding_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO s FROM doc.document WHERE tenant_id = OLD.tenant_id AND id = OLD.settlement_document_id FOR KEY SHARE;
    IF s NOT IN ('Draft','Rejected') THEN RAISE EXCEPTION 'withholding lines of an issued document never change' USING ERRCODE = 'BL030'; END IF;
    RETURN OLD;
  END IF;
  SELECT status INTO s FROM doc.document WHERE tenant_id = NEW.tenant_id AND id = NEW.settlement_document_id FOR KEY SHARE;
  IF s IN ('Draft','Rejected') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.certificate_id IS NULL
     AND (to_jsonb(NEW) - 'certificate_id') = (to_jsonb(OLD) - 'certificate_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'withholding lines of an issued document never change' USING ERRCODE = 'BL030';
END $$;
CREATE TRIGGER withholding_line_guard BEFORE INSERT OR UPDATE OR DELETE ON treasury.withholding_line
  FOR EACH ROW EXECUTE FUNCTION treasury.withholding_line_guard();

CREATE TABLE treasury.withholding_remittance_item (
  tenant_id              uuid NOT NULL,
  remittance_document_id uuid NOT NULL,
  withholding_line_id    uuid NOT NULL,
  amount                 app.amount NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, remittance_document_id, withholding_line_id),
  FOREIGN KEY (tenant_id, remittance_document_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, withholding_line_id)    REFERENCES treasury.withholding_line (tenant_id, id)
);
CREATE INDEX withholding_remittance_line_ix ON treasury.withholding_remittance_item (tenant_id, withholding_line_id);
-- Edge 65: the same withheld amount must not be remitted twice across two remittances.
CREATE FUNCTION treasury.remittance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE wl treasury.withholding_line;
BEGIN
  SELECT * INTO wl FROM treasury.withholding_line WHERE tenant_id = NEW.tenant_id AND id = NEW.withholding_line_id FOR UPDATE;
  IF wl.direction <> 'Payable' OR
     (SELECT coalesce(sum(i.amount), 0) FROM treasury.withholding_remittance_item i
        JOIN doc.document d ON (d.tenant_id, d.id) = (i.tenant_id, i.remittance_document_id)
       WHERE i.tenant_id = NEW.tenant_id AND i.withholding_line_id = NEW.withholding_line_id
         AND d.status NOT IN ('Discarded','Reversed')) + NEW.amount > wl.amount THEN
    RAISE EXCEPTION 'remittance exceeds the amount withheld' USING ERRCODE = 'BL050';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER remittance_guard BEFORE INSERT ON treasury.withholding_remittance_item
  FOR EACH ROW EXECUTE FUNCTION treasury.remittance_guard();

CREATE TABLE treasury.post_difference_detail (
  tenant_id              uuid NOT NULL,
  post_difference_doc_id uuid NOT NULL,
  target_document_id     uuid NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('ExchangeGainLoss','BankCharges')),
  amount                 app.amount NOT NULL CHECK (amount > 0),
  PRIMARY KEY (tenant_id, post_difference_doc_id, target_document_id),
  FOREIGN KEY (tenant_id, post_difference_doc_id) REFERENCES doc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, target_document_id)     REFERENCES doc.document (tenant_id, id)
);
```

### 4.13 `0012_integration_compliance.sql`

```sql
SET lock_timeout = '5s';

-- Outbox: written in the posting transaction, with graphile_worker.add_job in the same transaction.
CREATE TABLE integration.outbox_event (
  tenant_id      uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  id             uuid NOT NULL,
  type           text NOT NULL CHECK (type ~ '^[a-z]+(\.[a-z_]+)+$'),
  aggregate_type text NOT NULL,
  aggregate_id   uuid NOT NULL,
  payload        jsonb NOT NULL,
  PRIMARY KEY (created_at, id)        -- partition key must be in the key; ids are UUID v7
) PARTITION BY RANGE (created_at);
CREATE INDEX outbox_event_aggregate_ix ON integration.outbox_event (tenant_id, aggregate_type, aggregate_id);
CREATE INDEX outbox_event_created_brin ON integration.outbox_event USING brin (created_at);
SELECT app.make_insert_only('integration.outbox_event');

-- Idempotency (security 4, DM-9). Inserted in the same transaction as the write it protects:
-- Edge 66: a concurrent duplicate blocks on the unique index until the first commits, then sees the
-- stored response; a crash rolls both back, so there is no stuck "in progress" row to expire.
-- Edge 67: NOT partitioned, because a unique key on a partitioned table must include the partition
-- key, and then a key reused across a partition boundary would not be caught.
CREATE TABLE integration.idempotency_key (
  tenant_id     uuid NOT NULL,
  principal_id  uuid NOT NULL,
  key           text NOT NULL CHECK (length(key) BETWEEN 8 AND 255),
  request_hash  bytea NOT NULL CHECK (length(request_hash) = 32),
  response_code smallint NOT NULL,
  response_body jsonb,
  document_id   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, principal_id, key)
);
CREATE INDEX idempotency_key_created_ix ON integration.idempotency_key (created_at);

CREATE TABLE integration.import_job (
  tenant_id     uuid NOT NULL REFERENCES cfg.company,
  id            uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('ChartOfAccounts','Hierarchy','Services','Customers','Vendors',
                                              'OpeningBalances','OpenItems','BankStatement')),
  file_object_key text NOT NULL,
  file_sha256   bytea NOT NULL CHECK (length(file_sha256) = 32),
  status        text NOT NULL DEFAULT 'Uploaded'
                CHECK (status IN ('Uploaded','Validating','Invalid','Valid','Posting','Posted','Failed')),
  row_count     integer,
  error_count   integer,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- Edge 68: the same file uploaded twice for opening balances would double them.
CREATE UNIQUE INDEX import_job_file_uq ON integration.import_job (tenant_id, kind, file_sha256)
  WHERE status NOT IN ('Invalid','Failed');
SELECT app.make_mutable('integration.import_job');

CREATE TABLE integration.import_row_error (
  tenant_id uuid NOT NULL,
  job_id    uuid NOT NULL,
  row_no    integer NOT NULL,
  field     text,
  message   text NOT NULL,
  PRIMARY KEY (tenant_id, job_id, row_no, message),
  FOREIGN KEY (tenant_id, job_id) REFERENCES integration.import_job (tenant_id, id)
);

CREATE TABLE integration.notification (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  principal_id uuid NOT NULL,
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES iam.principal (tenant_id, id)
);
CREATE INDEX notification_unread_ix ON integration.notification (tenant_id, principal_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE TABLE compliance.connector_setting (
  tenant_id          uuid PRIMARY KEY REFERENCES cfg.company,
  enabled            boolean NOT NULL DEFAULT false,
  connector          text NOT NULL,                       -- RAMIS, CBMS
  sync_policy        text NOT NULL DEFAULT 'Immediately' CHECK (sync_policy IN ('Immediately','Scheduled','Manual')),
  server_url         text NOT NULL CHECK (server_url ~ '^https://'),
  credentials_ciphertext bytea NOT NULL,                  -- never returned to any client (PRD 4.11)
  key_id             text NOT NULL,
  sync_from          date NOT NULL,
  extra              jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer NOT NULL DEFAULT 1
);
SELECT app.make_mutable('compliance.connector_setting');

CREATE TABLE compliance.authority_submission (
  tenant_id          uuid NOT NULL,
  id                 uuid NOT NULL,
  document_id        uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('Issue','CreditNote','DebitNote','Void')),
  connector          text NOT NULL,
  payload_object_key text NOT NULL,
  payload_sha256     bytea NOT NULL CHECK (length(payload_sha256) = 32),
  status             text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Sent','Acknowledged','Failed')),
  ack_reference      text,
  acknowledged_at    timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id, kind),                    -- one submission per document event
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc.document (tenant_id, id),
  CHECK ((status = 'Acknowledged') = (ack_reference IS NOT NULL))
);
-- "Failed tax submissions" task list and the soft-close checklist (FR-PC-1).
CREATE INDEX authority_submission_open_ix ON compliance.authority_submission (tenant_id, status, created_at)
  WHERE status <> 'Acknowledged';
-- Edge 69: an acknowledged submission is final; only the status machine may move it.
CREATE FUNCTION compliance.submission_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'Acknowledged'
     OR (NEW.document_id, NEW.kind, NEW.payload_sha256) IS DISTINCT FROM (OLD.document_id, OLD.kind, OLD.payload_sha256) THEN
    RAISE EXCEPTION 'authority submissions only move forward' USING ERRCODE = 'BL001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER submission_guard BEFORE UPDATE OR DELETE ON compliance.authority_submission
  FOR EACH ROW EXECUTE FUNCTION compliance.submission_guard();

CREATE TABLE compliance.authority_attempt (
  tenant_id           uuid NOT NULL,
  submission_id       uuid NOT NULL,
  attempt_no          integer NOT NULL CHECK (attempt_no >= 1),
  at                  timestamptz NOT NULL DEFAULT now(),
  http_status         smallint,
  error               text CHECK (length(error) <= 2000),
  response_object_key text,
  manual              boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, submission_id, attempt_no),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES compliance.authority_submission (tenant_id, id)
);
SELECT app.make_insert_only('compliance.authority_attempt');
```

### 4.14 `0013_audit.sql`

```sql
SET lock_timeout = '5s';

CREATE SEQUENCE audit.entry_seq AS bigint;

CREATE TABLE audit.entry (
  tenant_id      uuid NOT NULL,
  at             timestamptz NOT NULL DEFAULT now(),
  seq            bigint NOT NULL DEFAULT nextval('audit.entry_seq'),
  log            text NOT NULL CHECK (log IN ('Entry','System')),
  principal_id   uuid,
  client_ip      inet,
  client_id      text,
  action         text NOT NULL,
  object_type    text NOT NULL,
  object_id      uuid,
  before         jsonb COMPRESSION lz4,
  after          jsonb COMPRESSION lz4,
  reason         app.note,
  correlation_id uuid,
  step_up_at     timestamptz,
  PRIMARY KEY (tenant_id, at, seq)
) PARTITION BY RANGE (at);
CREATE INDEX audit_entry_object_ix ON audit.entry (tenant_id, object_type, object_id, at);
CREATE INDEX audit_entry_principal_ix ON audit.entry (tenant_id, principal_id, at);
CREATE INDEX audit_entry_at_brin ON audit.entry USING brin (at);
SELECT app.make_insert_only('audit.entry');

-- Chain queue. Edge 70 (resolves DM-8): chaining in entry seq order would have to wait for every
-- in-flight transaction. Chaining in the order entries become visible needs no waiting: the chain
-- has its own sequence, and verification walks chain_seq.
CREATE TABLE audit.chain_pending (
  tenant_id uuid NOT NULL,
  entry_at  timestamptz NOT NULL,
  entry_seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, entry_at, entry_seq)
);
CREATE FUNCTION audit.enqueue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO audit.chain_pending VALUES (NEW.tenant_id, NEW.at, NEW.seq);
  RETURN NULL;
END $$;
ALTER FUNCTION audit.enqueue() OWNER TO audit_writer;
CREATE TRIGGER audit_enqueue AFTER INSERT ON audit.entry FOR EACH ROW EXECUTE FUNCTION audit.enqueue();

CREATE TABLE audit.chain (
  tenant_id  uuid NOT NULL,
  chain_seq  bigint NOT NULL,
  entry_at   timestamptz NOT NULL,
  entry_seq  bigint NOT NULL,
  prev_hash  bytea NOT NULL CHECK (length(prev_hash) = 32),
  hash       bytea NOT NULL CHECK (length(hash) = 32),
  chained_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, chain_seq),
  UNIQUE (tenant_id, entry_at, entry_seq)
);
SELECT app.make_insert_only('audit.chain');

CREATE TABLE audit.anchor (
  tenant_id      uuid NOT NULL,
  anchor_date    date NOT NULL,
  last_chain_seq bigint NOT NULL,
  hash           bytea NOT NULL CHECK (length(hash) = 32),
  object_key     text NOT NULL,                  -- copy in write-once storage
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, anchor_date)
);
SELECT app.make_insert_only('audit.anchor');

-- Edge 71: the hash input must not depend on session settings. at::text follows the session TimeZone
-- and DateStyle, so a verifier in another time zone would compute different hashes. Fixed UTC format.
-- Edge 92: concat_ws skips NULLs and a '|' inside a value shifts fields, so two different entries
-- could hash the same. A jsonb array is positional, escaped and deterministic.
CREATE FUNCTION audit.canonical(e audit.entry) RETURNS bytea LANGUAGE sql STABLE AS $$
  SELECT convert_to(jsonb_build_array(
           e.tenant_id, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), e.seq, e.log,
           e.principal_id, host(e.client_ip), e.client_id, e.action, e.object_type, e.object_id,
           e.before, e.after, e.reason, e.correlation_id)::text, 'UTF8')
$$;

CREATE FUNCTION audit.chain_next(p_tenant uuid, p_batch int DEFAULT 1000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE prev bytea; s bigint; k audit.chain_pending; n int := 0;
BEGIN
  -- Single writer per tenant; a second worker returns immediately.
  IF NOT pg_try_advisory_xact_lock(hashtext('audit.chain'), hashtext(p_tenant::text)) THEN
    RETURN 0;
  END IF;
  SELECT c.hash, c.chain_seq INTO prev, s FROM audit.chain c WHERE c.tenant_id = p_tenant ORDER BY c.chain_seq DESC LIMIT 1;
  prev := coalesce(prev, '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea);
  s := coalesce(s, 0);
  FOR k IN SELECT * FROM audit.chain_pending WHERE tenant_id = p_tenant ORDER BY entry_seq LIMIT p_batch LOOP
    s := s + 1;
    INSERT INTO audit.chain (tenant_id, chain_seq, entry_at, entry_seq, prev_hash, hash)
    SELECT p_tenant, s, k.entry_at, k.entry_seq, prev, sha256(prev || audit.canonical(e))
      FROM audit.entry e WHERE e.tenant_id = k.tenant_id AND e.at = k.entry_at AND e.seq = k.entry_seq
    RETURNING hash INTO prev;
    DELETE FROM audit.chain_pending
     WHERE tenant_id = k.tenant_id AND entry_at = k.entry_at AND entry_seq = k.entry_seq;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
ALTER FUNCTION audit.chain_next(uuid, int) OWNER TO audit_writer;
```

### 4.15 `0014_recon.sql`

Pilot scope is CSV import with rule-based and manual matching (G5, OQ-5).

```sql
SET lock_timeout = '5s';

CREATE TABLE recon.statement (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL,
  bank_ledger_id  uuid NOT NULL,
  source          text NOT NULL CHECK (source IN ('CSV','MT940','API')),
  file_sha256     bytea NOT NULL CHECK (length(file_sha256) = 32),
  period_from     date NOT NULL,
  period_to       date NOT NULL,
  opening_balance app.total,
  closing_balance app.total,
  import_job_id   uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_ledger_id, file_sha256),          -- same file twice
  FOREIGN KEY (tenant_id, bank_ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, import_job_id)  REFERENCES integration.import_job (tenant_id, id),
  CHECK (period_to >= period_from)
);
SELECT app.make_insert_only('recon.statement');

CREATE TABLE recon.statement_line (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL,
  statement_id   uuid NOT NULL,
  bank_ledger_id uuid NOT NULL,
  line_no        integer NOT NULL,
  value_date     date NOT NULL,
  amount         app.amount NOT NULL CHECK (amount <> 0),     -- positive = money in
  description    text CHECK (length(description) <= 500),
  reference      text CHECK (length(reference) <= 100),
  -- Edge 72: overlapping exports (1-15 then 10-31) repeat lines; two genuine identical transfers on
  -- one day must still both import. Fingerprint = hash(ledger, date, amount, reference, n-th occurrence).
  fingerprint    bytea NOT NULL CHECK (length(fingerprint) = 32),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, statement_id, line_no),
  UNIQUE (tenant_id, bank_ledger_id, fingerprint),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES recon.statement (tenant_id, id)
);
CREATE INDEX statement_line_match_ix ON recon.statement_line (tenant_id, bank_ledger_id, amount, value_date);
SELECT app.make_insert_only('recon.statement_line');

-- Many-to-many: one deposit can match several receipts. Insert-only; unmatch is a reversing row.
CREATE TABLE recon.match (
  tenant_id         uuid NOT NULL,
  id                uuid NOT NULL,
  statement_line_id uuid NOT NULL,
  posting_date      date NOT NULL,
  voucher_id        uuid NOT NULL,
  line_no           smallint NOT NULL,
  amount            app.amount NOT NULL CHECK (amount <> 0),
  rule_code         text,                  -- NULL = manual
  unmatch_of        uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, unmatch_of),
  FOREIGN KEY (tenant_id, statement_line_id) REFERENCES recon.statement_line (tenant_id, id),
  FOREIGN KEY (tenant_id, posting_date, voucher_id, line_no)
    REFERENCES ledger.voucher_line (tenant_id, posting_date, voucher_id, line_no),
  FOREIGN KEY (tenant_id, unmatch_of) REFERENCES recon.match (tenant_id, id)
);
CREATE INDEX match_statement_line_ix ON recon.match (tenant_id, statement_line_id);
CREATE INDEX match_voucher_line_ix   ON recon.match (tenant_id, voucher_id, line_no);
SELECT app.make_insert_only('recon.match');

CREATE TABLE recon.finalisation (
  tenant_id         uuid NOT NULL,
  bank_ledger_id    uuid NOT NULL,
  period_id         uuid NOT NULL,
  statement_balance app.total NOT NULL,
  book_balance      app.total NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  PRIMARY KEY (tenant_id, bank_ledger_id, period_id),
  FOREIGN KEY (tenant_id, bank_ledger_id) REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES cfg.fiscal_period (tenant_id, id)
);
SELECT app.make_insert_only('recon.finalisation');

-- Edge 73: matching or unmatching inside a finalised period would change a signed-off reconciliation.
CREATE FUNCTION recon.match_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM recon.statement_line sl
               JOIN recon.finalisation f ON f.tenant_id = sl.tenant_id AND f.bank_ledger_id = sl.bank_ledger_id
               JOIN cfg.fiscal_period p ON (p.tenant_id, p.id) = (f.tenant_id, f.period_id)
              WHERE sl.tenant_id = NEW.tenant_id AND sl.id = NEW.statement_line_id
                AND sl.value_date BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'reconciliation for this period is finalised' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER match_guard BEFORE INSERT ON recon.match FOR EACH ROW EXECUTE FUNCTION recon.match_guard();
```

### 4.16 `0015_doc_functions.sql`

These are the only way a document changes status. All are `SECURITY DEFINER`, owned by `ledger_owner`, with a pinned `search_path`. **Edge 74:** each one re-checks that `p_tenant` equals the session's tenant, because a definer function would otherwise act on any tenant id the caller passes.

```sql
SET lock_timeout = '5s';

CREATE FUNCTION doc.assert_tenant(p_tenant uuid) RETURNS void LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_tenant IS DISTINCT FROM app.tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = 'BL099';
  END IF;
END $$;

-- Does any active approval rule catch this document? (by module, doc type, amount, ledger, node)
CREATE FUNCTION iam.approval_rule_for(p_tenant uuid, p_document uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT r.id
    FROM doc.document d
    JOIN cfg.hierarchy_node seg ON (seg.tenant_id, seg.id) = (d.tenant_id, d.segment_id)
    JOIN iam.approval_rule r ON r.tenant_id = d.tenant_id AND r.active
         AND (r.doc_type IS NULL OR r.doc_type = d.doc_type)
         AND d.gross_total >= r.amount_from AND (r.amount_to IS NULL OR d.gross_total <= r.amount_to)
    LEFT JOIN cfg.hierarchy_node rn ON (rn.tenant_id, rn.id) = (r.tenant_id, r.node_id)
   WHERE d.tenant_id = p_tenant AND d.id = p_document
     AND (r.node_id IS NULL OR seg.path <@ rn.path)
     AND (r.ledger_id IS NULL OR EXISTS (SELECT 1 FROM doc.document_line l
                                          WHERE l.tenant_id = d.tenant_id AND l.doc_month = d.doc_month
                                            AND l.document_id = d.id AND l.ledger_id = r.ledger_id))
   ORDER BY r.priority, r.amount_from DESC
   LIMIT 1
$$;

-- Simple transitions: submit, discard, back to draft.
CREATE FUNCTION doc.change_status(p_tenant uuid, p_document uuid, p_row_version int, p_to text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE d doc.document; rule uuid;
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  IF p_to NOT IN ('Submitted','Discarded','Draft') THEN
    RAISE EXCEPTION 'use the issue, reverse or void functions for %', p_to USING ERRCODE = 'BL031';
  END IF;
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = p_document FOR UPDATE;
  IF d.row_version <> p_row_version THEN
    RAISE EXCEPTION 'document changed since you loaded it' USING ERRCODE = 'BL080';
  END IF;
  IF p_to = 'Submitted' THEN
    rule := iam.approval_rule_for(p_tenant, p_document);
    IF rule IS NULL THEN
      RAISE EXCEPTION 'no approval rule applies; issue directly' USING ERRCODE = 'BL071';
    END IF;
    PERFORM doc.assert_lines_valid(p_tenant, p_document);
  END IF;
  UPDATE doc.document SET status = p_to WHERE tenant_id = p_tenant AND id = p_document;
  IF p_to = 'Submitted' THEN
    INSERT INTO iam.approval_request (tenant_id, id, document_id, rule_id, document_row_version, requested_by)
    VALUES (p_tenant, app.uuid_v7(), p_document, rule, d.row_version + 1, app.principal_id());
  END IF;
  IF d.status = 'Submitted' THEN   -- withdrawn
    UPDATE iam.approval_request SET status = 'Cancelled', decided_at = now()
     WHERE tenant_id = p_tenant AND document_id = p_document AND status = 'Pending';
  END IF;
END $$;

-- Record one approver's decision; the last level approves the request.
CREATE FUNCTION iam.decide(p_tenant uuid, p_request uuid, p_level smallint, p_decision text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r iam.approval_request; levels smallint;
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  INSERT INTO iam.approval_action (tenant_id, id, request_id, level, principal_id, decision, reason)
  VALUES (p_tenant, app.uuid_v7(), p_request, p_level, app.principal_id(), p_decision, p_reason);  -- guard trigger runs
  SELECT * INTO r FROM iam.approval_request WHERE tenant_id = p_tenant AND id = p_request;
  SELECT ar.levels INTO levels FROM iam.approval_rule ar WHERE ar.tenant_id = p_tenant AND ar.id = r.rule_id;
  IF p_decision = 'Reject' THEN
    UPDATE iam.approval_request SET status = 'Rejected', decided_at = now() WHERE tenant_id = p_tenant AND id = p_request;
    IF r.document_id IS NOT NULL THEN
      UPDATE doc.document SET status = 'Rejected' WHERE tenant_id = p_tenant AND id = r.document_id;
    END IF;
  ELSIF p_level >= levels THEN
    UPDATE iam.approval_request SET status = 'Approved', decided_at = now() WHERE tenant_id = p_tenant AND id = p_request;
  ELSE
    UPDATE iam.approval_request SET current_level = current_level + 1 WHERE tenant_id = p_tenant AND id = p_request;
  END IF;
END $$;

-- Issue (data model 11). p_lines come from the app's posting rules; the database checks them.
CREATE FUNCTION doc.issue_document(p_tenant uuid, p_document uuid, p_row_version int, p_lines jsonb,
                                   OUT number text, OUT voucher_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  d doc.document; t doc.document_type; series uuid; seq bigint; ck text; ctl uuid; party numeric; ev uuid := app.uuid_v7();
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = p_document FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document not found' USING ERRCODE = 'BL030'; END IF;
  IF d.row_version <> p_row_version THEN
    RAISE EXCEPTION 'document changed since you loaded it' USING ERRCODE = 'BL080';
  END IF;
  SELECT * INTO t FROM doc.document_type WHERE code = d.doc_type;

  -- 1. Approval
  IF d.status = 'Submitted' THEN
    IF NOT EXISTS (SELECT 1 FROM iam.approval_request
                    WHERE tenant_id = p_tenant AND document_id = p_document AND status = 'Approved'
                      AND document_row_version = d.row_version) THEN
      RAISE EXCEPTION 'document is not approved at this version' USING ERRCODE = 'BL071';
    END IF;
  ELSIF d.status = 'Draft' THEN
    IF iam.approval_rule_for(p_tenant, p_document) IS NOT NULL
       AND NOT iam.has_permission(p_tenant, app.principal_id(), lower(d.doc_type), 'post_without_approval',
                                  d.branch_id, d.segment_id) THEN
      RAISE EXCEPTION 'this document needs approval before issue' USING ERRCODE = 'BL071';
    END IF;
  ELSE
    RAISE EXCEPTION 'a % document cannot be issued', d.status USING ERRCODE = 'BL031';
  END IF;

  -- 2. Lines
  PERFORM doc.assert_lines_valid(p_tenant, p_document);

  -- 3. Party total: the control-ledger lines must equal the document total (Edge 75).
  IF t.control_role IS NOT NULL AND (d.cash_bank_ledger_id IS NULL OR d.doc_type IN ('RECEIPT','PAYMENT')) THEN
    ctl := cfg.role_ledger(p_tenant, t.control_role, d.posting_date);
    SELECT coalesce(sum(CASE t.control_side
                          WHEN 'D' THEN coalesce((l ->> 'debit')::numeric, 0) - coalesce((l ->> 'credit')::numeric, 0)
                          ELSE          coalesce((l ->> 'credit')::numeric, 0) - coalesce((l ->> 'debit')::numeric, 0) END), 0)
      INTO party
      FROM jsonb_array_elements(p_lines) l
     WHERE (l ->> 'ledger_id')::uuid = ctl;
    IF party <> d.gross_total THEN
      RAISE EXCEPTION 'party total % differs from document total %', party, d.gross_total USING ERRCODE = 'BL021';
    END IF;
  END IF;

  -- 4. Credit/debit note limit: open balance of the original, unless approved (FR-CN-2).
  IF d.doc_type IN ('CREDIT_NOTE','DEBIT_NOTE') AND d.status = 'Draft' AND
     d.gross_total > (SELECT coalesce(sum(open_amount), 0) FROM treasury.open_item
                       WHERE tenant_id = p_tenant AND document_id = d.ref_document_id) THEN
    RAISE EXCEPTION 'note exceeds the open balance of the original; submit it for approval' USING ERRCODE = 'BL071';
  END IF;

  -- 5. Period, then the number last (keeps the counter lock short)
  PERFORM ledger.assert_period_open(p_tenant, d.posting_date, d.branch_id, d.segment_id);
  SELECT s.id INTO series FROM cfg.number_series s
    JOIN cfg.fiscal_year fy ON (fy.tenant_id, fy.id) = (s.tenant_id, s.fiscal_year_id)
   WHERE s.tenant_id = p_tenant AND s.active AND s.branch_id = d.branch_id AND s.doc_type = d.doc_type
     AND (s.doc_subtype = d.doc_subtype OR s.doc_subtype IS NULL)   -- subtype series first, else the type's series
     AND d.document_date BETWEEN fy.start_date AND fy.end_date
   ORDER BY s.doc_subtype NULLS LAST LIMIT 1;
  IF series IS NULL THEN
    RAISE EXCEPTION 'no number series for % at branch on %', d.doc_type, d.document_date USING ERRCODE = 'BL010';
  END IF;
  SELECT tn.number, tn.seq, tn.cycle_key INTO number, seq, ck FROM cfg.take_number(p_tenant, series, d.document_date) tn;

  -- 6. Post
  voucher_id := ledger.post_voucher(p_tenant, p_document, 'Normal', NULL, p_lines);

  -- 7. Freeze
  UPDATE doc.document
     SET status = 'Issued', number = issue_document.number, number_series_id = series, number_seq = seq,
         number_cycle_key = ck, issued_at = now(), issued_by = app.principal_id(),
         void_allowed = d.doc_type IN ('SALES_INVOICE','CREDIT_NOTE')
                        AND coalesce((SELECT (value ->> 'void_allowed')::boolean
                                        FROM cfg.company_setting
                                       WHERE tenant_id = p_tenant AND key = 'pack.void_allowed'
                                         AND daterange(effective_from, effective_to, '[]') @> d.document_date), true)
   WHERE tenant_id = p_tenant AND id = p_document;

  -- 8. Open items, one per party on the control ledger (group receipts have several)
  IF t.creates_open_item THEN
    INSERT INTO treasury.open_item (tenant_id, document_id, sub_ledger_id, side, original_amount, open_amount,
                                    document_date, due_date, branch_id, segment_id)
    SELECT p_tenant, p_document, vl.sub_ledger_id, t.control_side, amt, amt, d.document_date, d.due_date, d.branch_id, d.segment_id
      FROM (SELECT x.sub_ledger_id,
                   sum(CASE t.control_side WHEN 'D' THEN x.debit - x.credit ELSE x.credit - x.debit END) AS amt
              FROM ledger.voucher_line x          -- qualified: voucher_id is also an OUT parameter (Edge 89)
             WHERE x.tenant_id = p_tenant AND x.posting_date = d.posting_date AND x.voucher_id = issue_document.voucher_id
               AND x.ledger_id = cfg.role_ledger(p_tenant, t.control_role, d.posting_date)
             GROUP BY x.sub_ledger_id) vl
     WHERE vl.amt > 0;
  END IF;

  -- 9. Outbox and job in the same transaction
  INSERT INTO integration.outbox_event (tenant_id, id, type, aggregate_type, aggregate_id, payload)
  VALUES (p_tenant, ev, 'document.issued', 'document', p_document,
          jsonb_build_object('doc_type', d.doc_type, 'number', number, 'voucher_id', voucher_id));
  -- Edge 91: add_job takes json, not jsonb, and there is no implicit jsonb-to-json cast.
  PERFORM graphile_worker.add_job('document_issued', json_build_object('event_id', ev, 'tenant_id', p_tenant));
  IF t.reportable AND EXISTS (SELECT 1 FROM compliance.connector_setting c
                               WHERE c.tenant_id = p_tenant AND c.enabled AND d.document_date >= c.sync_from) THEN
    PERFORM graphile_worker.add_job('authority_submit',
      json_build_object('tenant_id', p_tenant, 'document_id', p_document, 'kind',
                         CASE d.doc_type WHEN 'CREDIT_NOTE' THEN 'CreditNote' WHEN 'DEBIT_NOTE' THEN 'DebitNote' ELSE 'Issue' END),
      job_key => 'authority:' || p_document::text);    -- Edge 76: a retried issue never queues two submissions
  END IF;

  -- 10. Audit, same transaction
  INSERT INTO audit.entry (tenant_id, log, principal_id, action, object_type, object_id, after)
  VALUES (p_tenant, 'Entry', app.principal_id(), 'issue', 'document', p_document,
          jsonb_build_object('number', number, 'voucher_id', voucher_id, 'gross_total', d.gross_total));
END $$;
```

**Invoice with an attached journal** (FR-BI-6): `doc.issue_document_group(p_tenant, p_items jsonb)` calls `doc.issue_document` for each `{document_id, row_version, lines}` in one transaction, after checking that the journal carries the invoice's segment and date (PR-6). **Edge 77:** it always issues the journal before the invoice, so two concurrent group issues take the two counter locks in the same order and cannot deadlock.

```sql
CREATE FUNCTION doc.issue_document_group(p_tenant uuid, p_items jsonb)
RETURNS TABLE (document_id uuid, number text, voucher_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE i record; inv doc.document; j doc.document;
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  SELECT dd.* INTO inv FROM doc.document dd
   WHERE dd.tenant_id = p_tenant AND dd.id IN (SELECT (x ->> 'document_id')::uuid FROM jsonb_array_elements(p_items) x)
     AND dd.doc_type = 'SALES_INVOICE';
  SELECT dd.* INTO j FROM doc.document dd
   WHERE dd.tenant_id = p_tenant AND dd.id IN (SELECT (x ->> 'document_id')::uuid FROM jsonb_array_elements(p_items) x)
     AND dd.doc_type = 'JOURNAL';
  IF (j.segment_id, j.document_date, j.branch_id) IS DISTINCT FROM (inv.segment_id, inv.document_date, inv.branch_id) THEN
    RAISE EXCEPTION 'the attached journal must carry the invoice''s segment, branch and date (PR-6)' USING ERRCODE = 'BL040';
  END IF;
  FOR i IN SELECT (x ->> 'document_id')::uuid AS id, (x ->> 'row_version')::int AS rv, x -> 'lines' AS lines
             FROM jsonb_array_elements(p_items) x
             JOIN doc.document dd ON dd.tenant_id = p_tenant AND dd.id = (x ->> 'document_id')::uuid
            ORDER BY dd.doc_type       -- JOURNAL before SALES_INVOICE: a fixed order across all callers
  LOOP
    SELECT i.id, r.number, r.voucher_id INTO document_id, number, voucher_id
      FROM doc.issue_document(p_tenant, i.id, i.rv, i.lines) r;
    RETURN NEXT;
  END LOOP;
END $$;

-- Reverse (receipts, payments, journals, contras, post difference, opening balances) and void
-- (sales invoices and notes). Mirror built here, from the original voucher: nothing recalculated.
CREATE FUNCTION doc.mirror_document(p_tenant uuid, p_original uuid, p_new_id uuid, p_kind text,
                                    p_date date, p_reason uuid, p_extra_lines jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  o doc.document; ov ledger.voucher; lines jsonb; nd doc.document_type; new_type text; v uuid;
  series uuid; num text; seq bigint; ck text; released numeric; extra numeric;
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  SELECT * INTO o FROM doc.document WHERE tenant_id = p_tenant AND id = p_original FOR UPDATE;
  IF o.status <> 'Issued' THEN
    RAISE EXCEPTION 'only issued documents can be reversed or voided' USING ERRCODE = 'BL031';
  END IF;
  new_type := CASE p_kind WHEN 'Void' THEN 'VOID' ELSE 'REVERSAL' END;
  IF NOT EXISTS (SELECT 1 FROM doc.status_transition
                  WHERE doc_type = o.doc_type AND from_status = 'Issued'
                    AND to_status = CASE p_kind WHEN 'Void' THEN 'Voided' ELSE 'Reversed' END) THEN
    RAISE EXCEPTION '% cannot be %', o.doc_type, CASE p_kind WHEN 'Void' THEN 'voided' ELSE 'reversed' END
      USING ERRCODE = 'BL031', HINT = 'invoices are corrected by credit note or void (PR-19)';
  END IF;
  IF p_kind = 'Void' AND (NOT coalesce(o.void_allowed, false)
       OR NOT iam.has_permission(p_tenant, app.principal_id(), lower(o.doc_type), 'void', o.branch_id, o.segment_id)) THEN
    RAISE EXCEPTION 'void needs the Void permission and a pack that allows it' USING ERRCODE = 'BL031';
  END IF;
  SELECT * INTO ov FROM ledger.voucher WHERE tenant_id = p_tenant AND document_id = p_original;

  SELECT jsonb_agg(jsonb_build_object(
           'ledger_id', vl.ledger_id, 'sub_ledger_id', vl.sub_ledger_id,
           'debit', vl.credit, 'credit', vl.debit,
           'source_doc_month', vl.source_doc_month, 'source_line_id', vl.source_line_id, 'narration', vl.narration,
           'dimensions', coalesce((SELECT jsonb_agg(jsonb_build_object('dimension_id', x.dimension_id,
                                                                       'dimension_value_id', x.dimension_value_id))
                                     FROM ledger.voucher_line_dimension x
                                    WHERE x.tenant_id = vl.tenant_id AND x.posting_date = vl.posting_date
                                      AND x.voucher_id = vl.voucher_id AND x.line_no = vl.line_no), '[]'))
           ORDER BY vl.line_no)
    INTO lines
    FROM ledger.voucher_line vl
   WHERE vl.tenant_id = p_tenant AND vl.posting_date = ov.posting_date AND vl.voucher_id = ov.id;

  -- Voiding a deferred invoice also takes back what was already released (posting rules 12).
  -- Edge 78: the extra lines are computed by the app but must total exactly the released schedule rows.
  SELECT coalesce(sum(amount), 0) INTO released FROM ledger.deferral_schedule
   WHERE tenant_id = p_tenant AND document_id = p_original AND status = 'Released';
  SELECT coalesce(sum(coalesce((l ->> 'debit')::numeric, 0)), 0) INTO extra
    FROM jsonb_array_elements(coalesce(p_extra_lines, '[]')) l;
  IF extra <> released THEN
    RAISE EXCEPTION 'release reversal lines (%) must equal released deferral (%)', extra, released USING ERRCODE = 'BL020';
  END IF;
  lines := lines || coalesce(p_extra_lines, '[]');

  INSERT INTO doc.document (tenant_id, id, doc_type, status, document_date, posting_date, branch_id, segment_id,
                            sub_ledger_id, ref_document_id, reason_code_id, gross_total, system_generated, created_by)
  VALUES (p_tenant, p_new_id, new_type, 'Draft', p_date, p_date, o.branch_id, o.segment_id,
          o.sub_ledger_id, p_original, p_reason, 0, true, app.principal_id());

  PERFORM ledger.assert_period_open(p_tenant, p_date, o.branch_id, o.segment_id);
  SELECT s.id INTO series FROM cfg.number_series s
    JOIN cfg.fiscal_year fy ON (fy.tenant_id, fy.id) = (s.tenant_id, s.fiscal_year_id)
   WHERE s.tenant_id = p_tenant AND s.active AND s.branch_id = o.branch_id AND s.doc_type = new_type
     AND p_date BETWEEN fy.start_date AND fy.end_date;                         -- PR-18: own series
  SELECT tn.number, tn.seq, tn.cycle_key INTO num, seq, ck FROM cfg.take_number(p_tenant, series, p_date) tn;

  v := ledger.post_voucher(p_tenant, p_new_id, p_kind, ov.id, lines);

  UPDATE doc.document SET status = 'Issued', number = num, number_series_id = series, number_seq = seq,
         number_cycle_key = ck, issued_at = now(), issued_by = app.principal_id()
   WHERE tenant_id = p_tenant AND id = p_new_id;
  INSERT INTO doc.document_link (tenant_id, id, from_document_id, to_document_id, link_type, created_by)
  VALUES (p_tenant, app.uuid_v7(), p_new_id, p_original, CASE p_kind WHEN 'Void' THEN 'VOIDS' ELSE 'REVERSES' END,
          app.principal_id());

  -- Reopen what it settled: reversing allocation rows for every live allocation (posting rules 12).
  INSERT INTO treasury.allocation (tenant_id, id, settling_document_id, target_document_id, sub_ledger_id, amount,
                                   allocated_on, method, reverses_allocation_id, created_by)
  SELECT a.tenant_id, app.uuid_v7(), a.settling_document_id, a.target_document_id, a.sub_ledger_id, a.amount,
         greatest(p_date, a.allocated_on), 'System', a.id, app.principal_id()
    FROM treasury.allocation a
   WHERE a.tenant_id = p_tenant AND p_original IN (a.settling_document_id, a.target_document_id)
     AND a.reverses_allocation_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM treasury.allocation r WHERE r.tenant_id = a.tenant_id AND r.reverses_allocation_id = a.id)
   ORDER BY a.id;
  UPDATE treasury.open_item SET open_amount = 0, closed_reason = CASE p_kind WHEN 'Void' THEN 'Voided' ELSE 'Reversed' END,
         updated_at = now()
   WHERE tenant_id = p_tenant AND document_id = p_original;

  UPDATE ledger.deferral_schedule SET status = 'Cancelled'
   WHERE tenant_id = p_tenant AND document_id = p_original AND status = 'Planned';

  UPDATE doc.document SET status = CASE p_kind WHEN 'Void' THEN 'Voided' ELSE 'Reversed' END
   WHERE tenant_id = p_tenant AND id = p_original;

  -- Linked journal: flagged, never reversed automatically (FR-BI-6).
  INSERT INTO doc.linked_journal_decision (tenant_id, id, journal_id, status, raised_by_document_id, created_by)
  SELECT p_tenant, app.uuid_v7(), l.from_document_id, 'Pending', p_original, app.principal_id()
    FROM doc.document_link l
   WHERE l.tenant_id = p_tenant AND l.to_document_id = p_original AND l.link_type = 'ATTACHED_JOURNAL';

  IF p_kind = 'Void' THEN
    PERFORM graphile_worker.add_job('authority_submit',
      json_build_object('tenant_id', p_tenant, 'document_id', p_original, 'kind', 'Void'),
      job_key => 'authority-void:' || p_original::text);
  END IF;
  INSERT INTO audit.entry (tenant_id, log, principal_id, action, object_type, object_id, reason, after)
  VALUES (p_tenant, 'Entry', app.principal_id(), lower(p_kind), 'document', p_original,
          (SELECT name FROM cfg.reason_code WHERE tenant_id = p_tenant AND id = p_reason),
          jsonb_build_object('by_document', p_new_id, 'number', num));
  RETURN p_new_id;
END $$;

CREATE FUNCTION doc.reverse_document(p_tenant uuid, p_original uuid, p_new_id uuid, p_date date, p_reason uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT doc.mirror_document(p_tenant, p_original, p_new_id, 'Reversal', p_date, p_reason, NULL)
$$;
CREATE FUNCTION doc.void_document(p_tenant uuid, p_original uuid, p_new_id uuid, p_date date, p_reason uuid,
                                  p_release_reversal_lines jsonb DEFAULT NULL)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT doc.mirror_document(p_tenant, p_original, p_new_id, 'Void', p_date, p_reason, p_release_reversal_lines)
$$;

-- PDF hash, set once by the PDF job (FR-BI-5).
CREATE FUNCTION doc.set_pdf(p_tenant uuid, p_document uuid, p_object_key text, p_sha256 bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  UPDATE doc.document SET pdf_object_key = p_object_key, pdf_sha256 = p_sha256
   WHERE tenant_id = p_tenant AND id = p_document AND pdf_sha256 IS NULL AND status <> 'Draft';
  IF NOT FOUND THEN RAISE EXCEPTION 'PDF already set or document not issued' USING ERRCODE = 'BL030'; END IF;
END $$;

-- Period close (FR-PC-0..3). Edge 79: hard close in date order, and only the latest Closed period may
-- reopen (MG-3), so a closed later period never sits on top of a changed earlier one.
CREATE FUNCTION cfg.set_period_state(p_tenant uuid, p_period uuid, p_to text, p_reason text, p_approval uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE p cfg.fiscal_period; fy cfg.fiscal_year; perm text;
BEGIN
  PERFORM doc.assert_tenant(p_tenant);
  SELECT * INTO p FROM cfg.fiscal_period WHERE tenant_id = p_tenant AND id = p_period FOR UPDATE;  -- waits for postings (FOR SHARE)
  SELECT * INTO fy FROM cfg.fiscal_year WHERE tenant_id = p_tenant AND id = p.fiscal_year_id;
  perm := CASE WHEN p_to = 'SoftClosed' AND p.state = 'Open' THEN 'soft_close'
               WHEN p_to = 'Closed' THEN 'hard_close'
               ELSE 'reopen' END;
  IF NOT iam.has_permission(p_tenant, app.principal_id(), 'period', perm, NULL, NULL) THEN
    RAISE EXCEPTION 'missing permission period.%', perm USING ERRCODE = 'BL031';
  END IF;
  IF (p.state, p_to) NOT IN (('Open','SoftClosed'), ('SoftClosed','Open'), ('SoftClosed','Closed'), ('Closed','SoftClosed')) THEN
    RAISE EXCEPTION 'period cannot go from % to %', p.state, p_to USING ERRCODE = 'BL031';
  END IF;
  IF p_to = 'SoftClosed' AND p.state = 'Open' THEN
    -- Checklist items the database can prove (FR-PC-1); the rest are reported by the app.
    IF EXISTS (SELECT 1 FROM ledger.deferral_schedule WHERE tenant_id = p_tenant AND period_id = p_period AND status = 'Planned') THEN
      RAISE EXCEPTION 'deferral releases are due in this period' USING ERRCODE = 'BL090';
    END IF;
    IF EXISTS (SELECT 1 FROM compliance.authority_submission s JOIN doc.document d ON (d.tenant_id, d.id) = (s.tenant_id, s.document_id)
                WHERE s.tenant_id = p_tenant AND s.status <> 'Acknowledged' AND d.document_date BETWEEN p.start_date AND p.end_date) THEN
      RAISE EXCEPTION 'unacknowledged authority submissions in this period' USING ERRCODE = 'BL090';
    END IF;
  END IF;
  IF p_to = 'Closed' THEN
    IF EXISTS (SELECT 1 FROM cfg.fiscal_period WHERE tenant_id = p_tenant AND end_date < p.start_date AND state <> 'Closed') THEN
      RAISE EXCEPTION 'close earlier periods first' USING ERRCODE = 'BL090';
    END IF;
    IF EXISTS (SELECT 1 FROM ledger.balance_delta WHERE tenant_id = p_tenant AND period_id = p_period) THEN
      RAISE EXCEPTION 'balances are still rolling up; retry in a few seconds' USING ERRCODE = 'BL090';
    END IF;
    INSERT INTO ledger.period_snapshot (tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit)
    SELECT tenant_id, period_id, ledger_id, branch_id, segment_id, sub_ledger_id, debit, credit
      FROM ledger.period_balance WHERE tenant_id = p_tenant AND period_id = p_period;
  END IF;
  IF p.state = 'Closed' THEN                           -- reopen
    IF fy.migrated_closed OR fy.state = 'Closed' THEN
      RAISE EXCEPTION 'periods of a closed or migrated year never reopen' USING ERRCODE = 'BL090';
    END IF;
    IF p_approval IS NULL OR NOT EXISTS (SELECT 1 FROM iam.approval_request
                                          WHERE tenant_id = p_tenant AND id = p_approval AND status = 'Approved') THEN
      RAISE EXCEPTION 'reopening needs an approved request (FR-PC-2)' USING ERRCODE = 'BL071';
    END IF;
    IF EXISTS (SELECT 1 FROM cfg.fiscal_period WHERE tenant_id = p_tenant AND start_date > p.end_date AND state = 'Closed') THEN
      RAISE EXCEPTION 'reopen later closed periods first' USING ERRCODE = 'BL090';
    END IF;
  END IF;
  UPDATE cfg.fiscal_period
     SET state = p_to,
         soft_closed_at = CASE WHEN p_to = 'SoftClosed' THEN now() ELSE soft_closed_at END,
         soft_closed_by = CASE WHEN p_to = 'SoftClosed' THEN app.principal_id() ELSE soft_closed_by END,
         closed_at = CASE WHEN p_to = 'Closed' THEN now() END,
         closed_by = CASE WHEN p_to = 'Closed' THEN app.principal_id() END
   WHERE tenant_id = p_tenant AND id = p_period;
  INSERT INTO cfg.fiscal_period_event (tenant_id, id, period_id, from_state, to_state, reason, approval_request_id, created_by)
  VALUES (p_tenant, app.uuid_v7(), p_period, p.state, p_to, p_reason, p_approval, app.principal_id());
  INSERT INTO audit.entry (tenant_id, log, principal_id, action, object_type, object_id, before, after, reason)
  VALUES (p_tenant, 'System', app.principal_id(), 'period_state', 'fiscal_period', p_period,
          jsonb_build_object('state', p.state), jsonb_build_object('state', p_to), p_reason);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'doc.change_status(uuid,uuid,int,text)', 'iam.decide(uuid,uuid,smallint,text,text)',
    'doc.issue_document(uuid,uuid,int,jsonb)', 'doc.issue_document_group(uuid,jsonb)',
    'doc.mirror_document(uuid,uuid,uuid,text,date,uuid,jsonb)',
    'doc.reverse_document(uuid,uuid,uuid,date,uuid)', 'doc.void_document(uuid,uuid,uuid,date,uuid,jsonb)',
    'doc.set_pdf(uuid,uuid,text,bytea)', 'cfg.set_period_state(uuid,uuid,text,text,uuid)',
    'cfg.create_fiscal_year(uuid,uuid,text,date,date)', 'cfg.take_number(uuid,uuid,date)',
    'ledger.post_voucher(uuid,uuid,text,uuid,jsonb)', 'ledger.assert_period_open(uuid,date,uuid,uuid)',
    'iam.has_permission(uuid,uuid,text,text,uuid,uuid)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO ledger_owner', f);
  END LOOP;
END $$;
```

### 4.17 `0016_rls_grants.sql`

```sql
SET lock_timeout = '5s';

-- Tenant isolation on every business table (security 6.2), FORCE so even owners are filtered.
-- (SELECT app.tenant_id()) is an InitPlan: evaluated once per query, so the planner can use
-- tenant_id-leading indexes. Edge 80: a bare function call per row would defeat them.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS t
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname IN ('iam','cfg','tax','doc','treasury','ledger','recon','compliance','audit','integration')
       AND c.relkind IN ('r','p') AND NOT c.relispartition
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', r.t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %s
                      USING (tenant_id = (SELECT app.tenant_id()))
                      WITH CHECK (tenant_id = (SELECT app.tenant_id()))$p$, r.t);
  END LOOP;
END $$;

-- Data scope (PRD 5): restrictive, so it narrows the tenant policy. The app expands node scopes to
-- the list of segment ids once per transaction (app.scope_segments), so the policy is a plain
-- equality test that indexes can use (section 9, item 7). Workers set app.scope_all = true.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doc.document','ledger.voucher','ledger.voucher_line','treasury.open_item',
                           'ledger.period_balance'] LOOP
    EXECUTE format($p$CREATE POLICY data_scope ON %s AS RESTRICTIVE
      USING ((SELECT app.setting_bool('app.scope_all'))
             OR branch_id  = ANY ((SELECT app.setting_uuids('app.scope_branches'))::uuid[])
             OR segment_id = ANY ((SELECT app.setting_uuids('app.scope_segments'))::uuid[])
             %s)$p$,
      t, CASE WHEN t = 'doc.document'
              THEN $o$OR ((SELECT app.setting_bool('app.scope_own')) AND created_by = (SELECT app.principal_id()))$o$
              ELSE '' END);
  END LOOP;
END $$;

-- Reference tables (no tenant): read-only for everyone who works.
GRANT SELECT ON cfg.currency, cfg.account_nature, cfg.ledger_role, cfg.calendar_month, tax.pack, tax.pack_version,
                iam.permission, iam.sod_conflict, doc.document_type, doc.document_subtype, doc.document_type_status,
                doc.status_transition
  TO app, report_ro, ledger_owner, ledger_worker;

-- app: read everything in its tenant; write masters and drafts; never DELETE issued data.
GRANT SELECT ON ALL TABLES IN SCHEMA iam, cfg, tax, doc, treasury, ledger, recon, compliance, integration TO app;
GRANT INSERT, UPDATE ON
  cfg.company, cfg.company_setting, cfg.branch, cfg.fiscal_year, cfg.hierarchy_level, cfg.hierarchy_node,
  cfg.dimension, cfg.dimension_value, cfg.account_group, cfg.sub_ledger_type, cfg.ledger, cfg.sub_ledger,
  cfg.party, cfg.party_bank_account, cfg.customer, cfg.vendor, cfg.employee, cfg.service_type, cfg.service,
  cfg.bill_term, cfg.bill_term_sequence, cfg.payment_mode, cfg.reason_code, cfg.number_series,
  tax.tax_type, tax.tax_code, tax.tax_category, tax.withholding_class,
  iam.principal, iam.role, iam.role_assignment, iam.api_client, iam.approval_rule, iam.session,
  doc.document, doc.journal_template, treasury.cheque, treasury.withholding_line,
  integration.import_job, integration.notification, compliance.connector_setting
TO app;
GRANT INSERT ON
  cfg.ledger_event, cfg.ledger_role_map, cfg.document_template, tax.tax_rate, tax.party_rule, tax.threshold,
  tax.service_type_tax_code, tax.service_tax_code, iam.role_permission, iam.role_assignment_scope,
  doc.document_link, doc.linked_journal_decision, treasury.allocation, treasury.cheque_event,
  treasury.withholding_certificate, treasury.withholding_remittance_item, treasury.post_difference_detail,
  recon.statement, recon.statement_line, recon.match, recon.finalisation,
  integration.idempotency_key, integration.import_row_error, integration.outbox_event,
  compliance.authority_submission, compliance.authority_attempt, audit.entry
TO app;
GRANT UPDATE (status, ack_reference, acknowledged_at) ON compliance.authority_submission TO app;
GRANT UPDATE (effective_to) ON tax.tax_rate, tax.party_rule, tax.threshold, cfg.ledger_role_map TO app;
-- Edge 81: removing a line from a draft is a DELETE; the child guard allows it only on drafts.
GRANT INSERT, UPDATE, DELETE ON doc.document_line, doc.document_line_dimension, doc.document_tax_line, doc.document_term TO app;
GRANT DELETE ON tax.service_tax_code, tax.service_type_tax_code, iam.role_permission, iam.role_assignment_scope TO app;
GRANT INSERT, UPDATE ON iam.approval_request TO app;
-- Edge 59: SELECT ... FOR KEY SHARE in the child guard needs UPDATE on doc.document; app has it.
GRANT SELECT ON audit.entry, audit.chain, audit.anchor TO app;
GRANT USAGE ON SEQUENCE audit.entry_seq TO app, ledger_owner;   -- the seq column default calls nextval

-- Function owners get exactly what their functions touch.
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA doc, ledger, treasury TO ledger_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA cfg, tax, iam TO ledger_owner;
GRANT UPDATE ON cfg.fiscal_period, cfg.number_counter, cfg.company, ledger.deferral_schedule TO ledger_owner;
GRANT INSERT ON cfg.number_counter, cfg.fiscal_year, cfg.fiscal_period, cfg.fiscal_period_event,
                integration.outbox_event, audit.entry, iam.approval_action TO ledger_owner;
GRANT INSERT, UPDATE ON iam.approval_request TO ledger_owner;
GRANT SELECT ON compliance.connector_setting, compliance.authority_submission TO ledger_owner;
GRANT USAGE ON SCHEMA graphile_worker TO ledger_owner;
GRANT EXECUTE ON FUNCTION graphile_worker.add_job TO ledger_owner;   -- Graphile Worker installs its own schema first

GRANT SELECT, UPDATE, DELETE ON ledger.balance_delta TO ledger_worker;   -- UPDATE: FOR UPDATE SKIP LOCKED needs it (Edge 59)
GRANT SELECT, INSERT, UPDATE ON ledger.period_balance TO ledger_worker;
GRANT SELECT, INSERT, DELETE ON audit.chain_pending TO audit_writer;
GRANT SELECT ON audit.entry TO audit_writer;
GRANT SELECT, INSERT ON audit.chain TO audit_writer;
GRANT DELETE, SELECT ON integration.idempotency_key, iam.session TO maint;

-- Functions. Edge 88: default EXECUTE is revoked (Edge 53), but helper functions called from
-- triggers and RLS policies (app.tenant_id, doc.line_problem, cfg.is_segment_node...) are checked
-- against the role running the statement. Grant all, then take back the internal definer functions.
-- Belt and braces: the default-privilege revoke in 0001 only covers functions created by owner.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app, iam, cfg, tax, doc, treasury, ledger, audit, compliance, integration, ops
  FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app, iam, cfg, tax, doc, treasury, ledger, audit, compliance, integration
  TO app, report_ro, ledger_owner, ledger_worker, audit_writer, maint;
REVOKE EXECUTE ON FUNCTION
  cfg.take_number(uuid,uuid,date), ledger.post_voucher(uuid,uuid,text,uuid,jsonb),
  ledger.assert_period_open(uuid,date,uuid,uuid), doc.mirror_document(uuid,uuid,uuid,text,date,uuid,jsonb)
FROM app, report_ro, ledger_worker, audit_writer, maint;
REVOKE EXECUTE ON FUNCTION
  doc.issue_document(uuid,uuid,int,jsonb), doc.issue_document_group(uuid,jsonb), doc.change_status(uuid,uuid,int,text),
  doc.reverse_document(uuid,uuid,uuid,date,uuid), doc.void_document(uuid,uuid,uuid,date,uuid,jsonb),
  doc.set_pdf(uuid,uuid,text,bytea), cfg.set_period_state(uuid,uuid,text,text,uuid),
  cfg.create_fiscal_year(uuid,uuid,text,date,date), iam.decide(uuid,uuid,smallint,text,text),
  ledger.rollup_balances(uuid,int), audit.chain_next(uuid,int)
FROM report_ro;

-- Reports on the replica: SELECT under the same RLS. Edge 82: views run with their owner's rights
-- unless security_invoker is set; every reporting view is created WITH (security_invoker = true).
GRANT SELECT ON ALL TABLES IN SCHEMA cfg, tax, doc, treasury, ledger, recon, compliance TO report_ro;
REVOKE SELECT ON cfg.party_bank_account, compliance.connector_setting FROM report_ro;

-- Operators: masked views only (security 6.1).
CREATE VIEW ops.v_party WITH (security_invoker = false) AS
  SELECT tenant_id, id, legal_name, tax_id_norm, registration_status, residency, active, created_at FROM cfg.party;
CREATE VIEW ops.v_document WITH (security_invoker = false) AS
  SELECT tenant_id, id, doc_type, status, number, document_date, branch_id, segment_id, gross_total, issued_at FROM doc.document;
GRANT SELECT ON ops.v_party, ops.v_document TO ops_ro;
```

**Edge 54 (again).** Grants are on parent tables only. A partition created later has no grants, so the app can never read a partition directly and skip the parent's RLS. A CI query proves it: `SELECT relname FROM pg_class WHERE relispartition AND has_table_privilege('app', oid, 'SELECT')` must return nothing.

`ops.v_*` views run as their owner (`security_invoker = false`) on purpose, so `ops_ro` can see across RLS without being granted the base tables; they leave out every encrypted, personal or credential column.

### 4.18 `0017_partitions_ops.sql`

```sql
SET lock_timeout = '5s';

-- Edge 83: FOR VALUES FROM ('2026-10-01') on a timestamptz column is read in the session time zone.
-- The function pins TimeZone to UTC so audit and outbox partitions start at 00:00 UTC every time.
CREATE FUNCTION ops.ensure_monthly_partitions(p_parent regclass, p_from date, p_months int) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET TimeZone = 'UTC' AS $$
DECLARE sch text; tbl text; m date; part text; n int := 0;
BEGIN
  SELECT ns.nspname, c.relname INTO sch, tbl
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE c.oid = p_parent AND c.relkind = 'p';
  IF NOT FOUND THEN RAISE EXCEPTION '% is not a partitioned table', p_parent; END IF;
  FOR i IN 0 .. p_months - 1 LOOP
    m := (date_trunc('month', p_from) + make_interval(months => i))::date;
    part := tbl || '_' || to_char(m, 'YYYYMM');
    IF to_regclass(format('%I.%I', sch, part)) IS NULL THEN
      EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)
                      WITH (autovacuum_vacuum_insert_scale_factor = 0.02)',      -- Edge 47
                     sch, part, sch, tbl, m, (m + interval '1 month')::date);
      EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC', sch, part);            -- Edge 54
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION ops.ensure_monthly_partitions(regclass, date, int) TO app;   -- monthly cron job, imports

-- Edge 84: no DEFAULT partition. A row for a month with no partition fails loudly (and the import or
-- job creates the partition first) instead of landing in a default partition that later blocks
-- creating that month's partition.
DO $$
DECLARE t regclass;
BEGIN
  FOREACH t IN ARRAY ARRAY['doc.document_line','doc.document_line_dimension','doc.document_tax_line',
                           'doc.document_term','ledger.voucher_line','ledger.voucher_line_dimension',
                           'audit.entry','integration.outbox_event']::regclass[] LOOP
    PERFORM ops.ensure_monthly_partitions(t, (date_trunc('month', now()) - interval '1 month')::date, 14);
  END LOOP;
END $$;
-- Onboarding (PRD 11): the import job calls ensure_monthly_partitions for the onboarding fiscal year
-- and any history it loads, before posting opening balances.

-- Retention purges, in small batches so they never hold long locks.
CREATE FUNCTION ops.purge_idempotency(p_older_than interval DEFAULT '7 days', p_batch int DEFAULT 5000)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n int;
BEGIN
  DELETE FROM integration.idempotency_key
   WHERE ctid = ANY (ARRAY(SELECT ctid FROM integration.idempotency_key
                            WHERE created_at < now() - p_older_than LIMIT p_batch));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
ALTER FUNCTION ops.purge_idempotency(interval, int) OWNER TO maint;
GRANT EXECUTE ON FUNCTION ops.purge_idempotency(interval, int) TO app;

-- Invariant checks (data model 21). Each view returns violations; empty means healthy.
-- Run nightly on the replica and after every restore; any row pages on-call.
CREATE VIEW ops.chk_unbalanced_vouchers WITH (security_invoker = true) AS
  SELECT v.tenant_id, v.id, v.posting_date, sum(l.debit) AS dr, sum(l.credit) AS cr, count(*) AS lines, v.line_count
    FROM ledger.voucher v
    JOIN ledger.voucher_line l ON l.tenant_id = v.tenant_id AND l.posting_date = v.posting_date AND l.voucher_id = v.id
   GROUP BY v.tenant_id, v.id, v.posting_date, v.line_count, v.total_debit
  HAVING sum(l.debit) <> sum(l.credit) OR sum(l.debit) <> v.total_debit OR count(*) <> v.line_count;

CREATE VIEW ops.chk_period_balance WITH (security_invoker = true) AS
  WITH lines AS (
    SELECT v.tenant_id, v.period_id, l.ledger_id, l.branch_id, l.segment_id, l.sub_ledger_id,
           sum(l.debit) AS dr, sum(l.credit) AS cr
      FROM ledger.voucher_line l
      JOIN ledger.voucher v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
     GROUP BY 1, 2, 3, 4, 5, 6)
  SELECT coalesce(l.tenant_id, b.tenant_id) AS tenant_id, coalesce(l.period_id, b.period_id) AS period_id,
         coalesce(l.ledger_id, b.ledger_id) AS ledger_id, l.dr, l.cr, b.debit, b.credit
    FROM lines l
    FULL JOIN ledger.v_balance_live b
      ON (b.tenant_id, b.period_id, b.ledger_id, b.branch_id, b.segment_id) = (l.tenant_id, l.period_id, l.ledger_id, l.branch_id, l.segment_id)
     AND b.sub_ledger_id IS NOT DISTINCT FROM l.sub_ledger_id
   WHERE l.dr IS DISTINCT FROM b.debit OR l.cr IS DISTINCT FROM b.credit;

CREATE VIEW ops.chk_trial_balance WITH (security_invoker = true) AS
  SELECT tenant_id, sum(debit) AS dr, sum(credit) AS cr FROM ledger.v_balance_live
   GROUP BY tenant_id HAVING sum(debit) <> sum(credit);

-- Gap-free: each series and cycle runs 1..n with no gap and no duplicate.
CREATE VIEW ops.chk_number_gaps WITH (security_invoker = true) AS
  SELECT tenant_id, number_series_id, number_cycle_key, count(*) AS issued, min(number_seq) AS lo, max(number_seq) AS hi
    FROM doc.document WHERE number_seq IS NOT NULL
   GROUP BY 1, 2, 3
  HAVING min(number_seq) <> 1 OR max(number_seq) <> count(*) OR count(*) <> count(DISTINCT number_seq);

CREATE VIEW ops.chk_open_items WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.document_id, o.sub_ledger_id, o.open_amount,
         o.original_amount - coalesce(a.live, 0) AS expected
    FROM treasury.open_item o
    LEFT JOIN LATERAL (
      SELECT sum(CASE WHEN x.reverses_allocation_id IS NULL THEN x.amount ELSE -x.amount END) AS live
        FROM treasury.allocation x
       WHERE x.tenant_id = o.tenant_id AND x.sub_ledger_id = o.sub_ledger_id
         AND o.document_id IN (x.settling_document_id, x.target_document_id)) a ON true
   WHERE o.closed_reason IS DISTINCT FROM 'Voided' AND o.closed_reason IS DISTINCT FROM 'Reversed'
     AND o.open_amount <> o.original_amount - coalesce(a.live, 0);

CREATE VIEW ops.chk_cash_balance WITH (security_invoker = true) AS
  SELECT c.tenant_id, c.ledger_id, c.balance, coalesce(sum(l.debit - l.credit), 0) AS from_lines
    FROM ledger.cash_balance c
    LEFT JOIN ledger.voucher_line l ON l.tenant_id = c.tenant_id AND l.ledger_id = c.ledger_id
   GROUP BY 1, 2, 3 HAVING c.balance <> coalesce(sum(l.debit - l.credit), 0);

GRANT SELECT ON ops.chk_unbalanced_vouchers, ops.chk_period_balance, ops.chk_trial_balance,
                ops.chk_number_gaps, ops.chk_open_items, ops.chk_cash_balance TO report_ro, app;
```

The audit chain check walks `audit.chain` in `chain_seq` order recomputing `sha256(prev || audit.canonical(entry))`; it runs in the worker, not as a view, because it streams millions of rows.

### 4.19 `0018_seed_reference.sql`

```sql
SET lock_timeout = '5s';

INSERT INTO cfg.currency VALUES
  ('LKR', 'Sri Lankan Rupee', 2, 'Rupees', 'Cents'),
  ('NPR', 'Nepalese Rupee',   2, 'Rupees', 'Paisa');

INSERT INTO cfg.account_nature VALUES
  (1, 'Assets', 'BalanceSheet', 'D'), (2, 'Liabilities', 'BalanceSheet', 'C'), (3, 'Equity', 'BalanceSheet', 'C'),
  (4, 'Income', 'ProfitAndLoss', 'C'), (5, 'Expense', 'ProfitAndLoss', 'D');

INSERT INTO cfg.ledger_role (code, nature_code, sub_ledger_type, required_before_first_posting) VALUES
  ('TRADE_RECEIVABLES', 1, 'CUSTOMER', true), ('TRADE_PAYABLES', 2, 'VENDOR', true),
  ('OUTPUT_VAT', 2, NULL, true), ('INPUT_VAT', 1, NULL, true),
  ('SSCL_PAYABLE', 2, NULL, false), ('INPUT_SSCL', 1, NULL, false),
  ('WITHHOLDING_PAYABLE', 2, 'VENDOR', true), ('WITHHOLDING_RECEIVABLE', 1, 'CUSTOMER', true),
  ('ROUNDING_OFF', 5, NULL, true), ('EXCHANGE_GAIN_LOSS', 5, NULL, true), ('BANK_CHARGES', 5, NULL, true),
  ('RETAINED_EARNINGS', 3, NULL, true), ('SUSPENSE', 1, NULL, true),
  ('DEFERRED_INCOME', 2, NULL, false), ('DEFAULT_INCOME', 4, NULL, true);

INSERT INTO doc.document_type (code, control_role, control_side, creates_open_item, reportable) VALUES
  ('SALES_INVOICE',    'TRADE_RECEIVABLES', 'D', true,  true),
  ('CREDIT_NOTE',      'TRADE_RECEIVABLES', 'C', true,  true),
  ('PURCHASE_INVOICE', 'TRADE_PAYABLES',    'C', true,  false),
  ('DEBIT_NOTE',       'TRADE_PAYABLES',    'D', true,  false),
  ('RECEIPT',          'TRADE_RECEIVABLES', 'C', true,  false),
  ('PAYMENT',          'TRADE_PAYABLES',    'D', true,  false),
  ('JOURNAL', NULL, NULL, false, false), ('CONTRA', NULL, NULL, false, false),
  ('POST_DIFFERENCE', NULL, NULL, false, false), ('REVERSAL', NULL, NULL, false, false),
  ('VOID', NULL, NULL, false, false), ('DEFERRAL_RELEASE', NULL, NULL, false, false),
  ('YEAR_END_CLOSE', NULL, NULL, false, false), ('OPENING_BALANCE', NULL, NULL, false, false),
  ('WITHHOLDING_REMITTANCE', NULL, NULL, false, false);

INSERT INTO doc.document_subtype VALUES
  ('SALES_INVOICE','Sales'), ('SALES_INVOICE','Service'), ('SALES_INVOICE','Abbreviated'),
  ('SALES_INVOICE','Credit'), ('SALES_INVOICE','Cash'),
  ('CREDIT_NOTE','Return'), ('CREDIT_NOTE','Adjustment'), ('DEBIT_NOTE','Return'), ('DEBIT_NOTE','Adjustment'),
  ('PURCHASE_INVOICE','Purchase'), ('PURCHASE_INVOICE','Service'),
  ('RECEIPT','Bank'), ('RECEIPT','Cash'), ('RECEIPT','Group'), ('PAYMENT','Bank'), ('PAYMENT','Cash'), ('PAYMENT','Group'),
  ('JOURNAL','Manual'), ('JOURNAL','Reversing'), ('JOURNAL','Allocation');

-- Every type: Draft, Submitted, Rejected, Discarded, Issued.
INSERT INTO doc.document_type_status
SELECT t.code, s FROM doc.document_type t, unnest(ARRAY['Draft','Submitted','Rejected','Discarded','Issued']) s;
-- Reversible (PR-19: not invoices or notes).
INSERT INTO doc.document_type_status
SELECT code, 'Reversed' FROM doc.document_type
 WHERE code IN ('RECEIPT','PAYMENT','JOURNAL','CONTRA','POST_DIFFERENCE','OPENING_BALANCE','WITHHOLDING_REMITTANCE');
-- Voidable (sales invoices and notes, special permission).
INSERT INTO doc.document_type_status VALUES ('SALES_INVOICE','Voided'), ('CREDIT_NOTE','Voided');

INSERT INTO doc.status_transition
SELECT t.code, f, x FROM doc.document_type t,
  (VALUES ('Draft','Submitted'), ('Draft','Issued'), ('Draft','Discarded'), ('Submitted','Issued'),
          ('Submitted','Rejected'), ('Submitted','Draft'), ('Rejected','Draft'), ('Rejected','Discarded')) v(f, x);
INSERT INTO doc.status_transition SELECT doc_type, 'Issued', status FROM doc.document_type_status
 WHERE status IN ('Reversed','Voided');

-- Permissions (PRD 5). Abbreviated; the full list is generated from the route decorators' catalogue.
INSERT INTO iam.permission (id, module, action, is_special) VALUES
  (1, 'sales_invoice', 'create', false), (2, 'sales_invoice', 'approve', false), (3, 'sales_invoice', 'issue', false),
  (4, 'sales_invoice', 'void', true), (5, 'sales_invoice', 'post_without_approval', false),
  (6, 'credit_note', 'void', true), (7, 'journal', 'create', false), (8, 'journal', 'approve', false),
  (9, 'period', 'soft_close', false), (10, 'period', 'post_soft_closed', false), (11, 'period', 'hard_close', false),
  (12, 'period', 'reopen', false), (13, 'party', 'change_bank_details', false), (14, 'payment', 'approve', false),
  (15, 'users', 'manage', false), (16, 'tax', 'manage_masters', false), (17, 'receipt', 'create', false),
  (18, 'recon', 'finalise', false), (19, 'vendor', 'create', false), (20, 'purchase_invoice', 'approve', false);

INSERT INTO iam.sod_conflict VALUES
  (13, 14, 'Change vendor bank details + approve payment: payment redirection'),
  (19, 20, 'Create vendor + approve purchase invoice: fictitious vendor'),
  (17, 18, 'Create receipt + finalise reconciliation: hiding a skimmed receipt'),
  (3, 4,   'Issue invoice + void: issue then cancel to hide a sale'),
  (7, 8,   'Create journal + approve journal');
```

## 5. Index map by query

What each day-one screen or report runs, and the index that serves it. Anything not here is added when `pg_stat_statements` shows it.

| Screen / report (PRD ref) | Query shape | Index |
|---|---|---|
| Invoice list with filters (menu 2) | `tenant, doc_type [, status], ORDER BY document_date DESC, id DESC LIMIT 50` keyset | `document_list_ix` |
| Search box: number, reference, supplier invoice no | `search_key ILIKE '%' || $q || '%'` (3+ characters) | `document_search_trgm` |
| Search narration | `search_vector @@ plainto_tsquery('simple', $q)` | `document_search_fts` |
| Party history | `tenant, sub_ledger_id ORDER BY document_date DESC` | `document_party_ix` |
| My drafts, approval queue | `status IN (...)` / `approval_request.status = 'Pending'` | `document_queue_ix`, `approval_request_queue_ix` |
| Party picker (customers, vendors) | `search_text % $q` (similarity) or `ILIKE` | `party_search_trgm`, `sub_ledger_search_trgm` |
| Ledger picker, service picker | `search_text ILIKE` | `ledger_search_trgm`, `service_search_trgm` |
| General ledger, sub-ledger report, statement (FR-RE-1) | `tenant, ledger [, sub_ledger], posting_date BETWEEN` | `voucher_line_ledger_ix` (index-only, pruned to the months asked) |
| Opening balance for that statement | Sum of `period_balance` for earlier periods | `period_balance_ledger_ix` |
| Cash book, bank book | Same, for cash and bank ledgers | `voucher_line_ledger_ix` with `sub_ledger_id IS NULL` |
| Day book (FR-RE-1) | `voucher.posting_date = $d` | `voucher_date_ix` |
| Drill-down voucher to lines to document (FR-RE-3) | `voucher_line` by `(tenant, posting_date, voucher_id)` | Primary key |
| Trial balance, P&L, balance sheet (FR-RE-2) | `ledger.v_balance_live` grouped by ledger | `period_balance_ledger_ix` |
| Segment P&L | `period_balance` by segment | `period_balance_ledger_ix` (segment in `INCLUDE`) |
| Ageing, outstanding (4.10) | `open_item WHERE open_amount > 0` by party, due date | `open_item_open_ix` (partial, index-only) |
| PDC register | `cheque.state, cheque_date` | `cheque_register_ix` |
| Bank reconciliation matcher | Statement line by `(bank_ledger, amount, date)`; book lines by `(ledger, posting_date)` | `statement_line_match_ix`, `voucher_line_ledger_ix` |
| Failed submissions, soft-close checklist | `status <> 'Acknowledged'` | `authority_submission_open_ix` |
| Entry log for one document | `audit.entry (tenant, object_type, object_id)` | `audit_entry_object_ix` |
| Period for a date (every posting) | `daterange(start, end) @> $d` | GiST behind the exclusion constraint |
| Rate for a tax code on a date | Same | GiST behind `tax_rate` exclusion |

## 6. Operations

| Task | How |
|---|---|
| Partitions ahead | Monthly Graphile Worker cron calls `ops.ensure_monthly_partitions` for every partitioned table, 12 months forward. An alert fires when fewer than 3 future partitions exist |
| Roll-up | `ledger.rollup_balances` every 2 seconds per tenant; alert if `balance_delta` holds rows older than 5 minutes (PRD 9.2) |
| Audit chain | `audit.chain_next` every 10 seconds; daily anchor written after the last chain of the day |
| Freeze old partitions | After a period is hard closed, `VACUUM (FREEZE, ANALYZE)` its partitions once. **Edge 85:** otherwise years of untouched insert-only partitions reach the freeze age together and trigger an anti-wraparound vacuum storm |
| Statistics | `ANALYZE` a new month's partitions once they hold a day of data; partition statistics start empty and the planner guesses badly on day one of a month |
| Archive a closed year (OQ-6 retention) | **Edge 86:** detach in dependency order: `voucher_line_dimension` before `voucher_line`, `document_line_dimension` and `document_tax_line` before `document_line`, using `DETACH PARTITION ... CONCURRENTLY`; dump to cold storage; keep the year on the replica while inside retention |
| Read replica | Reports run there. Set `hot_standby_feedback = on` and a `max_standby_streaming_delay` that suits the longest report, or long reports are cancelled by replication conflicts |
| Connection pooling | PgBouncer in transaction mode works: all session context is `SET LOCAL` (`set_config(..., true)`), and nothing relies on session state. Prepared statements need PgBouncer 1.21+ |
| Restore test (monthly) | Restore, run every `ops.chk_*` view, verify the audit chain, compare role grants and RLS policies with the source (security 13) |

## 7. Data access rules for the app

These are what the schema expects from the NestJS side; breaking one fails closed, but with a worse error.

1. Start every transaction with `SELECT set_config('app.tenant_id', $1, true), set_config('app.principal_id', $2, true), set_config('app.scope_all', $3, true), set_config('app.scope_branches', $4, true), set_config('app.scope_segments', $5, true), set_config('app.scope_own', $6, true)`. Scope values are for the permission the endpoint checks. Workers set `app.scope_all = 'true'` and the system principal.
2. Updates of mutable rows send the `row_version` they read: `UPDATE ... WHERE tenant_id = $1 AND id = $2 AND row_version = $3`; zero rows means 409.
3. Lookups on partitioned tables always include the partition key (`doc_month` from the document header, `posting_date` from the voucher header).
4. Money goes in and out as strings; Kysely maps `numeric` to `string`, never to `number`.
5. Generate UUID v7 ids in the app for rows it inserts (DM-1); the database generates them only for rows its functions create.
6. Map SQLSTATE class `BL` to 409 or 422 by code; never show the raw message for `BL099`.

## 8. Edge cases register

| # | Edge case | Where handled |
|---|---|---|
| 1 | Unrounded amount silently rounded on insert | `app.amount` domain refuses it |
| 2 | Balance sums overflow `NUMERIC(20,8)` | `app.total` is `NUMERIC(28,8)` |
| 3 | Same Sinhala/Tamil text in different Unicode forms | `IS NFC NORMALIZED` on labels |
| 4 | Empty-string session setting breaks `::uuid` in RLS | `nullif(..., '')` in `app.*` readers |
| 5 | Two users edit the same master | `row_version` optimistic lock |
| 6 | `TRUNCATE` bypasses row triggers | Statement trigger in `app.make_insert_only` |
| 7 | FK on `created_by` before any principal exists | No FK on audit columns |
| 8 | Server UTC date differs from local business date | `cfg.company.timezone`, `cfg.local_today()` |
| 9 | Multi-branch switched off with several active branches | `cfg.company_guard` |
| 10 | `_` in branch code breaks `YYMMM_QQQQ_X` | Branch code `CHECK` |
| 11 | Codes differing only by case | `upper(code)` unique indexes |
| 12 | Transitional fiscal year longer than 12 months | Up to 18 periods (MG-7) |
| 13 | Periods with gaps or overlaps | `cfg.create_fiscal_year` tiling check, exclusion constraint |
| 14 | System jobs need a creator but must never approve | `System` principal kind |
| 15 | Document edited after approval | Approval bound to `row_version` |
| 16 | Session `last_seen` write amplification | Throttled update, fillfactor 70 |
| 17 | Session lookup before tenant is known | Tenant from deployment config first |
| 18 | `ltree` rejects codes with `/` or non-Latin characters | Path labels from ids |
| 19 | Node moved under its own descendant | Cycle check in `hierarchy_node_guard` |
| 20 | Branch code change after invoices carry it | `branch_guard` |
| 21 | Dimension switched to segment-tied after values exist | `dimension_guard` |
| 22 | Group moved across natures moves every ledger under it | `account_group_guard` |
| 23 | Cash flag removed from a posted ledger | `ledger_guard` |
| 24 | Role mapped to a ledger of the wrong nature or sub-ledger type | `ledger_role_map_guard` |
| 25 | TIN typed with spaces and dashes | `tax_id_norm` generated column |
| 26 | Two legal entities sharing a TIN | Non-unique index, app warning |
| 27 | Same bank account on two vendors | `account_hmac` blind index |
| 28 | Branch and its sub-ledger reference each other | Deferrable FK |
| 29 | Customer row on a vendor sub-ledger | `party_role_guard` |
| 30 | Query without partition key probes every partition | Partition key carried on headers; app rule 7.3 |
| 31 | Tax rate closed before dates already invoiced on it | `tax_rate_guard` |
| 32 | `NULL` columns defeat `UNIQUE` | `NULLS NOT DISTINCT` on service, series, tax line, balances |
| 33 | Reorder swaps `ord` values mid-statement | Deferrable unique |
| 34 | Restart cycle without matching pattern token repeats numbers | `number_series` checks |
| 35 | Used series pattern changed | `number_series_guard` |
| 36 | Monthly restart on Bikram Sambat months | Cycle key from fiscal period |
| 37 | Month abbreviation localised | `to_char(..., 'MON')` without `TM` |
| 38 | Supplier invoice no. typed differently | `supplier_invoice_norm` |
| 39 | Header totals that do not add up | `CHECK` on `doc.document` |
| 40 | Duplicate draft from a retried create after the key expired | `document_idempotency_uq` |
| 41 | Submitted document edited during review | `document_guard` |
| 42 | Tax rate row from another tax code | Composite FK on tax line |
| 43 | Line inserted while the document is being issued | `FOR KEY SHARE` in `child_guard` |
| 44 | Partial returns exceeding the original quantity | `doc.line_problem` |
| 45 | Header segment changed after lines exist | `header_recheck` |
| 46 | Editor approves a colleague's draft they changed; one person approves two levels | `approval_action_guard` |
| 47 | Visibility map stale on insert-only partitions | `autovacuum_vacuum_insert_scale_factor` |
| 48 | JIT latency on OLTP queries | `jit = off` for `app` |
| 49 | Migration lock queues behind a long report | `lock_timeout` in every migration |
| 50 | Index build on a partitioned table locks all partitions | `ON ONLY` + per-partition `CONCURRENTLY` |
| 51 | Idle transaction holding a number counter | `idle_in_transaction_session_timeout` |
| 52 | Timestamps compared in mixed time zones | Database `timezone = UTC` |
| 53 | `SECURITY DEFINER` callable by anyone | Default `EXECUTE` revoked |
| 54 | Partition read directly, skipping parent RLS | No grants on partitions, CI check |
| 55 | Reversal hitting a ledger deactivated since | Allowed for non-Normal vouchers |
| 56 | Roll-up watermark skips late-committing rows | Queue with delete |
| 57 | Deadlocks between workers or postings | Fixed lock order everywhere |
| 58 | Reports lag the roll-up | `ledger.v_balance_live` |
| 59 | `FOR SHARE` without `UPDATE` privilege | Grants include `UPDATE` |
| 60 | Plain `UPDATE` does not block `FOR KEY SHARE` | Close takes `FOR UPDATE` explicitly; posting takes `FOR SHARE` |
| 61 | Group receipt with several parties | Open item keyed by document and sub-ledger |
| 62 | Concurrent over-allocation | Open items locked in id order |
| 63 | Allocation dated before its documents | `allocation_apply` |
| 64 | Re-presented bounced cheque | State machine allows `Bounced → Deposited` |
| 65 | Withheld amount remitted twice | `remittance_guard` |
| 66 | Concurrent duplicate API request | Same-transaction idempotency row |
| 67 | Unique key across partitions | `idempotency_key` not partitioned |
| 68 | Same import file twice | `import_job_file_uq` |
| 69 | Acknowledged submission changed | `submission_guard` |
| 70 | Audit chain waiting on sequence gaps (DM-8) | `audit.chain_pending` queue |
| 71 | Hash depends on session time zone | `audit.canonical` fixed UTC format |
| 72 | Overlapping bank statements; genuine identical lines | Fingerprint with occurrence number |
| 73 | Match changed after reconciliation finalised | `match_guard` |
| 74 | Definer function acting on another tenant | `doc.assert_tenant` |
| 75 | Posting rules produce a receivable that differs from the invoice total | Party total check in issue |
| 76 | Retried issue queues two authority submissions | Graphile `job_key` |
| 77 | Two group issues deadlock on counters | Fixed issue order |
| 78 | Deferred invoice void leaves Deferred Income non-zero | Release reversal must equal released rows |
| 79 | Reopening an earlier period under a closed later one | Close in order, reopen latest first |
| 80 | RLS function evaluated per row | `(SELECT ...)` InitPlan form |
| 81 | Removing a line from a draft | `DELETE` granted, guarded |
| 82 | Views bypass RLS | `security_invoker = true` |
| 83 | Partition bounds shift with session time zone | `SET TimeZone = 'UTC'` on the function |
| 84 | Default partition blocks new partitions | No default partition |
| 85 | Anti-wraparound vacuum storm | Freeze closed partitions |
| 86 | Detach order with FKs between partitioned tables | Children first |
| 87 | Segment level moved after posting | `hierarchy_level_guard` |
| 88 | Trigger and policy helpers need `EXECUTE` once the default is revoked | Grant all, revoke internal definer functions |
| 89 | PL/pgSQL `OUT` parameter clashes with a column name | Named constraint in `ON CONFLICT`, qualified columns |
| 90 | `TG_TABLE_NAME` is the partition, not the parent | Column name passed as trigger argument |
| 91 | `graphile_worker.add_job` takes `json`, not `jsonb` | `json_build_object` |
| 92 | `NULL` or `|` in audit fields makes two entries hash alike | `jsonb_build_array` canonical form |

## 9. Changes from `docs/data-model.md`

| # | Change | Why |
|---|---|---|
| 1 | `ledger.balance_delta` is a queue whose rows are deleted by the roll-up, not an insert-only partitioned table | A "last id processed" watermark misses rows committed out of id order (Edge 56). The voucher lines stay the source of truth, and the nightly check proves the balances |
| 2 | `ledger.first_posting` replaces `ledger.posted_node` and also covers ledgers, sub-ledgers, branches, services and dimension values | One cheap insert-only guard table for every "locked after first posting" rule, without updating master rows on the posting path |
| 3 | `ledger.voucher_line` key is `(tenant_id, posting_date, voucher_id, line_no)`, no `id` | Removes a UUID per line and an index; the primary key serves drill-down |
| 4 | `cfg.company_option` merged into `cfg.company` | Both are one row per tenant |
| 5 | Voucher lines are built by the app's posting rules and passed to `doc.issue_document`; the database checks every invariant plus the party total | Posting rules in TypeScript are easier to property-test; the database remains the referee for anything that keeps the books true |
| 6 | Audit chain by a pending queue with its own `chain_seq` | Answers DM-8 without waiting on in-flight transactions |
| 7 | Scope RLS uses segment and branch id lists, set by the app per transaction | Equality on ids uses indexes; an `ltree` test per row in a policy would not. Node scopes are expanded to the segment level (MG-5) |
| 8 | `app.uuid_v7()` in the database | DM-1: the app still generates ids, but database-created rows (vouchers, periods) need v7 too |
| 9 | Approval request stores `document_row_version` | Approval is for the version the approver saw |
| 10 | `ltree` paths built from ids | Codes may contain characters `ltree` refuses |
| 11 | `treasury.open_item` keyed by document and sub-ledger | Group receipts and payments |
| 12 | `treasury.cheque.state` stored | PDC register reads one indexed column instead of the latest event per cheque |
| 13 | Monthly number cycles follow fiscal periods | Bikram Sambat months |
| 14 | Balances and totals use `NUMERIC(28,8)` | Sums can exceed `NUMERIC(20,8)` |
| 15 | Hash chain and roll-up run as `SECURITY DEFINER` functions the app calls, owned by `audit_writer` and `ledger_worker` | Same privilege separation without extra login credentials |
| 16 | `doc.document.ref_document_id` and line `ref_line_*` columns, alongside `doc.document_link` | Note-to-invoice and line-to-line checks become plain foreign keys |

## 10. Open questions

| ID | Question | Recommendation | Who |
|---|---|---|---|
| MG-1 | A document with a zero total (free service, fully discounted with no discount ledger) cannot form a balanced voucher of two non-zero lines. Refuse it, or issue it with no voucher? | Refuse in MVP; every bill term has a ledger (PR-3), so a discounted invoice still posts | Accountant |
| MG-2 | Cash negative check (FR-RP-7) uses the cash ledger's current balance. A payment backdated to last week can make an intermediate day negative while today is positive. Check as of today, or as of every date from the posting date forward? | As of today, as the PRD's warning describes; the cash book shows the intermediate dip | Accountant |
| MG-3 | Hard close only in date order, and reopen only the latest closed period? | Yes | Accountant |
| MG-4 | Data scope by dimension value (PRD 5) cannot be enforced on document headers, because dimensions live on lines. Enforce it in report queries only? | Yes, until a customer needs it on documents | Subash |
| MG-5 | Node scopes below the segment level (for example one service) cannot filter whole documents. Limit document scopes to the segment level and above? | Yes; finer scopes apply to reports only | Subash, accountant |
| MG-6 | With branch-wise customers (OQ-9), is a party that buys from two branches one customer or two? | One sub-ledger per party and type (enforced), branch on the customer row | Subash |
| MG-7 | Allow a transitional fiscal year of up to 18 periods when a company changes its year end? | Yes | Accountant |
| MG-8 | Minimum PostgreSQL version on the chosen cloud | 17; use 18 where offered (built-in `uuidv7()`, asynchronous I/O) | Ledger lead |
| MG-9 | May an effective-dated company setting (deferral, SSCL) start in the past? | Only on or after the start of the earliest Open period, never in a Soft-closed or Closed period | Accountant |
| MG-10 | The reversal check (Edge 55) lets a reversal post to a ledger deactivated since the original. Should deactivation instead be refused while any reversible document still posts to it? | Keep the exception; refusing deactivation forever is worse | Accountant |

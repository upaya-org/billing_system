# Billing System

Core Finance Platform: a configurable, API-first billing and accounting core. The Sri Lanka pilot comes first (a hosted tenant we operate), then Nepal; ERP modules come later as plug-ins.

This repository holds the design documents and the first code: the **core ledger engine** (`apps/api`), a TypeScript + NestJS service on PostgreSQL. See [docs/ledger-engine.md](docs/ledger-engine.md).

## Code

| Path | What it is |
|---|---|
| `apps/api/db/migrations/` | PostgreSQL schema: ledger (0001-0004) and the merged configuration, IAM, documents, treasury, tax, recon and audit modules (0005-0018), hard-close snapshot and year-end close (0019-0020); `db/bootstrap.sql` is the one-off admin setup |
| `apps/api/src/platform/` | Shared platform: config, database transactions, auth, errors, idempotency, outbox, audit |
| `apps/api/src/modules/ledger/` | The ledger module: chart, periods, numbering, posting, reversal, reports. Other modules use only its `index.ts` |
| `frontend/` | The web app (React + TypeScript + Vite), a client of `apps/api`. See [frontend/README.md](frontend/README.md) and [frontend/PROGRESS.md](frontend/PROGRESS.md) |
| `apps/api/src/worker.ts` | Background jobs (balance roll-up, partitions, integrity check, outbox) on Graphile Worker |
| [docs/api/ledger.openapi.yaml](docs/api/ledger.openapi.yaml) | OpenAPI spec for the ledger endpoints |
| `apps/api/Dockerfile`, [`docker-compose.yml`](docker-compose.yml), [`docs/deploy-staging.md`](docs/deploy-staging.md) | Backend image, Compose deployment (api, worker, on-demand migrate) and the staging runbook |

To set up, run, check and deploy the backend and frontend, see [Setup and run](#setup-and-run) below.

## Start here

If you read only two things, read the [open questions](docs/open-questions.md) (what is still undecided and who has to answer) and the [PRD](beta_prd_updated.md) (what the product must do).

## What each document is

### In this repository

| Document | What it is | Read it when |
|---|---|---|
| [beta_prd_updated.md](beta_prd_updated.md) | Product requirements: configuration model, functional requirements (FR-n), roles, country packs, non-functional needs, release plan and open questions (OQ-n) | You need to know what the product does and why |
| [docs/menu-structure.md](docs/menu-structure.md) | The web app's menu, derived from the PRD, with proposed roles, phases, MVP scope, deferred items and gaps (G-n) | You are designing screens, roles or scope |
| [docs/ui_guidelines.md](docs/ui_guidelines.md) | The shared Upaya UI rules with this project's details: brand tokens, layout, components, page patterns, content formats, status colours, and where each lives in `frontend/` | You are building or changing any screen |
| [docs/posting-rules.md](docs/posting-rules.md) | Debits and credits for every MVP document type, rounding, segments, ledger roles, withholding and deferral, with questions for the accountant (PR-n) | You need to know what hits the ledger and when |
| [docs/data-model.md](docs/data-model.md) | Tables, keys and the ledger rules PostgreSQL enforces, the issue transaction, row-level security, conflicts between sources (C-n) and open questions (DM-n) | You are designing the schema or an API that writes documents |
| [docs/migrations.md](docs/migrations.md) | Design record for the merged migrations (start with its Merge status section): DDL, triggers, issue and void functions, RLS, grants, partitions, the index choice for fast search and fetch, an edge-case register and open questions (MG-n) | You are writing or reviewing the schema, or adding a migration |
| [docs/srilanka_mandate.md](docs/srilanka_mandate.md) | Sri Lanka Tax Invoice gazette 2481/22: each requirement, where the app stands, the gaps, and the plan for a configurable document specification | You work on sales invoices, numbering, print or the Sri Lanka pack |
| [docs/nepal_mandate.md](docs/nepal_mandate.md) | The Nepal tax invoice (Upaya City Cargo sample): what it shows, how it differs from Sri Lanka, where the app stands and the plan | You work on sales invoices, print or the Nepal pack |
| [docs/security.md](docs/security.md) 2.3 | How sign-in works: email and password, email 2FA, API keys, creating the first admin (`npm run users:create-admin`) | You set up an environment or add users |
| [docs/security.md](docs/security.md) | Application and infrastructure security: identity, authorization, API, database, encryption, operations, pilot must-haves, and decisions needed (S-n) | You are working on access, hosting, deployment or the TTA |
| [docs/ledger-engine.md](docs/ledger-engine.md) | How the ledger engine is built: module boundary, posting flow, rules the database enforces, performance, security, decisions taken, extraction plan | You are working on or calling the ledger |
| [docs/api/ledger.openapi.yaml](docs/api/ledger.openapi.yaml) | Ledger REST API (journals, reversal, chart, periods, numbering, balances, trial balance) | You are building a client or another module |
| [docs/api/README.md](docs/api/README.md) | Endpoints not yet in OpenAPI: browser sign-in (BFF), Configuration, journal documents with approvals, financial statements, books, dashboard, opening balances, year-end close | You are wiring a screen to them |
| [docs/open-questions.md](docs/open-questions.md) | Every open question from all of the above in one register, grouped by who answers, with priority and recommendation | You want to know what is blocked and on whom |

### Outside this repository

| Document | What it is |
|---|---|
| [PRD (artifact)](https://claude.ai/artifact/CTVBj5GiZgm2jY6KEbzyrF) | The platform PRD. `beta_prd_updated.md` in this repo is the merged, reconciled version and wins where they differ |
| [Technical Plan](https://claude.ai/artifact/SEkWwngcQqhje5bhgHQeet) | Core technical reference: architecture, modules, ledger design, stack. Where it conflicts with the PRD or the decisions, see the data model's conflicts list (C-n) |
| [Team Brief](https://claude.ai/artifact/W74J3jJ54mo9SQ6o5SjdvF) | Short brief for the engineering team |

## Recommended reading order

1. **[Team Brief](https://claude.ai/artifact/W74J3jJ54mo9SQ6o5SjdvF)**: the shape of the product and the team in a few minutes.
2. **[PRD](beta_prd_updated.md)**: start with sections 1 (overview), 3 (configuration model) and 4 (functional requirements); then 6 (country packs) and 12 (release plan).
3. **[Menu structure](docs/menu-structure.md)**: the PRD turned into what a user sees, and what is in or out of the MVP.
4. **[Posting rules](docs/posting-rules.md)**: how each document posts. Read section 1 first; it applies to every posting.
5. **[Technical Plan](https://claude.ai/artifact/SEkWwngcQqhje5bhgHQeet)**: architecture and stack.
6. **[Data model](docs/data-model.md)**: read "Recommendation in one page" and sections 8 to 12 (documents, numbering, ledger, issue, corrections).
7. **[Security](docs/security.md)**: read "Recommendation in one page" and section 16 (pilot must-haves).
8. **[Open questions](docs/open-questions.md)**: what is still undecided.

Short on time? Read the "Recommendation in one page" or "How to read this" section at the top of each design doc.

## Where to find what

| Looking for | Go to |
|---|---|
| Decided platform rules (stack, money precision, base currency, no edit after issue, one segment per document) | [PRD](beta_prd_updated.md) "What changed" summary and section 9 |
| Money precision and rounding | [PRD 3.8](beta_prd_updated.md#38-documents-numbering-and-calendars), [posting rules 1.4](docs/posting-rules.md#14-rounding), [data model 1.4](docs/data-model.md#14-currency-precision) |
| Tax engine, VAT, SSCL | [PRD 3.7](beta_prd_updated.md#37-tax-engine), [PRD 6.2](beta_prd_updated.md#62-sri-lanka-pack-first) |
| Sri Lanka Tax Invoice layout | [PRD 6.2](beta_prd_updated.md#62-sri-lanka-pack-first) |
| Withholding (TDS in Nepal, WHT in Sri Lanka) | [PRD 4.6.1](beta_prd_updated.md#461-withholding-tds-in-nepal-wht-in-sri-lanka), [posting rules 10](docs/posting-rules.md#10-withholding-one-module-tds-in-nepal-wht-in-sri-lanka), [data model 14](docs/data-model.md#14-withholding) |
| Chart of accounts and sub-ledgers | [PRD 3.5](beta_prd_updated.md#35-chart-of-accounts), [base chart (posting rules 16)](docs/posting-rules.md#16-base-chart-of-accounts-seed-data), [posting rules 1.6](docs/posting-rules.md#16-where-ledgers-come-from), [data model 5](docs/data-model.md#5-chart-of-accounts-sub-ledgers-and-ledger-roles) |
| Segments and business hierarchy | [PRD 3.4](beta_prd_updated.md#34-business-hierarchy-branches-and-dimensions), [posting rules 1.5](docs/posting-rules.md#15-segment-and-company-wide-ledgers), [data model 4](docs/data-model.md#4-business-hierarchy-segments-and-dimensions) |
| Document numbering | [PRD 3.8](beta_prd_updated.md#38-documents-numbering-and-calendars), [data model 9](docs/data-model.md#9-numbering) |
| Debits and credits per document | [PRD 4.8](beta_prd_updated.md#48-voucher-types-and-accounting-entries), [posting rules summary](docs/posting-rules.md#14-summary) |
| Corrections: credit notes, reversal, void | [posting rules 12](docs/posting-rules.md#12-reversal-and-void), [data model 12](docs/data-model.md#12-corrections-notes-reversal-and-void) |
| Receipts, matching and post difference | [posting rules 5 and 6](docs/posting-rules.md#5-receipt-including-on-account-and-matching), [data model 13](docs/data-model.md#13-receipts-payments-allocation-and-cheques) |
| Period close | [PRD 4.12](beta_prd_updated.md#412-period-close), [data model 10.4](docs/data-model.md#104-period-and-permission-check) |
| Roles and permissions | [PRD 5](beta_prd_updated.md#5-roles-permissions-and-approvals), [menu](docs/menu-structure.md#menu-tree), [security 3](docs/security.md#3-authorization-permissions-scope-and-segregation-of-duties) |
| MVP scope and what is deferred | [menu: deferred](docs/menu-structure.md#deferred-to-the-next-version-after-mvp), [PRD 12](beta_prd_updated.md#12-release-plan) |
| Hosting, data residency, pilot go-live gates | [security 9](docs/security.md#9-infrastructure-and-network), [security 16](docs/security.md#16-pilot-must-haves-versus-later) |
| Compliance checklist | [PRD 15](beta_prd_updated.md#15-compliance-checklist) |
| What is undecided | [open questions](docs/open-questions.md) |

## IDs used across documents

| Prefix | Meaning | Defined in |
|---|---|---|
| FR-xx-n | Functional requirement | PRD 4 |
| OQ-n | PRD open question | PRD 14.3 |
| FIN-n | Finance check with a working answer | PRD 14.3 |
| G-n | Menu gap | Menu structure |
| PR-n | Posting rules question for the accountant | Posting rules 15 |
| S-n | Security decision | Security 17 |
| C-n | Conflict between sources | Data model 22 |
| DM-n | Data model question | Data model 24 |
| P-n | Project-level item not in any other document | Open questions |

Statutory and tax points in every document are working assumptions marked "verify with local adviser". None of them is a statement of the law.

## Structure

- `beta_prd_updated.md`: product requirements.
- `docs/`: design documents.
- `contexts/`: project context documents (empty for now).

## Setup and run

### Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | 24 (API needs 22.9 or later; frontend `.nvmrc` says 24) | `node -v` |
| npm | 10 or later | `npm -v` |
| PostgreSQL | 16 or later, with `btree_gist`, `ltree`, `pg_trgm` | `psql --version` |
| Docker + Compose | only to deploy with containers | `docker compose version` |

```bash
git clone git@github.com:upaya-org/billing_system.git
cd billing_system
nvm use 24          # or any Node 24 on PATH
```

### 1. Database (once per database)

1. As a PostgreSQL superuser, run [`apps/api/db/bootstrap.sql`](apps/api/db/bootstrap.sql) on the new database. It creates the `migrator`, `app_login` and `report_login` roles and the extensions. Then give the logins passwords (`ALTER ROLE migrator PASSWORD '...'`). The migration runner grants `app_rw` to `app_login` and `report_ro` to `report_login` itself.
2. Use two different logins: `MIGRATION_DATABASE_URL` is the schema owner (`migrator`); `DATABASE_URL` is the application (`app_login`). Running the API as the schema owner skips the grant model in [security 6.1](docs/security.md).


# Masters (62 tables): set up once, then changed rarely

- cfg (22): currency, company, branch, company_setting, calendar_month, first_use, hierarchy_level, hierarchy_node, dimension, dimension_value, party, party_bank_account, customer, vendor, employee, service_type, service, bill_term, bill_term_sequence, payment_mode, reason_code, document_template
- ledger (14): voucher_type, book, segment, branch, dimension, dimension_value, sub_ledger_type, sub_ledger, account_group, account, account_role, fiscal_year, fiscal_period, number_series
- tax (11): pack, pack_version, tax_type, tax_code, tax_rate, tax_category, party_rule, threshold, withholding_class, service_type_tax_code, service_tax_code
- iam (9): principal, permission, role, role_permission, role_assignment, role_assignment_scope, sod_conflict, approval_rule, api_client
- doc (5): document_type, document_subtype, document_type_status, status_transition, journal_template
- compliance (1): connector_setting

# Transactional (44 tables): rows added by day-to-day work

- ledger (9): voucher, voucher_line (partitioned), voucher_line_dimension (partitioned), balance_delta, period_balance, cash_balance, period_event, number_counter, period_snapshot
- doc (9): document, document_line (partitioned), document_line_dimension (partitioned), document_tax_line (partitioned), document_term (partitioned), document_link, linked_journal_decision, deferral_schedule, deferral_schedule_event
- treasury (8): open_item, allocation, cheque, cheque_event, withholding_certificate, withholding_line, withholding_remittance_item, post_difference_detail
- recon (4): statement, statement_line, match, finalisation
- iam (3): approval_request, approval_action, session
- compliance (2): authority_submission, authority_attempt
- integration (5): outbox_event, idempotency_key, import_job, import_row_error, notification
- audit (4): entry, chain_pending, chain, anchor

### 2. Backend (`apps/api`)

```bash
cp apps/api/.env.example apps/api/.env     # then fill it in; git ignores .env
npm ci                                     # from the repository root (npm workspaces)
npm run build -w apps/api
npm run migrate -w apps/api                # applies new files in apps/api/db/migrations
npm run start -w apps/api                  # HTTP API on PORT (default 3010)
npm run start:worker -w apps/api           # background jobs, in a second terminal
```

Every backend entry point (API, worker, `migrate`, `users:create-admin`) reads `.env` from the folder it runs in, or the file `ENV_FILE` names, through `apps/api/src/env.ts`, so plain `node dist/src/<file>.js` works too. Variables already set in the shell win over the file. All variables are listed and checked in `src/env.ts`.

**Passwords with special characters.** The database settings are URLs, so percent-encode the password: `@` is `%40`, `#` is `%23`, `$` is `%24`, `:` is `%3A`, `/` is `%2F`, `%` is `%25`. Wrap the value in single quotes so neither Node nor Docker Compose rewrites `$`:

```bash
node -e "console.log(encodeURIComponent(process.argv[1]))" 'your-password'
# DATABASE_URL='postgres://app_login:p%40ss%23word%241@db-host:5432/billing'
```

**Migrations are append-only.** The runner records each file's SHA-256 in `migration.schema_migration` (moved there from `public` automatically on older databases) and stops if an applied file has changed. Never edit an applied file; add the next number (`0021_...sql`). Try new files on a scratch database first.

**Local shortcut only, never on staging or production.** On a personal database where `bootstrap.sql` was not used, one login can be made superuser and owner so migrations run:

```sql
ALTER ROLE billing_user SUPERUSER;
ALTER DATABASE billing_db OWNER TO billing_user;
ALTER ROLE billing_user SET createrole_self_grant = 'set, inherit';
```

An API running as a superuser bypasses the grants and row-level security, so servers use the `bootstrap.sql` roles ([deploy-staging.md](docs/deploy-staging.md), section 2).

`npm run dev -w apps/api` builds with `tsc` and restarts the API when `dist/` changes. It does not use tsx: tsx (esbuild) does not emit the decorator metadata NestJS dependency injection needs.

### 3. Frontend (`frontend/`)

The frontend has its own `package.json` (it is not an npm workspace).

```bash
cd frontend
cp .env.example .env.local        # VITE_API_PROXY_TARGET=http://localhost:3010
npm ci
npm run dev                       # http://localhost:5173, proxies /v1 and /health to the API
```

Sign in for development without a password: set `AUTH_DEV_SHARED_SECRET` (32+ characters) in `apps/api/.env`, restart the API, then make a token and paste it into the login screen:

```bash
node scripts/dev-token.mjs --secret "<AUTH_DEV_SHARED_SECRET>" --issuer "<AUTH_ISSUER>" --audience cfp-api
```

The API refuses dev tokens when `NODE_ENV=production`. Production build: `npm run build` (output in `frontend/dist`). Servers host it on S3 behind the same CloudFront distribution as the API ([deploy-staging.md](docs/deploy-staging.md), section 6).

### 4. Checks

Run these before every push or deploy.

| What | Command | Passes when |
|---|---|---|
| API types | `npm run typecheck -w apps/api` | no output, exit 0 |
| API build | `npm run build -w apps/api` | `apps/api/dist/src/main.js` and `dist/db/migrate.js` exist |
| Frontend types, lint, unit tests | `cd frontend && npm run check` | exit 0, all tests pass |
| Frontend build | `cd frontend && npm run build` | `frontend/dist/index.html` exists |
| API is up | `curl localhost:3010/health/live` | `{"status":"ok"}` |
| API reaches the database | `curl localhost:3010/health/ready` | `{"status":"ok"}` (500 means the database settings are wrong) |
| Database URL parses | `cd apps/api && node --env-file=.env -e "const u=new URL(process.env.DATABASE_URL);console.log(u.username,u.host,u.pathname)"` | the right user, host and database print |
| Database login works | `psql "<DATABASE_URL>" -c "select current_user"` | the expected login prints |
| Migrations applied | `psql "<MIGRATION_DATABASE_URL>" -c "select name, applied_at from migration.schema_migration order by name"` | the last row is the newest file in `apps/api/db/migrations` |
| Ledger is consistent | as the app, with `app.tenant_id` set: `select * from ledger.invariant_violations()` | no rows |
| Compose file is valid | `docker compose config --services` | `api` and `worker` |
| Image builds | `docker compose build` | `billing-api:latest Built` |

### 5. Deploy with Docker Compose (backend)

For a server, follow [docs/deploy-staging.md](docs/deploy-staging.md): checklist, database bootstrap, first admin, email (SES), settings, backend, frontend on S3 and CloudFront, checks and rollback. The summary below is the backend part.

One image (`apps/api/Dockerfile`, Node 24 Alpine, runs as the non-root `node` user) serves the API, the worker and the migration runner. [`docker-compose.yml`](docker-compose.yml) reads `apps/api/.env` and does not include a database: point `DATABASE_URL` at your PostgreSQL server.

```bash
cp apps/api/.env.example apps/api/.env               # fill in; NODE_ENV=production on servers
docker compose build
docker compose --profile migrate run --rm migrate    # apply migrations: a deliberate step, never run by "up"
docker compose up -d                                 # api on ${API_PORT:-3010}, plus worker
docker compose ps                                    # api becomes "healthy" once /health/ready answers
docker compose logs -f api worker
```

Update a server: `git pull`, `docker compose build`, run the migrate step if there are new migration files, then `docker compose up -d`. Stop: `docker compose down`.

Inside containers, `localhost` is the container itself. A database on the same machine is `host.docker.internal` (Docker Desktop) or the host's network address. Put a TLS reverse proxy in front of port 3010; the API speaks plain HTTP.

First install, once per server on an empty database: `docker compose run --rm api node dist/src/install.js --country LK --email you@example.com --name "Your Name"` (`NP` for Nepal). It runs the migrations, creates the company with placeholder values (finished in the setup guide), seeds the roles and prints and emails a link to set the password. It refuses to run once the company exists. More administrators, or the way back in if every admin is locked out: `docker compose run --rm api node dist/src/create-admin.js --email you@example.com --name "Your Name"`.
```
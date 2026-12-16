# Billing System

Core Finance Platform: a configurable, API-first billing and accounting core. The Sri Lanka pilot comes first (a hosted tenant we operate), then Nepal; ERP modules come later as plug-ins.

This repository holds the design documents and the first code: the **core ledger engine** (`apps/api`), a TypeScript + NestJS service on PostgreSQL. See [docs/ledger-engine.md](docs/ledger-engine.md).

## Code

| Path | What it is |
|---|---|
| `apps/api/db/migrations/` | PostgreSQL schema: ledger (0001-0004) and the merged configuration, IAM, documents, treasury, tax, recon and audit modules (0005-0018); `db/bootstrap.sql` is the one-off admin setup |
| `apps/api/src/platform/` | Shared platform: config, database transactions, auth, errors, idempotency, outbox, audit |
| `apps/api/src/modules/ledger/` | The ledger module: chart, periods, numbering, posting, reversal, reports. Other modules use only its `index.ts` |
| `frontend/` | The web app (React + TypeScript + Vite), a client of `apps/api`. See [frontend/README.md](frontend/README.md) and [frontend/PROGRESS.md](frontend/PROGRESS.md) |
| `apps/api/src/worker.ts` | Background jobs (balance roll-up, partitions, integrity check, outbox) on Graphile Worker |
| [docs/api/ledger.openapi.yaml](docs/api/ledger.openapi.yaml) | OpenAPI spec for the ledger endpoints |

Run locally (PostgreSQL 16 or later): copy `apps/api/.env.example` to `apps/api/.env` and fill it in, then `npm install`, `npm run build -w apps/api`, `npm run migrate -w apps/api`, and `npm run start -w apps/api` plus `npm run start:worker -w apps/api`.

## Start here

If you read only two things, read the [open questions](docs/open-questions.md) (what is still undecided and who has to answer) and the [PRD](beta_prd_updated.md) (what the product must do).

## What each document is

### In this repository

| Document | What it is | Read it when |
|---|---|---|
| [beta_prd_updated.md](beta_prd_updated.md) | Product requirements: configuration model, functional requirements (FR-n), roles, country packs, non-functional needs, release plan and open questions (OQ-n) | You need to know what the product does and why |
| [docs/menu-structure.md](docs/menu-structure.md) | The web app's menu, derived from the PRD, with proposed roles, phases, MVP scope, deferred items and gaps (G-n) | You are designing screens, roles or scope |
| [docs/posting-rules.md](docs/posting-rules.md) | Debits and credits for every MVP document type, rounding, segments, ledger roles, withholding and deferral, with questions for the accountant (PR-n) | You need to know what hits the ledger and when |
| [docs/data-model.md](docs/data-model.md) | Tables, keys and the ledger rules PostgreSQL enforces, the issue transaction, row-level security, conflicts between sources (C-n) and open questions (DM-n) | You are designing the schema or an API that writes documents |
| [docs/migrations.md](docs/migrations.md) | Design record for the merged migrations (start with its Merge status section): DDL, triggers, issue and void functions, RLS, grants, partitions, the index choice for fast search and fetch, an edge-case register and open questions (MG-n) | You are writing or reviewing the schema, or adding a migration |
| [docs/security.md](docs/security.md) | Application and infrastructure security: identity, authorization, API, database, encryption, operations, pilot must-haves, and decisions needed (S-n) | You are working on access, hosting, deployment or the TTA |
| [docs/ledger-engine.md](docs/ledger-engine.md) | How the ledger engine is built: module boundary, posting flow, rules the database enforces, performance, security, decisions taken, extraction plan | You are working on or calling the ledger |
| [docs/api/ledger.openapi.yaml](docs/api/ledger.openapi.yaml) | Ledger REST API (journals, reversal, chart, periods, numbering, balances, trial balance) | You are building a client or another module |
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

## Getting started

```bash
git clone git@github.com:upaya-org/billing_system.git
cd billing_system
```

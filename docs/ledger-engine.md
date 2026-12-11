# Ledger engine

Status: first build, in `apps/api` (NestJS module `modules/ledger`, migrations `apps/api/db/migrations`). Not yet covered by an automated test suite; smoke-checked by hand against PostgreSQL 16 (see "How it was checked").
Source: `docs/data-model.md`, `docs/posting-rules.md`, `docs/security.md`, PRD sections 3.4 to 3.8, 4.1, 4.7, 4.10, 4.12, 9, and the platform decisions in the project goal.

## Recommendation in one page

1. **The ledger is built as a service boundary inside the modular monolith, not as a separate microservice yet.** It owns the `ledger` schema and nothing else; other modules use only its public interface (`modules/ledger/index.ts`), its REST API (`docs/api/ledger.openapi.yaml`) and its outbox events. The same module also starts on its own (`npm run start:ledger`), which proves it has no hidden dependency. We deploy it inside the one API process for the pilot because a separate service would break the decided "issue, number and post in one database transaction" rule and add a network hop and a second deployment for a 2 to 5 person team. Extraction later is a deployment change, not a rewrite (section 9).
2. **PostgreSQL is the referee.** Every rule that keeps the books true is enforced by the database: balance, positive one-sided rounded amounts, sub-ledger type, one branch and segment per voucher, insert-only vouchers, gap-free numbers, reversal at most once, period state and soft-close permission, cash never negative, tenant isolation. The TypeScript code repeats a few checks only to give fast, clear errors.
3. **One write path.** Vouchers are written only by two `SECURITY DEFINER` functions, `ledger.post_voucher` and `ledger.reverse_voucher`, owned by a role nobody logs in as. The application role cannot `INSERT`, `UPDATE` or `DELETE` any voucher, line, counter or period row; triggers refuse updates and deletes even for the owner.
4. **Exact reports without hot rows.** Each posting appends small balance deltas; a background job folds them into period balances. Reports add period balances, still-queued deltas and lines of a partial period, so a trial balance is exact the instant a voucher commits and no account row is locked on every posting.
5. **Provable.** A nightly job (and `GET /v1/ledger/integrity`) proves: the ledger balances, derived balances equal the lines, every voucher matches its declared totals, every number series runs 1..n with no gap, and cash running balances equal the lines.

## 1. What is in this build

| Area | Built | API |
|---|---|---|
| Books set-up | Base currency (LKR or NPR), precision locked at first posting, system sub-ledger types, base chart and account roles | `POST /v1/ledger/setup` |
| Reference data | Branches, segments (hierarchy nodes at the segment level), dimensions and values, registered by Configuration | `PUT /v1/ledger/segments/{id}`, `branches/{id}`, `dimensions/{id}`, `dimensions/{id}/values/{id}` |
| Chart of accounts | Groups (nature inherited), accounts with flags and sub-ledger type, sub-ledger types, sub-ledgers, account roles | `/v1/ledger/account-groups`, `accounts`, `sub-ledger-types`, `sub-ledgers`, `account-roles` |
| Periods | Fiscal years with 12 monthly periods (or explicit Bikram Sambat months), Open / SoftClosed / Closed with per-step permission and history | `/v1/ledger/fiscal-years`, `periods`, `periods/{id}/state` |
| Numbering | Series per voucher type, branch and optional fiscal year; pattern tokens; restart cycles; gap-free | `/v1/ledger/number-series`, `.../preview` |
| Posting | Manual journals and contras; system postings for other modules' documents | `POST /v1/ledger/journals`, `POST /v1/ledger/vouchers` |
| Corrections | Reversal (journals, receipts, payments...), void (invoices and notes, special permission), mirror voucher | `POST /v1/ledger/vouchers/{id}/reverse`, `.../corrections` |
| Reports | Trial balance (opening, movement, closing; by branch or segment), account balance, sub-ledger report with reconciliation, account statement with running balance | `/v1/ledger/trial-balance`, `accounts/{id}/balance`, `.../sub-ledger-balances`, `.../entries` |
| Integrity | Invariant checks, nightly and on demand | `GET /v1/ledger/integrity` |
| Platform kernel | Keycloak token verification, deny-by-default permissions, tenant context on every transaction, idempotency keys, audit log, outbox with Graphile Worker, one error format | `apps/api/src/platform` |

Not in this build (next steps, section 10): drafts and approval of journals (they arrive with the shared Documents module), recurring and allocation journals, year-end close and opening-balance import screens, deferral release job, branch and segment data scope in row-level security, the audit hash chain, CI and the test suite.

## 2. Module boundary

```
apps/api/src
├── platform/                 kernel shared by every module (no business rules)
│   ├── auth/                 Keycloak JWT guard, @RequirePermission, deny by default
│   ├── database/             pool, tx(ctx) that sets tenant/principal/permissions, Kysely types
│   ├── idempotency/          Idempotency-Key in the same transaction as the write
│   ├── outbox/               EventBus for outbox events (delivered by the worker)
│   ├── audit/                audit.record() in the caller's transaction
│   ├── http/                 validation (zod), error format and DB error mapping
│   └── money/                decimal.js rules
└── modules/ledger/           the ledger engine
    ├── index.ts              the ONLY import surface for other modules
    ├── domain/               posting contract, permissions, error codes
    ├── application/          services (posting, chart, periods, numbering, reports, ...)
    ├── api/                  REST controllers and request schemas
    ├── setup/                books set-up and the base chart
    └── worker/               roll-up, partitions, invariant checks
```

| Rule | How it holds |
|---|---|
| The ledger touches only schema `ledger` (plus the kernel's `audit` and `integration`) | All SQL is in `modules/ledger` and `db/migrations/0002` to `0004` |
| Other modules call the ledger only through `index.ts` | Review now; a lint rule with CI |
| Other modules never read `ledger.*` tables | They call `LedgerPostingService` and `LedgerReportService`, or the REST API |
| The ledger never reads other modules' tables | Branches, segments and dimension values are registered with it (a small copy in `ledger.*`), not read from Configuration |
| The rest of the system learns about postings through events | `ledger.voucher.posted`, `ledger.voucher.reversed`, `ledger.period.state_changed`, `ledger.fiscal_year.created`, written in the same transaction |

## 3. How a posting works

`LedgerPostingService.post(trx, command)` runs inside the caller's transaction. A Sales module issuing an invoice calls it in its own issue transaction, so document status, gap-free number and voucher commit together or not at all (data-model 11). Over REST, the controller opens the transaction and stores the idempotency key in it.

Inside `ledger.post_voucher` (one SQL call):

1. Read the tenant and principal from the transaction settings; refuse if missing.
2. Check the voucher type exists and is posted by the calling module (`SALES_INVOICE` only by `sales`, `JOURNAL` only by `ledger`).
3. Parse lines; check at least 2, each side `D` or `C`, amount positive, below 10^12, with at most the book's decimals; debits equal credits.
4. Check branch and segment are active; accounts exist, are active and, for manual types, open to manual journals; contra uses only cash or bank accounts and two different ones; dimension values exist, one per dimension.
5. Take the period `FOR SHARE` (a close waits for in-flight postings); refuse Closed, and SoftClosed without `ledger.periods.post_soft_closed`.
6. Take the number **last**: lock the counter row, increment by one, format. The lock lasts to commit, so a rollback returns the number.
7. Insert header, lines and dimensions. Row triggers check each line against its header (same date, branch, segment, same transaction, precision) and its account (sub-ledger type match, active). A dimension trigger checks segment-tied values.
8. Update the cash running balance for accounts that may not go negative, locking those rows in account order; refuse a negative result.
9. Append balance deltas; set `has_postings` on accounts, sub-ledgers, segment and dimension values that did not have it (no lock if already set); stamp the book's first posting.
10. Publish `ledger.voucher.posted` to the outbox, enqueue the balance roll-up (one pending job per tenant) and write the audit entry.
11. At commit, a deferred constraint trigger proves the voucher balances and has exactly the declared lines and totals.

`ledger.reverse_voucher` follows the same pattern for a mirror voucher: original must be Normal, its type must allow reversal (or void, with the special permission), the caller must be the owning module, the date must not be earlier than the original's, a reason is required, and `UNIQUE (tenant_id, reverses_voucher_id)` makes "at most once" hold under concurrency.

## 4. What the database enforces

| Rule | Mechanism |
|---|---|
| Debits equal credits, at least 2 lines, totals as declared | `CHECK` on header totals; deferred constraint trigger `voucher_balanced` at commit |
| Positive, one side, rounded to currency precision | `CHECK` on lines; precision checked by line trigger against the header's `money_scale` (from the book) |
| One branch, segment and date per voucher | Line trigger compares with header |
| Lines only in the voucher's own transaction | Header stores `pg_current_xact_id()`; line trigger compares |
| Sub-ledger present exactly when required, of the right type | Line trigger |
| Segment-tied dimension values only on their segment | Dimension trigger |
| Insert-only vouchers, lines, dimensions, period events, audit, outbox | No `UPDATE`/`DELETE` grant to the app; triggers raise on both for every role |
| Gap-free numbers | Locked counter row in the posting transaction; trigger allows only `+1`; no sequences; nightly gap check |
| Reversed or voided at most once | `UNIQUE (tenant_id, reverses_voucher_id)` |
| Invoices are never "reversed", only voided or credited | `ledger.voucher_type.reversal_allowed` |
| Only the owning module posts or corrects its document type | `ledger.voucher_type.source_module` |
| Period state and soft-close permission | `ledger.period_for_posting`; state changes only via `ledger.set_period_state` (app has no update grant) |
| Close in order, reopen in order, reason on reopen | `ledger.set_period_state` |
| Cash accounts never negative | `ledger.cash_balance` locked and checked in the posting |
| Currency and precision locked after first posting | Trigger on `ledger.book` |
| Segment with postings never moved; sub-ledger type and nature fixed once posted; system accounts stay active; no deletes of masters | Triggers on `segment`, `account`, `account_group`, `sub_ledger`, `dimension_value`; delete triggers |
| Number series frozen once used | Trigger on `number_series` |
| Tenant isolation | `tenant_id` leads every key; composite foreign keys; RLS `ENABLE` + `FORCE` on every table; missing context returns no rows |

## 5. Balances and reports

- `ledger.balance_delta` is a queue: each posting appends one row per (account, sub-ledger, branch, segment) in the voucher. The worker job `ledger.rollup_balances` deletes a batch and adds it to `ledger.period_balance` in one transaction, so a delta is either queued or counted, never both.
- `ledger.balances_through(date)` returns exact balances: full periods from `period_balance` plus queued deltas, and the partial period from the lines. Every report uses it.
- Sign convention in every response: balance = debit minus credit.
- Statements page by `(posting date, voucher id, line no)`; the running balance travels in the cursor.

## 6. Performance

Targets (PRD 8): 110 lines/s at peak, 2,000 lines/s burst, posting p95 under 300 ms.

| Choice | Why it is fast |
|---|---|
| One SQL call per posting | One round trip; validation is set-based over the line array |
| No per-account running balance (except cash) | No row every posting must lock; deltas are append-only |
| Counter lock taken last | Numbers serialise only postings on the same series, for the shortest time; about 100 invoices/s per series is the ceiling (PRD 9.4) |
| `has_postings` set only once | The `UPDATE ... WHERE NOT has_postings` matches nothing after the first posting, so no lock |
| Lines partitioned by month | Queries by date prune partitions; old years can be detached later |
| UUID v7 keys | Time-ordered, so indexes stay compact |
| Indexes lead with `tenant_id` | Ready for pooled tenancy without new indexes |

To confirm with k6 at 2x targets (PRD 9.1) once CI exists.

## 7. Security

- Every route declares a permission; routes without one are refused (deny by default). Permissions are Keycloak roles, listed in `domain/ledger-permissions.ts`.
- The token's issuer, audience, signature and expiry are checked; a token for another tenant is refused.
- Every transaction sets `app.tenant_id`, `app.principal_id`, `app.permissions`, `app.correlation_id` with `set_config(..., true)` (transaction-local), so a pooled connection never leaks context.
- The database repeats the sensitive permission checks (soft-closed posting, period steps, fiscal years, void). This protects against application bugs, not against a compromised API (security 3.1).
- Partitions get no grants, so they cannot be queried around the parent's row-level security.
- Errors never leak internals: database messages are returned only for our own `LD` codes and input errors; everything else is a generic 500 with a correlation id, logged in full.
- Idempotency keys are stored per tenant and principal, in the write's transaction.

## 8. Decisions taken in this build

Recorded in `docs/open-questions.md` (Closed, 11 Dec 2026). Subash asked for the best recommendation on each.

| ID | Decision |
|---|---|
| DM-10 / C-1 | `tenant_id` only; the company is the tenant (`ledger.book` is keyed by `tenant_id`) |
| DM-3 / C-2 | One shared `doc` schema for all document types (built with the Documents module) |
| DM-6 / C-6 | Soft-closed posting is role-only (`ledger.periods.post_soft_closed`), checked in the database |
| DM-4 | A document's segment is a node at one fixed hierarchy level per company; Configuration registers only those nodes with the ledger |
| DM-1 | UUID v7 generated by the database (`platform.uuid_v7()`) as default; the app may supply its own |
| DM-2 | Precision is looked up from `ledger.book.money_scale` (copied to each voucher), not hard-coded |
| DM-16 | Not needed for the ledger: the app role has no `UPDATE` on ledger tables at all, so no `current_user` test is used. Still to prove for the `doc` schema |

### Changes from `docs/data-model.md`

| Data model said | Built | Why |
|---|---|---|
| Chart of accounts, sub-ledgers, periods and numbering in `cfg` | In `ledger` | They are ledger concepts and the ledger must not read another module's tables. Configuration keeps company, branch, hierarchy and dimension masters |
| Ledger reads `cfg.branch`, `cfg.hierarchy_node`, `cfg.dimension_value` | Configuration registers them in `ledger.branch`, `ledger.segment`, `ledger.dimension(_value)` | Isolation and future extraction |
| Table `cfg.ledger` | `ledger.account` (still called "Ledger" in the UI) | Avoids `ledger.ledger` |
| Soft-close permission read from `iam` tables | From `app.permissions`, set per transaction from the verified token | The ledger may not read `iam`; same trust level, as security 3.1 notes |
| `ledger.posted_node` table | `has_postings` flag on segment, account, sub-ledger, dimension value | One mechanism, no extra table |
| `balance_delta` partitioned and kept | A queue drained into `period_balance` | Exact reports with no watermark race; lines stay the record |
| Number unique per series and sequence | Unique per series, **cycle** and sequence; cycle stored on the voucher | Monthly restarts reuse sequence numbers; the gap check runs per cycle |
| `voucher_line` checks via app grants | Plus: lines only in the voucher's own transaction (`created_xid`) | Closes the "add a line to an old voucher" hole for every role |

## 9. Extracting the ledger into its own service later

When a measured need appears (another product posting to the same books, independent scaling, a separate team):

1. Deploy `main.ledger.ts` with its own database holding schema `ledger` plus the kernel schemas.
2. Document modules switch from the in-process `LedgerPostingService` to `POST /v1/ledger/vouchers` with the document id as `sourceId` and the same idempotency key. Atomicity changes from "one transaction" to "document issued after the ledger acknowledges", with the idempotency key making retries safe and the document's own outbox retrying until the ledger answers.
3. Reference data (branches, segments, dimensions) is already pushed by Configuration over the API.
4. Outbox events move from the in-process `EventBus` to a broker or webhooks; their names and payloads stay.

Until then, one deployment, one transaction, one database.

## 10. Next steps

| Step | Why |
|---|---|
| CI (GitHub Actions): typecheck, build, migrations on PostgreSQL 17, test suite | Nothing is guarded automatically yet |
| Tests: property-based ledger invariants, concurrency (parallel postings on one series, close during posting), Testcontainers, k6 at 2x targets | PRD 9.1 testing plan |
| Documents module with the shared `doc` schema: drafts, submit, approval, issue for journals, then invoices | Journals need approval by default (PRD 4.1) |
| Branch and segment data scope in row-level security (`iam.in_scope`) | Data model 19.1; only tenant isolation is on today |
| Audit hash chain and daily anchor | Security 6, PRD 8.4 |
| Opening balances, year-end close, deferral release jobs | PRD 4.12, posting rules 11 and 13 |
| Lint rule for module boundaries | Make section 2 automatic |
| OpenAPI generated from code, checked in CI | Security 4: the spec here is hand-written for now |

## How it was checked

No automated tests yet (Subash: tests need not be run yet). By hand, on PostgreSQL 16 with a non-superuser migration role and a separate app login:

- Migrations apply cleanly in order.
- Through the REST API with a development token: set-up and base chart; reference data; fiscal year with 12 periods; three number series; journal posted (`JV_26OCT_BR03_1`); idempotent replay returned the same voucher; the same key with another body returned 409; unbalanced, 3-decimal, control-account and wrong-segment-dimension journals each refused with their code; invoice posted by `sales` (`26OCT_BR03_1`); reversal (`RV-2026/27-0001`) and second reversal refused; invoice reversal refused; void without permission refused; soft close, then posting refused without permission; hard close refused without permission; trial balance balanced; sub-ledger report reconciled; statement paging carried the running balance; worker rolled balances up and delivered outbox events; integrity check returned no violations.
- Direct `UPDATE ledger.voucher` and `INSERT INTO ledger.voucher_line` as the app role: permission denied. Another tenant, and no tenant, saw no rows.

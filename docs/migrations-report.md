# Migrations report (0001 to 0025)

Status: snapshot of `apps/api/db/migrations` on 30 Dec 2026. One PostgreSQL 17 database per customer deployment, several tenants (companies) per database, split by schema. 107 tables in 11 schemas.

## Summary by migration

| # | File | What it does | Main objects |
|---|---|---|---|
| 0001 | platform | Kernel shared by every module: roles, tenant and principal context from session settings, UUID v7, audit log, outbox, idempotency keys | `audit.entry`, `integration.outbox_event`, `integration.idempotency_key`; `platform.current_tenant/principal/has_permission/require_*`, `audit.record`, `integration.enqueue/publish`; append-only triggers on audit and outbox |
| 0002 | ledger_schema | All ledger tables, keys, checks, RLS. Voucher lines partitioned monthly on `posting_date` | 22 tables: books, segments, branches, dimensions, sub-ledgers, chart (`account_group`, `account`, `account_role`), `fiscal_year`, `fiscal_period`, `period_event`, `number_series`, `number_counter`, `voucher`, `voucher_line`, `voucher_line_dimension`, `balance_delta`, `period_balance`, `cash_balance` |
| 0003 | ledger_rules | Guard triggers on masters (no change once posted), append-only and balance triggers on vouchers, and the SECURITY DEFINER functions that are the only write path | `post_voucher`, `reverse_voucher`, `take_number`, `create_fiscal_year`, `set_period_state` (Open, SoftClosed, Closed; hard close in order), `rollup_balances`, `balances_through`, `ensure_partitions` / `maintain_partitions` (12 months ahead), `invariant_violations`; error class LD |
| 0004 | ledger_grants | `app_rw` reads the ledger and writes it only through functions; `ledger_owner` owns them; `report_ro` reads. No UPDATE/DELETE on vouchers for any app role | grants only |
| 0005 | platform_modules | Schemas for the non-ledger modules, owner roles, shared domains (`app.code`, `app.amount`, `app.qty` ...) and table helpers | `app.make_insert_only`, `make_mutable`, `make_effective_dated`, `close_only`, `setting_*` |
| 0006 | cfg_company | Company, currency, tax packs, settings, branches, pack calendars | `cfg.currency`, `tax.pack`, `tax.pack_version`, `cfg.company`, `cfg.branch`, `cfg.company_setting`, `cfg.calendar_month`; `cfg.local_today`, `cfg.setting_at` |
| 0007 | iam | Principals (Keycloak users), roles, permissions, data scope, SoD pairs, maker-checker approvals, sessions, API clients | 12 `iam.*` tables; `sod_violation`, `sod_check`, `approval_request_guard` |
| 0008 | cfg_hierarchy_parties | Business hierarchy (ltree), dimensions, parties, bank accounts, customers, vendors, employees | 10 tables; guards on each |
| 0009 | tax_services_masters | Tax types, codes, rates, categories, party rules, thresholds, withholding classes; service types and services; bill terms, payment modes, reason codes, document templates | 16 tables; `tax.rate_at`; guards |
| 0010 | doc | Documents (invoices, notes, receipts, payments, journals ...). Lines, tax lines, terms partitioned monthly on `doc_month`. Links, journal templates, deferral schedules | 14 tables; `document_guard`, `child_guard`, `line_check`, `header_recheck` |
| 0011 | treasury | Open items, allocations (matching never posts), cheques and their events, withholding certificates, lines and remittance, post-difference detail | 8 tables; `allocation_apply`, `cheque_event_apply` and guards |
| 0012 | integration_compliance | Import jobs and row errors, notifications, tax-authority connectors and submissions (RAMIS, CBMS placeholders) | 6 tables |
| 0013 | audit_chain | Hash chain over `audit.entry` in visibility order, anchors | `audit.chain_pending`, `audit.chain`, `audit.anchor`; `audit.chain_next` (worker, every 5 min) |
| 0014 | recon | Bank reconciliation: statements, lines, matches to voucher lines, finalisation | 4 tables; `match_guard` |
| 0015 | doc_functions | The only way documents and approvals change state; posting goes through `ledger.post_voucher` / `reverse_voucher` | `doc.issue_document`, `issue_document_group`, `reverse_document`, `void_document`, `change_status`, `iam.decide`, `iam.request_change_approval`, `doc.soft_close_blockers` |
| 0016 | rls_grants | RLS and grants for 0005 to 0015; function ownership to `doc_owner`, `audit_writer`, `maint` | grants only |
| 0017 | partitions_ops | Document line partitions (24 months ahead), idempotency purge, invariant views | `ops.ensure_doc_partitions`, `ops.maintain_doc_partitions`, `ops.purge_idempotency`, `ops.chk_open_items`, `ops.chk_document_voucher`, `ops.chk_sod` |
| 0018 | seed_reference | Reference rows: document types, statuses, transitions, permissions, currencies | data only |
| 0019 | ledger_period_snapshot | When a period is hard-closed, copy its balances; every re-close adds a new snapshot | `ledger.period_snapshot`, trigger `fiscal_period_snapshot_on_close` |
| 0020 | ledger_year_end_close | Move Income and Expense to RETAINED_EARNINGS, one voucher per branch and segment, re-runnable | `ledger.close_fiscal_year(fy)` |
| 0021 | bff_sessions_documents | Session keeps display name and permissions for the BFF; `journal.post_without_approval` permission | columns on `iam.session`, seed row |
| 0022 | number_series_code_variant | Sri Lanka tax invoice numbering: series `code`, `variant`, `CalendarMonth` restart | columns on `ledger.number_series`; new `take_number` overload |
| 0023 | adopt_ledger_reference | Creates cfg twins for branches and segments that only existed in the ledger | data only, idempotent |
| 0024 | seed_super_admin_role | SUPER_ADMIN role per company with every permission except the second half of SoD pairs | data only |
| 0025 | sod_not_enforced | Owner's decision 28 Dec 2026: SoD triggers dropped; `ops.chk_sod` still reports risky pairs | drops 3 triggers |

## Scheduled jobs today (`apps/api/src/worker.ts`)

| Job | When |
|---|---|
| `ledger.rollup_balances` | queued per posting |
| `ledger.maintain_partitions` | daily 20:00 |
| `ops.maintain_doc_partitions` | daily 20:10 |
| `ledger.check_invariants` | daily 20:30 |
| `audit.chain_next` | every 5 minutes |

## Findings that matter for retention

1. **No archive or retention logic exists** beyond `ops.purge_idempotency`, and that function is not scheduled in the worker.
2. **Partitions are calendar months, fiscal years may not be.** Nepal (Bikram Sambat, year starts mid-July) and Sri Lanka (April) years do not line up with every tenant in one database, so a monthly partition can hold rows of two fiscal years and of several tenants. Detaching partitions cannot be the archive method; rows must be moved by tenant and fiscal year.
3. **Everything transactional is append-only by trigger**, even for the owner (`voucher_append_only`, `voucher_line_append_only`, `entry_append_only`, document guards). Archiving needs a controlled, logged way past those triggers.
4. **`ledger.invariant_violations()` assumes all lines are present.** The derived-balance check (lines = `period_balance`), the numbering check (1..n per series and cycle) and the cash check (lines = `cash_balance`) would all fail once old lines leave the database.
5. **Balances do not need old lines.** `balances_through()` reads `period_balance` for closed periods, so trial balance and balance-sheet carry-forward keep working as long as `period_balance`, `period_snapshot`, `fiscal_year` and `fiscal_period` stay.
6. **Year-end close exists** (0019, 0020). There is no checklist of what must be done before a year can be closed or archived.
7. `audit.entry` and `integration.outbox_event` are not partitioned (0001), so their purge must be batch deletes.

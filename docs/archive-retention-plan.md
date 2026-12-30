# Year-end close and archive plan

Status: plan, not built. 30 Dec 2026. Read with `docs/migrations-report.md`.

## 1. The rule

A fiscal year stays in the live database until **9 months after its last day**. Then its settled transactions move to the archive database.

Example: a year that ends 31 Mar 2027 can be archived from 31 Dec 2027. A Nepal year that ends on the last day of Asar becomes eligible 9 months later, around the end of Chaitra.

So the live database holds at most about 21 months of transactions: the current year, plus the previous year until its 9 months run out.

"Archived" means moved, not deleted. Tax law in Nepal and Sri Lanka requires keeping records for several years, so the archive database keeps them for the full legal period (confirm the number of years with the accountant, OQ-6).

## 2. Assumptions (confirm before building)

| # | Assumption | If wrong |
|---|---|---|
| A1 | 9 months is a per-company setting (`archive_after_months`, default 9) | Hard-code 9 |
| A2 | The archive is a second PostgreSQL database on the same server (`upaya_archive`), read-only for the app | Another server: same design, only the connection changes |
| A3 | Rows still in use stay live after 9 months (unpaid invoices and what links to them); they move on a later run once settled | Force-move would break open receivables |
| A4 | The previous year is hard-closed and year-end closed before month 9 | Archive waits and the app warns |
| A5 | Old-year detail is read from the archive (reports, drill-down, reprint); balances keep coming from the live database | - |

## 3. Year-end close (year N, done in year N+1)

Already built; needs a checklist and a screen.

1. Post last adjustments, deferral releases, depreciation.
2. Soft-close periods; clear `doc.soft_close_blockers`.
3. `ledger.close_fiscal_year(N)`: Income and Expense to retained earnings.
4. Hard-close every period of N in order (`ledger.set_period_state`); each close saves `period_snapshot`.
5. Check the trial balance and `ledger.invariant_violations()` are clean.

No opening-balance voucher: `balances_through()` carries balance-sheet balances forward from `period_balance`.

New: `ops.year_end_status(fy)` returns each step as done or not done, with blockers. The app shows it on a year-end screen.

## 4. What happens to each table at month 9

| Group | Tables | Action |
|---|---|---|
| Kept live forever | `ledger.period_balance`, `period_snapshot`, `period_event`, `number_counter`, `cash_balance`, `fiscal_year`, `fiscal_period`, all masters | Never moved. Small, and balances depend on them |
| Moved with the year | `ledger.voucher`, `voucher_line`, `voucher_line_dimension` | Moved per settled document cluster (section 5) |
| | `doc.document`, `document_line`, `document_line_dimension`, `document_tax_line`, `document_term`, `document_link`, `linked_journal_decision` | Same |
| | `doc.deferral_schedule`, `deferral_schedule_event` | Only when fully released |
| | `treasury.open_item`, `allocation`, `post_difference_detail` | Only when `open_amount = 0` |
| | `treasury.cheque`, `cheque_event` | Only when cleared, bounced or cancelled |
| | `treasury.withholding_certificate`, `withholding_line`, `withholding_remittance_item` | Only when remitted |
| | `recon.statement`, `statement_line`, `match`, `finalisation` | Only finalised statements |
| | `iam.approval_request`, `approval_action` | Only decided requests for moved documents |
| | `compliance.authority_submission`, `authority_attempt` | Only accepted or finally rejected |
| | `audit.entry`, `audit.chain` | Whole chain ranges up to an anchor older than the cut-off; anchor stays live so the chain still verifies |
| Purged on a schedule, not by year | `iam.session` (expired over 30 days), `integration.idempotency_key` (7 days, function exists), `outbox_event` (30 days, delivered only), `notification` (90 days, read), `import_job` + `import_row_error` (90 days, finished) | Batch deletes from the worker |
| Queue | `ledger.balance_delta`, `audit.chain_pending` | Emptied by existing jobs |

## 5. What moves: settled document clusters

Rows cannot move one table at a time, because foreign keys tie them together. The unit of moving is a **cluster**: a document, its voucher, lines, tax lines, terms, open item, allocations, linked documents (credit notes, attached journals, reversals, voids) and their vouchers.

A cluster is movable when:

- every document and voucher in it is dated in an eligible year (end date + 9 months has passed);
- every open item in it is settled; and
- nothing outside the cluster still points at it (`ref_line_id`, `document_link`, `reverses_voucher_id`, recon matches, deferral schedules, cheques).

Example: an invoice from year 1, paid in year 2 month 3, has a receipt in year 2. The cluster spans both years, so it stays live until year 2 is eligible too.

Clusters that are not movable stay live and are listed in the run report. Each monthly run tries again.

Vouchers with no document (manual ledger postings, year-end close vouchers) are clusters of one.

## 6. How rows move

Run by the worker, monthly and on demand, in batches (e.g. 500 clusters), each batch its own transaction pair:

1. **Copy** the batch to the archive database through `postgres_fdw` (`INSERT ... ON CONFLICT DO NOTHING`, so a re-run is harmless).
2. **Verify**: row counts and debit/credit totals in the archive equal the live rows.
3. **Record** in the live database: `ops.archive_batch` (run, tenant, year, counts, totals, hash), plus the moved amounts in `ledger.archived_balance` (by period, account, sub-ledger, branch, segment) and the moved numbers in `ledger.archived_number` (series, cycle, count, lowest, highest).
4. **Delete** the live rows through owner functions (`ledger.archive_vouchers(ids)`, `doc.archive_documents(ids)` ...). They set a transaction-local flag (`app.archiving = on`) that the append-only triggers accept only from the archiver role. Every delete writes an audit entry.
5. Steps 3 and 4 commit together. If anything fails, the batch rolls back live and the copy stays harmless in the archive; the next run picks it up.

After the run: drop monthly partitions that are now empty in every tenant, and vacuum.

## 7. Changes to existing code

| Where | Change |
|---|---|
| `ledger.invariant_violations()` | Derived balances: live lines + `archived_balance` = `period_balance`. Numbering: live + `archived_number` covers 1..n. Cash: live lines + archived = `cash_balance` |
| Append-only triggers (ledger, doc, treasury, audit) | Allow DELETE only when `app.archiving = on` and `current_user` is the archiver role |
| Document functions | Credit note, reversal, void or allocation against an archived document fails with a clear error (new code, e.g. `DC0xx ARCHIVED`) |
| Reports API | Statements and detail for an archived period read the archive database; totals still come from the live database |
| `worker.ts` | Schedule `ops.purge_*`, `ops.archive_run`, `ops.purge_idempotency` (exists but never scheduled) |

## 8. Archive database

- Created by the same migration runner with a separate target: tables, keys, indexes and RLS policies only, without write triggers or functions.
- Roles: `archiver` (writes, used only by the move job), `report_ro` (reads). The app never writes there.
- Partitioned the same way, so old-year queries stay fast.
- Backed up on its own schedule; it changes once a month.

## 9. Build order

| Phase | Deliverable | Needed by |
|---|---|---|
| 1 | Migration 0026: purge functions for sessions, outbox, notifications, imports; schedule them and `purge_idempotency`; company setting `archive_after_months` | Now: these tables grow from day one |
| 2 | Migration 0027: `ops.year_end_status(fy)` + year-end screen | Before the first year end |
| 3 | Archive database setup: create database, schema-only migration target, roles, `postgres_fdw` server and user mapping | 1 month before first eligibility |
| 4 | Migration 0028: `ops.archive_batch`, `ledger.archived_balance`, `ledger.archived_number`, invariant changes, archive flag in triggers | Same |
| 5 | Migration 0029: cluster finder `ops.archive_candidates(fy)` + report of blocked clusters (dry run, moves nothing) | Same; run it in production as a dry run first |
| 6 | Mover functions + worker job `ops.archive_run` | First eligibility date |
| 7 | Audit chain archive by anchor range | Same |
| 8 | App: archived-document errors, report reads from archive, run report screen | Same |

## 10. Tests

One test database with two fiscal years of sample data, including an invoice paid across the year boundary, a credit note against a year-1 invoice, a deferral running into year 2, an uncleared cheque and an unfinalised statement.

- Before and after a run: `ledger.invariant_violations()` and every `ops.chk_*` view return nothing.
- Trial balance and balance sheet identical before and after.
- Live + archive row counts and totals equal the original.
- Run twice: second run moves nothing new and changes nothing.
- Kill the job mid-batch: no row lost or doubled; the next run completes.
- Blocked clusters (open invoice, uncleared cheque ...) stay live and appear in the report.

## 11. Open questions

| # | Question | Owner |
|---|---|---|
| R1 | Legal retention years for the archive (Nepal, Sri Lanka) | Accountant |
| R2 | Archive on the same server or another one | Ops |
| R3 | Can users still create a credit note against an archived invoice (restore it first) or never? | Product |
| R4 | Should old audit entries move with the year or stay live longer? | Auditor |

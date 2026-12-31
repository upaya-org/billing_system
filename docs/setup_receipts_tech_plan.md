# Technical plan: setup guide, receipts and payments, customer debit note

Status: plan, 31 Dec 2026. Nothing built yet. Claude does the work one phase at a time, verifying each before the next.

Source: `docs/billing_setup_and_receipts_spec.md` (the spec; section numbers below such as "spec 4.3" point into it). Built on `docs/qa_revised_plan.md` (items 1a to 1c and 4 done), `docs/posting-rules.md`, `docs/srilanka_mandate.md`, `docs/nepal_mandate.md`, `docs/security.md`, `docs/ui_guidelines.md` (read before every screen).

## 0. What this plan replaces

The spec covers three items still open in `docs/qa_revised_plan.md`. They move here and are closed there:

| QA plan item | Now | Change |
|---|---|---|
| 2 Untaxed invoice warning | Phase 2 | Same rule. The exempt code is linked to services, so lines are never "no tax" by default |
| 3 Receipts and payments | Phases 7, 8 | Adds note auto-matching (spec 7.7), opening invoices as open items, and the match-undo reason |
| 5 Opening balances | Phase 5 | D10 changes: "I work alone" lets the maker confirm their own balances. Unpaid invoices become open items |

## 1. Ground rules

Same as `docs/qa_revised_plan.md` section 0:

- **Migrations are new files only**, from `0030`. Each is safe on a live database: additive columns with defaults, new functions, `CREATE OR REPLACE` with the same signature.
- **Prefer triggers over another copy of a big function.** `ledger.post_voucher` and `doc.issue_one` were already copied in 0027. New rules hook in as triggers where they can, as `doc.snapshot_parties` did in 0029.
- **Rules that matter for compliance or money live in the database.** That covers the setup lock, untaxed lines, matching and opening dates. The API repeats them only to give errors on the right field.
- **Every phase ends with checks:** API typecheck and specs; frontend typecheck, lint, unit tests and build; e2e where a screen changed; a check script against a migrated local database; `ledger.invariant_violations()` and `ops.chk_open_items` empty.
- **UI:** `docs/ui_guidelines.md` and the existing page patterns (`TradeFormPage`, `MasterTable`, `Field`, `ErrorAlert`). Every new field gets a `data-setup="<step>.<field>"` marker and a faint example (spec 3.4).
- **One branch per phase, one commit per step.** Deploys go through `staging` (`.github/workflows/deploy-staging.yml`).

## 2. Decisions (defaults Claude will use unless told otherwise)

| # | Question | Default |
|---|---|---|
| S1 | How is the setup lock enforced? (spec 4.3) | A `BEFORE INSERT` trigger on `ledger.voucher`, not another copy of `post_voucher`. It allows a voucher when `ledger.book.setup_complete` is true, the type is `OPENING_BALANCE`, the kind is not `Normal` (reversals of something already allowed), or the transaction setting `ledger.setup_migrate` is on. The API sets that setting only for a principal holding `setup.migrate`, the same pattern as `app.scope_all`. The ledger keeps no notion of users |
| S2 | Where does the lock state live? | `ledger.book.setup_complete` (ledger-owned, read by the trigger). `cfg.setup_state` holds the answers (spec 4.4). `POST /v1/setup/complete` sets both in one transaction |
| S3 | How are unpaid old invoices and bills modelled? (spec step 13) | Two new document types, `OPENING_RECEIVABLE` and `OPENING_PAYABLE`, on voucher type `OPENING_BALANCE` (so its own series, never the live invoice series), with a control role, `creates_open_item = true` and no tax lines. The old dates go in new columns `doc.document.legacy_date` and `legacy_due_date`, and a `BEFORE INSERT` trigger on `treasury.open_item` copies them, because `due_date >= document_date` would refuse an overdue old invoice |
| S4 | Country before step 1 | `npm run setup:install -- --country LK` creates the company with this country and placeholder values. Step 1 can still change the country until the books are opened |
| S5 | Role seed (spec 2, step 11) | `iam.seed_roles(tenant)` creates `SUPER_ADMIN`, `APPROVER` (approves journals, notes, payments, opening balances), `ACCOUNTANT`, `CASHIER` (receipts and payments) and `VIEWER`. Super admin keeps `post_without_approval` for sales invoices and journals (open point 7) |
| S6 | Existing companies when the lock arrives | Any company with a posted voucher is marked complete in the same migration (spec 4.4) |
| S7 | Credit and debit notes already issued | One backfill matches each issued note to its original, up to the unpaid amount, so the receipt screen shows correct balances from the first day |
| S8 | SSCL and VAT order (open point 1) | SSCL first, then VAT on the total (compound). 100.00 becomes 120.95. It is a pack setting, so the adviser's answer is a data change |
| S9 | Receipt print | Sri Lanka template only, like invoices. Nepal print waits for the Nepal templates (known gap, spec 10) |
| S10 | Nepal month boundaries (step 3) | Loaded from a checked official BS calendar table as a data migration. Claude needs the source table, so Nepal fiscal years stay blocked until it is supplied |
| S11 | The existing vendor debit note print | Kept, but titled "DEBIT NOTE (PURCHASE RETURN)". The customer debit note uses the Sri Lankan debit note template |
| S12 | Labels | Title Case as in the app today. `ui_guidelines.md` 2.2 asks for sentence case; still flagged, not changed here |

---

## Phase 1. Install command and role seed (spec 2; build order 1)

**Problem today:** on a cleared database `create-admin.ts` stops at "set up the company profile first", but the company page is behind sign-in.

**Step 1.1: database, `0030_setup_foundation.sql`**
1. `cfg.setup_state` (one row per tenant): `company_confirmed_at`, `roles_confirmed_at`, `sscl_answer` (`Yes`, `No`, NULL), `numbers_confirmed_at`, `billing_lists_confirmed_at`, `works_alone`, `balances_answer` (`No`, `Yes`, `Migrated`, `Later`), `migration_finished_at`, `completed_at`, `completed_by`. Usual RLS.
2. `ledger.book.setup_complete boolean NOT NULL DEFAULT false`. Set to true for every book with a posted voucher (S6), and a `setup_state` row with `completed_at` for those companies.
3. `cfg.company.bill_prefix` loses `NOT NULL` (spec step 1: nothing uses it).
4. `iam.seed_roles(tenant)`: the roles in S5 and their permission sets, idempotent, honouring `iam.sod_conflict`. 0024's super admin becomes a call to it.
5. Permissions `setup.manage` (do the guide) and `setup.migrate` (post while locked), added to `iam.permission` and the API catalogue (`permission-catalog.spec.ts` checks it).

**Step 1.2: API**
1. `src/install.ts` (`npm run setup:install -- --country LK|NP --email ... --name ...`):
   - runs migrations;
   - creates the company with placeholders (name "New company", 9-digit placeholder TIN `000000000`, the country's currency, time zone and calendar);
   - calls `iam.seed_roles`;
   - creates the first admin as `create-admin.ts` does and sends the invite.
   It refuses to run when a company already exists.
2. `create-admin.ts` is kept for extra admins.

**Checks:**
- On an empty database, install then sign in.
- A second install is refused.
- An existing database migrates with `setup_complete = true`.
- `iam.seed_roles` run twice changes nothing.

## Phase 2. Correct masters (build order 2, 4, 7; QA item 2)

Useful without the guide: every rule here makes today's invoices right.

**Step 2.1: taxes and services, `0031_service_taxes.sql`**
1. `tax.setup_pack_taxes(tenant, sscl boolean, from date)` creates the VAT, SSCL, exempt and zero-rated codes, their rates and ledgers (spec step 7 table), idempotent. The VAT type code is exactly `VAT`.
2. Untaxed rule (QA item 2):
   - company setting `vat_registered` (default true on VAT packs);
   - an `AFTER UPDATE OF number` trigger on `doc.document`, the same shape as `snapshot_parties`, fails `BL046 UNTAXED_LINE` with the line number for a sales invoice, credit note or customer debit note with a line that has no VAT-type code.
3. API: `PUT /v1/configuration/services/:id/taxes` writes `tax.service_tax_code`. Saving a service with VAT unticked asks for confirmation and links the exempt code (never nothing).
4. Draft detail returns `warnings: [{ code: 'UNTAXED_LINE', lineNo }]`, which the screen shows before issue.
5. Screens:
   - the service form gets tax tick boxes with a live preview ("250.00 + VAT 13% = 282.50");
   - "Description" becomes "Narration";
   - Tax Category, the type's Default Income Ledger and Branch are hidden;
   - the sales return ledger is set to 4102 automatically;
   - the invoice line lists only services of the invoice's segment and branch, with the warning and "Mark exempt" shortcut on untaxed lines.

**Step 2.2: billing lists, `0032_billing_lists.sql`**
1. `cfg.seed_billing_lists(tenant)`: the 4 reason codes and the country's 6 payment modes (spec step 10), idempotent.
2. `cfg.payment_mode.type` becomes a fixed list: `Cash`, `Bank`, `Cheque`, `Card`, `Wallet`, `Online`, `Credit`. Existing rows are mapped, and unknown values are reported in a NOTICE.
3. The invoice form saves `payment_mode_id` (the column exists). Print shows the chosen mode, or every active mode when none is chosen.

**Step 2.3: ledgers and parties, in `0032`**
1. `ledger.guard_account`: name and code are locked once `has_postings`.
2. Deactivating a ledger that plays a role is refused (new check, same trigger).
3. `ledger.put_role`: each role accepts only ledgers of the matching kind (receivables, a bank or cash ledger, income, and so on).
4. Parties:
   - phone is required always;
   - address is required when Registered.
   Checked on insert and on change of those fields, as 0026 did for company TINs, so old rows don't block unrelated edits. The API gives the same errors on the fields.
5. Invoice due date: when left empty, it is filled from the party's "Days to pay".
6. Screens:
   - The ledger form asks "What is it? Bank, Cash, Income, Expense, Other" and sets the technical flags from the answer.
   - Rename is disabled after the first posting, with the reason shown.
   - Parties: phone required, VAT Number hidden, Credit Limit hidden.
   - Company: Bill Number Prefix and "more than one branch" removed; `multi_branch` turns on when a second branch is saved.
   - Branch: tax number hidden for Sri Lanka, code letters and digits only.
   - Segments: Hierarchy Levels, "Required on documents" and "Default Income Ledger" hidden.
   - Open the books: the skip-chart option is removed (`loadBaseChart` always true).

**Step 2.4: Sri Lankan print fixes (spec 9)**
- Title "TAX INVOICE" in bold.
- "Date of Supply" replaces "Date of Delivery", and the field is required on tax invoices.
- Customer address is required for Registered buyers at issue, extending `BL045`.
- The VAT label follows S8.

**Checks:**
- An invoice with the service default charges VAT (and SSCL when ticked).
- An untaxed line warns on save, blocks issue, and passes after Mark exempt.
- Renaming a posted ledger is refused.
- Deactivating Trade Receivables is refused.
- A party without a phone is refused, while an old party without one still edits other fields.
- Sri Lanka 100.00 with SSCL and VAT gives 120.95; Nepal 250.00 gives 282.50.
- Print spec updated.

**As built (31 Dec 2026):**
- `0031_service_taxes.sql`: `tax.setup_pack_taxes`, `cfg.vat_registered`, `doc.untaxed_lines` and the `BL046` trigger. API `POST /v1/configuration/tax-setup` (`{ sscl, effectiveFrom }`), `GET`/`PUT /v1/configuration/services/:id/taxes` (`{ taxCodeIds, confirmExempt }`; without VAT and without `confirmExempt`: `422 EXEMPT_CONFIRMATION_REQUIRED`).
- `0032_billing_lists.sql`: `cfg.seed_billing_lists` (called by `setup:install`; a company made without install has no lists), payment mode type check (`NOT VALID`, so an unmapped old row is reported by a NOTICE during migrate and stays until edited), `LD071` rename/deactivate locks, `LD072 ROLE_ACCOUNT_KIND` on `ledger.account_role`, `BL048 PARTY_DETAILS_REQUIRED`, `BL047 DATE_OF_SUPPLY_REQUIRED`, `BL045` extended to the buyer's address, `BL049 BRANCH_CODE_INVALID` (Sri Lanka) and `multi_branch` on with the second active branch.
- The print's compound label names only the earlier taxes the document charged.
- Invoice lines list services of the invoice's segment exactly (a service under a child node of the segment is not offered; widen when nodes below segments are used).
- Hierarchy Levels left the menu but its page stays at `/setup/hierarchy-levels`, since a fresh company still needs its one segment level.
- e2e: `frontend/e2e/services.spec.ts` (tick boxes, 120.95 preview, Mark exempt); `trade.spec.ts` fills the date of supply and `parties.spec.ts` the phone.

## Phase 3. One-click numbering (build order 3; spec step 9)

**Step 3.1: database, `0033_number_start.sql`**
1. `ledger.number_series.start_at bigint NOT NULL DEFAULT 1` (only the first cycle).
2. `ledger.take_number` (`CREATE OR REPLACE`, same signature) seeds a new counter at `start_at` for the series' first cycle.

**Step 3.2: API**
1. `POST /v1/ledger/number-series/defaults` with `{ companyCode?, branchCodes, startAt? }` creates every series in spec step 9 for every active branch, in the country's style:
   - Sri Lanka `{YY}{MMM}_{CODE}{L}_{SEQ}` with 5 digits and no restart, where `L` is T, N, C, D, R and so on;
   - Nepal `UCC-SI/{SEQ}/{FY}` with 7 digits, restarting each year, and the branch code added from the second branch.
   It skips series that already exist.
2. `GET .../defaults/preview` returns the first number of each, computed by `ledger.preview_number`.
3. Creating a branch later also creates its series, the same call scoped to one branch.
4. Sri Lankan code check: letters and digits, at most 14 characters.

**Step 3.3: screen.** On Numbering Series, a "Create all series" panel with the preview table and a Confirm button, which stores `numbers_confirmed_at`.

**Checks:**
- Sri Lanka and Nepal previews match spec step 9.
- A second Nepal branch gets distinct numbers.
- `startAt` 458 gives `..._00458` and then `..._00459`.
- Existing series are untouched.

**As built (31 Dec 2026):**
- `0033_number_start.sql`: `start_at` (frozen with the pattern once used), `take_number` and `preview_number` replaced, and `cfg.setup_state.number_company_code` so a later branch gets series in the same style.
- `GET /v1/ledger/number-series/defaults/preview?companyCode=UCC&branchCodes=<branchId>:CMB,...&startAt=458` and `POST /v1/ledger/number-series/defaults` (`{ companyCode?, branchCodes, startAt }`, returns `{ created, kept }`). The style comes from the book's currency (LKR or NPR). The POST stores `numbers_confirmed_at`.
- Sri Lanka keeps one counter per letter through variants: `SALES_INVOICE` TAX (code `CMBT`) and NON_TAX (`CMBN`), all `{YY}{MMM}_{CODE}_{SEQ}`. The other documents use `RC_{YY}{MMM}_{CODE}_{SEQ}` and so on. Prefixes for the extra types: PI, CT, OB, RV, VD, YE.
- Nepal uses `{CODE}-SI/{SEQ}/{FY}`, and every branch after the oldest uses `{CODE}-SI-{BRANCH}/{SEQ}/{FY}`.
- `startAt` applies to the sales invoice series only (the spec's "next invoice number").
- The customer debit note series is skipped until its voucher type exists (phase 9). Running the call again then adds it.
- A branch created after confirmation gets its series in the same transaction (`ReferenceSync`). A Sri Lankan branch code that can't be an invoice code is skipped, and the panel then shows that branch's series missing.

## Phase 4. Approvals table (build order 5; spec step 11)

**Step 4.1: API.**
1. `PUT /v1/configuration/approvals` with `{ worksAlone, rules: [{ docTypes, from, approverRoleId }] }` replaces the active rules by document type. Every rule names a `doc_type`, so none falls through to every document (today's form writes a `module` that `iam.approval_rule_for` ignores).
2. `worksAlone` deactivates the rules and stores the answer.

**Step 4.2: screen.**
- Approval Rules becomes the table in spec step 11, with the suggested defaults (notes always, payments from 100,000.00).
- It includes the "I work alone" choice and its explanation.
- The invite form lists the seeded roles.

**Checks:**
- A payment of 150,000 needs approval and one of 50,000 doesn't.
- "I work alone" removes the rules.
- The maker still can't approve their own document while rules exist.

**As built (31 Dec 2026):**
- `0034_approval_doc_type.sql`: `iam.approval_rule_for` matches `r.doc_type = d.doc_type` only. Rules without a type stay for bank-detail changes; active ones are reported in a NOTICE during migrate.
- `GET`/`PUT /v1/configuration/approvals`: the table owns CREDIT_NOTE, DEBIT_NOTE, CUSTOMER_DEBIT_NOTE (once it exists), PAYMENT, SALES_INVOICE, PURCHASE_INVOICE and JOURNAL. A PUT deactivates their active rules, ledger- and node-specific ones included, and writes one rule per type (`module` `documents`). `worksAlone` with rules is refused, and the answer is stored in `cfg.setup_state.works_alone`.
- Payments are checked through `iam.approval_rule_for` on a draft row, since receipts and payments come in phase 8.
- The invite form already lists every active role, the seeded ones included.
- The old master form stays at `/setup/approval-rules` for special rules, with the document type now required.
- e2e: `frontend/e2e/workflow.spec.ts` covers the numbering panel and the approvals table. It runs last, because once the one-click series exist, invoices take their numbers.

## Phase 5. Opening balances (build order 6; QA item 5 revised; spec step 13)

**Step 5.1: database, `0034_opening_balances.sql`**
1. Opening year (QA 5.1):
   - `ledger.fiscal_year.is_opening`;
   - `ledger.create_opening_year(first_day)`, one period ending the day before the first ordinary year;
   - the `ledger.voucher` trigger from S1 also refuses any type other than `OPENING_BALANCE` in an opening-year period;
   - `close_fiscal_year` refuses it.
2. Document types `OPENING_RECEIVABLE` (control `TRADE_RECEIVABLES`, side D) and `OPENING_PAYABLE` (`TRADE_PAYABLES`, side C) on voucher type `OPENING_BALANCE`, with their status and transition rows. Both create open items and are not reportable.
3. `doc.document.legacy_date` and `legacy_due_date`. A `BEFORE INSERT` trigger on `treasury.open_item` takes them when they are set (S3).
4. An approval rule for `OPENING_BALANCE`, `OPENING_RECEIVABLE` and `OPENING_PAYABLE` is seeded unless "I work alone" (D10 changed). With "I work alone" the maker issues directly, through `post_without_approval` on those types for the person who did setup.
5. Set check: the debits and credits of all opening documents of the tenant balance, checked by `POST /v1/ledger/opening-balances/check`. Opening Balance Equity (3103) should end at zero, or is ticked to take the difference.

**Step 5.2: API**
1. The `OPENING_BALANCE` journal moves onto the journal draft flow (draft, edit, submit, approve, issue).
2. New routes for opening receivables and payables: one document per old invoice. It takes party, old number (`external_reference`), old date, old due date and unpaid amount, and posts Trade Receivables or Payables against Opening Balance Equity, with no tax.
3. Trade Receivables and Payables can't be typed on the "other balances" journal; they come from the list.
4. `GET /v1/ledger/opening-balances/defaults` gives the suggested date and whether the opening year exists. `balanceToEquity` defaults to false.
5. The old direct `POST /v1/ledger/opening-balances` stays for scripts behind `setup.migrate`.

**Step 5.3: screens.**
- Close > Opening Balances: the four answers, the first-day date, the unpaid invoices and bills table, the other balances per branch and segment, the running debit and credit totals, and Submit.
- Approvals lists them.
- Periods shows the opening year, labelled.

**Checks:**
- Balances dated the day before the first year post, and a journal on that date is refused.
- An overdue old invoice keeps its old due date in ageing.
- An unbalanced set is refused unless ticked.
- The maker can't approve, except with "I work alone".
- A receipt can match an opening invoice (after phase 8).

**As built (31 Dec 2026):**
- The migration is `0035_opening_balances.sql`, because 0034 was already used. It holds the opening year, the `OPENING_YEAR_ONLY` (LD034) voucher trigger, `close_fiscal_year` refusing the opening year, the two document types (reversible, like OPENING_BALANCE), `legacy_date`/`legacy_due_date` and the open_item trigger. It also adds `cfg.setup_state.opening_to_equity` (the box) and the approval rules for existing companies.
- `ledger.create_opening_year(first_day)` accepts only the start of the first fiscal year, and running it again returns the same year. The year is coded `OPENING` with one period, the month before. Document partitions for the opening month are created on demand (`ops.ensure_doc_partitions`).
- With "I work alone" there are simply no opening rules, so the maker issues directly. No `post_without_approval` permission was added: SUPER_ADMIN holds every permission, so it would have skipped approval even when rules exist. The approvals PUT keeps the three opening rules in step (APPROVER role, from 0), and install seeds them.
- Each opening document posts its own lines plus its difference on Opening Balance Equity. The set check (debits and credits of every opening document that is not discarded or reversed) runs on `POST check` and again on every submit and issue, so Opening Balance Equity ends at zero unless the box is ticked.
- Routes: `GET /v1/ledger/opening-balances` (items and totals), `GET .../defaults`, `PUT .../answer`, `POST .../year`, `POST .../check`, `POST`/`PUT /v1/documents/opening-receivables|opening-payables[/:id]`. Submit, withdraw, discard and issue go through `/v1/documents/journals/:id/*`; an `OPENING_BALANCE` draft is a journal with `type: 'OPENING_BALANCE'`. All need `ledger.opening_balances.post`, and the approver's final approval posts them.
- The old `POST /v1/ledger/opening-balances` needs `configuration.setup.migrate`, and `balanceToEquity` now defaults to false.
- Screens: Close > Opening Balances has the four answers, the first-day card with Create Opening Period, branch and segment, the unpaid invoices and bills tables (add or remove), the other balances (one draft per branch and segment, without the Trade Receivables and Trade Payables ledgers), running totals, the box, and Submit for Approval (or Post Opening Balances when working alone). Approvals labels the three types. Periods shows the year as "Opening balances", with a note and no Close FY. An unpaid row is edited by removing and adding it again (the PUT route exists).
- Checks: a scenario script (38 checks, all pass on a fresh database) and an e2e test in `workflow.spec.ts`.

## Phase 6. Setup status, lock and guide (build order 8; spec 3 and 4)

**Step 6.1: database, `0035_setup_lock.sql`**
1. `cfg.setup_steps(tenant)` returns `(step, state, missing text[])` for the 13 steps, computed from the data plus `cfg.setup_state` (spec 4.4). This is the only place the "done when" rules live.
2. The `ledger.voucher` trigger from S1. It is the ledger's, so it fails with a ledger code: `LD090 SETUP_INCOMPLETE` (added to `ledger-errors.ts`). The API draft guard (6.2) uses the same `SETUP_INCOMPLETE` code.
3. `cfg.complete_setup()` re-checks every required step (13 may be `Later`), then sets `setup_state.completed_at` and `ledger.book.setup_complete`. "Once complete, always complete": nothing ever sets it back.

**Step 6.2: API**
1. `GET /v1/setup/status` returns the steps, the current step, `canSetup` (holds `setup.manage`), and, for an approver, the opening balance documents waiting for them.
2. `POST /v1/setup/answers` stores the confirmations and answers (steps 6, 7, 9, 10, 11, 13).
3. `POST /v1/setup/complete`.
4. Setup actions that create many rows at once:
   - `POST /v1/setup/segments` (one level or two);
   - `POST /v1/setup/taxes` (calls `tax.setup_pack_taxes`);
   - `POST /v1/setup/billing-lists`;
   - numbering defaults (phase 3).
5. A draft guard in the documents services: creating a draft other than an opening balance is refused with `SETUP_INCOMPLETE` while locked. The database trigger stays the real lock.
6. A migration principal (`setup.migrate`) gets `SET LOCAL ledger.setup_migrate = on` in its transactions. `POST /v1/setup/migration-finished` records the end of the migration and removes `setup.migrate` from every role.

**Step 6.3: screens (`frontend/src/features/setup/`)**
1. `SetupGate` replaces `BooksGate` in `App.tsx` and reads the status:
   - the guide for `canSetup`;
   - "Setup is in progress, contact <admin>" for others;
   - the opening balance approvals for approvers.
2. The guide overlay:
   - a welcome modal;
   - a dim backdrop with a highlight and arrow, which opens the top-bar panel from `nav.ts` before pointing at an item, then follows the `data-setup` markers field by field to Save;
   - a progress panel (Done, Current, Locked), folded to "Step 3 of 13" on small screens;
   - no skip except step 13's "Do this later";
   - resume at the first unfinished step.
3. Accessibility:
   - honours `prefers-reduced-motion`;
   - focus moves to the highlighted field;
   - an `aria-live` region reads the arrow text;
   - Escape hides the overlay without leaving setup.
4. Examples:
   - `Field` takes an `example` prop: grey placeholder text for inputs, a grey hint line for drop-downs, dates and checkboxes;
   - examples come from one per-country table, `setup/examples.ts`.
5. The step questions that are new UI: step 4 "divisions?", step 7 tax questions, step 10 confirm lists, step 13 answers. Everything else is the real page plus the overlay.
6. The final modal lists only the documents enabled in this build, behind a feature flag per Part B document. The dashboard shows a reminder while balances are `Later`.
7. Locked menus (sales, purchases, journals, reports) are greyed out with "Finish setup first".

**Checks:** the cleared-database run in spec 11, for Sri Lanka and Nepal. Points 3 (screen, API and API key all refused), 4, 5, 6, 7, 10 and 13 are checked by script; the guide flow by a new `e2e/setup.spec.ts`.

**As built (31 Dec 2026):**
- The migration is `0036_setup_lock.sql`, because 0035 was already used. `cfg.setup_steps(tenant)` returns each step's key, state (`Done`, `Todo`, or `Later` for step 13) and what is missing, in words. Step 8 also lists "A service type" when there is none, so the guide starts on Service Types. Step 11 is done with "I work alone", or with an active user holding the `APPROVER` role (or an approval rule's role) plus a second active user.
- The lock is a `BEFORE INSERT` trigger on `ledger.voucher` (`LD090 SETUP_INCOMPLETE`). It skips `OPENING_BALANCE` and every voucher that is not `Normal`, so reversals and voids of opening balances still work. It passes when `ledger.book.setup_complete` is set, or when the transaction has `ledger.setup_migrate = on`. The API sets that for callers holding `configuration.setup.migrate`.
- `cfg.complete_setup()` checks `configuration.setup.manage`, refuses with `LD091 SETUP_STEPS_MISSING` and the open steps, and sets the completed date and `setup_complete` once. A second call returns the first date. The migration marks books that already have vouchers as complete.
- Drafts are refused while locked: invoices and notes always, journals unless they are opening balances (`platform/setup-lock.ts`). Saving the company stamps step 1; `install.ts` clears that stamp, so the placeholder company is not "Done".
- Routes, under `v1/setup` in the configuration module:
  - `GET status` needs `configuration.masters.view`, so a user without it gets no guide and no greyed menus (the server lock still holds).
  - `POST answers`, `complete`, `segments`, `taxes`, `billing-lists` and `migration-finished` need `configuration.setup.manage`.
  - `billing-lists` records step 10 only with `confirm: true`, so opening the page doesn't count as confirming.
  - `migration-finished` takes `setup.migrate` away from every role.
- The dev token's full list now includes `configuration.setup.manage`, but not `setup.migrate`.
- Screens:
  - `SetupGate` replaces `BooksGate`. Before the books exist, someone who can do setup sees steps 1 and 2 alone (Company, then Open the books, with name and currency read-only). Everyone else sees "Setup is in progress", who to contact and, for approvers, the opening balances waiting for them, with Approve and Reject.
  - The guide is `features/setup/Guide.tsx`, and its step table is `guideSteps.ts`. It dims the screen around a highlight that follows `data-setup` markers. It opens the top-bar panel, or the small-screen menu, before pointing at the menu item.
  - Step 1's welcome popup shows while nothing is done; nothing is kept in the browser (lint forbids `localStorage`). The final popup shows when setup finishes in that browser.
  - The new step pages are `/guide/segments`, `/guide/taxes` and `/guide/billing-lists`. Ledger Roles gets **Looks right**.
  - Part B flags are `VITE_RECEIPTS`, `VITE_PAYMENTS` and `VITE_CUSTOMER_DEBIT_NOTES` (`env.partB`), all off.
  - `Field` takes `example` and `setup`. The examples come from `setup/examples.ts`, by marker and country. The company form shows the install's placeholders as empty boxes.
- Checks:
  - The scenario script passes for Sri Lanka and Nepal, each with balances Yes (approved by the approver while locked) and Migrated. It covers points 3, 4, 5, 6, 7 and 10.
  - Point 13 was checked by posting a journal on a database migrated to 0035, applying 0036 and posting again.
  - `e2e/global-setup.ts` now completes setup through the API, so the existing tests run with billing open. The numbering test expects the receipt series it made by hand to be kept.
  - `e2e/setup.spec.ts` runs with `npm run e2e:setup` (`playwright.setup.config.ts`, port 5175) against its own freshly installed database.

## Phase 7. Matching core (build order 9 part 1; spec 7.6 to 7.8; QA 3.1)

Can start alongside phases 2 to 5.

**Step 7.1: database, `0036_allocation.sql`**
1. `treasury.allocation.reason text`, required on a reversing row made by unallocate.
2. `doc.allocate(p_settling, p_targets jsonb, p_method)` (owner `doc_owner`):
   - same party;
   - both documents Issued and open;
   - the sum is at most the settling item's open amount;
   - each amount is at most its target's.
   The trigger already checks the sides, the dates and the open amounts under lock (Edge 62, 63).
3. `doc.allocate_oldest_first(p_settling)`: by due date, then document date, then number.
4. `doc.unallocate(p_allocation, p_reason)`: a mirror row with the reason, plus an audit entry.
5. Note auto-match (spec 7.7): an `AFTER INSERT` trigger on `treasury.open_item` matches a credit note, vendor debit note (and later a customer debit note) to its `ref_document_id` original, up to the unpaid amount. The rest stays open as a credit.
6. Backfill (S7): every issued note not yet matched, idempotent, with a NOTICE count.

**Checks:**
- Allocate, then over-allocate (refused), then another customer's invoice (refused), then unallocate with a reason.
- Invoice 1,000 with a credit note of 200 leaves 800 unpaid.
- The backfill on local data fixes the 3 existing credit notes.
- `ops.chk_open_items` empty.


**As built (31 Dec 2026):**
- The migration is `0037_allocation.sql`, because 0036 is the setup lock.
- **Undo reason.** `treasury.allocation.reason` is required on a reversing row that a person makes (method `Manual`). The reversals that voids and reversals write themselves (method `System`) need none.
- **Matching functions.** `doc.allocate(settling, targets, method)`, `doc.allocate_oldest_first(settling)` and `doc.unallocate(allocation, reason)` are owned by `doc_owner` and granted to `app_rw`.
  - Targets look like `[{"document_id", "amount"}]`; the same target listed twice is added together.
  - New error codes: `BL051 ALLOCATION_PARTY_MISMATCH` (another party, or both documents on the same side), `BL052 ALLOCATION_EXCEEDS_OPEN` (more than a target or the settling item has open, or a target no longer open) and `BL053 UNALLOCATE_REFUSED` (no reason, or already undone).
  - The allocation date is the latest of today and both documents' dates.
  - Oldest first counts a missing due date as due on the document date.
  - The functions don't check permissions: they add nothing `app_rw` couldn't already insert. The receipts and notes API (phase 8) checks them.
- **Branch scope.** Matching sees the other document whatever the user's branch scope, then restores the scope.
- **Auto-match.** The note trigger is `treasury.note_auto_match` (`AFTER INSERT` on `treasury.open_item`), through `treasury.match_note`. It matches up to the unpaid amount, with method `Auto`, and leaves the rest of the note open as a credit.
  - A pair that ever had a match is left alone, so an undone match stays undone.
  - It covers credit notes and vendor debit notes. The customer debit note is in the list, but is never matched while it sits on the same side as the invoice.
- **Backfill.** `treasury.backfill_note_matches()` (migrator only) can run again and returns how many notes it matched. The migration runs it and prints `NOTICE note matching backfill: N note(s) matched`.
- **Checks:**
  - Three credit notes (100, 200 and 300) issued before 0037 were matched by the backfill, leaving 900, 800 and 700; a second run matched none.
  - A scenario script (17 checks, all pass) covers: an invoice of 1,000 with a credit note of 200 leaves 800; undo without a reason, undo, and undo twice; allocating 150; over-allocating; another customer's invoice; two invoices; oldest first; nothing left.
  - `ops.chk_open_items` and `ledger.invariant_violations()` are empty.
  - The e2e suite passes, and its credit and vendor debit notes are matched automatically.

## Phase 8. Receipts and payments (build order 9 part 2; spec 7)

**Step 8.1: API (`modules/documents/application/treasury-document.service.ts`)**
1. Kinds `receipts` (customer; Dr cash or bank, Cr Trade Receivables) and `payments` (vendor; Dr Trade Payables, Cr cash or bank). The body is:
   - subtype `Bank` or `Cash`;
   - party, date, cash or bank ledger (bank ledgers for Bank, cash ledgers for Cash), amount;
   - payment mode (not Cash for Bank; Cash for Cash);
   - reference (required for Bank);
   - branch, segment, narration;
   - `allocations: [{ documentId, amount }]` or `matchOldestFirst: true`.
2. Draft, edit, submit, issue, reverse, list and detail, like trade documents. Issue goes through `doc.issue_one`, which already handles `RECEIPT` and `PAYMENT` with `cash_bank_ledger_id`, then `doc.allocate` in the same transaction (rule 4). Reversal needs a reason that applies to `REVERSAL`; `doc.reverse_document` already writes the reversing allocations.
3. `GET /v1/treasury/open-items?partyId=&side=` returns the unpaid invoices, notes, opening invoices (with their old number and dates) and unused advances.
4. `POST /v1/documents/{receipts|payments}/:id/allocations` and `DELETE .../allocations/:allocationId` (body: reason).
5. Invoice detail gains `paid`, `outstanding` and its allocations. Party detail gains the unpaid total and the unused advances.
6. Permissions `documents.receipts.view|draft|issue` and `documents.payments.view|draft|issue`, added to the catalogue and to `iam.seed_roles` (cashier and accountant).
7. Payments follow the approval table (phase 4).
8. A cash payment overdrawing a ledger that may not go negative is refused by the ledger (`BALANCE_WOULD_GO_NEGATIVE`). The screen shows it on the amount field.

**Step 8.2: screens**
1. Sales > Receipts and Purchase > Payments: a list, and New Bank or New Cash buttons sharing one form.
2. The unpaid items table has an amount per row and "Match oldest first", plus the line "Matched X. Left as advance Y."
3. An advance can be matched later from the receipt's page.
4. Invoice page: Paid, Unpaid and the matched receipts, each with Undo (which asks for a reason).
5. Customers and Vendors show the unpaid total and advances.
6. Receipt print, Sri Lanka (S9): title "RECEIPT", with company, number, date, customer, amount in figures and words, mode, reference and matched invoices. It is not a tax invoice layout.
7. `docs/menu-structure.md` updated.

**Checks:** spec 7.10 in full as an API script and an e2e (invoice 1,000, receipt 600, receipt 500 leaving 100 as an advance, then the advance matched to a new invoice with no ledger entry). Also: reversal reopens the invoice, and a payment of 150,000 needs approval.

**As built (31 Dec 2026):**
- **Migration `0038_receipts.sql`:**
  - the six permissions `documents.receipts.view|draft|issue` and `documents.payments.view|draft|issue`;
  - `iam.seed_roles` gives ACCOUNTANT and CASHIER all six, and APPROVER and VIEWER the two view permissions. Existing companies' seeded roles get them on upgrade;
  - `doc.document.allocation_plan` (receipt and payment drafts only);
  - `doc.shown_number`: an opening invoice shows its old number.
- **Service.** `TreasuryDocumentService` and `TreasuryDocumentsController` implement the routes in 7.8, plus `POST .../:id/reverse` (`rowVersion`, `reasonCodeId`, optional `date` and `note`) and `GET .../:id/print`.
  - **Body.** The body is as planned. `reference` is stored in `external_reference`, and `amount` in `gross_total`.
  - **Segment.** An empty segment comes from the first matched document, otherwise the oldest open item when matching oldest first, otherwise the branch's default.
  - **Draft checks.** Saving a draft checks that each row belongs to this party, is on the other side, and has that much open. The errors go on `allocations.<i>.amount` or `.documentId`, and a matched total above the amount on `allocations`.
  - **Issue.** Issue posts the two lines, then runs `doc.allocate` (rows typed) or `doc.allocate_oldest_first` (only when something is open) in the same transaction.
  - **Approvals.** The approvals decision issues an approved payment or receipt when the approver holds `.issue`, as for invoices.
- **Errors:**
  - `BL032` is now 422 `REASON_REQUIRED`; it was 409 `DOCUMENT_NOT_EDITABLE`.
  - A cash payment that would overdraw is the ledger's `BALANCE_WOULD_GO_NEGATIVE`. The receipt page shows it under the amount.
- **Open items and balances.** `GET /v1/treasury/open-items` needs `configuration.masters.view` plus any of the receipts, payments, sales or purchases view permissions. Customer and vendor list and detail gain `unpaid` and `advances`, within the user's branch scope.
- **Invoice and note detail.** These gain `paid`, `outstanding` and `allocations` (live matches only). A note shows Used and Left as Credit.
- **Print.** `templates/lk/receipt.html` serves both RECEIPT and PAYMENT ("PAYMENT VOUCHER"): company, address and TIN, number, date, party, amount in figures and words, mode, reference, matched documents and the advance. It has no tax rows. In Sinhala and Tamil only the title and number label are translated; the other new labels are English until a native speaker checks them.
- **Screens.**
  - Sales > Receipts and Purchase > Payments each have a list, New bank and New cash buttons, one form, and a document page with Issue, Submit, Reverse (reason code), Print, the matches with Undo, and "Match the Advance".
  - The invoice page has a Paid card with Undo on receipt and payment rows.
  - The Customers and Vendors lists have Unpaid and Advances columns.
  - `docs/menu-structure.md` is updated.
- **Checks:**
  - An API script covers spec 7.10 in full, plus refusals, undo, print and balances: 36 checks, all pass.
  - The new `e2e/receipts.spec.ts` covers: receipt 600, receipt 500 leaving 100, matching the advance later with no new voucher, undo from the invoice page, reversal, and the customer list totals.
  - The main e2e suite (16 passed, 1 skipped) and the setup e2e (2) pass.
  - Upgrading a company installed before 0038 grants the permissions.
  - `ops.chk_open_items` and `ledger.invariant_violations()` are empty.

## Phase 9. Customer debit note (build order 10; spec 8)

**Step 9.1: database, `0037_customer_debit_note.sql`**
1. Voucher type `CUSTOMER_DEBIT_NOTE` (source module `sales`). Document type with control `TRADE_RECEIVABLES`, side D, `creates_open_item`, reportable, and its status and transition rows. Reason codes for credit and debit notes also apply to it.
2. Add it to:
   - `doc.snapshot_parties` (our company as supplier; the default branch of `live_document_party` already does that);
   - the untaxed rule (phase 2);
   - the note auto-match only when it reduces something. It doesn't: it adds to the balance and stays its own open item.
3. Its number series comes from the phase 3 defaults (Sri Lanka `..D_`, Nepal `UCC-DN/`).

**Step 9.2: API and screens**
1. A new kind `customer-debit-notes` in `trade-document.service.ts`: original `SALES_INVOICE`, line side C, output tax at the original's rates, and no open-balance limit (it adds to the balance).
2. Sales > Debit Notes, with the existing one renamed "Purchase Returns (Debit Notes)" in the menu and titles (S11).
3. It prints with the Sri Lankan debit note template, with our company as supplier.

**Check:** invoice 1,000 + VAT, customer debit note 100 + VAT. The customer owes both, Output VAT rises, and a receipt can pay either.

## Phase 10. Whole-system test (spec 11)

1. Scripts `scripts/qa/setup-lk.mjs` and `setup-np.mjs`: clear a local database, install, and walk the API through all 13 steps. They assert spec 11 points 2 to 13, then issue one of each document and compare the numbers with the step 9 preview.
2. e2e `setup.spec.ts` (guide UI, Sri Lanka) and `receipts.spec.ts`.
3. Repair the older failing e2e specs (renamed labels in `journal.spec.ts` and `trade.spec.ts`) first, so the full suite is green and gates deploys.

---

## 3. Order and dependencies

| Order | Phase | Depends on | Migration |
|---|---|---|---|
| 1 | 1 Install and seed | - | 0030 |
| 2 | 2 Correct masters, untaxed rule | 1 (seed lists) | 0031, 0032 |
| 3 | 3 Numbering | - | 0033 |
| 4 | 4 Approvals | 1 (roles) | - |
| 5 | 5 Opening balances | 4 | 0034 |
| 6 | 7 Matching core | - (parallel from order 2) | 0036 |
| 7 | 8 Receipts and payments | 7, 3 (series), 4 | - |
| 8 | 6 Setup status, lock, guide | 1 to 5 | 0035 |
| 9 | 9 Customer debit note | 2, 3, 7 | 0037 |
| 10 | 10 Whole-system test | all | - |

Migration numbers follow file order, not phase order: phase 6 takes 0035 even if built after 0036. The rule is only that a later file never needs an earlier unapplied one. Renumber before merging if the build order changes.

Phases 1 to 5 and 7 to 9 are useful without the guide (spec 10).

## 4. Database changes at a glance

| Object | Change | Phase |
|---|---|---|
| `cfg.setup_state` | New | 1 |
| `ledger.book.setup_complete` | New column, true for companies in use | 1 |
| `cfg.company.bill_prefix` | Nullable | 1 |
| `iam.seed_roles`, `cfg.seed_billing_lists`, `tax.setup_pack_taxes` | New, idempotent | 1, 2 |
| `doc.document` issue trigger | Untaxed rule `BL046` | 2 |
| `cfg.payment_mode.type` | Fixed list | 2 |
| `ledger.guard_account`, `ledger.put_role` | Locks and kind checks | 2 |
| `cfg.party` trigger | Phone, address | 2 |
| `ledger.number_series.start_at`, `ledger.take_number` | Starting number | 3 |
| `ledger.fiscal_year.is_opening`, `ledger.create_opening_year` | Opening year | 5 |
| `OPENING_RECEIVABLE`, `OPENING_PAYABLE` | New document types | 5 |
| `doc.document.legacy_date`, `legacy_due_date`, open item trigger | Old dates | 5 |
| `cfg.setup_steps`, `cfg.complete_setup`, `ledger.voucher` lock trigger | Setup lock `LD090` | 6 |
| `treasury.allocation.reason`, `doc.allocate*`, `doc.unallocate` | Matching | 7 |
| Open item trigger for notes, backfill | Auto-match | 7 |
| `CUSTOMER_DEBIT_NOTE` | New voucher and document type | 9 |

New error codes: `BL046 UNTAXED_LINE` (`business-errors.ts`) and `LD090 SETUP_INCOMPLETE` (`ledger-errors.ts`).

## 5. Risks

| Risk | Guard |
|---|---|
| The lock stops billing for a company in use | S6 in the same migration that adds the column. Checked on a copy of the staging database before deploy |
| A trigger on `ledger.voucher` slows posting | One indexed read of `ledger.book` per voucher. Measured with the existing bulk posting test |
| The migration principal keeps `setup.migrate` | Removed by `migration-finished`. The setup status shows a warning while any role holds it |
| The note auto-match backfill changes balances people have seen | NOTICE count, run first on a copy, and the receipt screen did not exist before, so nobody settled against the old numbers |
| Phone and address rules break old parties | Checked only on insert or change of those fields (the 0026 pattern) |
| Open tax points (spec 12) change totals | Pack settings, not code (S8). The tests take the expected total from the setting |
| Nepal calendar data wrong | S10: a checked source table, plus a test that 12 periods cover the year with no gap |

## 6. Open points carried from the spec

Spec section 12, points 1 to 8, unchanged. The defaults above (S8, S5) apply until they are answered. Also:

- **Nepal print templates:** none exist, so Nepal invoices and receipts can't print (known gap).
- **Email:** production sign-in needs SES working. On Lightsail the instance role can't send (seen on staging, 31 Dec 2026); use an IAM user's keys in `.env`.
- **S10:** the BS calendar source table is needed before Nepal fiscal years.

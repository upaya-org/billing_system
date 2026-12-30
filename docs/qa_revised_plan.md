# QA revised plan: code changes in fix order

Status: plan, 30 Dec 2026. Nothing built yet. Claude does the work, one step at a time, verifying each step before the next.

Source: the QA list "Upaya billing: code changes, in fix order" (items 1 to 5). Related design records: `docs/srilanka_mandate.md` (G-1, G-2, G-5, G-6, SL-17), `docs/nepal_mandate.md`, `docs/security.md`, `docs/ui_guidelines.md` (read before every screen), `docs/migrations-report.md`.

## 0. Ground rules for the whole plan

- **Migrations are new files only** (`0026_...` onward). No edit to an applied migration. Each is safe on a live database (additive columns with defaults, new functions, `CREATE OR REPLACE` with the same signature).
- **Rules live in the database where a bypass would be a compliance problem** (TIN at issue, numbering variant, snapshot, untaxed block). The API repeats them only to give field-level errors.
- **Every step ends with checks**: `npm run typecheck` (api), `npm run typecheck`, `lint`, `test` (frontend), the Playwright e2e suite, and a manual run of the changed flow against a migrated local database. Docker must be running for the database (it is not running today).
- **UI**: every new or changed screen follows `docs/ui_guidelines.md` and the existing page patterns (`TradeFormPage`, `MasterTable`, `Field`, `ErrorAlert`).
- **One commit per step**, on a branch per item, so each can be reviewed and reverted alone.
- Permissions added by items 1 to 3 and 5 are added to the API catalogue now. Item 4 then moves them all to the database in one go.

## 1. Decisions needed (defaults Claude will use unless told otherwise)

| # | Question | Default |
|---|---|---|
| D1 | VAT status values for a customer or vendor | `Registered`, `Unregistered` (plus `Exempt` only if the adviser asks) |
| D2 | Tax invoice to a buyer with no TIN (mandate G-6, OQ-2) | Registered buyer: TIN required, issue blocked. Unregistered buyer: allowed, prints "Not registered" |
| D3 | Separate VAT number field (Sri Lanka prints `TIN-7000`) | Yes: `vat_number` beside `tax_id` on party and company |
| D4 | How to choose tax or non-tax numbering | From the lines: any VAT line, tax invoice (`TAX`); none, non-tax (`NON_TAX`). Mixed lines: Sri Lanka refuses and asks to split; Nepal allows. A pack setting decides |
| D5 | Company has variants switched on but no series for one | Block issue with a clear message. Never fall back to the ordinary counter (that would put holes in the tax sequence) |
| D6 | Untaxed line on a VAT-registered company | Warn on draft, block at issue, unless the line has an exempt or zero-rated tax code |
| D7 | Receipts and payments first version scope | Bank and cash, one party, manual and oldest-first allocation, advances left open. Withholding, cheques, group receipts and post differences come later |
| D8 | Who can sign in before any app role exists (item 4) | Keycloak realm role `upaya-admin` grants `configuration.users.manage` only, so an admin can always assign roles. Everything else comes from app roles |
| D9 | Opening balances dated before the first fiscal year | An "opening year": one short period ending the day before the first fiscal year, which accepts opening balance vouchers only |
| D10 | Opening balances approval | Always need approval (a seeded approval rule), maker cannot approve their own |

---

## Item 1. Tax invoice compliance

### What exists today
- `cfg.party` already has `legal_name`, `trade_name`, `tax_id`, `tax_id_norm` (normalised), `registration_status` (free text, unchecked), `address`, `phone`, `email`. `cfg.customer` and `cfg.vendor` link a party to a ledger sub-ledger.
- There is **no API and no screen** for parties. Configurations > Ledger > Sub Ledgers edits only `ledger.sub_ledger` (code, name, external reference). So every customer today has no TIN, address or phone.
- The invoice print reads the party **live** through `cfg.customer`/`cfg.vendor` (`trade-document.service.ts` `print`, marked `ponytail:` for exactly this gap).
- `ledger.number_series.variant` and a 6-argument `ledger.take_number(..., p_variant)` exist (0022), but `ledger.post_voucher` calls the 5-argument version, which always uses variant `''`. `doc.issue_one` never passes a variant.

### 1a. Customers and vendors with TIN, address, phone, VAT status

**Step 1a.1: database (migration `0026_parties.sql`)** ✅ Done 30 Dec 2026
> Built as planned, plus: error `BL043 TAX_ID_INVALID` (mapped in `business-errors.ts`); without a `pack.tax_id_pattern` setting the pattern falls back to `^[0-9]{9}$` for LK and NP; company and branch numbers are checked only when they change; `vat_number` length-checked only (pattern still to confirm). Verified on a local PostgreSQL 17 database: 8-digit TIN refused, Registered without TIN refused, unknown status refused, `" 123-456 789 "` stored as `123456789`, company `124003261-7000` refused on change, unrelated company edit fine; backfill created 2 parties (customer, vendor; employee skipped), second run created 0, FORCE RLS restored.
1. `cfg.party`: check `registration_status IN ('Registered','Unregistered')` (D1); add `vat_number text`.
2. Pack settings through `cfg.setting_at`: `pack.tax_id_pattern` (`^[0-9]{9}$` for LK and NP), `pack.vat_number_pattern` (LK `^[0-9]{9}-?7000$`, to confirm).
3. Trigger `cfg.party_tax_id_check`: a present `tax_id_norm` must match the pattern; `Registered` needs a `tax_id`. Same check on `cfg.company` and `cfg.branch` tax numbers (G-5).
4. Backfill: for every customer or vendor sub-ledger without a party, create one (`legal_name` = sub-ledger name, `Unregistered`) and its `cfg.customer`/`cfg.vendor` row. Idempotent, with a NOTICE count.
5. Check: migrate a fresh database and one with sample data; an 8-digit TIN is refused; a 9-digit TIN with spaces is stored normalised.

**Step 1a.2: API** ✅ Done 30 Dec 2026
> Built as one `PartyService` + `PartiesController` (`apps/api/src/modules/configuration`) for both kinds; the sub-ledger is written through a new `LedgerReferenceService.putSubLedgerIn`, so Configuration still never writes ledger tables. `PATCH` changes only the fields sent (`null` clears). TIN is stored normalised. Permissions added to the API catalogue, `frontend/src/auth/permissions.ts` and `frontend/scripts/dev-token.mjs`; routes in `docs/api/README.md` (no OpenAPI file exists for configuration yet). Not done: duplicate-TIN warning. Verified against the local API: create (201, TIN `123 456-789` stored `123456789`), 8-digit TIN and Registered without TIN (422 `TAX_ID_INVALID`), duplicate code (409), partial PATCH keeps other fields, stale `rowVersion` (409), search, `active=false` filter, vendor create, customer id on the vendor route (404), view-only token (403), sub-ledger name kept in step; typecheck clean.

1. `CustomerService` / `VendorService` in the configuration module (not the generic masters table: one save writes three tables). Routes: `GET/POST /v1/configuration/customers`, `GET/PATCH /v1/configuration/customers/:id`, same for vendors. Create opens the sub-ledger through the ledger's existing sub-ledger service in the same transaction, then the party and the customer row. Update checks `rowVersion`. No delete; `active` false deactivates.
2. Zod schemas with field errors (TIN pattern from the pack, read once per request).
3. Permissions `configuration.customers.manage`, `configuration.vendors.manage` (catalogue).
4. OpenAPI entry in `docs/api`.
5. Check: typecheck; manual create, edit, deactivate; a stale `rowVersion` gets 409.

**Step 1a.3: screens** ✅ Done 30 Dec 2026
> `frontend/src/features/parties/PartiesPage.tsx` serves both `/customers` (Sales > Masters > Customers) and `/vendors` (Purchase > Masters > Vendors): list with search by code, name or TIN, Show Inactive, and a create/edit modal. Sub Ledgers: customer and vendor rows get "Edit Details" (opens the new page filtered to that code), and the create form no longer offers the Customer and Vendor types. TIN errors show on the field ("TIN must have 9 digits"). `docs/menu-structure.md` already listed both screens; unchanged. Labels follow the app's current Title Case, not the sentence case in `docs/ui_guidelines.md` 2.2 (the app as a whole differs; flagged, not changed). Not done: tax ID changes going to approval (menu-structure note, FR-PA-2). Verified: frontend typecheck, lint, 31 unit tests and build pass; e2e `screens.spec.ts` (both new pages, four widths, focus, viewer) and new `e2e/parties.spec.ts` pass. Three older e2e tests fail on labels renamed before this work (journal form "Line 1 account", trade forms, the "New sub-ledger" modal test); not touched here.
1. Sales > Customers and Purchase > Vendors: list (search by name, TIN), form (legal name, trade name, TIN, VAT number, VAT status, address, phone, email, credit days or payment days).
2. Sub Ledgers page: for customer and vendor types, "Edit customer details" links to the new form instead of editing the bare sub-ledger.
3. Update `docs/menu-structure.md`.
4. Check: frontend typecheck, lint, tests; one Playwright test (create a customer with TIN, see it on an invoice draft).

### 1b. Separate number sequences for tax and non-tax invoices

**Step 1b.1: database (migration `0027_invoice_variant.sql`)** ✅ Done 30 Dec 2026
> Built as planned with two changes. (a) No new on/off setting: variants switch on when the branch has an active sales invoice series with a variant, so branches with only an ordinary series carry on unchanged. (b) `ledger.preview_number` needed no change: it previews one series, and a series already carries its variant. "VAT-able" means a tax line whose code is of tax type `VAT` and not exempt (zero-rated counts). Mixed lines fail `BL044 MIXED_TAX_LINES` where `pack.tax_invoice_lines` is `vatable_only` (default for LK; `mixed` otherwise). Also grants `doc_owner` SELECT on `ledger.number_series`. Verified locally: ordinary series only gives `SA_CMB_2` (unchanged); TAX series without NON_TAX refuses an exempt invoice (`NUMBER_SERIES_MISSING ... (NON_TAX)`); with both, VAT, exempt, untaxed, VAT gave `TA_00001`, `NO_00006`, `NO_00007`, `TA_00002` on two counters; mixed refused for LK, allowed (`TA_00003`) with the setting at `mixed`; `ledger.invariant_violations()` empty.
1. `doc.document.number_variant text NOT NULL DEFAULT ''`.
2. `ledger.post_voucher`: read optional `number_variant` from its payload (default `''`) and call the 6-argument `take_number`. Same signature, so callers are unchanged.
3. `doc.issue_one`: for `SALES_INVOICE` when the pack setting `pack.invoice_variants` is on, decide `TAX` or `NON_TAX` from the document's tax lines (D4), refuse mixed lines where `pack.tax_invoice_lines = 'vatable_only'`, store it on the document and pass it to `post_voucher`. A missing series fails with the ledger's existing "no active number series" error naming the variant (D5).
4. `ledger.preview_number`: accept the variant, so the screen preview is right.
5. Check: a tax, a non-tax, then a tax invoice give `..._00001`, `..._00001`, `..._00002` on two counters; journals keep their own; `ledger.invariant_violations()` stays empty.

**Step 1b.2: API and screens**
1. Draft detail returns `numberVariant` (what issue will use) and, for mixed lines, a `MIXED_TAX_LINES` problem.
2. Numbering Series screen: Variant is a choice (`None`, `TAX`, `NON_TAX`) with a hint, not free text.
3. Sales invoice: shows "Tax invoice" or "Invoice" before issue; print title and labels follow the variant (non-tax: "INVOICE", "Invoice No.", no VAT rows, mandate T-11).
4. Check: e2e issues one of each and checks the numbers and titles.

### 1c. Copy of the customer's details on the invoice at issue

**Step 1c.1: database (migration `0028_document_party.sql`)**
1. `doc.document_party` (insert-only): document, role (`Supplier`, `Purchaser`), legal name, trade name, TIN, VAT number, VAT status, address, phone, email, and for the supplier the branch tax number. Same RLS as `doc.document`.
2. `doc.issue_one` writes both rows in the issue transaction (after the freeze, before the outbox), for sales invoices, credit notes and debit notes.
3. TIN rule at issue (D2): tax invoice to a `Registered` buyer with no valid TIN fails `BL0xx PURCHASER_TIN_REQUIRED`.
4. Backfill already-issued documents from the live party, flagged `backfilled = true`.
5. Check: change a customer's address after issue; the reprint shows the old address.

**Step 1c.2: API**
1. `print` and the authority payload read only the snapshot (remove the `ponytail:` live join).
2. Document detail returns the snapshot for issued documents, the live party for drafts.
3. Check: print-template spec updated; e2e reprint test.

---

## Item 2. Untaxed invoice warning

### What exists today
- `tax.tax_code` has `is_exempt` and `is_zero_rated`. A line can have no tax code at all; nothing checks it.
- Nothing records whether the company is VAT-registered (only that it has a tax number).

**Step 2.1: database (in `0029_untaxed_lines.sql`)**
1. Company setting `vat_registered` (boolean, default true when the pack is a VAT pack).
2. Check exempt and zero-rated VAT codes exist for each pack, with a 0 rate row, so a user has something to pick; seed them where missing.
3. `doc.issue_one`: a VAT-registered company cannot issue a sales invoice or credit note with a line that has no VAT-type tax code (normal, exempt or zero-rated). Fails `BL0xx UNTAXED_LINE` naming the line (D6).

**Step 2.2: API and screen**
1. Draft save returns a `warnings` list (`UNTAXED_LINE` per line) without refusing the save.
2. Sales invoice line: the tax choice shows a warning on an untaxed line, with "Mark exempt" and "Mark zero-rated" shortcuts. The Issue button explains why it is blocked.
3. Check: e2e: untaxed line warns on save, blocks on issue, passes after choosing exempt.

---

## Item 3. Receipts and payments with allocation

### What exists today
- Document types `RECEIPT` and `PAYMENT` (subtypes Bank, Cash, Group) are seeded, post to the trade control accounts and create open items.
- `treasury.open_item` and `treasury.allocation` exist; the `allocation_apply` trigger moves `open_amount`; `ops.chk_open_items` checks it; void already writes reversing allocations.
- No function to allocate, no API, no screen.

**Step 3.1: database (`0030_allocation.sql`)**
1. `doc.allocate(p_settling uuid, p_targets jsonb, p_method text)` (owner `doc_owner`): same party, both open, amount at most both open amounts, settling side opposite to target side, dated on or after both documents. Inserts allocation rows; the trigger updates open amounts.
2. `doc.unallocate(p_allocation uuid, p_reason text)`: reversing row.
3. `doc.allocate_oldest_first(p_settling uuid)`: due date, then document date.
4. Check: allocate, over-allocate (refused), unallocate, void a receipt (allocations reversed); `ops.chk_open_items` empty.

**Step 3.2: API**
1. New kinds `receipts` (customer, Dr cash or bank, Cr receivables) and `payments` (vendor, Dr payables, Cr cash or bank) beside the trade documents: draft, edit, submit, issue, reverse, list, detail. The body is party, cash or bank ledger, date, amount, payment mode, reference, narration, optional allocations. Issue and allocations commit in one transaction.
2. `GET /v1/treasury/open-items?partyId=&side=` (open invoices and notes with open amounts).
3. `POST /v1/documents/receipts/:id/allocations`, `DELETE .../allocations/:allocationId` (unallocate with reason).
4. Invoice detail gains `paid`, `outstanding` and its allocations.
5. Permissions `documents.receipts.view|draft|issue`, `documents.payments.view|draft|issue`. Payments go through the existing approval rules (`payment.approve`).
6. Check: typecheck; manual run of receipt, part allocation, advance, later allocation.

**Step 3.3: screens**
1. Sales > Receipts, Purchase > Payments: list, form with the party's open items, an amount per item, "Allocate oldest first", unallocated remainder shown as an advance.
2. Invoice detail: paid, outstanding, allocation history with unallocate.
3. Check: e2e: invoice 1,000, receipt 600 (outstanding 400), receipt 500 (400 allocated, 100 advance).

Later (not this item, D7): withholding on receipts and payments, cheques, group receipts, discounts and post differences.

---

## Item 4. One permission system

### What exists today
- API routes check permission **names** (`documents.sales.issue` ...) taken from **Keycloak** roles in the token (`token-verifier.ts` `permissionsFrom`); the BFF session stores them at sign-in. The database reads the same list through `platform.has_permission` (`app.permissions`).
- Administration > Access > User Roles edits `iam.role_permission`, which points at **21 different permission rows** (`module`, `action`, seeded in 0018). Only `iam.has_permission` reads them, for approvals, post without approval and void.
- So two lists with different names, and the screen changes the one routes ignore. Data scope already comes from app role assignments.

**Step 4.1: database (`0031_one_permission_list.sql`)**
1. `iam.permission.name text UNIQUE`: seed every API permission name; map the 21 old rows onto names (for example `sales_invoice.void` to `documents.sales.void`) so existing role grants carry over.
2. `iam.permissions_of(p_principal uuid) RETURNS text[]`: names from the principal's active roles.
3. `iam.has_permission` reads by name; the module/action form stays as a wrapper until callers move.
4. Refresh the SUPER_ADMIN role (0024 logic) with the new names.
5. Check: every existing role keeps its old rights, now under the new names.

**Step 4.2: API**
1. Auth guard and BFF: after verifying the token, permissions come from `iam.permissions_of`, cached per principal for 60 seconds and dropped when that person's roles or a role's permissions change. Keycloak roles count only for the `upaya-admin` bootstrap (D8).
2. A setting `AUTH_PERMISSION_SOURCE=keycloak|database` (default `database` after rollout) so it can be switched back without a deploy of code.
3. A spec that fails if a name in `ALL_PERMISSIONS` is missing from the seeded list.
4. Check: a user with no Keycloak roles but an app role can do exactly what the role grants; removing the role takes effect within a minute.

**Step 4.3: screens and docs**
1. User Roles: permissions grouped by module with readable labels, from the new names.
2. Role Assignments: unchanged, but the change now matters for routes; say so in the page hint.
3. Update `docs/security.md` and `docs/keycloak.md`: Keycloak signs people in, the app decides what they may do.
4. Check: e2e: grant and remove a permission in the app and see the menu and the API follow.

---

## Item 5. Opening balances

### What exists today
- `POST /v1/ledger/opening-balances` posts straight away (no draft, no approval). The screen defaults the date to today and ticks "Post difference to opening balance equity"; the API default is also true.
- A date before the first fiscal year fails (`LD030`, no period covers the date), and a fiscal year must be at least 2 days long.

**Step 5.1: database (`0032_opening_period.sql`)**
1. `ledger.fiscal_year.is_opening boolean NOT NULL DEFAULT false`; at most one opening year per tenant, ending the day before the first ordinary year (D9).
2. `ledger.create_opening_year()`: creates it with one period covering the month before the first year (and its partitions).
3. `ledger.post_voucher`: periods of an opening year accept `OPENING_BALANCE` vouchers only; `close_fiscal_year` refuses an opening year.
4. Seed an approval rule for `OPENING_BALANCE` (D10).
5. Check: opening balances dated the day before the first year post; a journal on that date is refused; trial balance of the first year shows them as opening.

**Step 5.2: API**
1. Opening balances become documents (`doc_type OPENING_BALANCE`, already seeded) on the journal draft flow: draft, edit, submit, approve, issue. The journal service accepts this type next to `JOURNAL` and `CONTRA`.
2. `GET /v1/ledger/opening-balances/defaults`: the suggested date (day before the first fiscal year, or the day before the first live period for a company joining mid-year) and whether the opening year exists.
3. `balanceToEquity` defaults to false; unbalanced and unticked is a clear error.
4. The old direct `POST` stays for scripts behind its own permission, or is removed after the screen moves (to confirm).
5. Check: draft, submit, approve by a second person, issue; the maker cannot approve.

**Step 5.3: screens**
1. Close > Opening Balances: list of opening balance drafts and issued ones; form with the suggested date filled in, the equity box unticked, Save draft and Submit.
2. Approvals page shows opening balances like journals.
3. Close > Periods: shows the opening year and period, labelled.
4. Check: e2e covers the whole flow.

---

## 2. Order and dependencies

| Order | Step | Depends on |
|---|---|---|
| 1 | 1a (customers, vendors) | - |
| 2 | 1b (variants) | - |
| 3 | 1c (snapshot, TIN at issue) | 1a |
| 4 | 2 (untaxed) | 1b (tax line rules in the same place) |
| 5 | 3 (receipts, payments) | 1a (party screens) |
| 6 | 4 (permissions) | all new permission names from steps 1 to 5 |
| 7 | 5 (opening balances) | journal draft flow (exists) |

Item 4 touches every route, so it is done after the new routes exist, behind its switch. If wrong permissions are a live problem today, it can move to first; nothing else depends on it.

## 3. Risks

| Risk | Guard |
|---|---|
| Changing `post_voucher` or `issue_one` breaks posting | Same signatures; the full e2e suite and `invariant_violations()` after each step |
| Backfills on live data | Idempotent, NOTICE counts, tried on a copy of real data first |
| Permission switch locks everyone out | `upaya-admin` bootstrap (D8) and the `AUTH_PERMISSION_SOURCE` switch |
| Mandate details still open (G-6, VAT number pattern, OQ-2) | Pack settings, not code, so the adviser's answer is a data change |

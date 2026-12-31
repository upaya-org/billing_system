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
| D8 | Who can sign in before any app role exists (item 4) | Replaced 30 Dec 2026: Keycloak is removed; the first admin is created with `npm run users:create-admin` |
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

**Step 1b.2: API and screens** ✅ Done 30 Dec 2026
> The variant rule moved into `doc.invoice_variant(tenant, document)` (in 0027), used by issue and by the draft detail. Sales invoice detail returns `numberVariant` and `problems` (`MIXED_TAX_LINES`); the document page titles a draft "Tax Invoice" or "Invoice" and shows the problem as a warning. Numbering Series: Variant is a choice (None, TAX, NON_TAX). Print: the stored variant picks the title; a non-tax invoice prints only taxes it charged (no VAT rows). Verified locally by API script: VAT draft previews TAX, issues `TA_00006`, prints "Tax Invoice"; exempt previews NON_TAX, issues `NO_00010`, prints "Invoice" with no VAT rows; mixed draft shows `MIXED_TAX_LINES`. API typecheck, both API specs, frontend typecheck and lint pass. Not done: the e2e in point 4. `trade.spec.ts` already fails on renamed labels ("Issue and post" is now "Issue and Post"); a variant e2e is to be added when that spec is repaired.
1. Draft detail returns `numberVariant` (what issue will use) and, for mixed lines, a `MIXED_TAX_LINES` problem.
2. Numbering Series screen: Variant is a choice (`None`, `TAX`, `NON_TAX`) with a hint, not free text.
3. Sales invoice: shows "Tax invoice" or "Invoice" before issue; print title and labels follow the variant (non-tax: "INVOICE", "Invoice No.", no VAT rows, mandate T-11).
4. Check: e2e issues one of each and checks the numbers and titles.

### 1c. Copy of the customer's details on the invoice at issue

**Step 1c.1: database (migration `0029_document_party.sql`)** ✅ Done 31 Dec 2026
> Built as planned with one change: the copy is written by an `AFTER INSERT OR UPDATE OF number` trigger on `doc.document` (`doc.snapshot_parties`), not a third copy of `doc.issue_one`; it fires inside the issue transaction when the number is set. `doc.live_document_party(tenant, document)` gives both sides from live data; the snapshot, the backfill and draft screens all use it. The company row keeps `tax_id` (company) and `branch_tax_id` (branch) apart; its `vat_status` is NULL until item 2 records VAT registration. A cash sale with no party gets no Purchaser row. TIN rule (D2) applies to tax invoices only (variant `TAX`, or no variant and tax charged): `BL045 PURCHASER_TIN_REQUIRED` when a Registered buyer's TIN is missing or no longer matches the pack pattern. Verified on the local database: backfill copied 28 issued documents (both rows each, `backfilled = true`), RLS forced again after; script `t1c.mjs` (14 checks) passes: draft shows live details, issue copies them, customer renamed and moved after issue, detail and print keep the old name and address, a new draft shows the new ones, Registered buyer with a TIN that fails a tightened pattern refused (422, no copy left), exempt invoice to the same buyer issues, tax invoice to an Unregistered buyer issues and prints "Not registered", update on the copy refused (insert-only), `ledger.invariant_violations()` empty.
1. `doc.document_party` (insert-only): document, role (`Supplier`, `Purchaser`), legal name, trade name, TIN, VAT number, VAT status, address, phone, email, and for the supplier the branch tax number. Same RLS as `doc.document`.
2. `doc.issue_one` writes both rows in the issue transaction (after the freeze, before the outbox), for sales invoices, credit notes and debit notes.
3. TIN rule at issue (D2): tax invoice to a `Registered` buyer with no valid TIN fails `BL0xx PURCHASER_TIN_REQUIRED`.
4. Backfill already-issued documents from the live party, flagged `backfilled = true`.
5. Check: change a customer's address after issue; the reprint shows the old address.

**Step 1c.2: API** ✅ Done 31 Dec 2026
> `print` reads supplier and purchaser only from the copy (the `ponytail:` live join removed; the branch tax number prints first, an Unregistered buyer with no TIN prints "Not registered"). Document detail returns `parties: { supplier, purchaser }`, each with `copied` (`at issue`, `backfilled`, or null for live details on drafts and purchase invoices). There is no authority payload code yet; when it is written it must read `doc.document_party`. API typecheck and the 8 API specs pass. Not done: the e2e reprint test (`trade.spec.ts` still fails on renamed labels; add it when that spec is repaired) and showing the copy on the document screen.
1. `print` and the authority payload read only the snapshot (remove the `ponytail:` live join).
2. Document detail returns the snapshot for issued documents, the live party for drafts.
3. Check: print-template spec updated; e2e reprint test.

---

## Item 2. Untaxed invoice warning

> Moved 31 Dec 2026 to `docs/setup_receipts_tech_plan.md` (phase 2). Build it from there; this section is kept as history.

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

> Moved 31 Dec 2026 to `docs/setup_receipts_tech_plan.md` (phases 7 and 8). Build it from there; this section is kept as history.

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

## Item 4. Own sign-in, users, roles and permissions (Keycloak removed)

Changed 30 Dec 2026 at the user's request ("remove the keycloak and its dependencies, create a users masters and the role permission of our own, also add enable/disable 2FA from email"). Done now, before 1c. It replaces the old item 4 and decision D8.

User's answers (30 Dec 2026):
- 2FA: a company switch in Settings turns email 2FA on for everyone; an admin can also require it per user while the switch is off.
- Email: AWS SES API (`@aws-sdk/client-sesv2`, credentials from the standard AWS chain). Development prints emails to the API log (`MAIL_TRANSPORT=log`).
- First password: the admin creates the user, who gets an email link (48 hours) to set it. "Forgot password" uses the same link (1 hour).
- Integrations: API keys (shown once, stored hashed), each tied to a principal with roles, with optional IP allowlist and rotation.

### What exists today
- Sign-in: Keycloak OIDC code flow through the BFF (`oidc.ts`, `bff.controller.ts`); permissions are Keycloak roles copied from the token into `iam.session.permissions`. API clients are Keycloak service accounts (`iam.api_client.keycloak_client_id`).
- Users screen calls the Keycloak admin API (`users.service.ts`); `keycloak/` holds a login theme, `apps/api/scripts/keycloak-*.mjs` import users.
- Our own DB already has `iam.principal`, `iam.role`, `iam.role_permission` (21 module/action rows), role assignments with data scope, and server-side sessions with CSRF. That stays.

### Rules kept
- Passwords: `scrypt` (node:crypto, N=2^15, r=8, p=1, 16-byte salt), compared in constant time; 10 to 128 characters; not equal to the email.
- Lockout: 5 wrong passwords lock the account for 15 minutes; the error never says whether the email exists.
- Email codes and links: random, stored as sha256 only, single use; a 6-digit code lasts 10 minutes and allows 5 tries.
- A change of roles, a disable or a password change ends that user's sessions.
- Development HS256 tokens (`AUTH_DEV_SHARED_SECRET`, `dev-token.mjs`) stay for local work and e2e only, never in production.

**Step 4.1: database (`0028_own_auth.sql`; later steps move up one number)** ✅ Done 30 Dec 2026
> As planned, with the 2FA company switch as `cfg.company.mfa_email` (a plain column: an effective-dated setting does not suit an on/off switch). The 21 old rows kept their ids (SoD pairs point at them); ten map to API names (`sales_invoice.create` and `.issue` to `documents.sales.draft` and `.issue`, `journal.create` to `documents.journals.draft`, four `period.*` to `ledger.periods.*`, `users.manage`, `tax.manage_masters`, `vendor.create`), the rest get names such as `documents.sales_invoice.void`; 32 API names added: 53 in all. `permission-catalog.spec.ts` fails if a name the API checks is not seeded.
1. `iam.permission.name` (unique): every API permission name seeded; the 21 old rows mapped onto names so existing role grants carry over.
2. `iam.principal`: `keycloak_subject` becomes optional for users (check relaxed); unique sign-in email per tenant (lower case).
3. `iam.credential`: password hash, set at, failed count, locked until, `mfa_required` (per user).
4. `iam.auth_token`: invite, reset and 2FA challenges (hash, purpose, expiry, used at, tries).
5. `iam.api_client`: `key_prefix`, `key_hash`, `last_used_at`; `keycloak_client_id` optional.
6. `iam.permissions_of(tenant, principal)`: names from the principal's active roles. `iam.has_permission` keeps working.
7. Setting `security.mfa_email` (company switch, default off).
8. Check: existing roles keep their rights; SUPER_ADMIN has every name.

**Step 4.2: API** ✅ Done 30 Dec 2026
> `platform/auth`: `sign-in.service.ts` (login, 2FA code, forgot, set password, links), `passwords.ts` (scrypt, with spec), `api-keys.ts`, `token-verifier.ts` now development tokens only, `oidc.ts` removed; `platform/mail/mailer.ts` (SES or log); `bff.controller.ts` serves `/auth/*`, `/bff/session`, `/bff/logout`. Users master and API keys in `users.service.ts` on `/v1/configuration/users`, `/api-keys`, `/security` (2FA switch). `src/create-admin.ts` (`npm run users:create-admin`). Config: browser sign-in needs `SESSION_SECRET` and `PUBLIC_ORIGIN`; `MAIL_TRANSPORT=ses` needs `MAIL_FROM`, `AWS_REGION` and is required in production; `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, `AUTH_JWKS_URI` gone, `AUTH_ISSUER`/`AUTH_AUDIENCE` only for development tokens. Verified locally: API typecheck, password and catalogue specs, and a 34-check script (admin from the CLI link; weak password refused; link single use; permissions from SUPER_ADMIN; unknown email same error; invite, set password, sign in; role change ends sessions and applies; per-user 2FA, wrong code refused, code single use; company switch on and off; forgot password with the same answer for unknown emails; password change ends sessions; lockout after 5; duplicate email refused; cannot disable self; API key works, tampered and revoked keys refused, limited to its role, secret never listed; logout).
1. `/auth/login`, `/auth/mfa`, `/auth/password/forgot`, `/auth/password/set`; `/bff/session` and `/bff/logout` stay. Session permissions read from the DB on each request (`iam.permissions_of`), so role changes apply at once.
2. Bearer: API keys (`upk_...`) and, outside production, dev tokens. Keycloak JWKS, OIDC and the token verifier's Keycloak parts removed.
3. Mailer: SES or log.
4. Users master (`/v1/configuration/users`): list, create (sends invite), edit name, email, active, roles, 2FA required, resend invite, end sessions. API keys (`/v1/configuration/api-keys`).
5. First admin: `npm run users:create-admin -- --email ... --name ...` (gives SUPER_ADMIN, prints or emails the invite link).
6. Check: script covering sign-in, wrong password lockout, 2FA on/off by company switch and per user, invite and reset links single use, role change seen at once, disabled user signed out, API key works and is refused after revoke.

**Step 4.3: screens, removal and docs** ✅ Done 30 Dec 2026
> Sign-in page (email and password, 6-digit code step, forgot password), `/set-password` page (works signed out), Users screen rebuilt on our API (roles, Require Email 2FA, invite or reset link, disable, status Invited or Locked) with the company "Email 2FA for Everyone" switch on it, API Keys screen (Administration > API Keys; key shown once). `keycloak/`, `docs/keycloak.md`, `keycloak-*.mjs`, `users.example.csv`, `oidc.ts` removed; `.env.example`, README, frontend README, `docs/security.md` section 2, `docs/deploy-staging.md` (SES, first admin, CloudFront `/auth/*`), `docs/api/README.md`, `docs/menu-structure.md` updated. Also: the user menu button had no accessible name at desktop width (avatar hidden from screen readers, name hidden by CSS); it now has one. Verified: frontend typecheck, lint, 31 unit tests; new `e2e/signin.spec.ts` (invite link, set password, wrong password, emailed code, reload keeps the session, sign out) passes on a production build; `screens.spec.ts` passes with Users and API Keys added. Still failing, as before this work: `journal.spec.ts`, `trade.spec.ts` and the modal test in `screens.spec.ts` (labels renamed earlier). Not done: User Roles grouped labels beyond the names, breached-password check, per-IP rate limit, TOTP or passkeys; older design docs (`docs/migrations.md`, `docs/data-model.md`, `docs/ledger-engine.md`, `docs/open-questions.md`, the PRD, the OpenAPI file) still mention Keycloak as history.
1. Sign-in page (email and password), 2FA code step, forgot password, set password page.
2. Users screen on our own API (with roles and 2FA), API keys screen, 2FA switch in company settings. User Roles lists permission names grouped by module.
3. Remove `keycloak/`, `keycloak-*.mjs`, `oidc.ts`, `docs/keycloak.md`, Keycloak env vars and docs references.
4. Check: frontend typecheck, lint, tests; e2e sign-in with 2FA; screens spec.

---

## Item 5. Opening balances

> Moved 31 Dec 2026 to `docs/setup_receipts_tech_plan.md` (phase 5, with D10 changed). Build it from there; this section is kept as history.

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
| 3a | 4 (own sign-in, users, roles; Keycloak removed) | moved up 30 Dec 2026 at the user's request |
| 7 | 5 (opening balances) | journal draft flow (exists) |

Item 4 was moved up: it runs after 1b and before 1c. Permission names added by later items are seeded in their own migrations.

## 3. Risks

| Risk | Guard |
|---|---|
| Changing `post_voucher` or `issue_one` breaks posting | Same signatures; the full e2e suite and `invariant_violations()` after each step |
| Backfills on live data | Idempotent, NOTICE counts, tried on a copy of real data first |
| New sign-in locks everyone out | `users:create-admin` script works without any user; dev tokens still work outside production |
| Mandate details still open (G-6, VAT number pattern, OQ-2) | Pack settings, not code, so the adviser's answer is a data change |

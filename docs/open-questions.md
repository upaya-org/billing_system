# Open questions

Status: living register, last updated 16 Dec 2026 (team migrations merged; MG-n added). Nothing here is decided until the owner answers; answers go back into the source document, and the row here is then marked closed.

This document gathers every open question from the PRD and the design docs in one place, grouped by who has to answer. Each question keeps its original ID (OQ-n, FIN-n, G-n, PR-n, S-n, C-n, DM-n, MG-n) and links to its source, so it can be answered here or in the source. Project-level items that are not in any document yet get a new ID, **P-n**.

## How to read this

- **Owner** is the person or role who has to answer. Where a question has two owners, it sits under the first and names the second.
- **Priority** says what the question blocks:
  - **Now**: blocks the next design work (OpenAPI spec, PRD updates) or the first ledger build. Answer first.
  - **Pilot**: must be answered before the Sri Lanka pilot goes live, but design can carry on with the recommendation.
  - **Later**: Nepal pack, phase 2 or after.
- **Recommendation** is the answer the source document proposes. Where it says "verify with local adviser", it is a working assumption about tax or law, not a statement of the rule.
- Sources: [PRD][prd-oq] (`beta_prd_updated.md` 14.3), [menu][menu-g] (`docs/menu-structure.md`), [posting rules][pr] (`docs/posting-rules.md` 15), [security][sec] (`docs/security.md` 17), [data model][dm] (`docs/data-model.md` 22 and 24).

## Decide first

The four data model calls (DM-10, DM-3, DM-6, DM-4) were decided on 11 Dec 2026 and are now in [Closed](#closed); the ledger engine is built on them ([ledger engine][le]). The items that now block the most work are the people in the next section.

## Who unblocks the rest

Most questions wait on people we do not have yet. Getting these four in place unblocks about two thirds of this list.

| ID | Item | Recommendation | Blocks | Priority |
|---|---|---|---|---|
| P-1 | Engage a part-time accountant | Engage before the posting rules are signed off; a few days of review is enough to start | Every question in [Accountant](#2-accountant): PR-1..PR-22, the accountant's DM items, S-6, G2 | Now |
| P-2 | Engage a Sri Lanka tax adviser (chartered accountant) | Engage now; OQ-1 and OQ-2 decide the invoice layout and tax order | Everything in [Sri Lanka tax adviser](#3-sri-lanka-tax-adviser) | Now |
| P-3 | Get IRD Sri Lanka's answer on RAMIS multi-taxpayer access (tracked as OQ-4) | Ask in writing now; the answer may take weeks | Whether the RAMIS connector is in the pilot (G1); the connector design | Now |
| P-4 | TTA go-live date and the pilot customer's must-haves | Get both in writing; build the Phase 1 scope against them | Release plan (PRD 12), the security go-live gates (security 16), every "Pilot" priority below | Now |

## 1. Subash (product and business)

### 1.1 Pilot and project

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| P-5 / S-3 | Data residency for the Sri Lanka tenant, including backups, logs and the DR region | Confirm before choosing the cloud; verify with local adviser and the TTA | S-1 (cloud), backup and DR design | Now | [security 17][sec], PRD 14.2 |
| S-1 | Which cloud for the Sri Lanka pilot? | Decide after S-3; any major cloud fits the design | Terraform, accounts, Phase 0 | Now | [security 17][sec] |
| OQ-4 | RAMIS: can one SaaS vendor hold RAMIS API access for many taxpayers, and which sync policies (immediate, scheduled, manual)? Needs IRD Sri Lanka (P-3) | Outage handling is settled by the outbox; sync policy default Immediately | G1, connector design | Now | [PRD 14.3][prd-oq] |
| OQ-8 | Confirm the schema changes in PRD 9.3, and whether the starting schema is migrated or replaced | `docs/data-model.md` is the target design; migrate or replace not yet decided | First migration | Now | [PRD 14.3][prd-oq] |
| OQ-9 | Settings to confirm: system defaults, Excise number (keep, or a generic secondary tax number?), business-wise versus branch-wise customer | None yet; leave business-wise customer off until answered (G11) | Settings screens, customer list filters | Pilot | [PRD 14.3][prd-oq] |

### 1.2 Security and operations

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| S-2 | Keep one shared Keycloak with a realm per customer? | Yes for the pilot, with the hardening in security 2.1; per-stack Keycloak only if a contract requires it | Identity setup | Now | [security 17][sec] |
| S-4 | Keys held by us in the cloud key service, or by the customer? | Cloud key service per stack for the pilot | Encryption setup | Pilot | [security 17][sec] |
| S-7 | Support access to a customer's screens: allowed, and on what terms? | Tenant Admin grants a time-limited read-only window | Support tooling, TTA wording | Pilot | [security 17][sec] |
| S-8 | Who is the named security owner for CODEOWNERS and alerts? | One senior engineer, with a deputy | CI branch protection, alert routing | Now | [security 17][sec] |
| S-11 | Session idle timeout: 15 or 30 minutes? | 30 minutes, with step-up for dangerous actions | Keycloak and BFF settings | Pilot | [security 17][sec] |
| S-12 | Budget and timing for the external penetration test | Book a firm in Phase 1 so the test runs at least 4 weeks before go-live | Go-live gate | Pilot | [security 17][sec] |

### 1.3 Data model and scope

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| DM-11 / C-11 | Must every service sit under a hierarchy node? (Also needs the accountant) | Yes; branch is an optional restriction | Service master, segment check | Now | [data model 24][dm] |
| DM-5 | Discarded drafts: keep as `Discarded` or delete? | Keep | Draft lifecycle | Pilot | [data model 24][dm] |
| DM-9 | How long are idempotency keys kept? | 7 days | API spec | Pilot | [data model 24][dm] |
| G1 | RAMIS is Phase 1 in PRD 12 but Phase 2 in the compliance checklist (PRD 15) | Treat as Phase 1 and fix PRD 15; depends on OQ-4 | Release plan | Now | [menu][menu-g] |
| G3 | Is the web dashboard (FR-DB-1) in Phase 1? | A simple web dashboard in Phase 1 (four tiles, scoped); mobile dashboards Phase 2 | Phase 1 scope | Pilot | [menu][menu-g] |
| G4 | Report builder (FR-RE-5) and custom fields are in no phase | Later | None now | Later | [menu][menu-g] |
| G5 | Bank reconciliation in the pilot: is CSV import Phase 1? | CSV import with manual or rule-based matching in Phase 1; confirm with OQ-5 | Reconciliation design | Pilot | [menu][menu-g] |
| G6 | Purchase returns versus debit notes | One menu item, Debit notes, with a Return or Adjustment type | Purchase documents | Pilot | [menu][menu-g] |
| G7 | Reason codes have no master | Add a Reason codes list under Finance setup | Credit notes, cheque bounce | Pilot | [menu][menu-g] |
| G11 | Business-wise versus branch-wise customer (OQ-9) | Leave the option off until OQ-9 is answered | Customer list filters | Pilot | [menu][menu-g] |
| MG-4 | Data scope by dimension value cannot be enforced on document headers (dimensions live on lines). Enforce it in report queries only? | Yes, until a customer needs it on documents | Data scope | Pilot | [migrations 10][mg] |
| MG-5 | Node scopes below the segment level cannot filter whole documents. Limit document scopes to the segment level and above? (Also the accountant) | Yes; finer scopes apply to reports only | Data scope | Pilot | [migrations 10][mg] |
| MG-6 | With branch-wise customers (OQ-9), is a party that buys from two branches one customer or two? | One sub-ledger per party and type (enforced), branch on the customer row | Customer master | Pilot | [migrations 10][mg] |

### 1.4 Nepal (needs IRD Nepal)

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| OQ-11 | Nepal mandatory e-billing threshold (sources show Rs 200 million and Rs 100 million) | Confirm with IRD Nepal; verify with local adviser | Nepal pack | Later | [PRD 14.3][prd-oq] |
| OQ-12 | Nepal IRD rules for cloud-hosted billing software and offline (POS) invoicing | Confirm with IRD Nepal; verify with local adviser | Nepal hosting, POS plug-in | Later | [PRD 14.3][prd-oq] |
| OQ-13 | Does Nepal require a materialised sales view for IRD access? | Confirm with IRD Nepal; verify with local adviser | Nepal pack | Later | [PRD 14.3][prd-oq] |

## 2. Accountant

All of these wait on P-1. The posting rules draft gives a working answer for each, so design can continue on those answers.

### 2.1 Posting rules

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| OQ-7 | Posting rules: which ledgers each document type debits and credits, per bill term | Sign off `docs/posting-rules.md` | Posting engine, starter chart | Now | [PRD 14.3][prd-oq] |
| PR-1 | Round line amounts before tax, or calculate tax on unrounded lines? | Round line first | Tax calculation | Now | [posting rules 15][pr] |
| PR-2 | Is segment P&L enough, or is a Balance Sheet by segment needed? How do receipts, payments and contras pick their segment? | P&L only; first allocated document, else branch default | Segment on settlement documents, reports | Now | [posting rules 15][pr] |
| PR-3 | Must every discount bill term have its own ledger? | Yes | Bill term master | Pilot | [posting rules 15][pr] |
| PR-4 | One control ledger for all customers and one for all vendors, or per-party control ledgers? | One each for MVP | Starter chart | Now | [posting rules 15][pr] |
| PR-5 | Cash invoice: debit cash directly, or post through the customer with an automatic receipt? | Debit cash directly | Sales invoice posting | Pilot | [posting rules 15][pr] |
| PR-6 | Must a linked journal carry the invoice's segment? | Yes | Invoice with journal | Pilot | [posting rules 15][pr] |
| PR-7 | Which ledger takes non-return credit note adjustments? | The service's sales-return ledger | Credit note posting | Pilot | [posting rules 15][pr] |
| PR-9 | Hold customer advances in Trade Receivables or a separate liability ledger? Does an advance create VAT on receipt? (Also the adviser) | Trade Receivables; VAT verify with local adviser | Receipts on account | Pilot | [posting rules 15][pr] |
| PR-10 | On cheque bounce or receipt reversal, is withholding reversed too? May bank charges be recharged? | Reverse the whole receipt including withholding; no recharge in MVP | Cheque bounce | Pilot | [posting rules 15][pr] |
| PR-11 | Post difference as its own voucher, or as extra lines on the receipt? | Own linked voucher | Post difference | Pilot | [posting rules 15][pr] |
| PR-12 | Tolerance above which post difference needs approval, and its default | A company setting | Approvals | Pilot | [posting rules 15][pr] |
| PR-14 | Debit note or payment reversal after withholding was deducted: what happens to the withholding? (Also the adviser) | Leave withholding unchanged; adjust by a separate entry | Withholding | Pilot | [posting rules 15][pr] |
| PR-15 | May expenses be paid without a bill? | Only lines with no VAT | Payments | Pilot | [posting rules 15][pr] |
| PR-16 | Remittance of withholding: per item covered, or a lump sum? | Per item, so the vendor report reconciles | Withholding remittance | Pilot | [posting rules 15][pr] |
| PR-17 | Deferral: service period fields, straight-line monthly release, job before soft close, VAT not deferred? (Also the adviser) | Yes to all; VAT verify with local adviser | Deferral, G10 | Pilot | [posting rules 15][pr] |
| PR-18 | Separate number series for reversal vouchers? | Yes | Numbering | Pilot | [posting rules 15][pr] |
| PR-19 | Allow only credit note or void on issued invoices (no plain reversal)? (Also the adviser) | Yes | Document statuses (C-13) | Now | [posting rules 15][pr] |
| PR-20 | Control ledgers closed to manual journals by default? | Yes | Journal checks (C-5) | Pilot | [posting rules 15][pr] |
| PR-21 | Negative journal line amounts: keep (FIN-22) or flip to the other side? | Flip on entry, store positive (C-10) | Ledger line constraint | Now | [posting rules 15][pr] |
| PR-22 | Allocation journals across segments as a linked batch of single-segment journals? | Yes | Journals | Pilot | [posting rules 15][pr] |

### 2.2 Data model, roles and menu

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| DM-7 | Keep a locked running balance only for cash ledgers? What about bank ledgers with overdrafts? | Cash ledgers only; banks may go negative | Cash balance check (FR-RP-7) | Pilot | [data model 24][dm] |
| DM-12 | Does a credit note always settle its own invoice first (automatic allocation at issue), or stay on account? | Allocate to its invoice automatically at issue | Allocation | Pilot | [data model 24][dm] |
| DM-13 | Opening balances: one `OPENING_BALANCE` document per ledger and segment, plus open items loaded as historic documents with their original numbers outside the live series? | Yes; historic numbers kept as external reference | Onboarding and data migration | Pilot | [data model 24][dm] |
| DM-14 | Year-end close: one closing voucher per segment, dated the last day of the year, before hard close? | Yes | Year-end close | Later | [data model 24][dm] |
| S-6 | Confirm the segregation-of-duties conflict list (security 3.2) | Accept as the starting list | Role matrix | Pilot | [security 17][sec] |
| G2 | The PRD names default roles but not what each holds | Accept the menu doc's Roles column as the starting matrix, then add it to PRD 5 | Permissions | Pilot | [menu][menu-g] |
| G10 | Deferred income has no release screen or job | Add a "Deferred income" view under Accounting once PR-17 is answered; verify with local adviser | Deferral | Pilot | [menu][menu-g] |
| MG-1 | A document with a zero total cannot form a balanced voucher. Refuse it, or issue it with no voucher? | Refuse in MVP; every bill term has a ledger (PR-3) | Issue | Pilot | [migrations 10][mg] |
| MG-2 | Negative-cash check (FR-RP-7): as of today, or as of every date from a backdated posting forward? | As of today; the cash book shows the intermediate dip | Cash balance check | Pilot | [migrations 10][mg] |
| MG-3 | Hard close only in date order, and reopen only the latest closed period? | Yes | Period close (MG-16) | Pilot | [migrations 10][mg] |
| MG-7 | Allow a transitional fiscal year of up to 18 periods when a company changes its year end? | Yes (the ledger allows up to 13 today) | Fiscal years | Later | [migrations 10][mg] |
| MG-9 | May an effective-dated company setting (deferral, SSCL) start in the past? | Only on or after the start of the earliest Open period | Settings | Pilot | [migrations 10][mg] |
| MG-10 | May a reversal post to an account deactivated since the original? | Yes; refusing deactivation forever is worse. The ledger already does this (the active check applies to Normal vouchers only) | Reversal | Pilot | [migrations 10][mg] |

## 3. Sri Lanka tax adviser

All of these wait on P-2. Every answer here is a statutory point: verify with local adviser.

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| OQ-1 | SSCL and withholding-tax rules and rates, including the VAT and SSCL order (SSCL on 100 or on 118, or VAT on an amount including SSCL) | Current working answer: VAT first, then SSCL. Rates in the PRD are illustrative | Tax engine, Sri Lanka pack, invoice totals | Now | [PRD 14.3][prd-oq] |
| OQ-2 | Tax Invoice: what prints when the buyer has no TIN, and is it still a Tax Invoice? Does SSCL show as its own line, inside the value of supply, or not at all? | None yet | Tax Invoice template | Now | [PRD 14.3][prd-oq] |
| PR-8 | Is a sales-side debit note required by the Sri Lanka format, or is a new invoice enough? | New invoice | Document types | Pilot | [posting rules 15][pr] |
| PR-13 | Which purchases have non-recoverable VAT, and is SSCL on purchases a cost or recoverable (FIN-3)? | Configurable per tax code | Purchase posting | Pilot | [posting rules 15][pr] |
| G9 | Non-Tax Invoice: its own document type and number series, or only a print title (FIN-4, FIN-5)? | None yet | Numbering series | Now | [menu][menu-g] |
| P-7 | Withholding (WHT) rates, thresholds, certificate format and remittance rules for the Sri Lanka pack | None yet; part of OQ-1 | Withholding module (P-6) | Pilot | Project decision |

## 4. Legal

| ID | Question | Recommendation | Blocks | Priority | Source |
|---|---|---|---|---|---|
| OQ-6 | Sri Lanka record-retention period, language rules for invoices, and data protection requirements (PDPA No. 9 of 2022: which parts are in force and what they require) | None yet; verify with local adviser | Retention settings, Sinhala and Tamil templates, privacy terms | Pilot | [PRD 14.3][prd-oq] |
| S-10 | Statutory retention periods for audit logs and documents per country | Per country pack, from OQ-6; verify with local adviser | Retention and partitioning | Pilot | [security 17][sec] |
| S-5 | Which of our staff may access the pilot's data, from where, and what the customer is told (with Subash) | Named operators only, time-limited, masked by default; put it in the TTA | TTA, production access design | Now | [security 17][sec] |
| S-9 | Breach notification time to the customer, and regulator notification duties (with Subash) | Contract: within 72 hours of confirmation (proposal); regulator duties verify with local adviser | TTA, incident response | Pilot | [security 17][sec] |

## 5. Finance lead

The PRD names a finance lead as owner of these. The PRD lists them as having only a working answer; where the PRD does not state it, the row says so.

| ID | Question | Working answer | Priority | Source |
|---|---|---|---|---|
| OQ-3 | Restart cycle for Sri Lanka invoice numbers: monthly, calendar year or fiscal year | Options are never, monthly, yearly or fiscal year; not chosen | Pilot | [PRD 14.3][prd-oq] |
| OQ-5 | Bank statement import for the first client: which banks and file formats | CSV first (G5) | Pilot | [PRD 14.3][prd-oq] |
| FIN-2 | Who may remove SSCL from a single invoice, and when? | Not stated | Pilot | [PRD 3.7][prd-tax] |
| FIN-3 | Is SSCL on purchases a cost or recoverable, and which ledger? (Same as PR-13) | Per tax code | Pilot | [PRD 3.7][prd-tax] |
| FIN-4 | Is "Non-Tax Invoice" the correct title for an invoice with no tax? (See G9) | Non-Tax Invoice | Pilot | [PRD 3.7][prd-tax] |
| FIN-5 | Only VAT-able lines go on a Tax Invoice; others on a Non-Tax Invoice? | Yes | Pilot | [PRD 4.8][prd-vt] |
| FIN-6 | Who in finance owns tax rate changes? | Holders of the tax masters permission | Pilot | [PRD 3.7][prd-tax] |
| FIN-7 | Confirm the service list, taxes and ledgers | Not stated | Pilot | [PRD 3.6][prd-svc] |
| FIN-8 | Extra columns, rows and logo on the Tax Invoice | Allowed while the required items stay | Pilot | [PRD 6.2][prd-lk] |
| FIN-11 | Branch code for each branch (part of the invoice number) | 1 to 15 characters, no spaces | Pilot | [PRD 3.4][prd-hier] |
| FIN-14 | Abbreviated invoice off for Sri Lanka by default | Off | Pilot | [PRD 4.2][prd-bi] |
| FIN-16 | No edit or delete after issue | Decided for the platform; finance confirms they can work this way | Pilot | [PRD 4.1][prd-gl] |
| FIN-21 | An API client may hold a role that posts without approval | Yes, by role | Pilot | [PRD 4.1][prd-gl] |
| FIN-22 | Negative journal line amounts (see PR-21, C-10) | Flip on entry, store positive | Now | [PRD 4.8][prd-vt] |
| FIN-30 | Contra: from and to must be different cash or bank ledgers | Yes | Pilot | [PRD 4.8][prd-vt] |
| FIN-39 | Rounding method for the client | Methods listed; client's choice not made | Pilot | [PRD 3.8][prd-doc] |
| FIN-42 | Client fiscal year start | Not stated | Pilot | [PRD 14.3][prd-oq] |
| FIN-46 | Audit depth | Not stated | Pilot | [PRD 14.3][prd-oq] |

## 6. Tech team (ledger lead)

Internal engineering calls. They do not need anyone outside the team, and none blocks design work.

| ID | Question | Recommendation | Priority | Source |
|---|---|---|---|---|
| DM-8 | Audit sequence gaps from rolled-back transactions: acceptable given the hash chain? (Also the auditor) | Yes | Pilot | [data model 24][dm] |
| DM-15 | Partition `doc.document` too, or only its lines? | Lines only until a measured need | Later | [data model 24][dm] |
| DM-16 | Is the `current_user = 'ledger_owner'` test in triggers sound on the managed PostgreSQL we choose? | Not needed for the ledger (the app role has no `UPDATE` on ledger tables); the `doc` schema now tests `current_user = 'doc_owner'` inside `doc_owner` functions; works on PostgreSQL 16 as a non-superuser, still to prove on the managed service ([ledger engine 8][le]) | Pilot | [data model 24][dm] |
| MG-8 | Minimum PostgreSQL version on the chosen cloud | 17 (the merged files also run on 16); use 18 where offered for built-in `uuidv7()` | Pilot | [migrations 10][mg] |
| MG-11 | Permissions: token (`app.permissions`, checked by the ledger) or `iam` tables (checked by `doc` functions)? Void needs both today | One source: the API loads `iam` permissions into the token context per request, and both layers read it | Pilot | [migrations, merge status][mgm] |
| MG-12 | `app_rw` can still post sales, purchase and treasury vouchers directly through `ledger.post_voucher` | Revoke once the API issues documents through `doc` functions; keep a journal-only entry point | Pilot | [migrations, merge status][mgm] |
| MG-13 | The API does not yet set the data-scope settings, so document reads return nothing | Set `app.scope_*` in `DatabaseService` from the user's role assignments | Now | [migrations, merge status][mgm] |
| MG-14 | Void of a document with released deferred income is refused | Add a release-reversal step before void | Pilot | [migrations, merge status][mgm] |
| MG-15 | API error map has no `BL` codes | Register `BL` codes next to the ledger's `LD` codes | Now | [migrations, merge status][mgm] |
| MG-16 | Hard-close snapshot, reopen approval and date-order close (team's `cfg.set_period_state`) | Move into `ledger.set_period_state` | Pilot | [migrations, merge status][mgm] |
| MG-17 | Masked operator views need cross-tenant read | Decide with operator access (security S-n); then a `BYPASSRLS` operator role created by bootstrap | Pilot | [migrations, merge status][mgm] |

## 7. Conflicts between sources

From [data model 22][dm-c]. Each has a proposed resolution. The ones marked "needs a call" are the questions above; the rest are fixed by following the decisions in the project goal and need only a document edit.

| ID | Conflict | Proposed resolution | Status |
|---|---|---|---|
| C-1 | Technical Plan puts `tenant_id` and `entity_id` on every table | `tenant_id` only | Decided: DM-10; edit Technical Plan |
| C-2 | Technical Plan: one schema per module, yet one shared document shape | One shared `doc` schema | Decided: DM-3; edit Technical Plan |
| C-3 | Technical Plan's ledger lines carry currency and rates | Drop currency columns; books in base currency only | Follows decision; edit Technical Plan |
| C-4 | Technical Plan effective-dates hierarchy nodes | New node plus deactivate; no effective dating | Follows decision; edit Technical Plan |
| C-5 | Technical Plan ties sub-ledgers to control ledgers only | Rule driven by the ledger's sub-ledger type | Follows PRD; edit Technical Plan |
| C-6 | Soft-closed posting needs permission and an approval (Technical Plan) | Role only | Decided: DM-6; edit Technical Plan |
| C-7 | Technical Plan: segment on income and expense lines only | Every voucher line carries the segment | Follows decision; edit Technical Plan |
| C-8 | Technical Plan's Sales module owns price lists and recurring schedules | No price lists; deferral schedules in `ledger` | Follows decisions; edit Technical Plan |
| C-9 | PRD 3.5 sample chart lacks ledgers the posting rules need | Ledger roles list is the contract | Needs the accountant: OQ-7 |
| C-10 | PRD allows negative journal amounts; posting rules flip them | Store positive with side | Needs the accountant: PR-21, FIN-22 |
| C-11 | Service belongs to branch or node, but every service needs a segment | Every service has a node | Needs a call: DM-11 |
| C-12 | Technical Plan's balance table key lacks sub-ledger and branch | Key by ledger, sub-ledger, branch, segment, period | Edit Technical Plan |
| C-13 | PRD lets every document be Reversed; posting rules say invoices only by credit note or void | Allowed statuses per document type | Needs the accountant: PR-19 |
| C-14 | PRD 4.1 cites the wrong section for the soft-close permission | Editorial fix | Edit PRD |
| C-15 | Security says the app updates only draft tables, but issued documents change status | Status changes only through `SECURITY DEFINER` functions | Edit security doc |

## Closed

Kept for reference so they are not asked again.

| ID | Closed by |
|---|---|
| OQ-10 | Books are in base currency only, so no exchange rates are stored for posting |
| G8 | 10 Dec 2026: customers and vendors are the Customer and Vendor sub-ledgers; sub-ledger type is set per ledger |
| OPEN-6, OPEN-8, OPEN-10, FIN-18, FIN-23, FIN-25..FIN-28, FIN-31, FIN-36, FIN-38, FIN-45 | Closed by the platform decisions; see [PRD 14.3][prd-oq] |
| Bulk invoicing, journal import | Removed from MVP (10 Dec 2026) |
| Recurring, milestone, progress and usage billing, recurring journals | Deferred to the next version after MVP (10 Dec 2026) |
| DM-10 / C-1 | 11 Dec 2026: `tenant_id` only, no `entity_id`; one company per tenant. Technical Plan to be edited |
| DM-3 / C-2 | 11 Dec 2026: one shared `doc` schema for all document types |
| DM-6 / C-6 | 11 Dec 2026: posting into a soft-closed period needs the role only, checked in the database |
| DM-4 | 11 Dec 2026: the segment is one fixed hierarchy level per company |
| DM-1 | 11 Dec 2026: UUID v7 generated by the database (`platform.uuid_v7()`) by default; the app may supply its own |
| DM-2 | 11 Dec 2026: precision is read from the book's money scale (2 for LKR and NPR), not hard-coded; stored as NUMERIC(20,8) |
| P-6 | 11 Dec 2026: withholding written into the PRD as section 4.6.1 (FR-WH-1..6) |
| OQ-7 (base chart) | 11 Dec 2026: draft base chart in [posting rules 16][pr16]; the accountant still reviews it (P-1) |

[mg]: migrations.md#10-open-questions
[mgm]: migrations.md#merge-status-16-dec-2026-read-this-first
[prd-oq]: ../beta_prd_updated.md#143-open-questions
[prd-tax]: ../beta_prd_updated.md#37-tax-engine
[prd-vt]: ../beta_prd_updated.md#48-voucher-types-and-accounting-entries
[prd-svc]: ../beta_prd_updated.md#36-services-items-and-gl-mapping
[prd-lk]: ../beta_prd_updated.md#62-sri-lanka-pack-first
[prd-hier]: ../beta_prd_updated.md#34-business-hierarchy-branches-and-dimensions
[prd-bi]: ../beta_prd_updated.md#42-billing-engine-and-sales-invoicing
[prd-gl]: ../beta_prd_updated.md#41-core-ledger
[prd-doc]: ../beta_prd_updated.md#38-documents-numbering-and-calendars
[menu-g]: menu-structure.md#gaps-and-decisions-needed
[pr]: posting-rules.md#15-open-questions-for-the-accountant-and-adviser
[pr10]: posting-rules.md#10-withholding-one-module-tds-in-nepal-wht-in-sri-lanka
[sec]: security.md#17-decisions-needed
[dm]: data-model.md#24-open-questions
[dm-c]: data-model.md#22-conflicts-found
[dm14]: data-model.md#14-withholding
[le]: ledger-engine.md
[pr16]: posting-rules.md#16-base-chart-of-accounts-seed-data

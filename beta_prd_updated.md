# Core Finance Platform: Product Requirements Document (merged)

A configurable, multi-tenant, API-first billing and accounting core that any business can run on, any country can be added to as a pack, and any ERP can extend. Sri Lanka launches first, Nepal follows.

| | |
|---|---|
| Version | Merged draft, 10 Dec 2026 |
| Main reference | `Core Finance Platform PRD.docx`. Wherever the sources disagree, Core wins |
| Merged in | `beta_prd_updated.md` (which already reflects the edited `beta_prd_final.docx`), `accounting_db_schema.txt` and the finance review items [FIN-n] |
| Source files | None of the source files were changed |
| Status | Draft. Nothing here is signed off |
| Reconciled | 10 Dec 2026: sections on money precision, currency, multi-company, business segments, voiding, pricing and the tech stack were corrected to match the platform decisions in the project goal and the Technical Plan. Where this document and those decisions disagree, the decisions win |

**How to read this document.** Decisions are written as requirements. Anything still undecided is marked **[OQ-n]** and listed under [Open questions](#143-open-questions). Items where finance has been asked to confirm a working answer are marked **[FIN-n]**, using the numbering in `beta_prd_finance_review.txt`.

### What changed when the beta PRD was merged into Core

1. **Core decisions replace the beta decisions:** the Sri Lanka invoice format is binding from 1 Oct 2026 (Gazette 2500/106). Receipts and payments are allocated to invoices, with advances and cheque bounces. Money is stored to 8 decimals and the books are kept in the base currency only (see the reconciliation note below). There are full roles with maker-checker approval, soft and hard period close, and line-level returns. The business hierarchy has up to 5 levels, plus dimensions. Group receipts, notifications, the full report set and Sinhala and Tamil templates are in scope.
2. **Detail brought in from the beta PRD:** system and company settings, the tax configuration and the VAT/SSCL order example, number format and amount-in-words, rounding, numbering, Bill Terms, Payment Modes, all ten voucher types with their accounting entries and acceptance tests, the Sri Lanka Tax Invoice layout, the tax authority sync fields, the data model mapping and the compliance checklist.
3. **Removed because Core settles them:** "post only on reconciliation", "no matching of receipts to invoices", "no bounce action", "super_admin and admin only", "no period lock date", "full returns only", "Dimensions out of scope", "English only" and the beta out-of-scope list.
4. **Reconciled with the platform decisions (10 Dec 2026):**
   - Money is `NUMERIC(20,8)` everywhere; the server rounds to the currency's precision before posting; the frontend never rounds; amounts travel as strings in JSON and are handled with decimal.js.
   - Books are kept in the base currency only (LKR or NPR). Foreign-currency deals are posted in the base currency, and a "post difference" action books exchange gains or losses and bank charges.
   - One deployment per customer and one company per deployment (branches allowed). The code stays multi-tenant-ready.
   - One business segment per document; customer, vendor, bank and tax ledgers are company-wide.
   - Void is a full reversal, only with a special permission, and is reported to the tax authority.
   - No pricing engine; the credit limit warns and never blocks; deferral of advance income is a company setting plus a flag per service.
   - Tech stack: TypeScript + NestJS modular monolith, PostgreSQL, Graphile Worker, Keycloak, React, Terraform. No Go, Kafka, Temporal, Kubernetes or microservices in the first release.
5. **Scope changes (10 Dec 2026, Subash):**
   - Removed: bulk invoicing (FR-BI-3) and journal bulk import (FR-JV-2). Onboarding import of masters, opening balances and open items (FR-UT-1) stays.
   - Deferred to the next version after MVP: recurring, instalment or milestone, progress and usage billing, and recurring journals. The MVP bills one-off invoices.
   - Sub-ledgers are set per ledger: any ledger can carry sub-ledgers of one chosen type (customer, vendor, employee, branch or other), reported per ledger by sub-ledger.
6. **Open questions:** OPEN-6 (calendar), OPEN-8 (Close FY) and OPEN-10 (reports at launch) are closed by Core. OPEN-4 and OPEN-7 are narrowed. The rest are carried over and renumbered as OQ-n, alongside Core's own open questions.

---

## 1. Overview

### Problem

- Businesses in South Asia run billing and accounting on tools built for one industry or one country; changing either means new software or heavy customisation.
- Tax authorities are moving to prescribed invoice formats and real-time reporting (Sri Lanka's gazetted format and RAMIS; Nepal's CBMS), and generic global tools adapt slowly.
- Local software houses that build ERPs keep rewriting accounting, the part they least want to own.

### Vision

One finance core where business structure, services, chart of accounts, taxes and invoice formats are configuration, not code; where every country is a pack; and where any ERP module plugs in through stable APIs without touching the books.

**Design principle.** Tax rates, number formats, decimal places, currency, calendar, fiscal year, tax identifiers and printed wording are configuration, never fixed in code. A new country or a rule change is a settings or pack change, not a software release. Display settings never alter stored data.

**Reference system.** "As in the current system" means the accounting system the client team uses today, which is live in Nepal. Its Nepal-specific values (13% VAT, Bikram Sambat dates, NPR, PAN, CBMS) are examples, not defaults for Sri Lanka.

### Goals

| # | Goal | Measure |
|---|---|---|
| G1 | Any industry by configuration | 3 design partners in different industries live with no custom code |
| G2 | Correct books by construction | 0 unbalanced vouchers across all tenants; trial balance always zero |
| G3 | Country compliance as packs | Sri Lanka pack live; Nepal pack added with no core change |
| G4 | ERP-ready | One partner-built module live using only public APIs |
| G5 | Enterprise scale | 150,000 documents and 500,000 ledger lines a day per large tenant, p95 posting ≤ 300 ms |
| G6 | Fast close | Customers close a month in ≤ 5 working days |

### Non-goals

- Inventory, procurement orders, POS, payroll, HR, CRM, fleet or fixed-asset management inside the core (they are plug-ins).
- Moving money: the platform records and reconciles payments; it does not process them.
- Consolidated group statements with complex eliminations in the first release.
- Legal and contractual documentation (outside this PRD).

## 2. Users and personas

| Persona | Example | Top needs |
|---|---|---|
| Owner / CFO | Construction company director | Cash position, receivables, profit by business unit or project |
| Accountant | School finance office | Journals, reconciliations, month-end close, tax returns |
| Billing executive | Logistics or consultancy firm | Fast invoices and returns |
| Cashier / AR officer | Any business | Receipts, allocations, cheques, collections |
| AP officer | Any business | Vendor bills, payments, withholding tax |
| Approver | Finance manager | Maker-checker queue with full context |
| Auditor | External audit firm | Read-only access, audit trail, exports |
| Tenant admin | Customer's finance lead | Users, roles, configuration, templates |
| Implementation partner | Accounting firm | Onboard and manage many client deployments |
| Integration developer | Software house building an ERP | Documented APIs, sandbox, webhooks, extension model |

## 3. Configuration model

Everything a customer needs to model its business is data. Every posting carries two coordinates: the **account** (what the amount is) and the **business hierarchy node** (where it came from), plus any independent dimensions.

### 3.1 Configuration levels

Every setting starts from a neutral system default, or from the country pack, and the customer edits it. Each deployment serves one customer with one company; the company may have many branches. The code and schema stay multi-tenant-ready (every table carries `tenant_id`), but the first release runs one company per deployment.

| Level | Examples |
|---|---|
| System | Date and time format, calendars, decimal precision, supported number systems |
| Deployment (one customer, one company) | Users, roles, approval rules, templates, country pack version |
| Company | Company details, base currency, fiscal calendar, tax registration and tax rates, number format, ledger setup, tax authority synchronization |
| Branch | Tax registration number, address, invoice template, number series, branch code |
| User | Date display, language |

### 3.2 System settings

Set once for the whole system. * means mandatory. Defaults are taken from the current system and can be edited [OQ-9].

| Setting | Default | Example |
|---|---|---|
| Date format * | DD MMM YYYY | 08 Dec 2026 |
| Print date format | Set per document template; can differ from the screen | MM/DD/YYYY on the Sri Lanka Tax Invoice |
| Time format * | 12 hour | 01:45 PM |
| Calendar * | Gregorian. Bikram Sambat comes with the Nepal pack; other calendars by pack | - |
| Decimal precision: Quantity | 0 | 10 |
| Decimal precision: Rate | 2 shown | 199.12 |
| Decimal precision: Amount | 2 shown | 599.12 |
| Service types | List of text entries added by the tenant | Sales, Fuel Surcharge |

### 3.3 Company settings

**Company details**

| Field | Type | Notes |
|---|---|---|
| Company name * | Text | |
| Company registration no. | Text | |
| Address * | Text | |
| Tax registration number * | Text | Label, length and validation rule from the country pack (TIN, 9 digits, in Sri Lanka; PAN in Nepal) |
| Excise number | Text, optional | [OQ-9: keep, or make a generic secondary tax number?] |
| Phone number, Landline number, Email | Text | |
| Bill prefix * | Text | Prefix of bill numbers. See 3.8 |
| Base currency * | Selection | LKR for the Sri Lanka rollout, NPR for Nepal. Locked after first posting. All books are kept in this currency only |
| Onboarding fiscal year * | Selection | First fiscal year the company runs in the system. Opening balances load here |
| Opening days | Checklist, Sunday to Saturday | Working days |

**Company options**

| Option | Type | Effect |
|---|---|---|
| Enable multiple branches | Checkbox | The company can have more than one branch |
| Enable branch-wise customer | Checkbox | Customers belong to a branch |
| Enable ledger-associated sub-ledger | Checkbox | Ledgers can carry sub-ledgers; the type is set per ledger (3.5) |
| Enable business-wise customer | Checkbox | Customers belong to a business [OQ-9: difference from branch-wise?] |

### 3.4 Business hierarchy, branches and dimensions

- Levels are user-defined: name, order, depth (up to 5 recommended) and whether required on documents. Default template: Business Unit → Business Segment → Service. Service Type is a dimension on each line, not a hierarchy level.
- Each node has one parent; leaf nodes are services or items.
- Nodes are reporting dimensions and permission scopes at the same time.
- **One business segment per document.** Each document carries exactly one hierarchy node (business segment); every ledger line of that document inherits it. Customer, vendor, bank and tax ledgers are company-wide and are not split by segment.
- Nodes with postings are never moved to another parent and never deleted; renames keep history. To restructure, create a new node and deactivate the old one.
- Independent dimensions (branch, project, cost centre, salesperson, or any tenant-defined one) sit beside the hierarchy.

| Level | Logistics company | Education consultancy |
|---|---|---|
| 1 | Business Unit: Aggregator, Fulfillment | Business Segment: Consultancy |
| 2 | Business Segment: ODMU, FTL, PTL, National Delivery, International Delivery, Air Cargo | Business Unit: Consultancy, Documentation |
| Dimension | Service Type: Four Wheeler Contractual, E-Commerce Delivery, Banks Delivery, International Courier Delivery and others | Not used |
| Service (leaf) | Freight Charges, Delivery Charges, Management Fees | Documentation Charges, Document Verification, Visa Lodge Fee |

**Branch master.** A branch is the legal and tax location that a document is issued from. Fields: code, name, address, tax registration no., active. Every document carries a branch, and the branch is available when multiple branches is enabled. In Sri Lanka the branch code is the entity part (QQQQ) of the invoice number, so it must be 1 to 15 characters with no spaces [FIN-11: confirm the code for each branch]. *Acceptance:* a Sales Invoice for branch BR03 gets a number containing BR03.

### 3.5 Chart of accounts

- Five fixed natures (system): Assets, Liabilities, Equity, Income, Expense.
- User-defined account groups of any depth beneath them; each group inherits its nature. System groups cannot be deleted.
- Ledgers only at the leaves; postings go to ledgers, never to groups.
- Ledger flags: control (customers, vendors, tax), cash, bank, manual posting allowed, contra. Ledgers hold base currency only.
- **Sub-ledgers per ledger.** Any ledger can carry sub-ledgers. Each ledger sets one sub-ledger type: Customer, Vendor, Employee, Branch or Other (tenants may add types). A posting to that ledger must name a sub-ledger of that type. The same party can be a sub-ledger under several ledgers, and balances are kept per ledger and sub-ledger. Examples: Trade Payables → vendor-wise; TDS / WHT Payable → vendor-wise, so the tax withheld for each vendor can be reported; Branch Receivable → branch-wise.
- Protected system ledgers: Retained Earnings, Rounding Off, Exchange Gain/Loss, Suspense.
- Moving a ledger across natures requires an approved reclassification journal.
- Starter charts by industry and country, editable after import.

| Item | Key fields | Rules | Acceptance |
|---|---|---|---|
| Account group | Code, name, parent, nature | Nature decides Balance Sheet or Profit and Loss placement | A ledger placed in an income group appears in Profit and Loss, not the Balance Sheet |
| Ledger | Code, name, group, flags, sub-ledger type (none, Customer, Vendor, Employee, Branch, Other), opening balance, active | Unique code per company. Posted ledgers are deactivated, not deleted. Remap or merge only through an approved reclassification journal (FR-UT-2) | A ledger flagged Cash shows on the cash book |
| Sub-ledger | ID, name, code, type (Customer, Vendor, Employee, Branch, Other), status | Unique code. Code format is set per type and can be auto-generated (prefix plus running number). A sub-ledger can be used under every ledger whose sub-ledger type matches; Customer and Vendor sub-ledgers are the customer and vendor masters (4.5), Branch sub-ledgers are the branches (3.4). Balances are kept per ledger and sub-ledger and roll up to the ledger in every report. A ledger's sub-ledger type cannot change after it has postings. Posted sub-ledgers are deactivated, not deleted. List page has search, filter, export and create | For each ledger, the total of its sub-ledger balances equals the ledger balance in the Trial Balance. A TDS / WHT Payable ledger set to Vendor shows the tax withheld per vendor in its sub-ledger report. A deactivated sub-ledger cannot be picked on new documents |

Compact sample:

| Code | Account | Type | Flags |
|---|---|---|---|
| 1 | Assets | Nature | System |
| 1101 | Cash in Hand | Ledger | Cash |
| 1102 | Bank Accounts | Group | |
| 1103 | Trade Receivables | Ledger | Control: customers |
| 1105 | Input VAT | Ledger | Control: tax |
| 2 | Liabilities | Nature | System |
| 2101 | Trade Payables | Ledger | Control: vendors |
| 2102 | Output VAT | Ledger | Control: tax |
| 2103 | Withholding Tax Payable | Ledger | Control: tax |
| 3 | Equity | Nature | System |
| 3102 | Retained Earnings | Ledger | System |
| 4 | Income | Nature | System |
| 4101 | Freight Income | Ledger | Mapped to service |
| 4102 | Freight Income Returns | Ledger | Contra; mapped to service |
| 5 | Expense | Nature | System |
| 5303 | Depreciation | Ledger | |
| 5304 | Rounding Off | Ledger | System |

### 3.6 Services, items and GL mapping

- Each service or item carries: sales GL, sales-return GL, purchase GL (optional), tax category, unit, default rate.
- GL resolution for a document line: the service's GL, else the nearest parent node's default, else the tenant default.
- No pricing engine: the user enters the service, rate and quantity on each line. A service's default rate only pre-fills the line and can be overwritten. Line and bill discounts are entered on the document (Bill Terms).
- **Deferral of advance income.** A company setting turns deferral on; a flag on each service marks its income as deferrable. Invoices for flagged services post to a deferred income ledger and are released to income on schedule.

| Item | Key fields | Rules | Acceptance |
|---|---|---|---|
| Service Type | Code, name, default tax codes (for example VAT, SSCL), default income ledger, active | Maintained under System settings. Services take its defaults and can override them. Used types are deactivated, not deleted | Adding Fuel Surcharge makes it selectable on Services and shows it on the invoice line |
| Service | Branch or hierarchy node *, service name *, description, service type *, rate (excluding tax; 0 means entered on the invoice), tax codes * (one or more), sales GL *, sales-return GL, status | Unique by service name plus branch. Tax is calculated from the service's tax codes. Used services are deactivated, not deleted. List page has search, filter, export and add [FIN-7: confirm the service list, taxes and ledgers] | Picking a service on a Sales Invoice fills rate, taxes and ledger. Changing a service's tax later does not change issued invoices |

### 3.7 Tax engine

| Concept | Configuration |
|---|---|
| Tax type | VAT, levy (for example SSCL), withholding (TDS / WHT), or any new type |
| Rate | Value with effective-from and effective-to dates |
| Tax category | Standard, zero-rated, exempt, levy-liable, withholding class; set on services and items |
| Party rules | Registration status, residency, exemption; set on customers and vendors |
| Application point | Invoice or bill (VAT, levies); payment or receipt (withholding) |
| Ordering | Several taxes per line, in a set order, compound or not |
| Thresholds | Per document, per party per period |
| Rounding | Line or document level, per country pack |
| Posting | Each tax type maps to its own payable or receivable ledger |
| Reports | Tax books, summaries and returns generated from the same definitions |

**Tax codes.** Each tax code has an editable name, type, printed label, rate, effective dates, calculation order, exempt and zero-rated flags, and linked input and output ledgers. A rate change is a new row with a new effective date. Issued documents keep the rate they were created with.

**Pricing.** Prices can be entered including or excluding tax, chosen per line. Example: 118 entered "including VAT" at 18% is revenue 100 plus VAT 18. An invoice that carries no tax is printed as a **Non-Tax Invoice** [FIN-4: is that the correct title?].

**SSCL switch.** SSCL is switched on or off per company. Once on, it applies to every new sale and purchase. It can be removed from a single invoice, which removes only SSCL; VAT stays. [FIN-2: who may remove SSCL, and when?] [FIN-3: is SSCL on purchases a cost or recoverable, and which ledger?]

**Tax code slug.** Every tax code has a stable, unique slug (for example `lk-vat-standard`) that API callers use to name it. The slug never changes when the rate changes; a new rate is a new rate row under the same slug.

**Tax check on API input.** A caller that sends a tax amount on a line also sends the tax code slug. The server recomputes the tax from the slug's rate effective on the document date, using the pack's order and rounding, and rounds to currency precision. If the caller's amount differs from the recomputed amount, the request is rejected with both values and nothing is saved. Callers that send no tax amount get the server's figure. *Acceptance:* a line of 100.00 sent with slug `lk-vat-standard` and VAT 18.00 is accepted when that slug's rate is 18%; the same line sent with VAT 17.99 is rejected. The 18% rate here is illustrative; actual rates are verify with local adviser [OQ-1].

**Who edits tax codes.** Only roles with the Finance setup "tax masters" permission (section 5). Every change is logged with user, date, old value and new value [FIN-6: who in finance owns rate changes?].

**VAT and SSCL order [OQ-1].** The current answer is VAT first, then SSCL. Sri Lankan practice may be the reverse. Both are shown with an illustrative SSCL rate of 2.5%:

| Method | Item | First tax | Subtotal | Second tax | Total | VAT reported |
|---|---|---|---|---|---|---|
| A. VAT first (current answer) | 100.00 | VAT 18% = 18.00 | 118.00 | SSCL 2.5% on 118 = 2.95 | 120.95 | 18.00 |
| B. SSCL first (possible law) | 100.00 | SSCL 2.5% = 2.50 | 102.50 | VAT 18% on 102.50 = 18.45 | 120.95 | 18.45 |

The totals match but the VAT reported to IRD differs. Because the order is set in the pack and in Bill Terms, either answer is a configuration change.

**Acceptance**
1. Changing VAT from 18% to another rate applies only to documents dated on or after the effective date.
2. An item of 100 with VAT 18% and SSCL on produces the totals of method A or B, whichever [OQ-1] confirms.
3. Removing SSCL from an invoice removes only SSCL; VAT stays.
4. An invoice with no tax prints as a Non-Tax Invoice.
5. Withholding is calculated at payment or receipt, not on the invoice.

### 3.8 Documents, numbering and calendars

- Document types (tax invoice, abbreviated invoice, service invoice, credit and debit notes and others) with mandatory fields and validations from the country pack.
- Numbering series per branch, fiscal year and document type, gap-free, pattern from the pack. The number is assigned at issue, in the same transaction that posts to the ledger.
- Invoice and note templates per branch and language (English, Sinhala, Tamil, Nepali).
- Fiscal calendar per company: Gregorian or Bikram Sambat (others by pack). Dates are stored in Gregorian (AD) and shown in the configured calendar (Bikram Sambat in Nepal).
- **Monthly periods.** Each fiscal year is split into monthly periods (calendar months for Gregorian years, Bikram Sambat months for Nepal; the Nepal month boundaries come from the pack, verify with local adviser). Each period is Open, Soft-closed or Closed. Posting into a Soft-closed period is allowed only to roles with that permission; a Closed period accepts no postings. *Acceptance:* creating a fiscal year creates 12 Open periods; a user without the permission cannot issue a document dated in a Soft-closed period.

**Numbering.** The format is built from parts: fixed text, year (calendar or fiscal), month (MMM), branch code, and a running number with configurable padding. Examples: Nepal `UCC-2083/2084-****`; Sri Lanka `26OCT_BR03_1`. Restart cycle: never, monthly, yearly or fiscal year [OQ-3]. Tax invoice numbers are sequential with no gaps; the number is taken at issue, so drafts have none. A voided invoice keeps its number and shows as Voided; its full reversal is linked to it. With the Sri Lanka format: no spaces and at most 40 characters. *Acceptance:* the first invoice of a new cycle restarts the running number; voiding leaves no gap; the first October 2026 invoice of branch BR03 is `26OCT_BR03_1`.

**Number format and amount-in-words** (display only):

| Setting | Options | Example (100,000,000) |
|---|---|---|
| Digit grouping | International, or lakh style | 100,000,000 or 10,00,00,000 |
| Names in words | Thousand, million, billion; or thousand, lakh, crore, arab | One hundred million or ten crore |
| Separators | Thousand and decimal separator | Comma and period by default |

Applies on every screen, document, report, PDF, print and email. Data entry accepts numbers with or without separators. Amount-in-words uses the currency name and sub-unit of the base currency (LKR as Rupees and Cents; NPR as Rupees and Paisa). *Acceptance:* the same total prints as 10,000,000.00 or 1,00,00,000.00 with matching words, depending on the setting.

**Decimals and rounding.**

| Value | Rule |
|---|---|
| Money (amounts, rates, prices) | Stored as `NUMERIC(20,8)`, never floating point or integer minor units. The server rounds every amount to the currency's precision (2 for LKR and NPR) before posting; ledger lines therefore hold rounded amounts. The frontend never rounds. The API sends and receives amounts as strings; code uses decimal.js |
| Quantity | 0 decimals by default |
| Exchange rates | Not used for posting: books are in base currency only. A foreign amount and rate may be kept on a document as reference text |
| Rounding | Line or document level per country pack. Methods: round up, round down, nearest whole number, nearest number divisible by 5. Rounding differences post to the system Rounding Off ledger [FIN-39: which method for the client?] |

Decimal settings are locked after the first posting. *Acceptance:* a rate of 10.123456 is stored as 10.12345600; a line of quantity 1 at that rate posts 10.12 to the ledger and prints as 10.12. The browser receives "10.12" as a string.

**Currency.** Books are kept in the base currency only (LKR or NPR). A deal in a foreign currency is posted in the base currency at the amount the user enters; there are no foreign-currency ledgers, no revaluation and no reporting currency. When the base-currency amount actually received or paid differs from the amount posted (exchange movement or bank charges), the user runs the **post difference** action on the receipt or payment: it posts the difference to Exchange Gain/Loss or Bank Charges and closes the open item. *Acceptance:* an invoice posted at LKR 30,000 settled by a bank credit of LKR 29,700 is closed by post difference, which posts LKR 300 to Exchange Gain/Loss or Bank Charges as the user chooses.

**Bill Terms.** Master list of terms (for example Line Discount, Bill Discount, Trade Discount, VAT, SSCL), each with a level (line or bill) and external rate (taken from the service or tax code). Per document type (Sales, Purchase, Service): an ordered list of terms, each with ledger, sign (+ or -) and base value (basic amount, taxable amount, follow amount meaning the running total after earlier terms, or subtotal). The order is the calculation order, set by drag and drop. The terms applied to an issued document are frozen with it. *Acceptance:* moving SSCL before or after VAT changes the totals as shown in 3.7.

**Payment Modes.** Name, type (configurable, for example Cash, Credit, Bank Transfer, Card, Mobile, Online, Gateway), channel, wallet, logo, status. The cash or bank ledger is chosen on the receipt or payment. *Acceptance:* a new mode is selectable on a Sales Invoice and a receipt.

## 4. Functional requirements

### 4.1 Core ledger

- FR-GL-1: Double-entry only; every voucher balances in base currency, enforced by the database.
- FR-GL-2: Append-only; posted vouchers are reversed, never edited or deleted. The ledger is written only when a document is issued; drafts and approvals never touch it.
- FR-GL-3: One company per deployment, with branches; books in base currency only, with the post difference action (3.8). Code stays multi-tenant-ready.
- FR-GL-4: Every document carries exactly one business segment (hierarchy node), inherited by all its lines; every line carries an account and any dimensions. Customer, vendor, bank and tax ledgers are company-wide.
- FR-GL-7: The document's segment is the only segment. A line whose service, or any dimension value, belongs to a different segment is rejected, and the document is not saved. Dimensions that are not tied to a segment, such as Service Type, are allowed on any line. *Acceptance:* an FTL invoice with a line whose service sits under PTL is rejected; the same invoice with Service Type = E-Commerce Delivery on a line is accepted.
- FR-GL-5: Sub-ledgers post only through a ledger whose sub-ledger type matches; a posting to a ledger with a sub-ledger type must name a sub-ledger.
- FR-GL-6: Posting date validated against the company's period state. Posting into a Soft-closed period is allowed only to roles that hold that permission.

**Rules for all documents**
- Every document carries: number, date, branch, one business segment, dimensions, narration, status and creator.
- Statuses: Draft, Submitted (pending approval), Rejected, Issued or Posted, Reversed, Voided. A draft can be discarded; it has no number.
- No editing or deleting after issue or posting. A mistake is corrected by reversal or by a credit or debit note [FIN-16].
- **Void.** Only a role with the special Void permission can void an issued document. A void posts a full reversal on the void date, keeps the original number (shown as Voided) and is reported to the tax authority through the same pipeline as invoices.
- Backdating is allowed only into an Open period; Soft-closed periods need the close permission (4.11).
- Approval follows the approval rules in section 5 (by module, amount, account and node). Journal vouchers need approval by default. API clients carry roles like users, so an API client may be given a role that posts without approval [FIN-21].
- Tax, number format and decimals follow company and pack settings.

### 4.2 Billing engine and sales invoicing

- FR-BI-1: MVP billing is one-off invoices. Recurring (fees, rentals), instalment or milestone (real estate), progress billing with advances and retention (construction) and usage or metered billing are deferred to the next version after MVP.
- FR-BI-2: Sales invoice (goods), service invoice and abbreviated invoice, as the country pack allows. Abbreviated invoice is off for Sri Lanka by default [FIN-14].
- FR-BI-3: Removed (10 Dec 2026). No bulk invoicing by file or batch API. Invoices are created one per request, each idempotent by its key (7).
- FR-BI-4: Bill discounts and bill terms. No price lists or customer-specific prices: the user enters service, rate and quantity.
- FR-BI-5: Issued invoices are immutable; the PDF, the authority payload and its acknowledgement are stored and hashed.
- FR-BI-6: **Invoice with an attached journal.** One invoice request may carry an optional, separate journal (for example an expense or cost booked alongside the sale). The server creates the invoice and a linked Journal Voucher and posts both in one database transaction: either both are issued or neither is. Each gets its own gap-free number from its own series. The journal must balance on its own and follows the same segment, period and approval rules as any journal. Reversing or voiding the invoice does not reverse the journal automatically: it flags the linked journal for a user to decide whether to reverse it, and the flag stays on the journal until that decision is recorded. *Acceptance:* an invoice request with an unbalanced attached journal is rejected and no invoice number is used; reversing an invoice with a linked journal leaves the journal posted and marked for decision.

### 4.3 Returns, credit and debit notes

- FR-CN-1: Sales and service returns reference the original invoice and line, with a reason code. Partial (line-level) returns are allowed.
- FR-CN-2: Credit and debit notes for non-return adjustments, limited to the open balance unless approved.
- FR-CN-3: All reported to the tax authority through the same pipeline as invoices.

### 4.4 Purchases

- FR-PU-1: Purchase invoice, service purchase invoice, and their returns.
- FR-PU-2: Input tax captured per line; withholding computed at payment.
- FR-PU-3: Capitalisation flag on lines for the fixed-asset plug-in.

### 4.5 Customers and vendors

- FR-PA-1: Masters with tax IDs validated by the country pack, addresses, terms, credit limits, credit days, salesperson, hierarchy defaults. A credit limit warns the user when exceeded and never blocks the document.
- FR-PA-2: Changes to tax ID or bank details require approval and are logged.
- FR-PA-3: Statements, ageing and outstanding by party and salesperson.

### 4.6 Receipts and payments

- FR-RP-1: Receipts by cash, bank, cheque, card, wallet or gateway; matched to invoices (oldest first by default, user may change) or held on account as an advance.
- FR-RP-8: Post difference action on receipts and payments for exchange gains or losses and bank charges (3.8).
- FR-RP-2: Group receipts and group payments in one document.
- FR-RP-3: Post-dated cheques: record, deposit, clear, bounce, with a PDC register.
- FR-RP-4: Vendor payment runs with approval and bank-file export.
- FR-RP-5: Withholding deducted at payment or receipt, with certificate details.
- FR-RP-6: Receipts and payments post to the ledgers on their document date. Bank reconciliation (4.8) then matches them to the bank statement.
- FR-RP-7: A cash payment that would make the cash ledger negative is blocked with a clear warning.

### 4.6.1 Withholding (TDS in Nepal, WHT in Sri Lanka)

One withholding module for every country. The country pack supplies the label (TDS in the Nepal pack, WHT in the Sri Lanka pack), the withholding classes, rates, base, thresholds and certificate fields. Every rate, base, threshold, timing and certificate rule is **verify with local adviser** [OQ-1, P-7].

- FR-WH-1: Withholding classes come from the country pack (rate, base such as gross or net of VAT, threshold, effective dates). A vendor or customer may carry a default class; the user may change it on the document within their permission.
- FR-WH-2: Withholding is calculated at payment (we withhold from a vendor) or at receipt (a customer withholds from us), on the document date, and posts in the same voucher: Cr Withholding Payable with the vendor sub-ledger, or Dr Withholding Receivable with the customer sub-ledger (posting rules 9, 5, 10).
- FR-WH-3: Certificate details (number, date, amount, the counterparty's tax ID) are recorded on the payment or receipt; certificates we issue are printed in the pack's format.
- FR-WH-4: Remittance to the authority is a payment that lists the withheld items it covers, so Withholding Payable shows per vendor what was withheld and what was paid over [PR-16].
- FR-WH-5: Reports: withholding register by period, payable and receivable by vendor or customer (sub-ledger report), unremitted items, certificates issued and received.
- FR-WH-6: Certificates received from customers are used against our own tax by journal (Dr Income Tax Payable, or the ledger the accountant names, / Cr Withholding Receivable per customer).
- Open: withholding on advances and whether it is reversed with its payment [PR-10, PR-14].

### 4.7 Journal vouchers and contra entries

- FR-JV-1: Manual, reversing and allocation journals; templates. Recurring journals are deferred to the next version after MVP.
- FR-JV-2: Removed (10 Dec 2026). No journal bulk import. Opening balances load through onboarding import (FR-UT-1).
- FR-JV-3: Contra entries for cash-to-bank and bank-to-bank transfers.

### 4.8 Voucher types and accounting entries

| Document | Purpose | Key fields | Accounting entry | Rules and acceptance |
|---|---|---|---|---|
| Sales Invoice (S.I) | Bill a customer. Credit by default, Cash as an option | Invoice type (Credit or Cash), customer, business segment, services, quantity, rate, discount, taxes, due date, date of supply, mode of payment, external reference | Credit: Dr Customer. Cash: Dr Cash. Cr Sales (net), Cr Output VAT, Cr SSCL Payable when SSCL is on | Sri Lanka: Tax Invoice format (6.2.1). Only VAT-able lines go on a Tax Invoice; others go on a Non-Tax Invoice [FIN-5]. Corrected by Credit Note; voided only with the Void permission, as a full reversal reported to the authority. **Acceptance:** a credit invoice of 100 with VAT 18% and SSCL off posts Dr Customer 118, Cr Sales 100, Cr Output VAT 18 |
| Purchase Invoice (P.I) | Record a supplier bill for expenses or assets | Supplier, supplier invoice no., date, lines with expense or asset ledger, amount, taxes, capitalisation flag | Dr Expense or Asset (net), Dr Input VAT; SSCL as set on the tax code [FIN-3] / Cr Supplier | **Acceptance:** the same supplier invoice no. cannot be saved twice for the same supplier |
| Journal Voucher (J.V) | Adjust balances between ledgers | Business segment; ledger lines with debit, credit, sub-ledger and dimensions | As entered | Total debit equals total credit. **Acceptance:** an unbalanced voucher cannot be saved; an unapproved voucher does not appear in reports. Negative line amounts are allowed, as in the current system [FIN-22] |
| Debit Note (D.N) | Purchase return or adjustment against a Purchase Invoice | Supplier, reference invoice and line, reason code, quantity or amount, tax | Dr Supplier / Cr Expense or Asset, Cr Input VAT | Full or line-level. Limited to the open balance unless approved. Direct print |
| Credit Note (C.N) | Sales return or adjustment against a Sales or Service Invoice; corrects an invoice already sent to the authority | Customer, reference invoice and line, reason code, quantity or amount, tax | Dr Sales Returns, Dr Output VAT, Dr SSCL Payable / Cr Customer (or Cash) | Full or line-level. Sent to the authority when sync is on. Direct print |
| Bank Payment (B.P) | Pay suppliers or expenses from a bank account | Payment type (Cheque, Transfer, Digital Wallet, PDC), bank ledger, payee and sub-ledger, amount, cheque no. and date, bank name, invoice allocations, withholding, narration | Dr Payee / Cr Bank, Cr WHT Payable when withholding applies | Allocated to invoices, as an advance or on account. PDC follows the PDC register (FR-RP-3) |
| Cash Payment (C.P) | Pay suppliers or expenses in cash | As Bank Payment, with a cash ledger | Dr Payee / Cr Cash | Blocked if it would make cash negative (FR-RP-7) |
| Contra | Move money between cash and bank, or between banks | From account, to account, amount, reference | Dr To / Cr From | From and to must be different cash or bank ledgers [FIN-30] |
| Bank Receipt (B.R) | Receive customer payments into a bank account | Receipt type (Cheque, Transfer, Card, Wallet, Gateway, PDC), bank ledger, customer and sub-ledger, amount, cheque no. and date, bank name, invoice allocations, withholding, narration | Dr Bank, Dr WHT Receivable when withheld / Cr Customer | Matched to invoices oldest first by default, or held on account. **Acceptance:** a receipt of 118 allocated to a 118 invoice leaves that invoice with a zero balance in ageing |
| Cash Receipt (C.R) | Receive customer payments in cash | As Bank Receipt, with a cash ledger | Dr Cash / Cr Customer | As Bank Receipt |
| Cheque bounce | Reverse a deposited cheque that the bank returned | Original receipt, bounce date, reason, bank charges | Dr Customer / Cr Bank, Dr Bank Charges / Cr Bank | Reopens the invoices the receipt had cleared |

Printing: one print template per branch and language. Notifications by email and in-app (FR-NT-1).

### 4.9 Bank and gateway reconciliation

- FR-RC-1: Statement and settlement-file import (CSV, MT940, bank APIs where available) [OQ-5: which banks and formats for the client].
- FR-RC-2: Rule-based auto-matching, exceptions queue, manual match and unmatch.
- FR-RC-3: Gateway fees and taxes booked from settlement files; period finalisation.
- Screen: tabs All, Receipts, Payments, Unmatched. Each row shows date, type, description, party, reference (links to the document), bank, amount, status and Match action. Summary: book balance, statement balance and the difference, with reconciled and unmatched counts.

### 4.10 Ledgers, books and statements

- FR-RE-1: General ledger, sub-ledger report per ledger (balances and entries by sub-ledger, for example tax withheld by vendor), cash book, bank book, day book (summary and detail), aggregated ledgers.
- FR-RE-2: Trial balance, profit and loss, balance sheet and cash flow by branch, period, hierarchy node and dimension, in base currency.
- FR-RE-3: Drill-down from any figure to the voucher and source document.
- FR-RE-4: Sales reports by product, service and hierarchy node; net sales.
- FR-RE-5: Custom report builder on the reporting store, never the transaction database.
- Also: receivables and payables ageing (buckets configurable, for example 0-30, 31-60, 61-90, 90+ days), party statements and the PDC register.

| Report | Acceptance |
|---|---|
| Trial Balance | Total debit equals total credit. Sub-ledgers roll up to their control ledger |
| Balance Sheet | Assets equal liabilities plus equity |
| Ageing | Built from open invoices after allocation |

### 4.11 Tax reports and authority sync

- FR-TX-1: Tax books (item-wise and bill-wise), summaries (period and month-wise) and statutory annexes as defined by the country pack.
- FR-TX-2: Real-time submission to the authority where the pack requires it, with status, acknowledgement and manual re-sync. Submissions run as background jobs from the outbox (Graphile Worker), so an authority outage never blocks invoicing.

Connector settings (per company):

| Field | Type | Notes |
|---|---|---|
| Synchronize with tax authority | Checkbox | Turns the connector on for the company |
| Tax authority connector | Selection | From the country pack (RAMIS, CBMS) |
| Synchronization policy * | Selection, default Immediately | [OQ-4: other options, for example Scheduled or Manual] |
| Credentials * | As the connector needs (for example username and password, or JWT client) | Stored encrypted, never shown again |
| Server URL * | URL | Authority API address |
| Sync date | Date, editable | Date from which documents are sent. Not tied to the fiscal year |
| Other connector fields | Name and value pairs | For example API key or branch code |

### 4.12 Period close

- FR-PC-0: Close runs per monthly period (3.8). Soft close is limited to roles with the soft-close permission.
- FR-PC-1: Soft close with a checklist (unreconciled items, pending submissions, sub-ledger mismatches, suspense balance).
- FR-PC-2: Hard close with balance snapshot; reopening requires approval.
- FR-PC-3: Year-end close per the company calendar to retained earnings.

### 4.13 Dashboard, audit and utilities

- FR-DB-1: Dashboard of cash, receivables, payables, revenue and tax due, filtered by the user's data scope.
- FR-AU-1: Entry log (document history) and system log (configuration, logins, API clients); hash-chained and exportable. Configuration changes keep old and new values.
- FR-UT-1: Import of masters, opening balances and open items with validation reports.
- FR-UT-2: Ledger remap or merge only through an approved reclassification journal, history kept.
- FR-NT-1: Notifications by email and in-app for approvals, failed submissions and due items.

## 5. Roles, permissions and approvals

A permission is an **action** on a **module**, limited by a **data scope**. Roles bundle permissions; users and API clients get roles in the company.

| Part | Values |
|---|---|
| Action | View, Create, Edit draft, Submit, Approve, Issue / Post, Return / Reverse, Void (special permission), Discard draft, Post in soft-closed period, Print, Export, Configure |
| Data scope | All · Own entries · Selected branches · Selected nodes at any hierarchy level · Selected dimension values |

### Rules

- Access to a hierarchy node includes everything beneath it.
- Scope filters every screen, report, export, dashboard and API response alike.
- New hierarchy levels and nodes become scopes automatically.
- No self-approval (segregation of duties); approval chains by module, amount, account and node.
- Field-level restrictions for sensitive data such as bank details and cost prices.
- Default roles (editable): Tenant Admin, Accountant, Billing Executive, Cashier, AP Officer, Approver, Auditor (read-only), Viewer.

### Permissions by module

Every "view" permission can be limited to a scope, for example "view service invoices for Business Segment = FTL".

| Module | Permissions |
|---|---|
| Sales / service / abbreviated invoice | Create, approve and issue, return, void (special permission), view entries, print and export |
| Credit and debit notes | Create, approve, view |
| Customers | Create and edit, change tax ID or bank details (approval), set credit limit and terms, deactivate, view |
| Purchase / service purchase invoice | Create, approve, return, view |
| Vendors | Create and edit, change tax ID or bank details (approval), deactivate, view ledger |
| Receipts | Create and allocate, post difference, group receipt, manage post-dated cheques, reverse, view |
| Payments | Create, post difference, group payment or payment run, approve, reverse, view |
| Journal vouchers and contra | Create, approve, reverse, view |
| Bank reconciliation | Import statements, match and unmatch, finalise period, view |
| Ledgers and statements | View ledgers, books, trial balance, P&L, balance sheet; export |
| Period close | Soft close, post in soft-closed period, hard close, reopen (approval), year-end close |
| Party, sales and tax reports | View, export, send party statements, export tax returns |
| Tax authority sync | View status, retry failed submissions, configure credentials |
| Business hierarchy | Define levels, create and deactivate nodes (posted nodes are never moved), map GLs |
| Chart of accounts | View, create groups and ledgers, set flags, move ledger (approval across natures), deactivate, import template, export |
| Services and items | Create and edit, map GLs, set tax category, default rate and deferral flag |
| Finance setup | Fiscal years, payment modes, tax masters, numbering series, bill terms, dimensions |
| Controls | Approval rules, credit limits (warning only) |
| Users and security | Users, roles and scopes, API clients and webhooks, devices and sessions |
| Audit | View entry log and system log, export audit trail |
| Data import and maintenance | Import masters and balances, view import history, ledger remap (approval) |

## 6. Country packs

A country pack is a versioned bundle of configuration and one connector; the core contains no country logic. A deployment pins a pack version, and rule changes ship as new versions with effective dates.

### 6.1 Pack components

| Component | Contents |
|---|---|
| Tax rules | Tax types, rates, categories, thresholds, withholding, rounding |
| Document types | Allowed types, mandatory fields, formats, validations |
| Numbering | Series patterns and reset rules |
| Locale | Fiscal calendar, languages, currency, tax ID formats |
| Templates | Invoice and note layouts; industry chart-of-accounts templates |
| Connector | Tax-authority submission (API or network), or none |
| Reports | Tax books, returns and statutory annexes |

### 6.2 Sri Lanka pack (first)

| Requirement | Rule | Status |
|---|---|---|
| Invoice format | Prescribed tax invoice format binding on all VAT-registered persons from **1 Oct 2026** | Verified ([Gazette 2500/106](https://www.ird.gov.lk/en/publications/Gazette_Documents/2026_2500_106_E.pdf)). 2500/106 is the latest gazette: it moved the start date from 1 July 2026, set by Gazette 2481/22 |
| Invoice fields | "TAX INVOICE" title; supplier and purchaser nine-digit TIN, name, address; invoice date and date of supply; LKR values | From the gazette via secondary summary ([Gazette 2481/22](https://www.ird.gov.lk/en/publications/Gazette_Documents/2026_2481-22_E.pdf)) |
| Numbering | YYMMM_QQQQ_XXXXX, no spaces, up to 40 characters | Secondary ([Circular SEC/2026/E/03](https://www.ird.gov.lk/en/publications/Circulars_Circulars/SEC_2026_E_03_E.pdf)) |
| Real-time reporting | RAMIS Web API (JWT auth); records cannot be amended; corrections by credit or debit note | Secondary ([IRD notice](https://www.ird.gov.lk/en/Lists/Latest%20News%20%20Notices/Attachments/781/PN_VAT_2026-03_E.pdf)) |
| Taxes | VAT, SSCL, withholding tax | Rates and rules to confirm with a local adviser [OQ-1] |
| Languages | English, Sinhala, Tamil templates | Product decision |

#### 6.2.1 Sri Lanka Tax Invoice layout

The layout was set by Gazette 2481/22, which replaced the optional format of Gazette 2463/05. Gazette 2500/106 makes it binding from 1 Oct 2026. The supplier may add columns, rows, a logo and extra information, as long as these items are kept [FIN-8].

| Element | Requirement | Required |
|---|---|---|
| Title | "TAX INVOICE", bold or highlighted, in a prominent place | Yes |
| Supplier | TIN (9 digits), name and address as on the VAT registration certificate, top left. Telephone optional | Yes |
| Purchaser | TIN (9 digits), name and address, top right or below the supplier. Telephone optional | Yes [OQ-2: buyer with no TIN] |
| Invoice serial number | `YYMMM_QQQQ_XXXXX`. YY: last two digits of the year. MMM: month in capitals. QQQQ: branch code, 1 to 15 characters. XXXXX: numbers only. No spaces, at most 40 characters. Example: `26OCT_BR03_1` | Yes |
| Date of invoice | MM/DD/YYYY | Yes |
| Date of supply | MM/DD/YYYY | Yes |
| Place of supply | Where delivery starts, if different from where the invoice is issued | Optional |
| Lines | Reference (optional), description, quantity, unit price, amount excluding VAT | Yes |
| Totals | Total value of supply excluding VAT, VAT amount, total including VAT. In LKR to 2 decimals | Yes |
| Amount in words | Total in words | Optional |
| Mode of payment | Cash, bank transfer, cheque, card, mobile or online payment, or the expected mode | Optional |
| Content | Only VAT-able goods or services. Anything else goes on a Non-Tax Invoice | Yes |

SSCL is not mentioned in the gazette format [OQ-2: separate SSCL line, included in the value of supply, or not shown?].

### 6.3 Nepal pack (second)

| Requirement | Rule | Status |
|---|---|---|
| E-billing scope | CBMS integration mandatory above Rs 200 million turnover (sources conflict; confirm with IRD) | Secondary ([Ratopati](https://english.ratopati.com/story/59617/businesses-with-transactions-exceeding-rs-200-million-must-now-issue-mandatory-electronic-bills)) |
| Software | IRD enlistment of billing software, including CBMS integration testing | Secondary |
| Invoice types | Tax invoice and abbreviated tax invoice; PAN of seller and buyer | [VAT Rules 2053](https://ird.gov.np/public/pdf/1670853212.pdf) |
| Taxes | VAT 13%; TDS under the Income Tax Act | [VAT Act 2052](https://www.ird.gov.np/public/pdf/1140227555.pdf); TDS rates to confirm |
| Calendar | Bikram Sambat; fiscal year from 1 Shrawan | To confirm |
| Immutability | No edit or delete after issue; credit note with reason | Secondary |
| Reports | VAT book, VAT summary, Annex-13, materialised sales view if required by IRD | To confirm |

### 6.4 Adding any country

1. Tax rules: taxes, rates, categories, thresholds, withholding.
2. Documents: invoice types, mandatory fields, numbering, layouts.
3. Locale: calendar, languages, currency, tax ID validation.
4. Connector: the authority's API, a network through a service provider, or none.
5. Templates and reports: tax returns, statutory annexes, industry charts.

Typical effort: 2–4 months for a small squad, depending mostly on the connector.

## 7. Extensibility and integrations

Every capability of the product is a public API capability; plug-ins never touch the database.

| Mechanism | What it allows |
|---|---|
| Public REST API (OpenAPI 3, versioned) | Full create, read and action access to masters, documents, ledgers and reports |
| Posting API with posting rules | Plug-ins send business events (goods received, depreciation run, trip completed); tenant-configured rules turn them into balanced vouchers |
| Events and webhooks | Invoice issued, payment received, period closed and others; HMAC-signed, retried, replayable for 30 days |
| Custom fields and objects | Tenant-defined data on any document or master |
| Extension hooks | Validate or enrich a document before posting, in a sandbox with time and memory limits |
| Embedded UI extensions | Partner screens and actions inside the product |
| Developer kit | SDKs, sandbox tenants, developer portal |

### Rules

- API clients authenticate with OAuth 2.0 and carry roles and scopes like users.
- Every write carries an idempotency key.
- API versions stay supported for at least 18 months after deprecation.

### Standard integrations

| System | Direction | Method |
|---|---|---|
| Banks | Both | Statement import, payment files, bank APIs where available |
| Payment gateways and QR | In | Settlement files or APIs |
| Tax authorities | Out | Country-pack connectors (RAMIS, CBMS) |
| Identity providers | In | OIDC or SAML single sign-on |
| BI and data warehouses | Out | Change-data capture and export APIs |

### Plug-in modules (outside the core)

| Plug-in | Touchpoints with the core | Typical integration effort |
|---|---|---|
| Fixed asset management | Capitalisation from purchases; depreciation, disposal, transfer and revaluation through the posting API | 3–5 weeks |
| Line haul and fleet | Trip billing through the invoice API; fuel, tolls and hire as purchases; driver advances as a sub-ledger; vehicle and route as dimensions | 5–8 weeks |
| Inventory | Stock valuation and cost of goods through the posting API; landed cost as current-period adjustments | 6–10 weeks |
| POS and e-commerce | Invoices through the API; offline numbering blocks per device | 4–8 weeks |

Efforts assume the plug-in system exists and the core's APIs are in place.

## 8. Non-functional requirements

### 8.1 Capacity targets (per large tenant)

Assumptions: 4 ledger lines per journal and invoice, 2 per receipt or payment, 3 per other document; 80% of traffic in a 10-hour business day; peak = 10× business-hour average.

| Item | Target |
|---|---|
| Documents per day | 150,000 (70k journals, 20k invoices, 20k receipts, 20k payments, 20k other) |
| Ledger lines per day | 500,000 (about 183 million a year) |
| Peak load | 33 documents/s and 110 lines/s |
| API burst | 500 documents/s and 2,000 lines/s for 10 minutes |
| API reads at peak | about 330 requests/s |
| Database growth | about 300 GB a year; about 2 TB over 7 years |
| Object storage | about 510 GB a year of PDFs and authority payloads |

### 8.2 Service levels

| Area | Requirement |
|---|---|
| Latency | Posting p95 ≤ 300 ms; invoice issue p95 ≤ 500 ms excluding authority round trip; API reads p95 ≤ 200 ms |
| Availability | 99.9% monthly |
| Durability | RPO ≤ 5 minutes; RTO ≤ 1 hour (zone), ≤ 4 hours (region) |
| Correctness | Continuous invariant checks; any imbalance pages on-call |
| Isolation | Automated cross-tenant tests on every release |

### 8.3 Security

- Encryption in transit and at rest; per-tenant keys for documents.
- SSO with MFA for users; OAuth 2.0 scopes for API clients.
- Field-level encryption for bank details and third-party credentials; approval for any bank-detail change.
- Least-privilege access, quarterly access reviews, annual penetration test, path to ISO 27001 or SOC 2.

### 8.4 Audit and retention

- Hash-chained, append-only audit log per tenant.
- Invoice PDFs, authority payloads and daily anchor hashes in write-once storage for the retention period.
- Retention configurable per country pack (for example 6 years for Nepal VAT records, to confirm) [OQ-6].
- Data protection: Sri Lanka Personal Data Protection Act No. 9 of 2022, which parts are in force and what they require [OQ-6].

### 8.5 Localisation and accessibility

- Unicode throughout; English, Sinhala, Tamil and Nepali output; right-to-left ready.
- Multiple calendars and number formats per tenant.
- Web app meets WCAG 2.1 AA.

## 9. Architecture and tech stack

The stack is chosen so that a team of 2 to 5 TypeScript, React and Flutter engineers can build and run it (see the Technical Plan). At the targets in section 8, peak load is about 110 ledger lines a second, which one PostgreSQL server handles with large headroom. The first release is a NestJS modular monolith; there is no Go, Kafka, Debezium, Temporal, Kubernetes, gRPC or microservices.

*The reference architecture is in the Technical Plan.*

Every channel, including our own app, uses the same public API. A voucher and its outbox row commit in one PostgreSQL transaction; Graphile Worker jobs then run tax submissions, webhooks, PDFs and summary tables, so an authority outage never blocks invoicing.

### 9.1 Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language and runtime | TypeScript on Node.js (LTS), strict mode | The team's existing skill; one language for backend and workers |
| Backend | NestJS modular monolith: one module per bounded context, one deployable | Module boundaries without the cost of microservices |
| Ledger integrity | PostgreSQL constraints, triggers and functions | Balancing, immutability and gap-free numbering enforced where the data lives |
| Database | PostgreSQL (managed where the host offers it) | Row locks, partitioning, row-level security ready for multi-tenant later |
| Data access | Kysely (typed SQL) plus SQL migrations | Ledger code needs explicit locking and raw SQL |
| Money | `NUMERIC(20,8)`; decimal.js; amounts as strings in JSON | No floating point anywhere; server rounds before posting |
| Background jobs and outbox | Graphile Worker (jobs stored in PostgreSQL) | Outbox in the same transaction as the voucher; no broker to run |
| Cache | None at first; Valkey / Redis later if needed | Added only on demand |
| APIs | REST + OpenAPI 3 | One public contract for our app and partners |
| Identity | Keycloak (OIDC, OAuth 2.0, SAML, MFA) | SSO and API clients under one role model |
| Web app | React + TypeScript (Vite), virtualised data grid | Smooth with large ledgers and reports |
| Mobile | Flutter, after the pilot | One codebase for iOS and Android |
| PDFs | Gotenberg container with Noto fonts | Correct Sinhala, Tamil and Devanagari rendering |
| Reporting | PostgreSQL read replica and summary tables | Enough for the section 8 targets |
| Infrastructure | Docker images; Terraform module per customer deployment | One deployment per customer, same release everywhere |
| Observability | OpenTelemetry, Grafana, Sentry | Metrics and traces per deployment |
| Testing | Property-based tests for ledger invariants; Testcontainers with real PostgreSQL; k6 load tests at 2× targets | Proves the books always balance under load |

Deferred beyond the first release, and added only when a measured need appears: extension-hook sandbox, ClickHouse, OpenSearch, Kubernetes.

### 9.2 Data design essentials

- voucher_line partitioned by month; tenant_id leads every key and index, even though each deployment holds one company.
- Money as `NUMERIC(20,8)`, never floating point or integer minor units; amounts posted to the ledger are already rounded to currency precision by the server.
- Idempotency key unique per tenant and client on every write.
- Period balances maintained by Graphile Worker jobs in micro-batches, so busy accounts never become lock hot-spots; a nightly job proves lines equal balances.
- Hash-chained audit log; documents and payloads in write-once object storage.

### 9.3 Mapping to the existing schema

The starting schema is `accounting_db_schema.txt` (PostgreSQL, 28 tables). It was written for the single-client beta, so it needs these changes to meet this PRD [OQ-8]:

| Area | Existing tables | Change needed |
|---|---|---|
| Tenancy | `company`, `company_setting`, `business_unit`, `fiscal_year`, `app_user` | Add `tenant_id` to lead every key so the code stays multi-tenant-ready; one company per deployment. Split `business_unit` into the branch master and a hierarchy (`hierarchy_level`, `hierarchy_node`); add dimensions. Add `fiscal_period` with Open, Soft-closed and Closed states |
| Accounts | `ledger_group`, `ledger`, `sub_ledger` | Add the ledger flags (control, cash, bank, manual posting, contra) and protected system ledgers |
| Tax | `tax_code`, `tax_rate` | Add tax category, party rules, application point (invoice or payment), compound flag and thresholds |
| Services | `service_type`, `service`, `service_type_tax`, `service_tax` | Add sales-return and purchase GLs, unit and the deferral flag. `service_type` needs a `description` |
| Configuration | `bill_term`, `bill_term_sequence`, `payment_mode`, `number_series` | Number series keyed by branch, fiscal year and document type. Payment mode needs a logo field |
| Documents and ledger | `voucher`, `voucher_item`, `voucher_term`, `ledger_entry` | Keep money as `NUMERIC(20,8)`; add one business segment per voucher and dimensions per line; partition by month; add outbox and idempotency key. Statuses as in 4.1, including Voided. Make the supplier invoice uniqueness a partial index on purchase invoices |
| Allocation and cheques | None | New tables for receipt and payment allocation to invoices, advances, the PDC register and cheque bounces |
| Reconciliation | `bank_statement`, `bank_statement_line` | Add match rules, match records and period finalisation |
| Tax authority | `tax_authority_connector`, `tax_sync_log` | Store payload, acknowledgement and hash per submission |
| Access and audit | `entry_log`, `settings_change_log` | Add roles, permissions, scopes, approval rules and API clients; hash-chain the logs |
| Posting rules | None | New posting rules table for the posting API (7) [OQ-7] |

### 9.4 Scaling path

| Limit | Roughly when | Next step |
|---|---|---|
| Single primary writes | Far above the section 8 targets | Larger instance; each customer already has its own database |
| Reporting on hot data | Above ~2 TB or slow reports | Summary tables, then ClickHouse; archive closed years |
| Gap-free series contention | Above ~100 invoices/s per series | More series per branch or device, where the pack allows |
| Operating many deployments | Past about 20 customers | Review container orchestration (k3s or Kubernetes) |

## 10. Deployment and tenancy

One codebase, deployed once per customer. Each deployment has its own app containers, database and storage, and holds one company with any number of branches. Under the technology transfer agreement we host and operate the Sri Lanka pilot deployment.

- The code stays multi-tenant-ready: every table carries `tenant_id`, so a pooled mode later is a configuration and operations change, not a rewrite.
- Every deployment runs the same release, rolled out by one pipeline.
- Hosting region and data residency are decided per customer; the Terraform module supports any region.

## 11. Onboarding and data migration

- **Guided setup**: country, industry, company and branches, hierarchy template, chart-of-accounts template, taxes, numbering, first users. A small business completes it in under one day.
- **Import templates**: chart of accounts, hierarchy, services, customers, vendors, opening balances by ledger and dimension, open receivables and payables at document level.
- **History**: optional read-only import of 1–2 years for comparatives.
- **Closed years on migration**: fiscal years that were already closed before migration are loaded with all their periods Closed and locked. They cannot be reopened in the product; a correction goes into the first open period.
- **Validation**: every import is validated as a whole, with a row-level error report, before anything posts.
- **Parallel run**: at least one full month reconciled to the legacy system before switch-off.
- **Partners**: a partner console for managing many client deployments is a later feature.

## 12. Release plan

Aligned with the Technical Plan (sections 13 and 14). The Sri Lanka pilot can go live about 13 to 17 months from the start of Phase 0; Nepal follows 3 to 4 months after the pilot gate. Estimates have low-to-medium confidence until the RAMIS specification and the pilot's must-haves are known.

| Phase | Duration | Scope | Exit criteria |
|---|---|---|---|
| 0. Discovery | 6–8 weeks | Sri Lanka rules confirmed with a local adviser; written IRD answer on RAMIS access for many taxpayers; part-time accountant engaged; Sinhala and Tamil PDF prototype; pilot must-haves agreed | Sri Lanka pack scope signed off by a local adviser; accountant signs off the posting rules |
| 1. MVP + Sri Lanka pack | 11–15 months with 4 engineers (about 45–62 person-months); about double with 2 engineers | Ledger, sales, purchases, receipts and payments, journals, core reports, Sri Lanka pack and RAMIS connector, monthly period close, public REST API v1 and onboarding import | All FRs in scope pass automated tests; load test at 2× the section 8 targets; an accountant processes and closes one month of real transactions |
| Pilot go-live | At the end of Phase 1 | Hosted pilot deployment under the technology transfer agreement | One full month run in parallel with the customer's current books, reconciled to the cent; RAMIS submissions accepted |
| 2. After pilot (next version after MVP) | Set at the pilot gate | Recurring, instalment or milestone, progress and usage billing; recurring journals; webhooks, developer portal, payment runs and bank files, MT940 and bank APIs, gateway settlement, Flutter app for approvals, dashboards and receipts | Pilot customer closing months in the product |
| 3. Nepal pack | 3–4 months after the pilot gate | Nepal pack and CBMS connector; IRD software enlistment | Enlistment granted; one Nepali customer live |
| 4. Later | Each item scoped on its own | Extension hooks and embedded UI; plug-ins such as fixed assets; further country packs | Each pack signed off by a local adviser |

Not in the estimate: Phase 0, the Nepal pack, the mobile app and data migration. Each phase starts only when the previous phase meets its exit criteria.

## 13. Success metrics

| Metric | Target |
|---|---|
| Ledger integrity incidents | 0 |
| Time to onboard a small business | ≤ 1 day, without services help |
| Share of invoices created by API or bulk | Tracked per tenant |
| Tax-authority acknowledgement rate | ≥ 99.9% within 1 hour |
| Reconciliation auto-match rate | ≥ 90% |
| Days to close a month | ≤ 5 working days |
| Post-close adjustments | Falling month on month |
| API error rate (5xx) | < 0.1% |
| Partner extensions live | 1 by end of pilot, growing each quarter |
| Tenant retention | Tracked from launch |

## 14. Risks, assumptions and open questions

### 14.1 Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Configurability makes onboarding slow | High | Opinionated industry and country templates; onboarding time tracked as a KPI |
| Ledger error found at a customer audit | High | Database-enforced rules, invariant checks, external accounting review before launch |
| Tax rules change during build | Medium | Versioned packs with effective dates |
| Cross-tenant data exposure | Very high | Row-level security, isolation tests in CI, penetration testing |
| Partner extensions harm data or performance | High | Posting API only, sandboxed hooks, quotas |
| Authority connector outages | Medium | Outbox, retries, reconciliation, circuit breakers |
| Weak differentiation against global accounting tools | High | Lead with local compliance, industry billing models and the ERP-builder API |

### 14.2 Assumptions

- Customers are businesses of any industry and size, each on its own hosted deployment.
- Sri Lanka launches first; Nepal follows with low-to-medium effort; further countries are packs.
- Plug-in modules (inventory, fleet, fixed assets, POS) are built separately on the public APIs.
- Hosting and data residency are decided per customer later.

### 14.3 Open questions

| ID | Question | Affects | Owner | Was |
|---|---|---|---|---|
| OQ-1 | Sri Lanka SSCL and withholding-tax rules and rates, including the VAT and SSCL order (SSCL on 100 or on 118, or VAT on an amount including SSCL) | 3.7, 6.2 | Local adviser | Core; OPEN-1; FIN-1 |
| OQ-2 | Sri Lanka Tax Invoice: what prints when the buyer has no TIN, and is it still a Tax Invoice? Does SSCL show as its own line, inside the value of supply, or not at all? | 6.2.1 | Local chartered accountant | OPEN-2; FIN-9, FIN-10 |
| OQ-3 | Restart cycle for Sri Lanka invoice numbers: monthly, calendar year or fiscal year | 3.8 | Finance lead | OPEN-3; FIN-12 |
| OQ-4 | RAMIS: whether one SaaS vendor can hold RAMIS API access on behalf of many taxpayers, and the sync policy options (immediate, scheduled, manual) | 4.11, 6.2 | Product owner, IRD | Core; OPEN-4 (narrowed: outage handling is settled by the outbox) |
| OQ-5 | Bank statement import for the first client: which banks and file formats | 4.9 | Finance lead | OPEN-7 (narrowed: matching is rule-based and entries post on document date) |
| OQ-6 | Sri Lanka record-retention period, language rules for invoices, and data protection requirements (PDPA No. 9 of 2022) | 8.4 | Local lawyer | Core; OPEN-9 |
| OQ-7 | Posting rules: which ledgers each document type debits and credits, per Bill Term, written as the posting rules table. Draft for accountant review: `docs/posting-rules.md` | 7, 9.3 | Product owner | OPEN-13 |
| OQ-8 | Schema migration: confirm the changes in 9.3 and whether the beta schema is migrated or replaced | 9.3 | Product owner, tech lead | New |
| OQ-9 | Settings to confirm: system defaults, Excise number, and business-wise versus branch-wise customer | 3.2, 3.3 | Product owner | OPEN-12 |
| OQ-10 | Closed: books are in base currency only, so no exchange rates are stored for posting | 3.8 | - | New |
| OQ-11 | Nepal mandatory e-billing threshold (sources show Rs 200 million and Rs 100 million) | 6.3 | Product owner, IRD Nepal | Core |
| OQ-12 | Nepal IRD rules for cloud-hosted billing software and offline (POS) invoicing | 6.3 | Product owner | Core |
| OQ-13 | Whether Nepal requires a materialised sales view for IRD access | 6.3 | Product owner | Core |

**Closed by Core's decisions:** OPEN-6 (Bikram Sambat comes with the Nepal pack), OPEN-8 (year-end close goes to retained earnings, and hard close locks the period), OPEN-10 (Trial Balance, Profit and Loss and Balance Sheet are in Phase 1). Also FIN-18 (partial returns allowed), FIN-23 (period close), FIN-25, FIN-26 and FIN-27 (receipts post on document date and are allocated to invoices), FIN-28 (cheque bounce), FIN-31 (statement versus book difference shown), FIN-36 (dimensions in scope) and FIN-45 (full roles). FIN-38 is settled by the platform decision: books in base currency only, with a post difference action.

**Finance checks that still have only a working answer:** FIN-2, FIN-3, FIN-4, FIN-5, FIN-6, FIN-7, FIN-8, FIN-11, FIN-14, FIN-16, FIN-21, FIN-22, FIN-30, FIN-39, FIN-42 (client fiscal year start), FIN-46 (audit depth).

## 15. Compliance checklist

| Item | Country | Status | Notes |
|---|---|---|---|
| Tax Invoice format | Sri Lanka | [ ] | Layout per Gazette 2481/22, binding from 1 Oct 2026 per Gazette 2500/106. See 6.2.1 |
| TIN validation (9 digits) | Sri Lanka | [ ] | |
| SSCL rate, base and invoice display | Sri Lanka | [ ] | [OQ-1], [OQ-2] |
| Non-VAT items kept off the Tax Invoice | Sri Lanka | [ ] | Use a Non-Tax Invoice |
| RAMIS e-invoicing Web API | Sri Lanka | [ ] | Phase 2. Request specification from IRD [OQ-4] |
| SLFRS-aligned financial statements | Sri Lanka | [ ] | With the reports in 4.10 |
| Sinhala and Tamil templates | Sri Lanka | [ ] | 8.5 |
| CBMS, IRD enlistment, Bikram Sambat | Nepal | [ ] | Phase 3 |
| Review by local chartered accountant | Both | [ ] | Must cover [OQ-1], [OQ-2] and the finance checks |
| Review by local lawyer | Both | [ ] | Record retention and data protection [OQ-6] |

## 16. Sources

Compliance facts checked on 7 Dec 2026. The invoice format date was rechecked on 10 Dec 2026.

- [Sri Lanka Gazette 2481/22](https://www.ird.gov.lk/en/publications/Gazette_Documents/2026_2481-22_E.pdf) and [Gazette 2500/106](https://www.ird.gov.lk/en/publications/Gazette_Documents/2026_2500_106_E.pdf) (IRD Sri Lanka)
- [KPMG: Sri Lanka postpones the revised VAT invoice format](https://kpmg.com/us/en/taxnewsflash/news/2026/08/tnf-sri-lanka-postponement-of-revised-vat-invoice-format.html) (August 2026; start date moved to 1 Oct 2026)
- [IRD Sri Lanka notice SEC/PN/VAT/2026-03](https://www.ird.gov.lk/en/Lists/Latest%20News%20%20Notices/Attachments/781/PN_VAT_2026-03_E.pdf) and [Circular SEC/2026/E/03](https://www.ird.gov.lk/en/publications/Circulars_Circulars/SEC_2026_E_03_E.pdf)
- [Nepal VAT Act 2052](https://www.ird.gov.np/public/pdf/1140227555.pdf) and [VAT Rules 2053](https://ird.gov.np/public/pdf/1670853212.pdf) (IRD Nepal)
- [Ratopati: Nepal e-billing threshold](https://english.ratopati.com/story/59617/businesses-with-transactions-exceeding-rs-200-million-must-now-issue-mandatory-electronic-bills)
- [LookupTax: Sri Lanka National e-Invoicing System](https://www.lookuptax.com/docs/einvoicing/national-einvoicing-system-sri-lanka)

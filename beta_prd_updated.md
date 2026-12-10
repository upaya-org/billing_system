# Product Requirements Document: Configurable Accounting and Billing System (Sri Lanka Beta)

| | |
|---|---|
| Version | Updated draft, 10 Dec 2026 | 
| Replaces | `beta_prd_final.md` |
| Consolidates | `beta_prd_final.md`, `beta_prd_decision_log.md` (Rounds 0 to 9), `beta_prd_finance_review.txt` and `beta_prd_finance_review_explained.txt` (items 1 to 50), `accounting_db_schema.txt` |
| Word copy | `beta_prd_v2.docx` is an earlier Word draft. It does not yet contain the changes below |
| Status | Draft for finance review. Nothing here is signed off |

**How to read this document.** Decisions already made are written as requirements. Anything still undecided is marked **[OPEN-n]** and listed in full under [Open Questions](#open-questions). Items that finance has been asked to check, but that already have a working answer, are marked **[FIN-n]**, where n is the item number in `beta_prd_finance_review.txt`. No open item has been answered by guesswork in this version.

### What changed from `beta_prd_final.md`

1. Every open item from the decision log and every [OPEN] item from the finance review is now in one numbered Open Questions table, with an owner and the PRD section it affects.
2. The VAT and SSCL order now shows both possible calculations side by side, because the finance review flagged that Sri Lankan practice may be SSCL first, then VAT.
3. Decisions that were in the decision log but missing from the PRD were added: the cash-negative check uses the reconciled cash balance, one print template per Business Unit, direct print for notes, no SMS, journal approval flow, and the PDC report.
4. Finance review checks that are not yet open questions but need a finance answer (SSCL on purchases, SSCL removal rights, bounced cheques, reconciliation statement, audit depth, period cut-off) are flagged at the requirement they affect.
5. A Data Model section maps each module to the tables in `accounting_db_schema.txt`, and lists where the schema and the PRD still differ.
6. Inconsistencies fixed: the Phase 2 report list now matches the Reports table (Day Book added to the table), the reconciliation item "Bank Payment" is renamed "Reconcile Pending Vouchers" so it is not confused with the Bank Payment voucher, and the tax authority sync is consistently Phase 2.

---

## 1. Design Principle

This system is a complete accounting software, configurable for use in any country. Each client sets it up to match their own country's rules and their own use case. Tax rates, number formats, decimal places, currency, calendar, fiscal year, tax identifiers and printed wording are configuration, never fixed in code. A new country or a rule change requires a settings change, not a software release. Display settings never alter stored data.

**Third-party integration.** The system connects to any third-party API (for example tax authority e-billing, payment gateways, banks, SMS). Integration settings are held per company and credentials are stored encrypted. The API documentation for each integration goes in the table below.

| Integration | Purpose | API documentation | Phase | Status |
|---|---|---|---|---|
| Sri Lanka Inland Revenue Department (IRD) RAMIS Web API | Tax authority invoice reporting | [To be added] | 2 | [OPEN-4] |
| Nepal Central Billing Monitoring System (CBMS) | Tax authority invoice reporting | [To be added] | 3 | Later release |
| [ ] | [ ] | [To be added] | [ ] | [ ] |

**Other principles.** Every change is audited. Posted records are reversed, never deleted. Access is role-based. One system serves multiple companies and branches. The system is in English throughout.

**Rollout.** The first release is for a Sri Lankan client. Small Nepali vendors follow after release. Moving the system from one country to another is a settings change only: currency, calendar, tax, number format, tax identifier, printed templates and tax authority connection. No code change and no new release.

**Reference system.** Where this PRD says "as in the current system", it means the accounting system the client team uses today, which is live in Nepal. Its Nepal-specific values (13% VAT, Bikram Sambat dates, NPR, PAN, CBMS) are examples only and are not defaults for the Sri Lanka beta.

## 2. Module Map

| Module | Items |
|---|---|
| Financial Masters | Chart of Accounts, Ledger Class / Group, Sub-ledger, Business Unit (Branch), Tax |
| Common Masters | Service Type, Services |
| Configuration | Localization, Tax, Decimal Settings, Amount-in-words and Number Format, Indexing and Rounding, Bill Terms, Payment Modes |
| Transactions | Sales Invoice, Purchase Invoice, Journal Voucher, Debit Note, Credit Note, Bank Payment, Cash Payment, Contra Voucher, Bank Receipt, Cash Receipt |
| Reconciliation | Bank Reconciliation, Reconcile Pending Vouchers |
| Reports (Phase 2) | Day Book, Trial Balance, Profit and Loss Statement, Balance Sheet, Receivables and Payables Aging, PDC report, SLFRS statements |

**Build order:** Configuration, Masters, Transactions, Reconciliation, then Reports in Phase 2. Masters depend on Configuration, Transactions on Masters, and Reconciliation on Transactions.

**Out of scope for the beta:** Inventory, Point of Sales, Order Fulfillment, Landed Cost, Payment Gateway, Notifications, eCommerce, Sales Persons, Group Receipt, QR Report, Linked Device, Import Archive, multi-currency, units of measure and unit conversion, and Dimensions (Project, Business Segment, Department, Segment-Branch, Service Type, Others) with the customer and vendor field switches. Dimensions are revisited after the beta. [FIN-36: does finance need cost centre or department reporting at launch?]

## 3. Localization and Configuration

### 3.1 Configuration levels

**No country presets.** Every setting starts from a neutral system default and the client edits it to match their own country's rules.

| Level | Examples |
|---|---|
| System | Date and time format, calendar, decimal precision, base currency, supported number systems, service types |
| Company | Company details, fiscal year, tax registration and tax rates, number format, branches, ledger setup, tax authority synchronization |
| Business Unit | Tax registration number, address, invoice template, number series |
| User | Date display |

### 3.2 System settings

Set once for the whole system. * means mandatory. Defaults are taken from the current system and can be edited. [OPEN-12: confirm defaults.]

| Setting | Default | Example |
|---|---|---|
| Date format * | DD MMM YYYY | 08 Dec 2026 |
| Print date format | Set per document template; can differ from the screen | MM/DD/YYYY on the Sri Lanka Tax Invoice |
| Time format * | 12 hour | 01:45 PM |
| Calendar * | AD (Gregorian). Other calendars such as Bikram Sambat (BS) selectable [OPEN-6] | - |
| Decimal precision: Quantity | 0 | 10 |
| Decimal precision: Rate | 2 | 199.12 |
| Decimal precision: Amount | 2 | 599.12 |
| Currency * | Set per client (LKR for the Sri Lanka rollout) | - |
| Service types | List of text entries added by the client | Sales, Fuel Surcharge |

### 3.3 Tax configuration

Each tax code has an editable name, type (VAT, SSCL, withholding, other), rate, effective-from date, calculation order, printed label and linked input and output ledgers. The calculation order is set in Bill Terms (section 5).

**Rates.** A rate change is a new row with a new effective date. Posted documents keep the rate they were created with. Companies in the same system can run different rates at the same time.

**Pricing.** Prices can be entered including or excluding tax, chosen per invoice line. Example: 118 entered "including VAT" at 18% is revenue 100 plus VAT 18. Exempt and zero-rated treatment is supported. An invoice that carries no tax is clearly marked and printed as a **Non-Tax Invoice**. [FIN-4: is "Non-Tax Invoice" the correct title?]

**SSCL switch.** SSCL is switched on or off per company in the Tax master. Once on, it applies to every new entry or bill, on sales and on purchases. It can be removed from a single invoice; removing it removes only SSCL and VAT stays. [FIN-2: who may remove SSCL from an invoice, and when is that allowed?] [FIN-3: is SSCL paid on purchases a cost or recoverable, and which ledger does it post to?]

**Who edits tax codes.** Only the [Tax admin] permission can edit tax codes. In the beta this maps to super_admin and admin users (section 9). Every change is logged with user, date, old value and new value. [FIN-6: who in finance owns rate changes?]

**VAT and SSCL order [OPEN-1].** The product team's answer is VAT first, then SSCL. The finance review flagged that Sri Lankan practice may be the reverse. Both are shown below with an illustrative SSCL rate of 2.5% (the real rate is also to be confirmed):

| Method | Item | First tax | Subtotal | Second tax | Total | VAT reported |
|---|---|---|---|---|---|---|
| A. VAT first (current answer) | 100.00 | VAT 18% = 18.00 | 118.00 | SSCL 2.5% on 118 = 2.95 | 120.95 | 18.00 |
| B. SSCL first (possible law) | 100.00 | SSCL 2.5% = 2.50 | 102.50 | VAT 18% on 102.50 = 18.45 | 120.95 | 18.45 |

The totals match but the VAT reported to IRD differs, so this must be confirmed with a local chartered accountant before go-live. Because the order is configured in Bill Terms, either answer is a settings change, not a code change.

**Acceptance**

1. Changing VAT from 18% to another rate applies only to documents dated on or after the effective date.
2. Sri Lanka: with the order set in Bill Terms, an item of 100 with VAT 18% and SSCL on produces the totals of method A or method B above, whichever [OPEN-1] confirms.
3. Removing SSCL from an invoice removes only SSCL; VAT stays.
4. An invoice with no tax prints as a Non-Tax Invoice.
5. Tax amounts round to the configured decimals.

### 3.4 Number format and amount-in-words

These settings control display only. Three independent settings:

| Setting | Options | Example (100,000,000) |
|---|---|---|
| Digit grouping | International, or lakh style | 100,000,000 or 10,00,00,000 |
| Names in words | Thousand, million, billion; or thousand, lakh, crore, arab | One hundred million or ten crore |
| Separators | Thousand and decimal separator | Comma and period by default, editable per company |

Applies on every screen, voucher, invoice, report, PDF, print and email. Data entry accepts numbers with or without separators. Amount-in-words uses the configured currency name and sub-unit name, set per company: LKR as Rupees and Cents for Sri Lanka, NPR as Rupees and Paisa for Nepal. Excel and CSV exports contain raw numbers so formulas still work.

**Acceptance:** the same total prints as 10,000,000.00 or 1,00,00,000.00 and reads as the matching words, depending on the setting. A Sri Lanka invoice reads in Rupees and Cents; a Nepal invoice in Rupees and Paisa.

### 3.5 Decimal places and rounding

| Value type | Decimals |
|---|---|
| Amount | 2 shown and printed, 8 stored |
| Quantity | 0 |
| Rate / price | 2 shown and printed, 8 stored |
| Rounding | Round to 2 decimals for display, print and totals. Calculations use the 8 stored decimals. Methods: round up, round down, round to nearest whole number, round to nearest number divisible by 5 |

Set per company. Rounding differences post to a rounding ledger. Rounding can be switched on per company and shown on the bill. Example: a total of 1,234.56 rounded to the nearest whole is 1,235, and 0.44 posts to the rounding ledger. [FIN-39: which rounding method and which rounding ledger for the client?]

Decimal settings are locked after the first posting. Exchange rate and percentage decimals are not used.

### 3.6 Other regional settings

- **Calendar and fiscal year:** start and end month per company. Fiscal years are listed with start, end and migration date. Dates are stored in the Gregorian calendar and shown in the configured calendar, so Nepal can switch to Bikram Sambat later.
- **Currency:** one base currency per company. No multi-currency. [FIN-38: does the client ever invoice or pay in foreign currency?]
- **Language:** English throughout, on screen and in print.
- **Tax identifier:** label, length and validation rule per country (for example TIN, 9 digits, in Sri Lanka; PAN in Nepal).

### 3.7 Company settings

Set per company. * means mandatory. Fields follow the current system.

**Company details**

| Field | Type | Notes |
|---|---|---|
| Company name * | Text | |
| Company registration no. | Text | |
| Address * | Text | |
| Tax registration number * | Text | Label, length and validation rule set per country |
| Excise number | Text, optional | [OPEN-12: keep, or make a generic secondary tax number?] |
| Phone number | Text | |
| Landline number | Text | |
| Email | Text | |
| Bill prefix * | Text | Prefix of bill numbers. See Indexing and Rounding |
| Onboarding fiscal year * | Selection | First fiscal year the company runs in the system. Opening balances load here [OPEN-12] |
| Archived fiscal year | Selection | Earlier fiscal years kept for reference [OPEN-12] |
| Opening days | Checklist, Sunday to Saturday | Working days of the company |
| Opening time, Closing time | Time | [OPEN-12: print on documents, or restrict posting hours?] |

**Company options**

| Option | Type | Effect |
|---|---|---|
| Enable multiple branches | Checkbox | Company can have more than one branch. A branch is a Business Unit |
| Enable branch-wise customer | Checkbox | Customers belong to a branch |
| Enable ledger-associated sub-ledger | Checkbox | Ledgers can carry sub-ledgers |
| Enable business-wise customer | Checkbox | Customers belong to a business [OPEN-12: difference from branch-wise?] |
| Allow re-route orders | Checkbox | Users can transfer orders to another branch [OPEN-12: needs an orders module, which is out of scope] |

### 3.8 Tax authority synchronization (Phase 2 for Sri Lanka)

Reports invoices to the country's tax authority. The fields are open-ended so any authority can be configured, for example IRD RAMIS in Sri Lanka or CBMS in Nepal. The section exists in the beta settings, but RAMIS sending is planned for Phase 2. [OPEN-4] [FIN-44: does the client need to send invoices to RAMIS at launch?]

| Field | Type | Notes |
|---|---|---|
| Synchronize with tax authority | Checkbox | Turns the integration on for the company |
| Tax authority connector | Selection | Which authority and API to use. Documentation goes in the API documentation table |
| Synchronization policy * | Selection, default Immediately | Other options, for example Scheduled or Manual, are [OPEN-4] |
| Username * | Text | Account given by the tax authority |
| Password * | Text | Stored encrypted, never shown again |
| Server URL * | URL | Tax authority API address |
| Sync date | Date, editable | Date from which documents are sent. Follows the company calendar and is not tied to the fiscal year. The current system shows 26 Jun 2026 |
| Other connector fields | Name and value pairs | Anything else an authority needs, for example API key or branch code |

Documents that fail to send are listed with a Resend action, so a tax authority outage never blocks posting. Each attempt is logged with status (pending, sent, failed, duplicate) and the authority's response. [OPEN-5: is the failed list and Resend in the beta?]

## 4. Masters

| Item | Purpose | Key fields | Rules | Acceptance |
|---|---|---|---|---|
| Chart of Accounts | List of all ledgers that transactions post to. Customers and vendors are ledgers too, marked by type | Code, name, ledger group, nature, type (Accounting, Customer, Vendor, Cash, Bank), opening balance, active. For Customer and Vendor: tax registration number, address, phone, credit limit, credit days | Unique code per company. Posted ledgers are deactivated, not deleted. Ledgers can be merged (Merge Ledgers utility) | A customer created here can be selected on a Sales Invoice and shows its own balance |
| Ledger Class / Group | Groups ledgers into a hierarchy that decides where they appear in the financial statements | Code, name, parent, nature (asset, liability, equity, income, expense) | Nature decides Balance Sheet and Profit and Loss placement. System groups cannot be deleted | A ledger placed in an income group appears in Profit and Loss, not the Balance Sheet |
| Sub-ledger | Every account under a general ledger that needs its own running balance: each customer, vendor or other account | ID, name, code, type (Customer, Vendor, Accounting), parent general ledger, status (Active, Inactive) | Unique code. Code format is set per type and can be auto-generated (prefix plus running number). Type and parent ledger are mandatory. Sales invoices, service invoices, collections, journal vouchers, contra entries, debit notes and credit notes post against a sub-ledger. Balances roll up to the parent ledger in every report. Posted sub-ledgers are deactivated, not deleted. List page has search, filter, export and create | Total of all sub-ledger balances equals the parent ledger balance in the Trial Balance. A deactivated sub-ledger cannot be picked on new transactions |
| Business Unit (Branch) | A branch of the company, and the legal and tax unit that transactions belong to | Code, name, address, tax registration no., active | Every transaction carries a Business Unit. Available when multiple branches is enabled. The code is the entity part (QQQQ) of the Sri Lanka invoice number, so it must be 1 to 15 characters with no spaces [FIN-11: confirm the code for each branch] | A Sales Invoice for branch BR03 gets a number containing BR03 |
| Tax | Holds tax codes (see 3.3). Sri Lanka rollout: VAT and Social Security Contribution Levy (SSCL) | Code, name, type, printed label, rate, effective from and to, input and output ledger, exempt flag, zero-rated flag, enabled (on or off) | Date-effective rates. Old documents keep their rate. SSCL is switched on or off here; once on, it applies to every new entry or bill and can be removed from a single invoice. Calculation order is set in Bill Terms [OPEN-1] | A rate added with a future effective date is not used on invoices dated before it |
| Service Type | Configurable list of service categories, entered as text, for example Sales or Fuel Surcharge | Code, name, default tax codes (for example VAT, SSCL), default income ledger, active | Maintained under System settings. Shown on the invoice line when a service is picked. Services take its defaults and can override them. Used types are deactivated, not deleted. No units of measure and no unit conversion | Adding Fuel Surcharge in System settings makes it selectable on Services and shows it on the invoice line |
| Services | Catalog of billable services. Each Sales Invoice line picks one | Business Unit *, service name *, description, service type *, rate (excluding tax; 0 means entered on the invoice), tax codes * (one or more), income ledger *, status | Unique by service name plus Business Unit. An invoice shows only services of its own Business Unit. Tax is calculated from the tax codes on the service. Revenue posts to the service income ledger, which is mandatory; the customer side posts to the customer sub-ledger. Used services are deactivated, not deleted. List page has search, filter, export and add; editing opens in a pop-up [FIN-7: confirm the service list, taxes and income ledgers] | Picking a service on a Sales Invoice fills rate, taxes and ledger. Changing a service's tax later does not change posted invoices |

## 5. Configuration Items

| Item | Settings | Rules | Acceptance |
|---|---|---|---|
| Decimal Settings | As in 3.5 | Locked after first posting. Stored to 8 decimals, shown to 2 | An amount of 10.123456 is stored as 10.12345600 and prints as 10.12 |
| Amount-in-words and Number Format | As in 3.4 | Currency name and sub-unit set per company | See 3.4 |
| Indexing and Rounding | One number series per document type (sales invoice, abbreviated invoice, sales return, purchase bill, purchase return) and per Business Unit. The format is built from parts: fixed text, year (calendar or fiscal), month (MMM), entity code (for example branch) and a running number with configurable padding. Examples: Nepal `UCC-2083/2084-****`; Sri Lanka `26JUL_BR03_1` (Gazette No. 2481/22). Restart cycle: never, monthly, yearly or fiscal year; default fiscal year [OPEN-3]. Abbreviated invoice is optional and off for Sri Lanka [FIN-14]. Rounding as in 3.5 | Tax invoice numbers are sequential with no gaps; the next number is taken under a row lock at posting. The running number is digits only. With the Sri Lanka format on: no spaces and at most 40 characters. Drafts get no number until posted. A cancelled invoice keeps its number and shows as Cancelled | The first invoice of a new cycle restarts the running number. Cancelling an invoice leaves no gap. A Sri Lanka series produces `26JUL_BR03_1` for the first July 2026 invoice of branch BR03 |
| Bill Terms | Master list of terms (for example Line Discount, Bill Discount, Trade Discount, VAT, SSCL), each with a level (product or bill) and external rate (rate taken from the service or tax code). Per transaction type (Sales, Purchase, Service): an ordered list of terms, each with ledger, sign (+ or -) and base value (basic amount, taxable amount, follow amount meaning the running total after earlier terms, or subtotal) | The order is the calculation order, set by drag and drop. A term applies to a transaction type only once it is in that type's list. The VAT and SSCL order is set here [OPEN-1]. No check that a term posts to a ledger of the right nature, as in the current system. The terms applied to a posted document are frozen with it | Moving SSCL before or after VAT changes the calculated totals as shown in 3.3 |
| Payment Modes | Name, type (configurable, for example Cash, Credit, Bank Transfer, Card, Mobile, Online), channel, wallet, logo, status | No ledger on the mode. The cash or bank ledger is chosen on the voucher, as in the current system | A new mode added here is selectable on a Sales Invoice and a receipt |

## 6. Transactions

### 6.1 Rules for all vouchers

- Every voucher carries: voucher no., date, Business Unit, narration, status and creator.
- **Statuses:** Draft, Pending Approval, Posted, Cancelled. Bank and cash payments and receipts use Pending, Reconciled and Cancelled instead.
- **No editing after posting.** A posted voucher is cancelled or reversed, never deleted or edited. [FIN-16: should a mistake be corrected by cancel and reissue, or by a credit note?]
- **Backdating** is allowed only with permission. Each module has an Allow Backdate Transaction setting. There is no period lock date. [FIN-23: should there be a cut-off after which past months cannot be changed?]
- **Approval:** Journal Vouchers always need approval. Invoice approval is configurable and off by default. Vouchers created through the API post directly, without approval, only for API users given that permission. [FIN-21: is it acceptable that API journals skip approval?]
- **Payments and receipts post on reconciliation.** Bank and cash payments and receipts are saved as Pending and post to the ledgers only when reconciled, as in the current system. Until then they do not appear in customer balances, the bank book, ageing or reports. [FIN-25: is that acceptable?]
- **Returns:** full returns only in the beta. Partial returns come in Phase 2. [FIN-18]
- **Printing:** one print template per Business Unit. Credit Notes and Debit Notes have direct print. No SMS.
- Tax, number format and decimals follow company settings.

### 6.2 Vouchers

| Voucher | Purpose | Key fields | Accounting entry | Rules and acceptance |
|---|---|---|---|---|
| Sales Invoice (S.I) | Bill a customer for goods or services. Credit by default, Cash as an option | Invoice type (Credit or Cash), customer ledger and sub-ledger, services, quantity, rate, discount, taxes, total, due date, date of supply, mode of payment, external reference (for integrations) | Credit: Dr Customer. Cash: Dr Cash. Cr Sales (net), Cr Output VAT, Cr SSCL Payable when SSCL is on | Sri Lanka: Tax Invoice format per Gazette No. 2481/22 (6.3). Only VAT-able services go on a Tax Invoice; an invoice with no tax is a Non-Tax Invoice [FIN-5: must non-VAT items always go on a separate invoice?]. Cancel before tax authority sync: reversal, number kept. After sync: Credit Note. **Acceptance:** a credit invoice of 100 with VAT 18% and SSCL off posts Dr Customer 118, Cr Sales 100, Cr Output VAT 18 |
| Purchase Invoice (P.I) | Record a supplier bill for expenses or assets | Supplier, supplier invoice no., date, lines with expense or asset ledger, amount, taxes | Dr Expense or Asset (net), Dr tax ledgers as set on each tax code (Input VAT; SSCL when on [FIN-3]) / Cr Supplier | No inventory: each line picks an expense or asset ledger. SSCL applies once enabled in the Tax master. **Acceptance:** the same supplier invoice no. cannot be saved twice for the same supplier |
| Journal Voucher (J.V) | Adjust balances between ledgers | Ledger lines with debit and credit, sub-ledger | As entered | Total debit equals total credit. An approver accepts or rejects before posting. API entries skip approval for permitted API users. Lines may carry negative amounts, as in the current system [FIN-22: accountants usually prefer a reversal on the opposite side]. **Acceptance:** an unbalanced voucher cannot be saved; an unapproved voucher does not appear in reports |
| Debit Note (D.N) | Purchase return to a supplier against a Purchase Invoice | Supplier, reference Purchase Invoice, reason, amount, tax | Dr Supplier / Cr Expense or Asset, Cr Input VAT (reverses the purchase) | Full return only in the beta. Must reference a Purchase Invoice. Direct print |
| Credit Note (C.N) | Sales return against a Sales or Service Invoice. Also corrects an invoice already sent to the tax authority | Customer, reference invoice, reason, amount, tax | Dr Sales, Dr Output VAT, Dr SSCL Payable / Cr Customer (or Cash) | Full return only in the beta. Must reference an invoice. Sent to the tax authority when synchronization is on. Direct print |
| Bank Payment (B.P) | Pay suppliers or expenses from a bank account | Payment type (Cash, Cheque, Digital Wallet, PDC), from ledger (bank or cash), payee ledger and sub-ledger, amount, cheque no., cheque date, bank name, link payment (optional), narration | Dr payee ledger / Cr Bank, on reconciliation | Bank and Cash Payment share one screen; the payment type decides. Saved as Pending; posts only when reconciled. The amount sits on account against the payee ledger and is not matched to invoices; Link Payment can link it to a document. Post-dated cheques (PDC) are recorded with their cheque date and listed in a PDC report. No bounce action [FIN-28: how should a bounced cheque be recorded?] |
| Cash Payment (C.P) | Pay suppliers or expenses in cash | Same as Bank Payment | Dr payee ledger / Cr Cash, on reconciliation | Same screen as Bank Payment with type Cash. Pending until reconciled. On account, as for Bank Payment. The screen shows the current **reconciled** cash balance; a payment that would make it negative is blocked with a clear warning [FIN-27: should pending payments also count?] |
| Contra | Move money between cash and bank, or between banks | From account, to account, amount, reference | Dr To / Cr From | From and to must be different cash or bank ledgers [FIN-30] |
| Bank Receipt (B.R) | Receive customer payments into a bank account | Receipt type (Cash, Cheque, Digital Wallet, PDC), to ledger (bank or cash), customer ledger and sub-ledger, amount, cheque no., cheque date, bank name, narration | Dr Bank / Cr customer ledger, on reconciliation | Saved as Pending; posts only when reconciled. The amount sits on account against the customer and is not matched to invoices; ageing is worked out from the ledger balance [FIN-26: does finance need to know which invoices a payment cleared?]. PDC recorded with cheque date. No bounce action |
| Cash Receipt (C.R) | Receive customer payments in cash | Same as Bank Receipt | Dr Cash / Cr customer ledger, on reconciliation | Same screen as Bank Receipt with type Cash. Pending until reconciled. On account, as for Bank Receipt |

### 6.3 Sri Lanka Tax Invoice format

Set by Gazette Extraordinary No. 2481/22 of 27 March 2026 under the Value Added Tax Act, in force from **1 July 2026**. It replaces the optional format of Gazette No. 2463/05. The supplier may add columns, rows, a logo and extra information as long as these items are kept. [FIN-8: is the layout complete, and is the 1 July 2026 date right for the client?]

| Element | Requirement | Required |
|---|---|---|
| Title | "TAX INVOICE", bold or highlighted, in a prominent place | Yes |
| Supplier | TIN (9 digits), name and address as on the VAT registration certificate, top left. Telephone optional | Yes |
| Purchaser | TIN (9 digits), name and address, top right or below the supplier. Telephone optional | Yes [OPEN-2: buyer with no TIN] |
| Invoice serial number | `YYMMM_QQQQ_XXXXX`. YY: last two digits of the calendar year. MMM: month in capitals. QQQQ: entity code such as a branch, 1 to 15 characters. XXXXX: numbers only, continues from the previous month unless restarted monthly or yearly. No spaces, at most 40 characters. Example: `26JUL_BR03_1` | Yes |
| Date of invoice | MM/DD/YYYY | Yes |
| Date of supply | MM/DD/YYYY | Yes |
| Place of supply | Where delivery starts, if different from where the invoice is issued | Optional |
| Lines | Reference (optional), description, quantity, unit price, amount excluding VAT | Yes |
| Totals | Total value of supply excluding VAT, VAT amount, total including VAT. In LKR to 2 decimals | Yes |
| Amount in words | Total in words | Optional |
| Mode of payment | Cash, bank transfer, cheque, card, mobile or online payment, or the expected mode | Optional |
| Content | Only VAT-able goods or services. Anything else goes on a Non-Tax Invoice (item 4.2) | Yes |

SSCL is not mentioned in the Gazette format. [OPEN-2: separate SSCL line, included in the value of supply, or not shown?]

## 7. Reconciliation

| Item | Purpose | Inputs and rules | Acceptance |
|---|---|---|---|
| Bank Reconciliation | Confirm receipts and payments against the bank statement. Reconciling is what posts them to the ledgers | Upload a bank statement per bank [OPEN-7: file format]. Tabs: All, Receipts, Payments, Unmatched (statement lines with no voucher). Columns: date, type, description, customer ledger, reference (links to the voucher), bank, amount, status, Reconcile action. Summary: total receipts, total payments, reconciled and pending counts. No statement balance or difference, as in the current system [FIN-31: does audit need a book-versus-bank reconciliation statement?] | A pending receipt does not appear in ledgers or reports. After Reconcile it does. [OPEN-7: matching rules and posting date] |
| Reconcile Pending Vouchers (called "Bank Payment" in the current system) | Move pending payments and receipts to Reconciled | Reconcile per row here, or Reconcile All on the voucher. Records the reconciliation date and clearance rule [OPEN-7: meaning of clearance rule]. Pending vouchers can be cancelled | A cancelled pending voucher never posts |

Example of the posting-date question [OPEN-7]: a customer pays 50,000 on 1 March and it is reconciled on 10 March. The entry must post on one of those two dates, and the choice changes the March cash book and ageing.

## 8. Reports (Phase 2)

Reports are planned for Phase 2 and will be detailed later. All reports support date range and Business Unit filters, PDF and Excel export, and print, and follow the company number format, decimals, calendar and fiscal year. [OPEN-10: can the client run Phase 1 without Trial Balance, Profit and Loss and Balance Sheet?]

| Report | Purpose | Layout and filters | Acceptance |
|---|---|---|---|
| Day Book | [ ] | [ ] | [ ] |
| Trial Balance | [ ] | Ledger, opening, debit, credit, closing | Total debit equals total credit. Sub-ledgers roll up to their parent |
| Profit and Loss | [ ] | Group-wise income and expense | [ ] |
| Balance Sheet | [ ] | Group-wise assets, liabilities, equity | Assets equal liabilities plus equity |
| Aging | [ ] | Receivables, payables, buckets [e.g. 0-30, 31-60, 61-90, 90+ days]. Worked out from the ledger balance, since receipts are not matched to invoices | [ ] |
| PDC report | List post-dated cheques by cheque date | [ ] | [ ] |
| SLFRS statements | Sri Lanka Financial Reporting Standards aligned statements | [ ] | [ ] |

## 9. Cross-cutting Requirements

| Area | Requirement |
|---|---|
| Users and permissions | Beta: super_admin and admin users, plus API users who may be granted "post without approval". The permission module comes in Phase 2. [FIN-45: are two user types enough at launch?] |
| Audit trail | Entry Log, as in the current system: source (for example Integration, Payment, UI), document number, action (create, approve, post, reconcile, cancel), date and user, filtered by date range and branch. Tax code changes also keep old and new values. [FIN-46: is this enough for internal and external audit, given master data changes keep no old and new values?] |
| Period locking | No lock date, as in the current system. Each module has an Allow Backdate Transaction setting. Fiscal years are listed with start, end and migration date; a past year can be closed with Close FY [OPEN-8: what Close FY posts and whether it locks the year] |
| Settings locked after first posting | Fiscal year start, base currency, decimals, invoice number format and calendar. [FIN-42: client's fiscal year start date] |
| Record retention | [OPEN-9] Statutory period for keeping accounting and tax records in Sri Lanka, later Nepal. Confirm with a local lawyer |
| Data protection | [OPEN-9] Sri Lanka Personal Data Protection Act No. 9 of 2022: which parts are in force and what they require. Nepal requirements for the later release. Confirm with a local lawyer |
| Third-party credentials | Stored encrypted and never shown again after saving |

## 10. Data Model

The starting schema is `accounting_db_schema.txt` (PostgreSQL, 28 tables). Amounts are `NUMERIC(20,8)`; dates are stored Gregorian. Country-specific settings are key and value rows in `company_setting`, so a new country needs no migration.

| PRD area | Tables |
|---|---|
| Company, settings, users | `company`, `company_setting`, `business_unit`, `fiscal_year`, `app_user` |
| Financial masters | `ledger_group`, `ledger`, `sub_ledger`, `tax_code`, `tax_rate` |
| Common masters | `service_type`, `service`, `service_type_tax`, `service_tax` |
| Configuration | `bill_term`, `bill_term_sequence`, `payment_mode`, `number_series` |
| Transactions | `voucher` (one header for all 10 vouchers), `voucher_item`, `voucher_term` (applied terms frozen at posting), `ledger_entry` (the general ledger) |
| Reconciliation | `bank_statement`, `bank_statement_line` |
| Tax authority | `tax_authority_connector`, `tax_sync_log` |
| Audit | `entry_log`, `settings_change_log` |

**Gaps between the schema and this PRD**, to fix in the next schema revision:

1. `ledger.type` allows `cash` and `bank`, which the PRD now lists. Sub-ledger types stay Customer, Vendor and Accounting.
2. `service_type` has no `description`, and there is no field for the Payment Mode logo.
3. The Company details fields Excise number, Landline, Bill prefix, Opening days and Opening and Closing time, and the Company options checkboxes, are expected in `company_setting`. That should be confirmed once [OPEN-12] is settled.
4. The voucher `status` list includes `pending_approval`, which the PRD now names. The approval reject path has no status yet.
5. `voucher.UNIQUE (party_ledger_id, supplier_invoice_no)` also applies to sales invoices where `supplier_invoice_no` is NULL; that is harmless in PostgreSQL but should be a partial index on purchase invoices for clarity.
6. There is no posting rules table yet. Writing the posting rules (which ledgers each voucher type debits and credits, per Bill Term) was proposed as the next step and is still pending. [OPEN-13]

## 11. Compliance Checklist

| Item | Country | Status | Notes |
|---|---|---|---|
| Tax Invoice format, Gazette No. 2481/22 | Sri Lanka | [ ] | In force from 1 July 2026. See 6.3 |
| TIN validation (9 digits) | Sri Lanka | [ ] | |
| SSCL rate, base and invoice display | Sri Lanka | [ ] | [OPEN-1], [OPEN-2] |
| Non-VAT items kept off the Tax Invoice | Sri Lanka | [ ] | Gazette No. 2481/22, item 4.2. Use a Non-Tax Invoice |
| RAMIS e-invoicing Web API | Sri Lanka | [ ] | Phase 2. Request specification from IRD [OPEN-4] |
| SLFRS-aligned financial statements | Sri Lanka | [ ] | Phase 2, with reports |
| VAT invoice and billing software requirements | Nepal | [ ] | Later release. Includes CBMS sync and Bikram Sambat calendar |
| Review by local chartered accountant | Both | [ ] | Must cover [OPEN-1], [OPEN-2] and the finance review checklist |
| Review by local lawyer (data protection, contract) | Both | [ ] | Also confirms record retention and data protection [OPEN-9] |

## 12. Open Questions

Nothing below has been decided. "Source" points to the decision log (DL) item and the finance review (FIN) item.

| ID | Question | Affects | Owner | Source |
|---|---|---|---|---|
| OPEN-1 | VAT and SSCL order: is SSCL calculated on the value before VAT (100) or after VAT (118), or is VAT charged on an amount that includes SSCL? Also the SSCL rate | 3.3, 5 Bill Terms, every invoice | Local chartered accountant | DL 2.4, 4.3; FIN-1 |
| OPEN-2 | Sri Lanka Tax Invoice: what prints when the buyer has no TIN, and is it still a Tax Invoice? Does SSCL show as its own line, inside the value of supply, or not at all? | 6.3 | Local chartered accountant | DL 5.16; FIN-9, FIN-10 |
| OPEN-3 | Restart cycle for Sri Lanka invoice numbers: monthly, calendar year or fiscal year. The Gazette format contains the month | 5 Indexing | Finance lead | DL 4.10; FIN-12 |
| OPEN-4 | Tax authority sync: how IRD RAMIS receives invoices (API or file upload), the policy options, the meaning of the sync date, behaviour when the authority server is down, and whether the client needs RAMIS at launch | 1, 3.8 | Product owner, IRD | DL 1.1, 1.2; FIN-44 |
| OPEN-5 | Is the failed-send list with Resend in the beta scope? | 3.8 | Product owner | DL 1.3 |
| OPEN-6 | Calendar: is Bikram Sambat selectable in the beta, or only in Phase 3? | 3.2 | Product owner | DL 4.13 |
| OPEN-7 | Bank statement upload: which banks and file formats, how lines are matched, which date a reconciled entry posts on, and what "clearance rule" means | 7 | Finance lead | DL 7.15; FIN-32 |
| OPEN-8 | Close FY: does it move profit to retained earnings, carry balances forward and lock the year? | 9 | Finance lead | DL 7.9; FIN-43 |
| OPEN-9 | Record retention period and data protection requirements (PDPA No. 9 of 2022), Sri Lanka then Nepal | 9 | Local lawyer | DL 8.5; FIN-47 |
| OPEN-10 | Does the client accept no Trial Balance, Profit and Loss or Balance Sheet in Phase 1? | 8, 13 | Sri Lanka client representative | DL 8.6; FIN-48 |
| OPEN-11 | Phase target dates and sign-off names | 13 | Product owner | DL 8.7, 8.8; FIN-49, FIN-50 |
| OPEN-12 | Settings to confirm: system defaults, Excise number, onboarding and archived fiscal year, opening and closing time use, business-wise versus branch-wise customer, and re-route orders | 3.2, 3.7 | Product owner | PRD [confirm] markers |
| OPEN-13 | Posting rules table: proposed as the next step, not yet started | 10 | Product owner | DL 9.3 |

**Finance checks that already have a working answer** (finance may change these; see `beta_prd_finance_review.txt`): FIN-2 SSCL removal rights, FIN-3 SSCL on purchases, FIN-4 Non-Tax Invoice title, FIN-5 mixed invoices, FIN-6 tax rate owner, FIN-7 service list, FIN-8 invoice layout, FIN-11 branch codes, FIN-14 abbreviated invoice, FIN-16 corrections, FIN-18 partial returns, FIN-21 API approval, FIN-22 negative journal lines, FIN-23 period cut-off, FIN-25 posting on reconciliation, FIN-26 invoice matching, FIN-27 pending payments in the cash check, FIN-28 bounced cheques, FIN-31 reconciliation statement, FIN-36 dimensions, FIN-38 foreign currency, FIN-39 rounding method, FIN-42 fiscal year start, FIN-45 user types, FIN-46 audit depth.

## 13. Release Plan and Sign-off

| Phase | Scope | Target date |
|---|---|---|
| 1 | Sri Lanka beta: Configuration, Masters, all 10 vouchers, Bank Reconciliation, Sri Lanka Tax Invoice format, VAT and SSCL, super_admin and admin users only | [OPEN-11] |
| 2 | Reports (Day Book, Trial Balance, Profit and Loss, Balance Sheet, Aging, PDC report, SLFRS statements), permission module, IRD RAMIS sync, partial returns, Dimensions | [OPEN-11] |
| 3 | Nepal: Bikram Sambat calendar, CBMS sync, NPR, Nepal invoice rules | [OPEN-11] |

| Name | Role | Date |
|---|---|---|
| [ ] | Product owner | [ ] |
| [ ] | Finance lead | [ ] |
| [ ] | Sri Lanka client representative | [ ] |
| [ ] | Local chartered accountant | [ ] |

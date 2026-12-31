# Web app menu structure

Status: proposal for review. Source: `beta_prd_updated.md` (after PRs 1 and 2, plus the 10 Dec 2026 scope changes in this PR). Every item below traces to a PRD section or FR; nothing is added that the PRD does not support. Where the PRD is silent or inconsistent, the item is listed under **Gaps and decisions needed** instead of being invented.

## How to read this

- **Ref**: PRD section or FR the item comes from.
- **Roles**: default roles from section 5 that see the item. The PRD names the roles but does not map them to modules, so this mapping is a **proposal**; the real control is the permission (action on module, limited by data scope). A role sees a menu item only if it holds the module's View permission.
  - TA Tenant Admin · AC Accountant · BE Billing Executive · CA Cashier · AP AP Officer · AR Approver · AU Auditor (read-only) · VW Viewer
- **Phase**: from section 12. **P1** = Phase 1 / Sri Lanka pilot. **P2** = after pilot. **P3** = Nepal pack. **Later** = phase 4 or not scheduled.

## Rules the menu follows

1. **One company per deployment.** No company switcher. A branch filter appears in the header only when "Enable multiple branches" is on (3.3), and lists only branches in the user's scope (5).
2. **Scope filters everything.** Lists, reports, exports and the dashboard show only what the user's data scope allows (5). An empty module is hidden, not shown empty.
3. **No edit or delete after issue.** Issued documents open read-only. Their action bar offers only what the role holds: Print, Export, Return / Credit note, Reverse, and **Void** (special permission only, never a menu item) (4.1, 4.8).
4. **One business segment per document.** Every document form starts with Branch and Business segment; lines can only pick services and dimension values under that segment (FR-GL-4, FR-GL-7).
5. **No pricing engine.** There is no Price lists menu. Services carry a default rate that only pre-fills the line (3.6, FR-BI-4).
6. **Document types are list filters, not separate menus.** Sales, service and abbreviated invoices share one list with a type filter, so a new type from a country pack needs no new menu (3.8, 6.1).
7. **Drafts have no number.** Lists show drafts with "Draft" in place of the number (3.8).
8. Masters with postings show **Deactivate**, never Delete (3.4, 3.5, 3.6).

## Menu tree

### 1. Home

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Dashboard | FR-DB-1 | All | P1 (see gap G3) | Cash, receivables, payables, revenue, tax due, filtered by scope |
| My tasks: approvals | 2 (Approver), 5 rules | AR, AC, TA | P1 | Maker-checker queue with full context; own submissions are never shown for approval (no self-approval) |
| My tasks: linked journals to decide | FR-BI-6 | AC | P1 | Journals flagged when their invoice was reversed or voided; user records reverse or keep |
| My tasks: failed tax submissions | FR-TX-2, FR-NT-1 | AC, TA | P1 | Shortcut into Tax > Authority submissions filtered to Failed |
| Notifications | FR-NT-1 | All | P1 | Approvals, failed submissions, due items |

### 2. Sales

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Invoices | FR-BI-2, 4.8 S.I, 6.2.1 | BE, AC, AR, AU, VW | P1 | Types: Sales (goods), Service, Abbreviated (off for Sri Lanka by default, FIN-14). Credit or Cash. Tax Invoice or Non-Tax Invoice print by content (FIN-5). Optional attached journal (FR-BI-6) |
| Credit notes | FR-CN-1..3, 4.8 C.N | BE, AC, AR, AU, VW | P1 | Sales returns (full or line) and non-return adjustments; always reference an invoice |
| Receipts | FR-RP-1, 2, 5, 8; 4.8 B.R, C.R; setup spec 7.3 | CA, AC, AR, AU, VW | P1 | New bank receipt and New cash receipt share one form and one series. Match oldest first or by hand; the rest stays as an advance, matched later from the receipt's page. Prints as RECEIPT |
| Customers | 3.5 (Customer sub-ledgers), FR-PA-1, FR-PA-2 | BE, CA, AC, AU, VW | P1 | Credit limit warns only. Tax ID and bank detail changes go to approval |

### 3. Purchases

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Purchase invoices | FR-PU-1..3, 4.8 P.I | AP, AC, AR, AU, VW | P1 | Types: Purchase, Service purchase. Duplicate supplier invoice no. blocked. Capitalisation flag on lines |
| Debit notes | 4.3, FR-PU-1, 4.8 D.N | AP, AC, AR, AU, VW | P1 | Purchase returns and adjustments against a purchase invoice (see gap G6) |
| Payments | FR-RP-2, 5, 7, 8; 4.8 B.P, C.P; setup spec 7.4 | AP, CA, AC, AR, AU, VW | P1 | New bank payment and New cash payment, mirroring receipts. Cash cannot go negative. Approval from 100,000.00 or as set in step 11 |
| Vendors | 3.5 (Vendor sub-ledgers), FR-PA-1, FR-PA-2 | AP, AC, AU, VW | P1 | Tax ID and bank detail changes go to approval |

### 4. Cash and bank

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Group receipts and payments | FR-RP-1, 2, 5, 8 | CA, AC, AR, AU | P2 | Several customers or vendors in one document; withholding; Post difference action. Single receipts and payments live under Sales > Receipts and Purchases > Payments |
| Contra (transfers) | FR-JV-3, 4.8 Contra | CA, AC, AR, AU | P1 | Cash to bank, bank to bank |
| Post-dated cheques | FR-RP-3, 4.8 Cheque bounce | CA, AC, AU | P1 | Register; record, deposit, clear, bounce |
| Payment runs | FR-RP-4 | AP, AC, AR | P2 | With approval and bank-file export |
| Bank reconciliation | FR-RC-1, FR-RC-2, 4.9 | AC, CA, AU | P1 with CSV (see gap G5); MT940 and bank APIs P2 | Tabs All, Receipts, Payments, Unmatched; book vs statement balance |
| Gateway settlements | FR-RC-3 | AC | P2 | Fees and taxes from settlement files |

### 5. Accounting

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Journal vouchers | FR-JV-1, 4.8 J.V | AC, AR, AU | P1 | Manual, reversing, allocation; sub-ledger required on lines whose ledger has a sub-ledger type; approval by default; includes linked journals from FR-BI-6 |
| Journal templates | FR-JV-1 | AC | P1 | |
| Period close | FR-PC-0..3, 3.8 | AC, AR, TA | P1 | Monthly periods: Open, Soft-closed, Closed. Soft-close checklist, hard close, reopen (approval), year-end close |

### 6. Reports

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Financial statements: Trial balance, Profit and loss, Balance sheet, Cash flow | FR-RE-2, FR-RE-3 | AC, AU, VW, TA | P1 | By branch, period, hierarchy node, dimension; drill-down to voucher |
| Sub-ledger report | 3.5, FR-RE-1 | AC, AU, AP, CA | P1 | Pick a ledger, see balances and entries by its sub-ledgers. Examples: TDS / WHT Payable by vendor, Branch Receivable by branch |
| Books: General ledger, Cash book, Bank book, Day book (summary, detail), Aggregated ledgers | FR-RE-1 | AC, AU, CA (cash and bank books) | P1 | |
| Receivables: Ageing, Outstanding, Customer statements | FR-PA-3, 4.10 | AC, CA, BE, AU | P1 | Buckets configurable; send statements |
| Payables: Ageing, Outstanding, Vendor statements | FR-PA-3, 4.10 | AC, AP, AU | P1 | |
| Sales reports: by service, by hierarchy node, Net sales, by salesperson | FR-RE-4, FR-PA-3 | BE, AC, AU, VW | P1 | |
| PDC register | FR-RP-3, 4.10 | CA, AC, AU | P1 | Same data as Cash and bank > Post-dated cheques, read-only |
| Report builder | FR-RE-5 | AC, TA | Later (see gap G4) | Runs on the reporting store only |

### 7. Tax

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Tax books (item-wise, bill-wise) | FR-TX-1 | AC, AU | P1 | As defined by the pack |
| Tax summaries and returns | FR-TX-1 | AC, AU | P1 | Period and month-wise; export returns |
| TDS / WHT certificates | FR-RP-5 | AC, AP, CA | P1 | Certificates for tax withheld on payments and received on receipts. The label comes from the pack: TDS in Nepal, WHT in Sri Lanka (verify with local adviser). Withheld amounts by vendor come from the Sub-ledger report on the TDS / WHT Payable ledger |
| Authority submissions | FR-TX-2 | AC, TA, AU | P1 per section 12 (see gap G1) | Status, acknowledgement, manual re-sync per document |
| Nepal: VAT book, VAT summary, Annex-13 | 6.3 | AC, AU | P3 | Shown only when the Nepal pack is pinned |

### 8. Setup

Setup is configuration, so it uses the **Configure** action (5). Hidden for roles without it, except read-only views for Auditor.

| Group | Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|---|
| Company | Company details | 3.3 | TA | P1 | Base currency locked after first posting |
| Company | Company options | 3.3 | TA | P1 | Multiple branches, branch-wise customer, sub-ledgers, business-wise customer (OQ-9) |
| Company | Branches | 3.4 Branch master | TA | P1 | Code 1 to 15 chars, no spaces (Sri Lanka QQQQ) |
| Company | System settings | 3.2 | TA | P1 | Date and time format, calendar, decimals (locked after first posting) |
| Company | Number format | 3.8 | TA | P1 | Digit grouping, amount in words, separators |
| Structure | Business hierarchy (levels and nodes) | 3.4 | TA, AC | P1 | Posted nodes never moved; create new and deactivate old |
| Structure | Dimensions | 3.4 | TA, AC | P1 | Branch, project, cost centre, salesperson, tenant-defined |
| Structure | Service types | 3.2, 3.6 | TA, AC | P1 | |
| Accounts | Chart of accounts (groups, ledgers) | 3.5 | AC, TA, AU (view) | P1 | Each ledger sets its sub-ledger type (none, Customer, Vendor, Employee, Branch, Other); locked after first posting. Move across natures needs a reclassification journal |
| Accounts | Sub-ledgers (Employee, Other) | 3.5 | AC | P1 | Customer and Vendor sub-ledgers are managed under Sales and Purchases, Branch sub-ledgers are the branches. One sub-ledger can be used under every ledger of its type |
| Accounts | Starter chart import | 3.5, 11 | TA, AC | P1 | |
| Services | Services | 3.6 | AC, BE (view), TA | P1 | Sales GL, return GL, tax codes, default rate, deferral flag |
| Finance setup | Fiscal years and periods | 3.8, 3.3 | AC, TA | P1 | Creating a year creates 12 Open periods |
| Finance setup | Tax codes | 3.7 | AC, TA (tax masters permission) | P1 | Slug, rates with effective dates, order, ledgers; all changes logged |
| Finance setup | Tax settings (SSCL switch, deferral of advance income) | 3.7, 3.6 | AC, TA | P1 | |
| Finance setup | Numbering series | 3.8 | TA, AC | P1 | Per branch, fiscal year, document type; restart cycle (OQ-3) |
| Finance setup | Bill terms | 3.8 | AC, TA | P1 | Master list and ordered terms per document type |
| Finance setup | Payment modes | 3.8 | AC, TA | P1 | |
| Finance setup | Reason codes | FR-CN-1, 4.8 | AC, TA | P1 (see gap G7) | For returns, notes and cheque bounce |
| Documents | Document templates | 3.8, 6.2.1 | TA | P1 | Per branch and language (English, Sinhala, Tamil; Nepali in P3) |
| Controls | Approval rules | 5 | TA | P1 | By module, amount, account, node |
| Controls | Credit limits | 5, FR-PA-1 | TA, AC | P1 | Warning only |
| Integrations | Tax authority connector | 4.11 | TA | P1 (see gap G1) | Credentials stored encrypted, never shown again |
| Integrations | API clients | 7, 5 | TA | P1 | OAuth clients with roles and scopes |
| Integrations | Webhooks | 7 | TA | P2 | |
| Integrations | Custom fields | 7 | TA | Later (see gap G4) | |

### 9. Administration

| Item | Ref | Roles | Phase | Notes |
|---|---|---|---|---|
| Users | 5 | TA | P1 | Email and password sign-in, email 2FA, roles; API keys beside it. Narrower data scopes in Role Assignments |
| Roles and permissions | 5 | TA | P1 | Action on module with data scope; default roles editable |
| Devices and sessions | 5 | TA | P1 | |
| Audit: Entry log | FR-AU-1 | AU, TA, AC | P1 | Document history, exportable |
| Audit: System log | FR-AU-1 | AU, TA | P1 | Configuration (old and new values), logins, API clients |
| Data import | FR-UT-1, 11 | TA, AC | P1 | Masters, opening balances, open items; row-level error report; import history |
| Ledger remap or merge | FR-UT-2 | AC (approval) | P1 | Only through an approved reclassification journal |
| Guided setup | 11 | TA | P1 | Wizard shown on first login, re-runnable from here |

### User menu (top right)

| Item | Ref | Phase |
|---|---|---|
| My preferences: date display, language | 3.1 (User level) | P1 |
| Sign out | - | P1 |

## Deferred to the next version after MVP

Decided 10 Dec 2026. These menus are not built in the MVP; the PRD keeps them in phase 2.

| Item | Ref |
|---|---|
| Recurring billing (fees, rentals) | FR-BI-1 |
| Milestone, instalment and progress billing (advances, retention) | FR-BI-1 |
| Usage or metered billing | FR-BI-1 |
| Recurring journals | FR-JV-1 |

## Not in the menu, on purpose

- **Bulk invoicing and journal import**: removed 10 Dec 2026 (FR-BI-3, FR-JV-2). Onboarding import under Administration stays.

- **Price lists, discount schemes**: no pricing engine (decision; 3.6, FR-BI-4).
- **Company switcher, consolidation**: one company per deployment (3.1, non-goals).
- **Currency rates, revaluation**: books in base currency only (3.8).
- **Inventory, POS, payroll, fixed assets, fleet**: plug-ins outside the core (1 Non-goals, 7). Their menus would come through embedded UI extensions (Later).
- **Edit or Delete on issued documents**: not offered anywhere (4.1).
- **Partner console**: later feature (11).
- **Platform billing of our own customers**: manual and yearly, outside the product.

## Gaps and decisions needed

| ID | Gap | Recommendation |
|---|---|---|
| G1 | **RAMIS phase conflict.** Section 12 puts the Sri Lanka pack and RAMIS connector in Phase 1; the compliance checklist (15) says "Phase 2". | Treat as Phase 1 (section 12 was aligned to the Technical Plan in PR 2) and fix section 15. Depends on OQ-4 (IRD answer on multi-taxpayer access) |
| G2 | **Role-to-module mapping is not in the PRD.** Section 5 names default roles but not what each holds. | Accept the Roles column above as the starting default-role matrix, then add it to section 5. Needs the accountant's review for segregation of duties |
| G3 | **Dashboard phase.** FR-DB-1 is not named in the Phase 1 scope; Phase 2 lists "dashboards" for the Flutter app. | Ship a simple web dashboard in P1 (four tiles, scoped); mobile dashboards stay P2 |
| G4 | **Unscheduled items.** Report builder (FR-RE-5) and custom fields (7) appear in FRs but in no phase. | Later |
| G5 | **Bank reconciliation in the pilot.** Phase 2 lists "MT940 and bank APIs", implying CSV import is Phase 1, but this is not stated. | CSV import and manual or rule-based matching in P1; confirm with OQ-5 |
| G6 | **Purchase returns vs debit notes.** FR-PU-1 lists "purchase returns" as a document; 4.8 says a Debit Note covers purchase returns. | One menu item, Debit notes, with a Return or Adjustment type. Same pattern as Credit notes on the sales side |
| G7 | **Reason codes have no master.** FR-CN-1 and the cheque bounce need reason codes, but no setup section defines them. | Add a simple Reason codes list under Finance setup (code, name, applies to, active) |
| G8 | Closed 10 Dec 2026: customers and vendors are the Customer and Vendor sub-ledgers; the sub-ledger type is set per ledger (3.5). | - |
| G9 | **Non-Tax Invoice.** Unclear whether it is a document type with its own number series or a print title (FIN-4, FIN-5). | Needs the Sri Lanka adviser; affects numbering series, not the menu |
| G10 | **Deferral release.** 3.6 says deferred income is "released on schedule" but no screen or job runs the release. | Add a "Deferred income" view under Accounting (schedule and released amounts) once the release method is defined; verify with local adviser |
| G11 | **Business-wise vs branch-wise customer** (OQ-9). Affects the Customers list filters only. | Leave the option off until OQ-9 is answered |

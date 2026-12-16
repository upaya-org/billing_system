# Data model

Status: draft for review by Subash and the ledger lead. Nothing is built; there are no migrations yet. SQL in this document illustrates constraints and is not final DDL.
Source: `beta_prd_updated.md` (sections 3, 4, 5, 7, 8.4, 9.2, 9.3), the Technical Plan (sections 6, 7, 8, 10), `docs/posting-rules.md`, `docs/menu-structure.md` and `docs/security.md`, plus the platform decisions in the project goal. Where these sources disagree, the conflict is listed in section 22 instead of being resolved silently.

> **Update 11 Dec 2026:** the ledger part of this design is now built. DM-10, DM-3, DM-6, DM-4, DM-1 and DM-2 are decided, and the build changed a few details of sections 9, 10 and 19. See [ledger engine 8](ledger-engine.md#8-decisions-taken-in-this-build); where the two differ, the code and `ledger-engine.md` win.

## Recommendation in one page

1. **PostgreSQL is the ledger's referee.** Every rule that keeps the books true (balance, immutability, gap-free numbers, period state, sub-ledger type, one segment, reversal once) is a constraint, trigger or `SECURITY DEFINER` function. The NestJS code checks the same rules first to give good error messages, but the database has the last word.
2. **`tenant_id` leads every key, and there is no separate company id.** One deployment holds one company, so the company *is* the tenant: `cfg.company` has `tenant_id` as its primary key. Every foreign key is composite `(tenant_id, x_id)`, so a row can never point at another tenant's row, and pooled mode later needs no schema change.
3. **One shared document shape.** Sales invoices, credit notes, purchase invoices, debit notes, receipts, payments, journals, contras and system vouchers all live in `doc.document` and `doc.document_line`, as the Technical Plan proposes. One set of triggers then enforces issue, numbering, immutability and segment rules for every type.
4. **A document is mutable only while it is a draft.** Issue is one function call, `doc.issue_document(id)`, that checks the period, takes the gap-free number, writes the voucher, writes the outbox event and freezes the document, in one transaction. After that, only its status can move (to Reversed or Voided), and only through functions.
5. **Ledger lines carry the rounded amount on one side, positive.** `NUMERIC(20,8)` columns with a check that the value equals its rounding to the currency's precision. No currency or exchange-rate column on any ledger table: books are in base currency only.
6. **What changes after issue lives in its own insert-only tables.** Allocations, linked-journal decisions, cheque states, authority submission attempts and approval actions are append-only rows next to the frozen document, never updates to it.
7. **Balances are derived.** `ledger.balance_delta` is appended in the posting transaction; a Graphile Worker job rolls it into `ledger.period_balance` by ledger, sub-ledger, branch, segment and period. A nightly job proves the balances equal the lines.

Ten schemas (section 1.5); the ledger core is six tables (section 10).

## How to read this

- **Recommendation** marks a design choice this document proposes for review. Anything decided in the project goal is stated as fact.
- **DM-n** marks an open question, collected in section 24. **PR-n**, **S-n**, **G-n**, **OQ-n** and **FIN-n** refer to the posting rules, security doc, menu doc and PRD.
- Tax and statutory points are marked **verify with local adviser**. The data model makes them configuration; it does not state any rule of law.
- Column lists are the important columns, not every column. Every business table also has the standard columns in 1.3.

## 1. Conventions

### 1.1 Keys and tenancy

| Rule | Detail |
|---|---|
| Primary key | `(tenant_id, id)` on every business table. `id` is a UUID v7 (time-ordered, so indexes stay compact). PostgreSQL 17 has no built-in v7 generator, so the app generates it; a `DEFAULT` can be added when the database version provides one (DM-1) |
| Foreign keys | Always composite: `FOREIGN KEY (tenant_id, ledger_id) REFERENCES cfg.ledger (tenant_id, id)`. This makes a cross-tenant reference impossible, not just unlikely |
| Codes | Human codes (ledger code, branch code, sub-ledger code) are unique per tenant: `UNIQUE (tenant_id, code)` |
| Company | `cfg.company` has `PRIMARY KEY (tenant_id)`. No `company_id` or `entity_id` column anywhere (conflict C-1) |
| Row-level security | On every business table, on `tenant_id` and, where relevant, branch and segment (section 19) |

```sql
CREATE TABLE cfg.ledger (
  tenant_id   uuid NOT NULL REFERENCES cfg.company (tenant_id),
  id          uuid NOT NULL,
  code        text NOT NULL,
  group_id    uuid NOT NULL,
  -- ...
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, group_id) REFERENCES cfg.account_group (tenant_id, id)
);
```

### 1.2 Types

| Value | Type | Rule |
|---|---|---|
| Money (amounts, rates, unit prices, tax rates) | `NUMERIC(20,8)` | Never `float`, never integer minor units (decided). Amounts on ledger lines, document totals and tax lines must equal their rounding to the currency's precision: `CHECK (amount = round(amount, 2))` for LKR and NPR (see 1.4) |
| Quantity | `NUMERIC(20,8)` | Display precision from system settings (PRD 3.2) |
| Dates | `date` (AD) | Every business date is stored in AD. Bikram Sambat is computed for display from `cfg.calendar_month`, a versioned table supplied by the Nepal pack (decided) |
| Timestamps | `timestamptz` | UTC |
| Enumerations | `text` with a `CHECK (x IN (...))`, or a lookup table where tenants or packs may add values | PostgreSQL `ENUM` types are avoided because adding or renaming a value is awkward in expand-then-contract migrations |
| Free-form extras | `jsonb` only for pack-defined fields (for example connector settings, pack-specific document fields) | Never for anything a constraint must check |

### 1.3 Standard columns

| Column | On | Notes |
|---|---|---|
| `tenant_id`, `id` | All business tables | 1.1 |
| `created_at`, `created_by` | All | `created_by` is a user or API client id (`iam.principal`) |
| `updated_at`, `updated_by` | Mutable tables only (masters, drafts) | Not present on vouchers, lines, audit or allocation tables, which are insert-only |
| `active` | Masters | Masters with postings are deactivated, never deleted (PRD 3.4 to 3.6). `DELETE` is not granted on masters to the app role |
| `row_version` | Mutable tables | Optimistic locking for edits from the UI and API |

### 1.4 Currency precision

Books are in base currency only, so there is exactly one currency per tenant: `cfg.company.base_currency` (LKR or NPR), locked after the first posting. Its precision (`cfg.currency.minor_units`, 2 for both) is copied into a stable SQL function `cfg.money_scale(tenant_id)` used by checks. **Recommendation:** because precision is 2 for both pilot currencies and is locked after first posting, the rounding check is a plain `CHECK (amount = round(amount, 2))` for now, and becomes a trigger check through `cfg.money_scale()` only when a pack brings a currency with different precision (DM-2).

### 1.5 Schemas

One PostgreSQL schema per module (Technical Plan 6). A module's tables are written only by that module's code or by the functions it owns; other modules read through its service interface or through views it publishes.

| Schema | Module | Holds |
|---|---|---|
| `iam` | Identity and Access | Principals, roles, permissions, scopes, approval rules and actions, sessions |
| `cfg` | Configuration | Company, branches, calendars, periods, hierarchy, dimensions, chart of accounts, sub-ledgers, parties, services, numbering, bill terms, payment modes, reason codes, settings |
| `tax` | Tax Engine | Country packs, tax types, tax codes, rates, categories, party rules, withholding classes |
| `doc` | Documents (shared by Sales, Purchases and Treasury) | Documents, lines, tax lines, terms, links, linked-journal decisions |
| `treasury` | Treasury | Allocations, cheques, withholding lines and certificates, post-difference details |
| `ledger` | Ledger Core | Vouchers, voucher lines, balance deltas, period balances, deferral schedules |
| `recon` | Banking and Reconciliation | Statements, statement lines, matches |
| `compliance` | Compliance Connectors | Authority submissions and attempts |
| `audit` | Audit | Entry log, system log, hash chain, anchors |
| `integration` | Integration | Outbox events, idempotency keys, webhook subscriptions (Phase 2), import jobs |

**Recommendation:** the `doc` schema is shared by three modules (Sales, Purchases, Treasury) through one Documents service, instead of one schema per module with three copies of the document rules. This bends the Technical Plan's "each module owns its own schema" rule on purpose; the Technical Plan itself says these documents "share this shape" (conflict C-2, DM-3).

## 2. Map of the model

```
cfg.company (tenant) ─┬─ cfg.branch ──────────────┐
                      ├─ cfg.fiscal_year ─ cfg.fiscal_period
                      ├─ cfg.hierarchy_level ─ cfg.hierarchy_node (segments, services' parents)
                      ├─ cfg.dimension ─ cfg.dimension_value (optionally tied to a segment)
                      ├─ cfg.account_group ─ cfg.ledger ─ cfg.ledger_role_map
                      ├─ cfg.sub_ledger_type ─ cfg.sub_ledger ─ cfg.party (customer, vendor, employee detail)
                      ├─ cfg.service ─ tax.service_tax_code ─ tax.tax_code ─ tax.tax_rate
                      └─ cfg.number_series ─ cfg.number_counter

doc.document ─┬─ doc.document_line ─┬─ doc.document_line_dimension
              │                     └─ doc.document_tax_line
              ├─ doc.document_term
              ├─ doc.document_link (credit note → invoice, invoice → linked journal, reversal → original)
              └─ ledger.voucher (1:1, at issue) ─ ledger.voucher_line ─ ledger.voucher_line_dimension
                                                └─ ledger.balance_delta → ledger.period_balance

treasury.allocation (receipt/payment/note ↔ invoice/bill)    treasury.withholding_line ─ treasury.withholding_certificate
treasury.cheque ─ treasury.cheque_event                       ledger.deferral_schedule
integration.outbox_event · integration.idempotency_key        audit.entry ─ audit.chain ─ audit.anchor
iam.principal ─ iam.role_assignment ─ iam.role ─ iam.role_permission     iam.approval_request ─ iam.approval_action
```

## 3. Company, branches, calendar and periods

| Table | Key columns | Rules |
|---|---|---|
| `cfg.company` | `tenant_id` (PK), name, registration no., address, tax registration no., `base_currency`, `onboarding_fiscal_year_id`, `pack_version_id`, `first_posting_at` | `base_currency`, decimal settings and pack calendar are locked once `first_posting_at` is set (trigger) |
| `cfg.company_option` | multiple branches, branch-wise customer, ledger sub-ledgers, business-wise customer (OQ-9) | One row per tenant. Options that change posting behaviour are logged in the system log |
| `cfg.company_setting` | `key`, `value`, `effective_from` | Effective-dated settings: deferral of advance income (Technical Plan A9), SSCL on/off, post-difference tolerance (PR-12). A setting change affects documents dated on or after `effective_from` only |
| `cfg.branch` | code, name, address, tax registration no., `sub_ledger_id`, `default_segment_id`, active | `CHECK (code ~ '^[^\s]{1,15}$')` for the Sri Lanka QQQQ part (PRD 3.4; the pack supplies the pattern). `default_segment_id` serves receipts, payments and contras with no allocated document (PR-2). Each branch has one Branch-type sub-ledger (section 5) |
| `cfg.fiscal_year` | code, start_date, end_date, state (Open, Closed) | Creating a year creates its 12 periods in the same transaction (PRD 3.8). Years may not overlap (exclusion constraint) |
| `cfg.fiscal_period` | fiscal_year_id, period_no (1 to 12), start_date, end_date, `state` (Open, SoftClosed, Closed), soft_closed_at/by, closed_at/by | No overlap per tenant; periods of one year cover it with no gaps (checked by the year-creation function). Nepal month boundaries come from the pack's calendar table (verify with local adviser) |
| `cfg.fiscal_period_event` | period_id, from_state, to_state, reason, approval_request_id | Insert-only history of every state change, including reopen (FR-PC-2 needs approval) |
| `cfg.calendar_month` | calendar (BS), year, month, start_date_ad, end_date_ad, pack_version_id | Read-only conversion data from the pack (Technical Plan A12) |

```sql
-- Periods never overlap within a tenant
ALTER TABLE cfg.fiscal_period ADD CONSTRAINT fiscal_period_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, daterange(start_date, end_date, '[]') WITH &&);
```

**Period state as a gate.** `ledger.assert_period_open(tenant_id, posting_date)` is called by the posting function (section 10.4). It reads the period `FOR SHARE`, so a concurrent close waits for in-flight postings, and the close in turn takes the period row `FOR UPDATE`.

**Closed years from migration** (PRD 11) are loaded with every period Closed and the year flagged `migrated_closed = true`; the reopen function refuses them.

## 4. Business hierarchy, segments and dimensions

| Table | Key columns | Rules |
|---|---|---|
| `cfg.hierarchy_level` | name, depth (1 to 5), `is_segment_level`, required_on_documents | Exactly one level is the **segment level**, the level a document's segment is picked from (DM-4). Default template: Business Unit → Business Segment → Service |
| `cfg.hierarchy_node` | level_id, parent_id, code, name, `path` (`ltree`), `is_leaf`, `default_income_ledger_id`, active | `parent_id` and `path` cannot change once the node or any descendant has postings (trigger). To restructure, create a new node and deactivate the old one (decided). Renames are allowed and logged |
| `cfg.dimension` | code, name, `tied_to_segment` (bool), required_on_lines | Tenant-defined dimensions: project, cost centre, salesperson, Service Type. Branch is not a dimension here; it is a header column (section 8) |
| `cfg.dimension_value` | dimension_id, code, name, `segment_id` (nullable), active | If the dimension is `tied_to_segment`, `segment_id` is required and names the segment the value belongs to. Service Type is not tied, so its values are allowed on any line (FR-GL-7) |

```sql
-- A node's parent and path are frozen once anything has posted under it
CREATE FUNCTION cfg.hierarchy_node_guard() RETURNS trigger AS $$
BEGIN
  IF (NEW.parent_id, NEW.path) IS DISTINCT FROM (OLD.parent_id, OLD.path)
     AND EXISTS (SELECT 1 FROM ledger.posted_node pn
                 WHERE pn.tenant_id = OLD.tenant_id AND pn.path <@ OLD.path) THEN
    RAISE EXCEPTION 'node % has postings and cannot be moved', OLD.code;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
```

`ledger.posted_node` is a small table (tenant, node, path) filled on first posting to a segment or service node, so the guard does not scan the ledger.

**Segment of a document** = one `hierarchy_node` at the segment level. **Service under segment** = the service's node `path` is a descendant of the segment's path (`service_path <@ segment_path`). Both checks run in the document-line trigger (section 8.4).

## 5. Chart of accounts, sub-ledgers and ledger roles

### 5.1 Tables

| Table | Key columns | Rules |
|---|---|---|
| `cfg.account_nature` | Assets, Liabilities, Equity, Income, Expense | Fixed system rows (PRD 3.5); `statement` = BalanceSheet or ProfitAndLoss |
| `cfg.account_group` | code, name, parent_id, nature, `path` (`ltree`), is_system | Any depth. Nature inherited from the parent (trigger). System groups cannot be deactivated |
| `cfg.ledger` | code, name, group_id, nature (copied from group), `sub_ledger_type_id` (nullable), flags, is_system, active | Ledgers only at leaves: a group never takes postings, and the posting trigger only accepts `cfg.ledger` ids. See flags below |
| `cfg.sub_ledger_type` | code (Customer, Vendor, Employee, Branch, Other, plus tenant types), is_system | Tenants may add types (PRD 3.5) |
| `cfg.sub_ledger` | type_id, code, name, `party_id` (nullable), `branch_id` (nullable), active | One row per customer, vendor, employee, branch or other. Unique code per tenant; code pattern per type (prefix plus running number) |
| `cfg.ledger_role` | role code, nature, required sub-ledger type | System list of the roles in posting rules 1.6: `TRADE_RECEIVABLES`, `TRADE_PAYABLES`, `OUTPUT_VAT`, `INPUT_VAT`, `SSCL_PAYABLE`, `INPUT_SSCL`, `WITHHOLDING_PAYABLE`, `WITHHOLDING_RECEIVABLE`, `ROUNDING_OFF`, `EXCHANGE_GAIN_LOSS`, `BANK_CHARGES`, `RETAINED_EARNINGS`, `SUSPENSE`, `DEFERRED_INCOME`, `DEFAULT_INCOME` |
| `cfg.ledger_role_map` | role, ledger_id, effective_from | Each company maps each role to one of its own ledgers (posting rules, "How to read this"). Protected system roles must be mapped before the first posting |
| `cfg.ledger_event` | ledger_id, change, old, new, approval_request_id | Insert-only history: flag changes (PR-20 logging), moves across natures (needs approved reclassification journal) |

**Ledger flags.** `is_control`, `is_cash`, `is_bank`, `manual_posting_allowed`, `is_contra` (contra income such as Freight Income Returns), `allow_negative` (false for cash ledgers, FR-RP-7).

- `is_cash` and `is_bank` are mutually exclusive (`CHECK (NOT (is_cash AND is_bank))`).
- **Recommendation:** `is_control` means "posted by system documents; closed to manual journals unless `manual_posting_allowed` is switched on" (PR-20). Which party a line names comes from `sub_ledger_type_id`, not from `is_control` (conflict C-5).
- `sub_ledger_type_id` cannot change once the ledger has postings (trigger, PRD 3.5).
- A ledger cannot be deleted; `active = false` stops new postings. Moving it to a group of another nature is refused by trigger unless the move carries an approved reclassification journal id.

### 5.2 Parties

PRD 3.5 says Customer and Vendor sub-ledgers *are* the customer and vendor masters, and "the same party can be a sub-ledger under several ledgers". **Recommendation:** split the legal identity from the sub-ledger.

| Table | Key columns | Rules |
|---|---|---|
| `cfg.party` | legal name, tax id (validated by the pack: 9-digit TIN in Sri Lanka, PAN in Nepal), registration status, residency, exemption flags, addresses, contacts | One row per real-world business or person. Personal fields tagged for data-protection export and erasure (Technical Plan 10; verify with local adviser) |
| `cfg.party_bank_account` | party_id, bank, account no. (**encrypted**: `ciphertext bytea`, `key_id`), active | Field-level envelope encryption (security 7). Changes go through approval (FR-PA-2) |
| `cfg.customer` | `sub_ledger_id` (PK part), party_id, branch_id (if branch-wise customer), credit limit, credit days, salesperson (dimension value), default segment | 1:1 with a Customer-type sub-ledger. Credit limit warns only (decided), so there is no constraint on it |
| `cfg.vendor` | `sub_ledger_id`, party_id, payment terms, default withholding class | 1:1 with a Vendor-type sub-ledger |
| `cfg.employee` | `sub_ledger_id`, party_id, employee no. | Only what advances and expense claims need; payroll is a plug-in |

A business that is both customer and vendor has one `party` and two sub-ledgers. Tax id and bank detail changes are made on the party and go to approval once.

### 5.3 Sample base chart

The data model ships with no fixed chart. Starter charts are pack data (PRD 3.5, 6.1). The PRD 3.5 sample loads as: natures 1 to 5 as system groups; 1103 Trade Receivables (sub-ledger type Customer, control, role `TRADE_RECEIVABLES`); 2101 Trade Payables (Vendor, control, `TRADE_PAYABLES`); 2103 Withholding Tax Payable (Vendor, control, `WITHHOLDING_PAYABLE`); 1105 Input VAT and 2102 Output VAT (no sub-ledger, control); 3102 Retained Earnings, 5304 Rounding Off (system). The posting rules also need Withholding Receivable (Customer), Exchange Gain/Loss, Bank Charges, Deferred Income, Suspense and SSCL Payable, which the PRD sample lacks (conflict C-9).

## 6. Services, tax and country packs

### 6.1 Services and the tax engine's data

| Table | Key columns | Rules |
|---|---|---|
| `cfg.service_type` | code, name, description, default income ledger, active | Default tax codes in `tax.service_type_tax_code` |
| `cfg.service` | `node_id` (leaf hierarchy node), branch_id (optional), name, type_id, unit, default rate, tax category, sales ledger, sales-return ledger, purchase ledger, `is_deferrable`, active | **Recommendation:** every service sits under a hierarchy node, so FR-GL-7 can check it against the segment; branch only restricts where it can be used (conflict C-11). Default rate only pre-fills a line (no pricing engine) |
| `tax.pack` / `tax.pack_version` | country, version, effective_from, checksum, citations | Loaded from YAML files in the repo (Technical Plan 8). `cfg.company.pack_version_id` pins one |
| `tax.tax_type` | code (VAT, LEVY, WITHHOLDING, or pack-defined), application point (Document or Settlement), label per pack | Withholding has application point Settlement (PRD 3.7) |
| `tax.tax_code` | `slug` (unique per tenant, never changes), name, printed label, type_id, calc order, compound, exempt, zero-rated, input ledger, output ledger, active | API callers name a tax code by slug (PRD 3.7) |
| `tax.tax_rate` | tax_code_id, rate, `effective_from`, `effective_to` | A rate change is a new row. No overlap per code (exclusion constraint) |
| `tax.tax_category`, `tax.party_rule`, `tax.threshold` | as PRD 3.7 | Pack data, editable by tax-masters role; every change logged with old and new values |
| `tax.service_tax_code` | service_id, tax_code_id, order | One or more tax codes per service |

```sql
ALTER TABLE tax.tax_rate ADD CONSTRAINT tax_rate_no_overlap
  EXCLUDE USING gist (tenant_id WITH =, tax_code_id WITH =,
                      daterange(effective_from, effective_to, '[]') WITH &&);
```

**VAT check by slug.** The API resolves the slug to `tax_code` and the rate effective on the document date, recomputes, and rejects a mismatch before anything is written (PRD 3.7). The stored `doc.document_tax_line` names the exact `tax_rate_id` and `pack_version_id` used, so a later rate change never alters an issued document and a credit note can reuse the original rate.

### 6.2 Other masters

| Table | Notes |
|---|---|
| `cfg.bill_term` | Master list: code, name, level (Line, Bill), external rate source (service or tax code) |
| `cfg.bill_term_sequence` | Per document type: ordered terms, each with ledger, sign, base (Basic, Taxable, Follow, Subtotal). **Recommendation:** ledger required on every discount term (PR-3) |
| `cfg.payment_mode` | Name, type, channel, wallet, logo (object key), active. Describes the method only; the cash or bank ledger is picked on the document |
| `cfg.reason_code` | Code, name, applies_to (credit note, debit note, cheque bounce, void, reversal), active. New master (gap G7) |
| `cfg.number_series` | Section 9 |

## 7. Settings for deferral and withholding

- **Deferral.** `cfg.company_setting('deferral_enabled', effective_from)` plus `cfg.service.is_deferrable` (decided). At line creation the document line snapshots `is_deferred` from both, so a later setting change never alters an issued invoice.
- **Withholding.** One module, labelled by the pack: TDS in Nepal, WHT in Sri Lanka. Rates, bases (gross or net of VAT), thresholds and certificate fields are pack data in `tax.*` with tax type `WITHHOLDING`; verify with local adviser (OQ-1). Data for withholding at settlement is in section 14.

## 8. Documents

### 8.1 Header: `doc.document`

| Column | Notes |
|---|---|
| `doc_type` | `SALES_INVOICE`, `CREDIT_NOTE`, `PURCHASE_INVOICE`, `DEBIT_NOTE`, `RECEIPT`, `PAYMENT`, `JOURNAL`, `CONTRA`, `POST_DIFFERENCE`, `REVERSAL`, `VOID`, `DEFERRAL_RELEASE`, `YEAR_END_CLOSE`, `OPENING_BALANCE`, `WITHHOLDING_REMITTANCE`. Lookup table `doc.document_type` so packs can add sub-types |
| `doc_subtype` | Sales, Service, Abbreviated (invoices, as the pack allows); Credit, Cash; Return, Adjustment (notes); Bank, Cash, Group (receipts and payments); Manual, Reversing, Allocation (journals) |
| `status` | `Draft`, `Submitted`, `Rejected`, `Discarded`, `Issued`, `Reversed`, `Voided`. Allowed values per type in `doc.document_type_status` (an invoice cannot be `Reversed`, PR-19) |
| `number` | Null while not issued. `UNIQUE (tenant_id, doc_type, number)` and `CHECK ((status IN ('Draft','Submitted','Rejected','Discarded')) = (number IS NULL))` |
| `number_series_id`, `number_seq` | The series and running number used; together unique |
| `document_date`, `posting_date` | `posting_date = document_date` for every type in MVP (posting rules 1.1); kept as two columns so a pack can separate them later |
| `branch_id` | Required |
| `segment_id` | Required on every document (decided). Must be a node at the segment level |
| `sub_ledger_id` | The customer or vendor on the header (null for journals and contras) |
| `cash_bank_ledger_id` | Cash invoice, receipt, payment, contra |
| `due_date`, `date_of_supply`, `place_of_supply` | Sales; Sri Lanka Tax Invoice fields (PRD 6.2.1) |
| `supplier_invoice_no` | Purchase invoice |
| `payment_mode_id`, `external_reference`, `narration` | |
| `price_includes_tax` | Per line in the PRD; header default only |
| `fx_reference_currency`, `fx_reference_amount`, `fx_reference_rate` | Reference text for print only. Never posted, never used in a calculation (decided) |
| Totals | `net_total`, `tax_total`, `terms_total`, `rounding_amount`, `gross_total`, all rounded |
| `reason_code_id` | Notes, reversals, voids |
| `void_allowed` | Snapshotted from the pack at issue (Technical Plan A4: a pack can switch void off) |
| `pdf_object_key`, `pdf_sha256` | Set once, by the PDF job, through a function (FR-BI-5) |
| `issued_at`, `issued_by`, `approval_request_id` | |
| `idempotency_key_id` | The request that created it |

```sql
-- Supplier invoice number unique per vendor, purchase invoices only (PRD 9.3)
CREATE UNIQUE INDEX doc_supplier_invoice_uq
  ON doc.document (tenant_id, sub_ledger_id, lower(supplier_invoice_no))
  WHERE doc_type = 'PURCHASE_INVOICE' AND status NOT IN ('Discarded', 'Rejected');
```

### 8.2 Lines

| Table | Key columns | Notes |
|---|---|---|
| `doc.document_line` | document_id, line_no, `doc_month`, service_id, ledger_id (journals, purchase lines), sub_ledger_id (journal lines on sub-ledger ledgers), description, quantity, rate, discount, `net_amount`, `is_deferred`, service_start, service_end, capitalise (purchase), `side` and `amount` (journals) | `doc_month` is the first day of the month the document was created; it is the partition key (section 20) and never changes |
| `doc.document_line_dimension` | line_id, dimension_id, dimension_value_id | One value per dimension per line |
| `doc.document_tax_line` | line_id (or document level), tax_code_id, `tax_rate_id`, `pack_version_id`, base, rate, amount | Frozen at issue. Credit notes copy from the original invoice's tax lines (posting rules 4) |
| `doc.document_term` | term_id, order, base, sign, ledger_id, amount | Bill terms applied, frozen at issue (PRD 3.8) |
| `doc.document_link` | from_document_id, to_document_id, `link_type`, from_line_id, to_line_id | `CREDITS` (note → invoice line), `ATTACHED_JOURNAL` (invoice → journal), `REVERSES`, `VOIDS`, `POST_DIFFERENCE_FOR`, `BOUNCE_OF`. Insert-only |

**Journal lines** use `side` (`D` or `C`) and a positive `amount`. The UI may accept a negative amount and flip the side before saving (PR-21, conflict C-10).

### 8.3 Draft rules

- Drafts and submitted documents are freely edited by the app role through the Documents service (`UPDATE` granted on `doc.*` only where `status IN ('Draft','Rejected')`, enforced by the immutability trigger below).
- **Recommendation:** a discarded draft becomes `Discarded`, not deleted, so the entry log has a complete history (DM-5). `DELETE` is not granted on `doc.*`.
- Drafts have no number and never touch the ledger.

### 8.4 Checks on every line (trigger `doc.line_check`)

Run on insert and update of lines while the document is a draft, and again inside `doc.issue_document`:

1. The service's node is under the document's segment: `service_node.path <@ segment.path`, else reject (FR-GL-7).
2. Each dimension value tied to a segment belongs to the document's segment, else reject. Values of untied dimensions (Service Type) are allowed.
3. A journal line's ledger is active and allows manual posting, unless the journal was created by the system (attached journal, opening balances).
4. A journal line names a sub-ledger exactly when its ledger has a sub-ledger type, of that type.
5. Inactive services, sub-ledgers and dimension values cannot be picked.

### 8.5 Immutability after issue

One generic trigger on `doc.document`, `doc.document_line`, `doc.document_tax_line`, `doc.document_term` and `doc.document_line_dimension`:

```sql
CREATE FUNCTION doc.freeze_after_issue() RETURNS trigger AS $$
DECLARE allowed text[] := ARRAY['status','updated_at','updated_by','row_version',
                                'pdf_object_key','pdf_sha256'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents are never deleted';
  END IF;
  -- any status change, on a draft too, only through the document functions
  IF TG_TABLE_NAME = 'document' AND NEW.status IS DISTINCT FROM OLD.status
     AND current_user <> 'ledger_owner' THEN
    RAISE EXCEPTION 'status changes only through document functions';
  END IF;
  IF doc.is_frozen(OLD.tenant_id, doc.header_id(TG_TABLE_NAME, OLD)) THEN
    IF TG_TABLE_NAME <> 'document'
       OR (to_jsonb(NEW) - allowed) <> (to_jsonb(OLD) - allowed)
       OR NOT doc.status_transition_ok(OLD.doc_type, OLD.status, NEW.status)
       OR (OLD.pdf_sha256 IS NOT NULL AND NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256)
       OR current_user <> 'ledger_owner' THEN
      RAISE EXCEPTION 'issued document % cannot be changed', OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
```

- `is_frozen` is true for `Issued`, `Reversed` and `Voided`.
- Allowed status transitions: `Draft → Submitted → Issued` (or `Rejected → Draft`), `Draft → Issued` when no approval rule applies, `Issued → Reversed` (not for invoices or notes), `Issued → Voided` (invoices and notes, special permission, pack allows).
- Inside a `SECURITY DEFINER` function, `current_user` is the function's owner. The document functions (`doc.submit_document`, `doc.issue_document`, `doc.reverse_document`, `doc.void_document`, `doc.set_pdf`) are owned by `ledger_owner`, so the trigger lets a status change through only when it comes from one of them. The app role cannot become `ledger_owner`, so a plain `UPDATE` from the app cannot change a status. A session flag was considered and rejected, because the app role could set it itself.
- An `INSERT` trigger refuses a new document whose status is not `Draft` or whose `number` is set, so issued rows cannot be created directly.

## 9. Numbering

| Table | Key columns | Rules |
|---|---|---|
| `cfg.number_series` | branch_id, fiscal_year_id, doc_type, doc_subtype (optional), pattern parts, padding, `restart_cycle` (Never, Monthly, Yearly, FiscalYear), max_length | Per branch, fiscal year and document type (PRD 3.8). Sri Lanka pattern `YYMMM_QQQQ_X` with no spaces and at most 40 characters comes from the pack. Restart cycle open (OQ-3) |
| `cfg.number_counter` | series_id, `cycle_key` (for example `26OCT`), next_value | One row per series and cycle, created on first use |

```sql
-- Called only from doc.issue_document, inside the issuing transaction.
CREATE FUNCTION cfg.take_number(p_tenant uuid, p_series uuid, p_date date)
RETURNS TABLE (number text, seq bigint) AS $$
DECLARE k text := cfg.cycle_key(p_tenant, p_series, p_date);
BEGIN
  INSERT INTO cfg.number_counter (tenant_id, series_id, cycle_key, next_value)
  VALUES (p_tenant, p_series, k, 1)
  ON CONFLICT (tenant_id, series_id, cycle_key) DO NOTHING;

  RETURN QUERY
  UPDATE cfg.number_counter c SET next_value = c.next_value + 1
  WHERE c.tenant_id = p_tenant AND c.series_id = p_series AND c.cycle_key = k
  RETURNING cfg.format_number(p_tenant, p_series, p_date, c.next_value - 1),
            c.next_value - 1;
END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, cfg;
```

- The `UPDATE` holds the counter row lock until commit. If anything later in the issue transaction fails, the whole transaction rolls back, including the counter, so no number is lost: this is what makes the series gap-free. It also means issues on one series are serialised; the PRD 9.4 limit (about 100 invoices/s per series) comes from here.
- No sequence objects: PostgreSQL sequences are not transactional and leave gaps.
- The issue transaction keeps the counter lock short by taking the number **last**, after every validation and tax calculation, just before the voucher insert.
- A nightly check proves each series has no gaps and no duplicates for each cycle (section 21).
- **Recommendation:** reversal, void, post difference, deferral release and year-end close vouchers get numbers from their own series per branch and fiscal year (PR-18).

## 10. Ledger

### 10.1 Tables

| Table | Key columns | Rules |
|---|---|---|
| `ledger.voucher` | `document_id` (unique: one voucher per document), `created_txid`, posting_date, period_id, branch_id, segment_id, `voucher_kind` (Normal, Reversal, Void), `reverses_voucher_id`, line_count, total_debit, total_credit, created_by | Insert-only. `UNIQUE (tenant_id, reverses_voucher_id)`: an original is reversed or voided at most once (Technical Plan invariant) |
| `ledger.voucher_line` | voucher_id, line_no, `posting_date` (partition key), ledger_id, sub_ledger_id, branch_id, segment_id, `debit`, `credit`, source_document_id, source_line_id, narration | Insert-only. Partitioned by month on `posting_date` |
| `ledger.voucher_line_dimension` | voucher_line key, dimension_id, dimension_value_id | Insert-only, same partitioning |
| `ledger.balance_delta` | ledger_id, sub_ledger_id, branch_id, segment_id, period_id, debit, credit, voucher_id | Appended per voucher in the posting transaction (one row per distinct key in the voucher). Partitioned by month |
| `ledger.period_balance` | ledger_id, sub_ledger_id, branch_id, segment_id, period_id, debit, credit, `rolled_up_to` | Maintained by a Graphile Worker job from deltas in micro-batches (PRD 9.2). Not authoritative: rebuildable from lines |
| `ledger.posted_node` | node_id, path, first_posted_at | Section 4 |

No currency, exchange-rate or foreign-amount column on any ledger table (decided; conflict C-3).

### 10.2 Line checks (constraints)

```sql
CREATE TABLE ledger.voucher_line (
  tenant_id     uuid    NOT NULL,
  id            uuid    NOT NULL,
  posting_date  date    NOT NULL,
  voucher_id    uuid    NOT NULL,
  ledger_id     uuid    NOT NULL,
  sub_ledger_id uuid,
  branch_id     uuid    NOT NULL,
  segment_id    uuid    NOT NULL,
  debit         numeric(20,8) NOT NULL DEFAULT 0,
  credit        numeric(20,8) NOT NULL DEFAULT 0,
  -- ...
  PRIMARY KEY (tenant_id, posting_date, id),
  FOREIGN KEY (tenant_id, voucher_id)    REFERENCES ledger.voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, ledger_id)     REFERENCES cfg.ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES cfg.sub_ledger (tenant_id, id),
  CHECK (debit >= 0 AND credit >= 0),
  CHECK ((debit = 0) <> (credit = 0)),          -- exactly one side, non-zero
  CHECK (debit = round(debit, 2) AND credit = round(credit, 2))
) PARTITION BY RANGE (posting_date);
```

A row trigger on `voucher_line` (BEFORE INSERT, runs on every partition) checks what a plain constraint cannot:

1. The ledger is active.
2. Sub-ledger present exactly when the ledger has a sub-ledger type, and of that type; the sub-ledger is active (FR-GL-5).
3. `segment_id`, `branch_id` and `posting_date` equal the voucher header's (one segment per document, FR-GL-4).
4. Dimension values tied to a segment belong to this segment (on `voucher_line_dimension`).

Leaf-only posting needs no check: lines reference `cfg.ledger`, and groups are a different table.

### 10.3 Balance check (deferred constraint trigger)

```sql
CREATE FUNCTION ledger.check_voucher_balanced() RETURNS trigger AS $$
DECLARE d numeric; c numeric; n int;
BEGIN
  SELECT coalesce(sum(debit),0), coalesce(sum(credit),0), count(*)
    INTO d, c, n
    FROM ledger.voucher_line
   WHERE tenant_id = NEW.tenant_id AND voucher_id = NEW.id
     AND posting_date = NEW.posting_date;
  IF n < 2 OR d <> c OR d <> NEW.total_debit OR c <> NEW.total_credit
     OR n <> NEW.line_count THEN
    RAISE EXCEPTION 'voucher % unbalanced or incomplete: Dr % Cr % lines %',
      NEW.id, d, c, n;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER voucher_balanced
  AFTER INSERT ON ledger.voucher
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger.check_voucher_balanced();
```

- The trigger sits on the **header** (not partitioned), fires at commit after all lines are in, and also proves the declared line count and totals, so a later stray insert of an extra line into an old voucher is also caught: `voucher_line` inserts are allowed only inside `ledger.post_voucher` (grants, 19.2), and the line trigger refuses a line whose voucher was created in an earlier transaction (`voucher.created_txid = txid_current()`).
- The app never inserts into ledger tables directly. `ledger.post_voucher(request jsonb)` (`SECURITY DEFINER`, owned by a role with only ledger insert rights) builds header, lines, dimensions and deltas.

### 10.4 Period and permission check

Inside `ledger.post_voucher`:

```sql
SELECT state INTO s FROM cfg.fiscal_period
 WHERE tenant_id = p_tenant AND p_date BETWEEN start_date AND end_date
 FOR SHARE;
IF s IS NULL OR s = 'Closed' THEN RAISE EXCEPTION 'period closed or missing'; END IF;
IF s = 'SoftClosed' AND NOT iam.has_permission(
     p_tenant, current_setting('app.principal_id')::uuid,
     'period', 'post_soft_closed', p_branch, p_segment) THEN
  RAISE EXCEPTION 'posting into a soft-closed period needs permission';
END IF;
```

**Recommendation:** check the permission in the database from `iam` tables, not from a flag the app sets, because a bug that sets the flag wrongly would otherwise pass. It is still defence against bugs, not against a compromised app, since the app sets `app.principal_id` (security 3.1). The Technical Plan also asks for an approval reference on soft-closed postings; the PRD asks only for the role (conflict C-6, DM-6).

### 10.5 Ledger-touching rules summary

| Invariant | Where enforced |
|---|---|
| Debits equal credits, at least 2 lines | Deferred constraint trigger on `ledger.voucher` |
| Amounts positive, one side, rounded | Check constraints on `voucher_line` |
| Leaf, active ledger | FK to `cfg.ledger` plus line trigger |
| Sub-ledger type matches | Line trigger |
| One segment, branch, date per voucher | Line trigger |
| Segment-tied dimensions match | Line-dimension trigger |
| Period state and soft-close permission | `ledger.post_voucher` |
| Insert-only | No `UPDATE`/`DELETE` grant plus trigger raising on any `UPDATE`/`DELETE` |
| One voucher per document | `UNIQUE (tenant_id, document_id)` |
| Reversed at most once, mirror exact | `UNIQUE (tenant_id, reverses_voucher_id)` plus mirror check in `doc.reverse_document` |
| Gap-free number | Locked counter row in the same transaction (section 9) |
| Ledger touched only at issue | Only `doc.issue_document`, `doc.reverse_document`, `doc.void_document` call `ledger.post_voucher` |

## 11. The issue transaction

`doc.issue_document(p_tenant, p_document_id)` runs everything below in one transaction. Any failure rolls back all of it, so the document stays a draft, no number is used and nothing is posted.

1. Lock the document row `FOR UPDATE`; check it is `Draft` or approved `Submitted`; check approval rules (section 16).
2. Re-run line checks (8.4) and recompute tax from frozen inputs; reject if any total differs from the stored draft totals.
3. Build the posting request from posting rules (role map, service ledgers, terms, deferral flag).
4. Check the period (10.4).
5. Take the number (section 9).
6. `ledger.post_voucher(...)`: header, lines, dimensions, balance deltas.
7. Set `number`, `status = 'Issued'`, `issued_at`, `issued_by`.
8. Write deferral schedule rows for deferred lines (section 15).
9. Insert `integration.outbox_event` rows: `document.issued` (PDF, webhook, balance roll-up) and, when the pack has a connector and sync is on, `authority.submit`.
10. Insert the audit entry (section 17).
11. Commit. The deferred balance trigger runs here.

**Invoice with an attached journal** (FR-BI-6). The API request creates two drafts linked by `doc.document_link (ATTACHED_JOURNAL)` and calls `doc.issue_document_group(p_tenant, ARRAY[invoice_id, journal_id])`, which runs steps 1 to 10 for each document inside one transaction. Each gets its own number from its own series, each has its own voucher and balance check. **Recommendation:** the journal must carry the invoice's segment (PR-6), checked in the group function. If either fails, neither issues and neither number is used (PRD acceptance).

## 12. Corrections: notes, reversal and void

| Action | Data written | Original document |
|---|---|---|
| Credit note / debit note | A new `CREDIT_NOTE` or `DEBIT_NOTE` document with `document_link (CREDITS)` to the original invoice or bill line, tax lines copied from the original's frozen rates, reason code. Issued like any document | Unchanged; its open balance falls through an allocation (section 13) |
| Reverse (receipts, payments, journals, contras, post difference) | `doc.reverse_document(id, date, reason)`: a `REVERSAL` document linked `REVERSES`, whose voucher mirrors the original's lines exactly (same ledgers, sub-ledgers, segment, dimensions, sides swapped), `voucher.reverses_voucher_id` set | `status = 'Reversed'` |
| Void (sales invoices and notes) | `doc.void_document(id, date, reason)`: needs the Void permission (checked in the function) and step-up MFA (checked by the API, recorded in the audit entry); a `VOID` document linked `VOIDS` with a mirror voucher; outbox `authority.submit` for the void | `status = 'Voided'`, number kept |

- The mirror check compares the new lines to the original's line by line inside the function; nothing is recalculated (posting rules 12).
- The reversal or void date must be in an Open period, or Soft-closed with permission. The original period is never reopened.
- **Reversing a receipt or payment** inserts reversing allocation rows (13.2) in the same transaction, so the invoices it settled are open again.
- **Voiding an invoice with allocations** first inserts reversing allocation rows, moving the receipts back on account, then posts the void.
- **Voiding a deferred invoice** mirrors the original (debits Deferred Income) and also reverses releases already posted, in the same voucher, so Deferred Income for that invoice returns to zero. Unreleased schedule rows are cancelled (section 15).
- **Linked journal.** Reversing or voiding an invoice inserts `doc.linked_journal_decision (journal_id, status = 'Pending', raised_by_document_id)`. The user later inserts a second row with `Reversed` (and the reversal's id) or `Kept`. The current state is the latest row. Insert-only; the journal itself is untouched (FR-BI-6).

## 13. Receipts, payments, allocation and cheques

### 13.1 Settlement documents

Receipts and payments are `doc.document` rows (`RECEIPT`, `PAYMENT`) with:

- header: cash or bank ledger, payment mode, cheque details (or a `treasury.cheque` link), narration;
- one line per party for group receipts and payments (`sub_ledger_id`, gross settled amount);
- withholding lines in `treasury.withholding_line` (section 14).

**Segment** (PR-2 recommendation): the API picks the segment of the first allocated document, else the branch's `default_segment_id`; the user can change it before issue.

**Cash cannot go negative** (FR-RP-7). Checked in `ledger.post_voucher` for ledgers with `allow_negative = false`: it locks that ledger's running balance row (`ledger.cash_balance`, one row per cash ledger, updated in the posting transaction) and refuses a credit that would take it below zero. **Recommendation:** this is the only synchronously maintained balance; all others are rolled up after commit so busy ledgers do not become lock hot-spots (DM-7).

### 13.2 Allocation (`treasury.allocation`)

| Column | Notes |
|---|---|
| `settling_document_id` | Receipt, payment, credit note, debit note, post difference, or a journal on a control ledger |
| `target_document_id` | Invoice or bill being settled (or a debit-side item for vendor advances) |
| `sub_ledger_id` | Must equal both documents' party (trigger) |
| `amount` | Positive for an allocation; a reversing row has `reverses_allocation_id` and the same amount, and cancels it |
| `allocated_on`, `method` (OldestFirst, Manual, Auto) | |

- Insert-only ("reversed, never deleted", Technical Plan 7). Changing an allocation is a reversing row plus a new row.
- **Matching is not a posting** (posting rules 5): allocation rows never touch `ledger.*`.
- Trigger checks: both documents are `Issued`; the sum of live allocations against a target never exceeds the target's gross total; the sum from a settling document never exceeds its settled amount. These use `SELECT ... FOR UPDATE` on both documents' open-item rows (below) to stop two concurrent allocations from over-settling.
- **On account** is simply the unallocated part of a settling document. No separate advance record.

`treasury.open_item` holds one row per issued invoice, bill, receipt, payment and note: `document_id`, `sub_ledger_id`, `original_amount`, `open_amount`, `due_date`, `segment_id`. Created at issue, `open_amount` updated by the allocation trigger. It is the one mutable treasury table; it is derived (rebuildable from documents and allocations) and checked nightly. Ageing, outstanding and statements read it (PRD 4.10).

### 13.3 Post difference

A `POST_DIFFERENCE` document linked `POST_DIFFERENCE_FOR` to the receipt or payment, with `treasury.post_difference_detail (target_document_id, kind = ExchangeGainLoss | BankCharges, amount)`. It posts its own voucher (PR-11) and inserts an allocation closing the target's remaining open amount. Approval above the company tolerance (PR-12) is an approval rule on this document type.

### 13.4 Post-dated cheques

| Table | Notes |
|---|---|
| `treasury.cheque` | Direction (received, issued), party sub-ledger, bank name, cheque no., cheque date, amount, `receipt_document_id` (once deposited) |
| `treasury.cheque_event` | Insert-only: Recorded, Deposited, Cleared, Bounced, with date, reason code, bank charges, and the reversal document id for a bounce |

The current state is the latest event. A bounce calls `doc.reverse_document` on the receipt (which removes its allocations) and creates a bank-charges payment or journal (posting rules 5; PR-10 open).

## 14. Withholding

One module for TDS (Nepal) and WHT (Sri Lanka); labels, rates, bases, thresholds and certificate fields come from the pack (verify with local adviser).

| Table | Key columns | Notes |
|---|---|---|
| `tax.withholding_class` | code, tax_code_id, base rule (Gross, NetOfVat, pack-defined), threshold ids | Pack data. Vendors and services carry a default class |
| `treasury.withholding_line` | settlement_document_id, `direction` (Withheld by us = payable, Withheld from us = receivable), sub_ledger_id, target_document_id, base_amount, tax_rate_id, amount, certificate_id | Written as part of the receipt or payment draft; frozen at issue. Posts to the ledger mapped to `WITHHOLDING_PAYABLE` or `WITHHOLDING_RECEIVABLE` with the party's sub-ledger |
| `treasury.withholding_certificate` | direction, number, date, sub_ledger_id, period, total, pack fields (`jsonb`), pdf key | Certificates we issue to vendors and those we receive from customers (FR-RP-5) |
| `treasury.withholding_remittance_item` | remittance_document_id, withholding_line_id, amount | **Recommendation:** remittance lists each withheld item it covers (PR-16), so the sub-ledger report on Withholding Payable reconciles per vendor |

## 15. Deferral of advance income

| Table | Notes |
|---|---|
| `doc.document_line` | `is_deferred` (snapshot at creation), `service_start`, `service_end` (new fields, PR-17) |
| `ledger.deferral_schedule` | One row per deferred line and period: line key, period_id, segment_id, amount, `status` (Planned, Released, Cancelled), release_document_id. Amounts are straight-line by month; the last row takes the rounding remainder so the rows sum exactly to the deferred amount (check at insert) |
| `ledger.deferral_schedule_event` | Insert-only status changes, so the schedule's history survives |

A system job creates one `DEFERRAL_RELEASE` document per period and segment, dated the last day of the period, from all `Planned` rows due, and marks them `Released` through a function. The soft-close checklist refuses to close a period with `Planned` rows due in it (FR-PC-1). All of this is a recommendation for the accountant (PR-17, gap G10). VAT is not deferred by this model; verify with local adviser.

## 16. Identity, permissions and approvals (`iam`)

| Table | Key columns | Notes |
|---|---|---|
| `iam.principal` | kind (User, ApiClient), keycloak_subject, display name, active | Identities live in Keycloak (decided); this row is the local handle every `created_by` points at |
| `iam.role`, `iam.permission` | permission = (module, action) from PRD 5 | Default roles seeded (Tenant Admin, Accountant, ...), editable |
| `iam.role_permission` | role_id, permission_id | |
| `iam.role_assignment` | principal_id, role_id, scope kind (All, Own, Branches, Nodes, DimensionValues), scope ids | Node scope includes descendants (`ltree <@`) |
| `iam.sod_conflict` | permission pair, reason | Security 3.2 list, used for warnings and access review |
| `iam.approval_rule` | module, doc_type, amount from/to, ledger, node, approver role, levels | By module, amount, account and node (PRD 5) |
| `iam.approval_request` | document_id or change ref, rule_id, status | |
| `iam.approval_action` | request_id, level, principal_id, decision, reason, at | Insert-only. Trigger refuses `principal_id = document.created_by` (no self-approval, Technical Plan 10) |
| `iam.session` | hashed session id, principal_id, created, last_seen, expires, revoked | BFF sessions in PostgreSQL (security 2.3) |
| `iam.api_client` | principal_id, keycloak client id, scopes, ip allowlist, rotated_at | Secrets are in Keycloak; nothing secret here |

```sql
CREATE FUNCTION iam.no_self_approval() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.approval_request r
             JOIN doc.document d ON (d.tenant_id, d.id) = (r.tenant_id, r.document_id)
             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.request_id
               AND d.created_by = NEW.principal_id) THEN
    RAISE EXCEPTION 'self-approval is not allowed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
```

## 17. Audit log

| Table | Key columns | Notes |
|---|---|---|
| `audit.entry` | `seq` (bigint, from a sequence; gaps are harmless here), log (Entry, System), at, principal_id, ip or client id, action, object type, object id, `before` jsonb, `after` jsonb, reason, correlation id, step_up_at | Insert-only for the app role; no `UPDATE`/`DELETE` for anyone but `owner`, and a trigger raises on both. Partitioned by month on `at` |
| `audit.chain` | seq, entry key, prev_hash, hash | Written only by `audit_writer` (security 6.1). A worker walks entries in `seq` order after commit and chains them (Technical Plan 10), so writes never wait on a chain lock |
| `audit.anchor` | date, last seq, hash, object key | Daily anchor also written to write-once object storage |

- Entry log: every document and voucher state change (FR-AU-1). System log: configuration with old and new values, logins, permission changes, API clients, support access grants (security 3.3).
- The audit entry is inserted in the same transaction as the change it records, so a change without its audit row cannot commit.
- Personal data in `before`/`after` follows the masking rules in security 11.1 (no bank account numbers or credentials in clear).
- **Note:** because `seq` comes from a sequence, a rolled-back transaction leaves a gap. The hash chain covers committed entries in order, so gaps do not weaken it, but the chain worker must wait for in-flight transactions before chaining past a gap (DM-8).

## 18. Outbox, idempotency and authority submissions

| Table | Key columns | Notes |
|---|---|---|
| `integration.outbox_event` | event id, type (`document.issued`, `document.voided`, `authority.submit`, `period.closed`, ...), aggregate id, payload jsonb, created_at | Written in the same transaction as the change. The same transaction calls `graphile_worker.add_job(...)` with the event id, so the job and the event commit together (Graphile Worker stores jobs in PostgreSQL, which is what makes this an outbox without a broker). Kept 30 days for webhook replay (PRD 7), then archived |
| `integration.idempotency_key` | principal_id, key, request_hash, status, response_code, response_body, document_id, created_at | `UNIQUE (tenant_id, principal_id, key)`. A replay with the same hash returns the stored response; a different hash returns 409 (security 4). Kept at least 24 hours (DM-9) |
| `compliance.authority_submission` | document_id, kind (Issue, CreditNote, Void), connector, payload object key, payload sha256, status (Pending, Sent, Acknowledged, Failed), ack reference | One per document event. Payload in write-once storage |
| `compliance.authority_attempt` | submission_id, attempt no., at, http status, error, response object key | Insert-only retry history; manual re-sync adds attempts (FR-TX-2) |

Unacknowledged submissions block soft close (Technical Plan 9; FR-PC-1 checklist).

## 19. Row-level security and database roles

### 19.1 Policies

Every business table has RLS `ENABLE` and `FORCE`. The app sets, at the start of each transaction, `SET LOCAL app.tenant_id`, `app.principal_id`, `app.scope_branches`, `app.scope_paths` (security 3.1). If a setting is missing, `current_setting(..., true)` returns null and the policy matches no rows.

```sql
ALTER TABLE doc.document ENABLE ROW LEVEL SECURITY;
ALTER TABLE doc.document FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON doc.document
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

CREATE POLICY data_scope ON doc.document AS RESTRICTIVE
  USING (iam.in_scope(tenant_id, branch_id, segment_id, created_by));
```

- `tenant_isolation` is on every table from day one (security 6.2), even with one tenant per deployment.
- `data_scope` (restrictive, so it narrows the tenant policy) is on documents, voucher lines, open items, allocations and balances. `iam.in_scope` reads the transaction's scope settings: All, Own entries, branches, node paths (`segment_path <@ ANY(scope_paths)`), dimension values. It is `STABLE` and `LEAKPROOF`-reviewed so the planner can use indexes.
- Company-wide ledgers stay company-wide: a user scoped to FTL sees XYZ's FTL invoices and their open amounts, not the PTL ones (Technical Plan A7).
- Masters (`cfg.*`) carry only the tenant policy; field-level restrictions (bank details, cost prices) are applied by the API's DTOs (security 3.1).

### 19.2 Grants by role

Roles from security 6.1.

| Object | `app` | `report_ro` | `audit_writer` |
|---|---|---|---|
| `cfg.*`, `tax.*` masters | SELECT, INSERT, UPDATE (no DELETE) | SELECT via views | - |
| `doc.*` | SELECT, INSERT, UPDATE (trigger limits to drafts) | SELECT via views | - |
| `ledger.voucher`, `voucher_line`, `balance_delta` | SELECT only; writes only through `ledger.post_voucher` | SELECT via views | - |
| `ledger.period_balance` | SELECT; roll-up job runs as a dedicated `ledger_worker` role | SELECT | - |
| `treasury.allocation`, `*_event`, `iam.approval_action`, `doc.linked_journal_decision`, `doc.document_link` | SELECT, INSERT only | SELECT via views | - |
| `audit.entry` | INSERT, SELECT | - | SELECT |
| `audit.chain`, `audit.anchor` | SELECT | - | INSERT, SELECT |
| Functions `doc.issue_document`, `doc.reverse_document`, `doc.void_document`, `cfg.take_number`, `ledger.post_voucher` | EXECUTE (all `SECURITY DEFINER`, fixed `search_path`, owned by `ledger_owner`) | - | - |

No app role has `BYPASSRLS`, `TRUNCATE`, DDL or `DELETE` on any table that holds issued data.

## 20. Partitioning, indexes and retention

| Table | Partitioning | Main indexes |
|---|---|---|
| `ledger.voucher_line` | Monthly by `posting_date` (PRD 9.2) | `(tenant_id, ledger_id, sub_ledger_id, posting_date)`, `(tenant_id, voucher_id)`, `(tenant_id, segment_id, posting_date)` |
| `ledger.voucher_line_dimension`, `ledger.balance_delta` | Monthly | By ledger key and period |
| `doc.document_line`, `doc.document_tax_line`, `doc.document_line_dimension` | Monthly by `doc_month` (Technical Plan 7) | `(tenant_id, document_id)`; `doc_month` is part of the primary key, and tables referencing a line (credit note links, deferral schedule) carry it |
| `audit.entry` | Monthly by `at` | `(tenant_id, object_type, object_id)` |
| `doc.document` | Not partitioned (about 150,000 rows a day at the PRD's large-tenant target; revisit past 500 million rows) | `(tenant_id, doc_type, status, document_date)`, `(tenant_id, sub_ledger_id, document_date)`, number unique |

- Partitions are created ahead by a scheduled job (12 months forward).
- Closed fiscal years past retention move to cold storage; a year inside retention stays on a read replica (Technical Plan 7). Retention is a pack setting, verify with local adviser (OQ-6).
- Indexes always lead with `tenant_id` (PRD 9.2).

## 21. Checks that run after commit

| Job | Proves | On failure |
|---|---|---|
| Balance roll-up (continuous) | `period_balance` = sum of `balance_delta` | Retries; alerts if lag > 5 minutes |
| Ledger invariant (nightly, and after every restore) | Every voucher balances; `period_balance` = sum of `voucher_line`; for each ledger with a sub-ledger type, sum of sub-ledger balances = ledger balance (PRD 3.5 acceptance); Trial Balance debits = credits | Pages on-call (PRD 8.2) |
| Numbering (nightly) | Each series and cycle runs 1..n with no gap or duplicate | Pages on-call |
| Open items (nightly) | `open_item.open_amount` = original minus live allocations | Alert; rebuild |
| Audit chain (nightly) | Chain verifies; anchor written | Pages on-call (security 11.2) |
| Deferral (before soft close) | No `Planned` schedule rows due in the period | Blocks soft close |

## 22. Conflicts found

These are inconsistencies between the sources. The decisions in the project goal win where they apply; the rest need a call.

| ID | Conflict | Sources | Proposed resolution |
|---|---|---|---|
| C-1 | Technical Plan 7 puts `tenant_id` **and** `entity_id` on every table; PRD and the decision are one company per deployment, with `tenant_id` only | Technical Plan 1, 7; PRD 3.1, 9.2 | `tenant_id` only; the company is the tenant. Multi-company would be a later, explicit change (DM-10) |
| C-2 | Technical Plan says each module owns its own schema, and also that sales, purchase and treasury documents share one shape | Technical Plan 6, 7 | One shared `doc` schema behind a Documents service (DM-3) |
| C-3 | Technical Plan's `voucher_line` has `currency`, `fx_rate` and base amounts, and the balance check is "per currency and in base currency" | Technical Plan 7 vs decision "books in base currency only" | Drop all currency columns from ledger tables; foreign amount and rate only as reference text on the document header |
| C-4 | Technical Plan: hierarchy re-parenting is "a new row with dates"; `hierarchy_node` has `effective_from/to` | Technical Plan 7 vs decision "create a new node and deactivate the old" | No effective dating on nodes; parent frozen after postings; new node plus deactivate |
| C-5 | Technical Plan: "lines on a control ledger must carry a party; lines on other ledgers must not". PRD and decision: sub-ledger type is set per ledger, on any ledger | Technical Plan 7 vs PRD 3.5, FR-GL-5 | Rule driven by `sub_ledger_type_id`; `is_control` only closes the ledger to manual journals (PR-20) |
| C-6 | Soft-closed posting: Technical Plan needs the permission **and** an approval reference; PRD and decision say role-controlled | Technical Plan 7 vs PRD 3.8, FR-GL-6 | Role only, checked in the database (DM-6) |
| C-7 | Technical Plan A7: segment "required on income and expense lines only". PRD FR-GL-4 and posting rules 1.2: every line inherits the document's segment | Technical Plan 2 vs PRD 4.1 | Every voucher line carries the segment |
| C-8 | Technical Plan's Sales module owns "recurring and deferral schedules, price lists"; price lists are out (no pricing engine) and recurring billing is deferred after MVP | Technical Plan 6 vs decisions | No price list tables; deferral schedules live in `ledger` because they post |
| C-9 | PRD 3.5 sample chart lacks ledgers the posting rules need (Withholding Receivable, Exchange Gain/Loss, Bank Charges, Deferred Income, Suspense, SSCL Payable), though Exchange Gain/Loss and Suspense are named as protected system ledgers | PRD 3.5 vs posting rules 1.6 | Ledger roles list (5.1) is the contract; the Sri Lanka starter chart must map every role |
| C-10 | PRD 4.8 / FIN-22: negative journal line amounts allowed. Posting rules PR-21: store positive, flip side | PRD 4.8 vs posting rules 13 | Store positive with `side` (constraint in 10.2); UI may flip |
| C-11 | PRD 3.6: a service belongs to "branch or hierarchy node" and is unique by name plus branch; FR-GL-7 needs every service under a segment | PRD 3.6 vs FR-GL-7 | Every service has a hierarchy node; branch is an optional restriction (DM-11) |
| C-12 | Technical Plan's `period_balance` is keyed by account, node and period; the sub-ledger report and its roll-up acceptance need sub-ledger (and branch) in the key | Technical Plan 7 vs PRD 3.5, FR-RE-1 | Key by ledger, sub-ledger, branch, segment, period |
| C-13 | PRD 4.1 statuses include "Reversed" for all documents; posting rules PR-19 say invoices are corrected only by credit note or void | PRD 4.1 vs posting rules 12 | Allowed statuses per document type (`doc.document_type_status`) |
| C-14 | PRD 4.1 says soft-closed posting needs "the close permission (4.11)"; period close is 4.12, and the permission is "post in soft-closed period" (PRD 5) | PRD 4.1 | Editorial fix in the PRD |
| C-15 | Security 6.1 says the app may `UPDATE` "only on draft tables"; issued documents still change status (Reversed, Voided) and get their PDF hash after issue | Security 6.1 vs PRD 4.1, FR-BI-5 | Status and PDF hash change only through `SECURITY DEFINER` functions; the freeze trigger allows nothing else (8.5) |

## 23. Not covered here

- Bank reconciliation detail (`recon.*`): statement import, match rules, matches and period finalisation follow once OQ-5 names the banks. CSV import is the pilot scope (gap G5).
- Gateway settlement, payment runs and webhooks (Phase 2).
- Posting rules table for plug-in events (PRD 7): its shape follows once posting rules are signed off.
- Custom fields, report builder, recurring and milestone billing (Later or after MVP).
- Nepal specifics (VAT book, Annex-13, materialised sales view, OQ-13): through the Nepal pack, Phase 3.
- Physical sizing, connection pooling and replica setup: Technical Plan 11.

## 24. Open questions

| ID | Question | Recommendation | Who |
|---|---|---|---|
| DM-1 | UUID v7 generated by the app, or wait for a database version with a built-in generator? | App-generated now; database default later | Ledger lead |
| DM-2 | Hard-code 2-decimal checks while LKR and NPR are the only currencies, or look up precision per tenant from day one? | Hard-code now; switch to lookup when a pack brings another precision | Ledger lead |
| DM-3 | Accept one shared `doc` schema for all document types (C-2)? | Yes | Subash, ledger lead |
| DM-4 | Is the document segment always one fixed hierarchy level (for example Business Segment), or may a document pick a node at any level? | One fixed segment level per company | Subash, accountant |
| DM-5 | Discarded drafts: keep as `Discarded` or delete? | Keep | Subash |
| DM-6 | Soft-closed posting: role only, or role plus an approval (C-6)? | Role only, as the PRD says | Subash, accountant |
| DM-7 | Keep a synchronously locked running balance only for cash ledgers (FR-RP-7)? What about bank ledgers with overdrafts? | Cash ledgers only; banks may go negative | Accountant |
| DM-8 | Audit sequence gaps from rolled-back transactions: acceptable given the hash chain? | Yes; the chain covers committed rows, gaps are explained by design | Ledger lead, auditor |
| DM-9 | How long are idempotency keys kept? | 7 days (longer than any client retry window) | Subash |
| DM-10 | Drop `entity_id` from the Technical Plan in favour of `tenant_id` only (C-1)? | Yes; update the Technical Plan | Subash |
| DM-11 | Must every service sit under a hierarchy node (C-11)? | Yes | Subash, accountant |
| DM-12 | Allocation against a credit note: does a credit note always settle its own invoice first (automatic allocation at issue), or stay on account? | Allocate to its invoice automatically at issue | Accountant |
| DM-13 | Opening balances: one `OPENING_BALANCE` document per ledger and segment, plus open items loaded as issued historic documents with their original numbers outside the live series? | Yes; historic numbers kept as `external_reference`, not as series numbers | Accountant |
| DM-14 | Year-end close: one closing voucher per segment (posting rules 13) dated the last day of the year, in the last period, before hard close? | Yes | Accountant |
| DM-15 | Should `doc.document` be partitioned too, or only its lines? | Lines only until a measured need | Ledger lead |
| DM-16 | Is the `current_user = 'ledger_owner'` test in triggers (8.5) a sound way to tell function writes from direct app writes, including on the managed PostgreSQL we choose? | Yes; prove it in the first ledger spike with a test that a direct `UPDATE` as the app role fails | Ledger lead |

# Posting rules

Status: draft for review by the accountant (not yet hired) and the Sri Lanka tax adviser. Nothing here is signed off.
Source: `beta_prd_updated.md` (sections 3.4 to 3.8, 4.1 to 4.8, 4.12) and `docs/menu-structure.md`, plus the platform decisions in the project goal. This document is the first answer to PRD open question **OQ-7** (which ledgers each document type debits and credits).

## How to read this

- Each section covers one document type: **when** it posts, **what** it debits and credits, which **sub-ledger** each line carries, how the **business segment** and dimensions are set, and how **rounding** works.
- Ledger names are the roles a ledger plays (for example "Trade Receivables"), not fixed codes. Each company maps a role to one of its own ledgers in setup. Codes in examples come from the sample chart in PRD 3.5.
- **Dr** = debit, **Cr** = credit. `[Customer: ABC]` means the line names sub-ledger ABC.
- Tax rates in examples (VAT 18%, SSCL 2.5%, withholding 5%) are **illustrative only, verify with local adviser** [OQ-1]. No rate, base or threshold in this document is a statement of law.
- **Recommendation** marks a choice this document proposes and the accountant should confirm. Questions are collected at the end as **PR-n**.

## 1. Rules for every posting

### 1.1 When the ledger is touched

1. **Only at issue (or post).** Drafts, submitted documents and approvals never write to the ledger. Issuing a document, assigning its gap-free number and writing its voucher happen in one database transaction: either all three happen or none (PRD 3.8, FR-GL-2).
2. **Posting date = document date.** The date must fall in an Open period, or in a Soft-closed period when the user holds "post in soft-closed period". A Closed period accepts nothing (FR-GL-6).
3. **Append-only.** A posted voucher is never edited or deleted. Corrections are a reversal, a credit or debit note, or a void (section 12).
4. **One document, one voucher.** Each document writes exactly one balanced voucher. The only exception is an invoice with an attached journal, which writes two vouchers in one transaction (section 3). Linked follow-ups (post difference, reversal, release of deferred income) are their own vouchers, linked to the source document.

### 1.2 What every voucher line carries

| Field | Rule |
|---|---|
| Ledger | A leaf ledger, active, never a group. A ledger without "manual posting allowed" can only be posted by system documents, not by a manual journal |
| Sub-ledger | Required when the ledger has a sub-ledger type, and must be of that type (FR-GL-5). Not allowed when the ledger has none |
| Debit or credit | Exactly one side, positive, already rounded to currency precision (2 for LKR and NPR) |
| Business segment | Copied from the document header. Every line of a voucher has the same segment (FR-GL-4) |
| Dimensions | From the document line (for example Service Type, project, salesperson). A dimension value tied to another segment is rejected (FR-GL-7) |
| Branch | From the document header |
| Source | Document type, document id and line id, so every ledger line drills back to its document (FR-RE-3) |

### 1.3 Checks the database enforces

These hold for every voucher, whatever created it (UI, API, plug-in, import). PostgreSQL rejects the transaction if any fails.

1. Total debit equals total credit.
2. Every amount has no more decimals than the currency allows (`amount = round(amount, 2)` for LKR and NPR), even though the column is `NUMERIC(20,8)`.
3. Sub-ledger type matches the ledger's sub-ledger type; present when required.
4. Ledger is a leaf and active; segment is set; period state allows the date.
5. Every line of the voucher carries the same segment.

### 1.4 Rounding

1. **Line amounts** are calculated at full precision (quantity × rate, less line discount) and rounded to currency precision once, before tax is calculated. *Recommendation*; confirm [PR-1].
2. **Tax** is calculated per line or per document, as the country pack says, in the pack's order (VAT then SSCL, or the reverse) [OQ-1], and rounded to currency precision.
3. **Bill rounding** (round up, round down, nearest whole, nearest 5) is applied last, to the document total. The difference posts to the system **Rounding Off** ledger (FIN-39).
4. The ledger lines are the rounded figures. The tax posted is the tax printed and reported; there is no second calculation for the return.
5. The frontend never rounds. A caller that sends a tax amount also sends the tax code slug; the server recomputes and rejects a mismatch (PRD 3.7).

*Example (bill rounding to nearest whole).* Service 1,000.34; VAT 18% = 180.0612, rounded 180.06; total 1,180.40; rounded total 1,180.00.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Trade Receivables | Customer: ABC | 1,180.00 | |
| Rounding Off | | 0.40 | |
| Freight Income | | | 1,000.34 |
| Output VAT | | | 180.06 |
| **Total** | | **1,180.40** | **1,180.40** |

### 1.5 Segment and company-wide ledgers

- Every document has one business segment, and every line of its voucher carries it.
- Customer, vendor, bank, cash and tax ledgers are **company-wide**: their balances are managed for the company as a whole, not per segment. A receipt from customer ABC can settle ABC's invoices from any segment.
- Consequence: **Profit and Loss by segment is exact; a Balance Sheet by segment is not offered**, because receipts, payments and contras move company-wide balances between documents of different segments. *Recommendation*; confirm [PR-2].
- Documents with no natural segment (receipts, payments, contras) still carry one, because the rule is one per document. See each section for how it is chosen.

### 1.6 Where ledgers come from

| Line role | Ledger source |
|---|---|
| Income line | Service's sales GL, else nearest parent node's default, else company default (PRD 3.6) |
| Return line | Service's sales-return GL, else its sales GL |
| Expense or asset line (purchase) | Ledger entered on the line, else service's purchase GL |
| Tax line | The input or output ledger linked to the tax code |
| Bill term (discount, charge) | The ledger set on the bill term. *Recommendation:* a term with no ledger is not allowed, so discounts are always visible in the books [PR-3] |
| Customer or vendor | Company default control ledger for customers (Trade Receivables) or vendors (Trade Payables). *Recommendation:* one control ledger each for MVP; a per-party override later if needed [PR-4] |
| Cash or bank | Picked on the document (Payment Modes only describe the method, PRD 3.8) |
| Withholding | Ledger linked to the withholding tax code (one payable, one receivable) |
| Rounding, exchange difference, bank charges, retained earnings | Protected system ledgers (PRD 3.5); Bank Charges is a company setting |
| Deferred income | Company setting, used only when deferral is on |

## 2. Sales invoice

Covers sales, service and abbreviated invoices (one posting pattern; the type changes the print and the series, not the entry).

**Posts:** at issue. **Segment:** chosen on the header; every service on the lines must sit under it (FR-GL-7). **Sub-ledger:** customer on the receivable line.

| Line | Dr | Cr |
|---|---|---|
| Trade Receivables `[Customer]` (credit invoice) or Cash/Bank (cash invoice) | Gross total after bill rounding | |
| Discount Allowed (per bill term) | Discount | |
| Rounding Off | If total rounded down | If total rounded up |
| Income ledger per line (or Deferred Income, section 11) | | Net line amount |
| Output VAT | | VAT |
| SSCL Payable (when SSCL is on for the company and not removed from the invoice) | | SSCL |

*Example (credit invoice, SSCL off).* Freight 1,000.00 and Delivery 500.00, VAT 18%.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| 1103 Trade Receivables | Customer: ABC | 1,770.00 | |
| 4101 Freight Income | | | 1,000.00 |
| Delivery Income | | | 500.00 |
| 2102 Output VAT | | | 270.00 |

**Cash invoice.** *Recommendation:* debit the cash or bank ledger directly, as the PRD says, and keep the customer on the document only. The alternative (post through the customer and add an automatic receipt) gives a full customer history but doubles the entries [PR-5].

**Not on the invoice:** withholding. It is calculated at receipt (PRD 3.7, FR-PU-2).

## 3. Invoice with an attached journal

One request creates the invoice (section 2) and a separate Journal Voucher (section 13), posted in one transaction (FR-BI-6).

- Two vouchers, two gap-free numbers from two series. Either both issue or neither does, and no number is used if either fails.
- The journal must balance on its own and follows the journal rules (approval, manual-posting flags, sub-ledgers).
- **Segment:** *Recommendation:* the journal must carry the invoice's segment, so the cost and the income it relates to land in the same segment [PR-6].
- **Period:** same date as the invoice.
- Reversing or voiding the invoice does not touch the journal. The journal is flagged "decision needed" until a user reverses it or records "keep".

*Example.* Invoice as in section 2, plus a journal booking a subcontractor cost accrued for the same job.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Subcontract Expense | | 600.00 | |
| Accrued Expenses | | | 600.00 |

## 4. Credit note (sales)

A return or a non-return adjustment against an issued sales invoice (FR-CN-1, FR-CN-2). Reported to the tax authority like an invoice (FR-CN-3).

**Posts:** at issue. **Segment:** the original invoice's segment (copied, not editable). **Sub-ledger:** the invoice's customer.

| Line | Dr | Cr |
|---|---|---|
| Sales-return ledger of each returned service (contra income) | Net amount | |
| Output VAT | VAT | |
| SSCL Payable (if the invoice carried SSCL) | SSCL | |
| Trade Receivables `[Customer]`, or Cash/Bank for a cash refund | | Total |

- **Tax at the original rate.** Tax is calculated with the rates and bill terms frozen on the original invoice, not today's rates.
- **Limit.** The credit cannot exceed the invoice's open balance unless approved. If the invoice is already paid, the credit leaves a credit balance on the customer, held on account (section 5).
- **Deferred lines.** If the returned line was deferred and not yet released, debit Deferred Income for the unreleased part and the sales-return ledger only for the released part.
- **Non-return adjustment** (price correction, goodwill): *Recommendation:* same entry, using the service's sales-return ledger; the reason code says why [PR-7].

*Example.* Return of the Delivery line from the section 2 invoice.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Delivery Income Returns | | 500.00 | |
| 2102 Output VAT | | 90.00 | |
| 1103 Trade Receivables | Customer: ABC | | 590.00 |

**Sales-side debit note.** The PRD has no customer debit note. *Recommendation:* an extra charge to a customer is a new invoice that references the original. Whether the authority requires a "debit note" document instead is a question for the adviser [PR-8].

## 5. Receipt (including on-account and matching)

Bank receipt, cash receipt and group receipt (FR-RP-1, FR-RP-2). **Posts:** on its document date when posted (FR-RP-6).

| Line | Dr | Cr |
|---|---|---|
| Bank or Cash | Amount received | |
| Withholding Receivable `[Customer]` (if the customer withheld tax) | Amount withheld | |
| Trade Receivables `[Customer]` | | Amount received + amount withheld |

A group receipt has one receivable line per customer.

*Example.* Invoice of 1,770 (section 2). Customer withholds 5% of the 1,500 value (illustrative; base and rate verify with local adviser) and pays 1,695 by bank.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Bank: Commercial Bank | | 1,695.00 | |
| Withholding Receivable | Customer: ABC | 75.00 | |
| 1103 Trade Receivables | Customer: ABC | | 1,770.00 |

**Matching is not a posting.** Allocation links the receipt to open invoices (oldest first by default, user may change). It writes an allocation record, not a ledger line, because the invoice and the receipt already sit on the same customer sub-ledger. Ageing and outstanding reports read the allocations.

**On account (advance).** The unallocated part stays as a credit on the customer's receivable sub-ledger. Allocating it to a later invoice is again an allocation record, with no posting.

*Recommendation:* hold advances in Trade Receivables, not in a separate Customer Advances ledger. Reason: matching then never touches the ledger, which keeps the rule "ledger touched only at issue". The trade-off is presentation: at year end the accountant may need to show net credit balances as a liability; the report can do that without a posting. Whether an advance receipt creates a VAT liability on receipt is a tax question, verify with local adviser [PR-9].

**Segment.** *Recommendation:* the receipt takes the segment of the first invoice it is allocated to; an on-account receipt takes the branch's default segment; the user may change it before posting. Only the receipt's own P&L lines (post difference) depend on it [PR-2].

**Cheque bounce** (PRD 4.8). Posts a reversal of the receipt (section 12) on the bounce date, which reopens the invoices it had settled, plus the bank's charge:

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Bank Charges | | 25.00 | |
| Bank | | | 25.00 |

Whether the withholding line is reversed with the cheque, and whether bank charges may be recharged to the customer, are open [PR-10].

## 6. Post difference (exchange gain or loss, bank charges)

Books are in base currency only. When the base amount actually received or paid differs from the amount posted, the user runs **post difference** on the receipt or payment (PRD 3.8, FR-RP-8).

- **Posts:** as its own voucher, linked to the receipt or payment and the open item it closes, on the date the user runs it. *Recommendation:* a separate voucher, because the receipt is already posted and immutable; when the user enters both at once they post in one transaction [PR-11].
- **Segment:** the receipt's or payment's segment.
- The bank line is never touched: the bank already shows what the bank really did. Only the party's open item and a P&L ledger move.
- The user picks Exchange Gain/Loss or Bank Charges. *Recommendation:* a company tolerance above which post difference needs approval [PR-12].

| Case | Dr | Cr |
|---|---|---|
| Received less than invoiced | Exchange Gain/Loss or Bank Charges | Trade Receivables `[Customer]` |
| Received more than invoiced | Trade Receivables `[Customer]` | Exchange Gain/Loss |
| Paid more than billed (bank charges or rate) | Exchange Gain/Loss or Bank Charges | Trade Payables `[Vendor]` |
| Paid less than billed | Trade Payables `[Vendor]` | Exchange Gain/Loss |

*Example (PRD acceptance).* Invoice posted at LKR 30,000; bank credit LKR 29,700. Receipt posts Dr Bank 29,700 / Cr Trade Receivables 29,700. Post difference:

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Exchange Gain/Loss (or Bank Charges) | | 300.00 | |
| 1103 Trade Receivables | Customer: XYZ | | 300.00 |

The invoice's open balance is now zero.

## 7. Vendor bill (purchase invoice)

Purchase and service purchase invoices (FR-PU-1). **Posts:** at issue (post). Supplier invoice number must be unique per vendor. **Segment:** chosen on the header.

| Line | Dr | Cr |
|---|---|---|
| Expense or asset ledger per line | Net amount | |
| Input VAT (recoverable VAT) | VAT | |
| SSCL: Input SSCL or added to the expense/asset line, per the tax code [FIN-3] | SSCL | |
| Rounding Off | If needed | If needed |
| Trade Payables `[Vendor]` | | Total |

- **Non-recoverable VAT** (for example on exempt supplies) is added to the expense or asset line instead of Input VAT. Which purchases qualify is a tax question, verify with local adviser [PR-13].
- **Capitalisation flag** on a line does not change the entry (the line already uses an asset ledger); it marks the line for the fixed-asset plug-in (FR-PU-3).
- **Withholding** is not on the bill; it is calculated at payment.

*Example.* Consulting bill 10,000 + VAT 18%.

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| Professional Fees | | 10,000.00 | |
| 1105 Input VAT | | 1,800.00 | |
| 2101 Trade Payables | Vendor: V-001 | | 11,800.00 |

## 8. Debit note (purchase return or adjustment)

Against an issued purchase invoice (PRD 4.8, gap G6). **Segment:** the original bill's. **Sub-ledger:** the bill's vendor. Tax at the bill's original rates. Limited to the open balance unless approved.

| Line | Dr | Cr |
|---|---|---|
| Trade Payables `[Vendor]` | Total | |
| Expense or asset ledger of the returned line | | Net amount |
| Input VAT | | VAT |

If the bill was already paid with withholding deducted, the withholding already reported is not changed by the debit note; how to treat it is open [PR-14].

## 9. Payment (including withholding)

Bank payment, cash payment and group payment (FR-RP-2). **Posts:** on its document date. A cash payment that would take the cash ledger negative is blocked (FR-RP-7).

| Line | Dr | Cr |
|---|---|---|
| Trade Payables `[Vendor]` | Gross amount settled | |
| Bank or Cash | | Amount paid |
| Withholding Payable `[Vendor]` | | Amount withheld |

*Example.* Settling the 11,800 bill (section 7) with withholding at 5% of 10,000 (illustrative; verify with local adviser).

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| 2101 Trade Payables | Vendor: V-001 | 11,800.00 | |
| Bank: Commercial Bank | | | 11,300.00 |
| 2103 Withholding Payable | Vendor: V-001 | | 500.00 |

- **Matching and advances** work as for receipts (section 5): allocation is a record, not a posting; an unallocated payment stays as a debit on the vendor's payables sub-ledger.
- **Segment:** the first allocated bill's, else the branch default (same rule as receipts).
- **Paying an expense without a bill** (for example a utility paid directly): Dr expense ledger / Cr Bank. *Recommendation:* allowed only for lines with no VAT; a purchase with VAT needs a purchase invoice so input VAT is supported by a document [PR-15].

## 10. Withholding (one module, TDS in Nepal, WHT in Sri Lanka)

One withholding module; the country pack supplies the label (TDS in Nepal, WHT in Sri Lanka), rates, base, thresholds and certificate fields. Everything about rates, bases (gross or net of VAT), thresholds and timing is **verify with local adviser** [OQ-1].

| Event | Entry | Sub-ledger |
|---|---|---|
| We withhold when paying a vendor | Cr Withholding Payable (in the payment, section 9) | Vendor |
| We remit withheld tax to the authority | Dr Withholding Payable per vendor / Cr Bank | Vendor, one line per vendor covered |
| A customer withholds when paying us | Dr Withholding Receivable (in the receipt, section 5) | Customer |
| We use the certificates against our own tax | Dr Income Tax Payable (or the ledger the accountant names) / Cr Withholding Receivable per customer, by journal | Customer |

- **Remittance.** *Recommendation:* the remittance payment lists the withheld items it covers, so the sub-ledger report on Withholding Payable shows, per vendor, what was withheld and what was paid over [PR-16].
- **Segment** of a remittance: the branch default segment (no P&L effect).
- Withholding on advances, and whether it is reversed when a payment is reversed, are open [PR-10, PR-14].

## 11. Deferral of advance income

When the company setting is on and a service is flagged deferrable (PRD 3.6), its invoice lines credit **Deferred Income** instead of the income ledger. A release later moves the amount to income.

*Example.* Annual service billed 12,000 + VAT 18% for January to December.

At issue:

| Ledger | Sub-ledger | Dr | Cr |
|---|---|---|---|
| 1103 Trade Receivables | Customer: ABC | 14,160.00 | |
| Deferred Income | | | 12,000.00 |
| 2102 Output VAT | | | 2,160.00 |

Each month (release):

| Ledger | Dr | Cr |
|---|---|---|
| Deferred Income | 1,000.00 | |
| Service Income | | 1,000.00 |

*Recommendations* (gap G10, all for the accountant) [PR-17]:
- Each deferred line carries a service start and end date (new fields).
- Release is straight-line by month; the last month takes the rounding remainder so the total released equals the amount deferred exactly.
- A system job creates one release voucher per period and segment, dated the last day of the period, and it must run before soft close (added to the FR-PC-1 checklist).
- VAT is not deferred: it is due as the invoice says (verify with local adviser).

## 12. Reversal and void

| Action | Used for | Permission | Reported to the tax authority |
|---|---|---|---|
| Credit note / debit note | Normal correction of an invoice or bill | Normal | Yes (credit note) |
| Reverse | Receipts, payments, journals, contras, post difference, cheque bounce | "Reverse" on the module | No |
| Void | Issued sales invoices (and notes) that must be cancelled in full | Special Void permission | Yes, as a full reversal |

**Entry.** A reversal or void writes a new voucher that mirrors the original exactly: same ledgers, sub-ledgers, segment and dimensions, debit and credit swapped. Nothing is recalculated.

- **Date:** the reversal or void date, which must be in an Open period (or Soft-closed with permission). The original period is never reopened for it.
- **Number:** the original keeps its number and shows as Reversed or Voided. *Recommendation:* the reversal voucher gets a number from a Reversal series of its own [PR-18].
- **Allocations:** reversing a receipt or payment removes its allocations, so the invoices it settled are open again. Voiding an invoice that has receipts allocated first moves those receipts back on account (no posting), then posts the void.
- **Deferred invoice:** the void mirrors the original, so it debits Deferred Income. Any amount already released is reversed in the same voucher (Dr income / Cr Deferred Income), so Deferred Income returns to zero for that invoice.
- **Linked journal:** not reversed automatically; flagged for decision (section 3).
- **Invoices are not "reversed".** *Recommendation:* an issued tax invoice is corrected only by credit note or void, both of which reach the authority. A plain reversal of an invoice is not offered, because it would change the books without telling the authority [PR-19].

## 13. Manual journal (and contra)

**Journal Voucher.** Lines as entered; must balance (PRD 4.8). Approval by default. **Posts:** when approved and posted.

- **Segment:** one per journal, on the header (FR-GL-4).
- **Sub-ledger:** required on lines whose ledger has a sub-ledger type.
- **Control ledgers.** *Recommendation:* customer, vendor, tax and withholding ledgers are not "manual posting allowed" by default, so their balances change only through documents that keep open items and tax reports in step. The accountant can open a ledger to journals by switching the flag, which is logged [PR-20].
- **Negative line amounts** (FIN-22 working answer: allowed). *Recommendation:* store every amount as positive on its side; the screen may accept a negative and flip it to the other side before saving. This keeps check 1.3 simple and reports unambiguous [PR-21].
- **Reversing journal:** posts a mirror voucher automatically on the first day of the next period.
- **Allocation journal** (split one amount across segments): one journal cannot hold several segments. *Recommendation:* the allocation screen creates one journal per target segment, posted together in one transaction and linked as a batch [PR-22].
- **Opening balances** load through onboarding import (FR-UT-1) as journals in the onboarding year, with open invoices and bills loaded as open items on their sub-ledgers.
- **Year-end close** (FR-PC-3): one closing voucher per segment moves each income and expense balance to Retained Earnings, so segment results stay traceable.

**Contra.** Dr the receiving cash or bank ledger / Cr the paying one; the two must differ (FIN-30). Segment: branch default; no P&L effect.

## 14. Summary

| Document | Dr | Cr | Sub-ledger | Segment |
|---|---|---|---|---|
| Sales invoice | Receivables (or Cash/Bank), discounts | Income (or Deferred Income), Output VAT, SSCL | Customer | Header |
| Linked journal | As entered | As entered | As ledgers require | Same as invoice |
| Credit note | Sales returns, Output VAT, SSCL | Receivables (or Cash/Bank) | Customer | Original invoice |
| Receipt | Bank/Cash, Withholding Receivable | Receivables | Customer | First allocated invoice, else branch default |
| Post difference | FX or Bank Charges, or party | Party, or FX | Customer or Vendor | Receipt or payment |
| Vendor bill | Expense/Asset, Input VAT | Payables | Vendor | Header |
| Debit note | Payables | Expense/Asset, Input VAT | Vendor | Original bill |
| Payment | Payables | Bank/Cash, Withholding Payable | Vendor | First allocated bill, else branch default |
| Withholding remittance | Withholding Payable | Bank | Vendor | Branch default |
| Deferral release | Deferred Income | Income | - | Per segment |
| Reversal / void | Mirror of original | Mirror of original | As original | As original |
| Journal | As entered | As entered | As ledgers require | Header |
| Contra | To cash/bank | From cash/bank | - | Branch default |

## 15. Open questions for the accountant and adviser

| ID | Question | Recommendation in this draft | Who |
|---|---|---|---|
| PR-1 | Round line amounts before tax, or calculate tax on unrounded lines? | Round line first | Accountant |
| PR-2 | Is segment P&L enough, or is a Balance Sheet by segment needed? How should receipts, payments and contras pick their segment? | P&L only; first allocated document, else branch default | Accountant |
| PR-3 | Must every discount bill term have its own ledger? | Yes | Accountant |
| PR-4 | One control ledger for all customers and one for all vendors, or per-party control ledgers? | One each for MVP | Accountant |
| PR-5 | Cash invoice: debit cash directly, or post through the customer with an automatic receipt? | Debit cash directly | Accountant |
| PR-6 | Must a linked journal carry the invoice's segment? | Yes | Accountant |
| PR-7 | Which ledger takes non-return credit note adjustments? | Service's sales-return ledger | Accountant |
| PR-8 | Is a sales-side debit note required by the Sri Lanka format, or is a new invoice enough? | New invoice | Sri Lanka adviser (verify with local adviser) |
| PR-9 | Hold customer advances in Trade Receivables or a separate liability ledger? Does an advance create VAT on receipt? | Trade Receivables; VAT verify with local adviser | Accountant, adviser |
| PR-10 | On cheque bounce or receipt reversal, is withholding reversed too? May bank charges be recharged to the customer? | Reverse the whole receipt including withholding; no recharge in MVP | Accountant |
| PR-11 | Post difference as its own voucher, or as extra lines on the receipt? | Own linked voucher | Accountant |
| PR-12 | Tolerance above which post difference needs approval, and its default | A company setting | Accountant |
| PR-13 | Which purchases have non-recoverable VAT, and is SSCL on purchases a cost or recoverable [FIN-3]? | Configurable per tax code | Sri Lanka adviser (verify with local adviser) |
| PR-14 | Debit note or payment reversal after withholding was deducted: what happens to the withholding? | Leave withholding unchanged; adjust by a separate entry | Accountant, adviser |
| PR-15 | May expenses be paid without a bill? | Only lines with no VAT | Accountant |
| PR-16 | Remittance of withholding: per item covered, or a lump sum? | Per item, so the vendor report reconciles | Accountant |
| PR-17 | Deferral: service period fields, straight-line monthly release, job before soft close, VAT not deferred? | Yes to all, VAT verify with local adviser | Accountant, adviser |
| PR-18 | Separate number series for reversal vouchers? | Yes | Accountant |
| PR-19 | Allow only credit note or void on issued invoices (no plain reversal)? | Yes | Accountant, adviser |
| PR-20 | Control ledgers closed to manual journals by default? | Yes | Accountant |
| PR-21 | Negative journal line amounts: keep (FIN-22) or flip to the other side? | Flip on entry, store positive | Accountant |
| PR-22 | Allocation journals across segments as a linked batch of single-segment journals? | Yes | Accountant |

## 16. Base chart of accounts (seed data)

Loaded once per company by the ledger setup call (`POST /v1/ledger/setup`); the seed lives in `apps/api/src/modules/ledger/setup/base-chart.ts`, and the two must change together. It answers the "no full base COA" gap (OQ-7, C-9) with a working draft: **the accountant must review it before the pilot** [P-1]. Companies may rename, add and deactivate ledgers after loading (PRD 3.5). Tax ledgers exist because the posting rules above need them; their names and treatment are **verify with local adviser**.

**Groups:** 1 Assets (11 Current Assets, 1102 Bank Accounts, 12 Non-current Assets); 2 Liabilities (21 Current, 22 Non-current); 3 Equity; 4 Income (41 Operating Income, 42 Other Income); 5 Expenses (51 Cost of Sales, 52 Employee Costs, 53 Administrative Expenses).

| Code | Ledger | Group | Sub-ledger type | Flags | Ledger role (1.6) |
|---|---|---|---|---|---|
| 1101 | Cash in Hand | 11 | | cash (negative balance blocked, FR-RP-7) | |
| 110201 | Bank Current Account | 1102 | | bank | |
| 1103 | Trade Receivables | 11 | Customer | control | TRADE_RECEIVABLES |
| 1104 | Withholding Tax Receivable | 11 | Customer | control | WITHHOLDING_RECEIVABLE |
| 1105 | Input VAT | 11 | | control | INPUT_VAT |
| 1106 | Input SSCL | 11 | | control | INPUT_SSCL |
| 1107 | Employee Advances | 11 | Employee | | |
| 1108 | Prepayments | 11 | | | |
| 1109 | Inter-branch Account | 11 | Branch | | |
| 1201 | Property, Plant and Equipment | 12 | | | |
| 1202 | Accumulated Depreciation | 12 | | contra | |
| 2101 | Trade Payables | 21 | Vendor | control | TRADE_PAYABLES |
| 2102 | Output VAT | 21 | | control | OUTPUT_VAT |
| 2103 | Withholding Tax Payable | 21 | Vendor | control | WITHHOLDING_PAYABLE |
| 2104 | SSCL Payable | 21 | | control | SSCL_PAYABLE |
| 2105 | Accrued Expenses | 21 | | | |
| 2106 | Deferred Income | 21 | | | DEFERRED_INCOME |
| 2107 | Income Tax Payable | 21 | | | |
| 2108 | Employee Payables | 21 | Employee | | |
| 2199 | Suspense | 21 | | system | SUSPENSE |
| 2201 | Long-term Borrowings | 22 | | | |
| 3101 | Stated Capital | 3 | | | |
| 3102 | Retained Earnings | 3 | | system | RETAINED_EARNINGS |
| 3103 | Opening Balance Equity | 3 | | system | OPENING_BALANCE_EQUITY |
| 4101 | Service Income | 41 | | | DEFAULT_INCOME |
| 4102 | Sales Returns | 41 | | contra | |
| 4201 | Exchange Gain or Loss | 42 | | system | EXCHANGE_GAIN_LOSS |
| 4202 | Interest Income | 42 | | | |
| 4203 | Other Income | 42 | | | |
| 5101 | Direct Costs | 51 | | | |
| 5201 | Salaries and Wages | 52 | | | |
| 5301 | Rent | 53 | | | |
| 5302 | Utilities | 53 | | | |
| 5303 | Depreciation | 53 | | | |
| 5304 | Rounding Off | 53 | | system | ROUNDING_OFF |
| 5305 | Bank Charges | 53 | | | BANK_CHARGES |
| 5306 | Professional Fees | 53 | | | |

- **Control** ledgers are closed to manual journals by default [PR-20]; only the owning module posts to them.
- **System** ledgers cannot be deactivated (PRD 3.5).
- Codes from the PRD 3.5 sample are kept where they exist.

## Not covered here

- Bank and gateway reconciliation postings (gateway fees from settlement files, FR-RC-3): phase 2.
- Recurring, milestone, progress and usage billing, recurring journals: deferred after MVP.
- The configurable posting rules table for plug-in events (posting API, PRD 7): its shape follows once this draft is accepted.
- Nepal specifics (VAT book, Annex-13): phase 3, through the Nepal pack.

# Sri Lanka Tax Invoice mandate: what it asks, where we stand, and the plan

Source: Gazette Extraordinary **No. 2481/22 of 27 March 2026**, Value Added Tax Act No. 14 of 2002, section 20, Annexure I "Tax Invoice Specification" (`Mandate.pdf`). Read on 18 Dec 2026.

**Dates to confirm.** This gazette says the format is mandatory from **1 July 2026** and rescinds the optional format of Gazette 2463/05. The PRD (6.2) records that Gazette **2500/106** moved the start to **1 October 2026**. Both dates are in the past today, so the pilot must issue in this format from its first invoice. The gazette also says the Commissioner General "may amend the format and specification from time to time". That one sentence is why everything below is configuration with effective dates, not code.

## 1. In short

**Can the app handle the mandate today? Not yet.** The app has no sales invoice yet: no API, no screen, no print. A Tax Invoice cannot be issued at all.

**The foundations are mostly right.** These are already in place:
- gap-free number series, with the `{YY}{MMM}_{BRANCH}_{SEQ}` pattern, 40-character limit, no spaces and restart cycles;
- document columns for date of supply, place of supply and payment mode;
- tax lines that keep the rate used;
- versioned country packs with effective dates;
- an immutable issued document, with a stored and hashed PDF;
- print templates per branch and language, in the schema.

**Nine gaps must be closed before the pilot.** They are listed in section 3 as G-1 to G-9; G-2, G-3 and G-4 were closed on 18 Dec 2026 (section 10). Four of them are design points that would be expensive to change later:
- **G-1.** Party details are not copied onto the invoice at issue.
- **G-2.** Tax and non-tax invoices would share one number counter.
- **G-3.** The monthly restart follows fiscal periods, not calendar months.
- **G-4.** The QQQQ part of the number can only be the branch code.

## 2. What the mandate requires

`M` = mandatory, `O` = optional (asterisk in the gazette).

| Id | Gazette | Requirement | M/O |
|---|---|---|---|
| SL-1 | 1.1, 1.2 | Title "TAX INVOICE", prominent, bold or highlighted | M |
| SL-2 | 2.1 a-c | Supplier TIN (9 digits), name and address **as in the VAT registration certificate**, top left | M |
| SL-3 | 2.1 d | Supplier telephone | O |
| SL-4 | 3.1 a-c | Purchaser TIN (9 digits), name and address as in their VAT registration certificate, top right or below the supplier | M |
| SL-5 | 3.1 d | Purchaser telephone | O |
| SL-6 | 4.1 a i-ii | Serial number starts with `YY` (last two digits of the calendar year of issue) and `MMM` (first three letters of the calendar month, upper case) | M |
| SL-7 | 4.1 a iii | `QQQQ`: alphanumeric code for an organisational entity: branch, section, unit, project, customer or **any classification**, 1 to 15 characters | M |
| SL-8 | 4.1 a iv | `XXXXX`: digits only; continues from the previous month by default; may restart each month or each year | M |
| SL-9 | 4.1 a v | Whole number: no spaces, at most 40 characters. Example `26JUL_BR03_1` | M |
| SL-10 | 4.1 b | Date of invoice = the date it is issued, printed `MM/DD/YYYY` | M |
| SL-11 | 4.1 c | Place of supply, when delivery starts somewhere other than where the invoice is issued | O |
| SL-12 | 4.1 d | Date of supply, printed `MM/DD/YYYY` | M |
| SL-13 | 4.1 e, f | Per line: clear description, quantity or volume; the specimen adds unit price, amount excluding VAT and an optional reference column | M |
| SL-14 | 4.1 g i-iii | In LKR to 2 decimals: total value of supply excluding VAT, VAT amount ("Total Value of Supply @ VAT Rate"), total including VAT | M |
| SL-15 | 4.1 g iv | Total in words | O |
| SL-16 | 4.1 h | Mode of payment (cash, bank transfer, cheque, card, mobile, online), or the expected mode when not yet known | O |
| SL-17 | 4.2 | A Tax Invoice contains **only** goods or services subject to VAT | M |
| SL-18 | 5.1, 6.2 | Additional information, extra columns and rows are allowed | O |
| SL-19 | 6.3 | Logo, trademark and other information in the header or footer are allowed | O |
| SL-20 | Preamble | The format can be amended by the Commissioner General at any time | M (design) |

## 3. Where the app stands, requirement by requirement

Status: **Ready** works end to end today. **Schema** means the database holds it but there is no API or screen yet. **Gap** means something must change.

| Id | Status | What exists | What is missing |
|---|---|---|---|
| SL-1 | Gap | `cfg.document_template` per branch, document type and language (schema) | A print engine (PRD 9.1: HTML to PDF through Gotenberg) and a title that comes from configuration |
| SL-2 | Schema, Gap | Company name, address, `tax_registration_no`; branch `tax_registration_no` | **G-1:** copy supplier details onto the document at issue. **G-5:** validate the TIN as 9 digits from the pack |
| SL-3 | Schema | Company phone and landline | Print only |
| SL-4 | Schema, Gap | `cfg.party` with legal name, tax id (normalised), address, phone | Customer API and screen. **G-1:** copy purchaser details at issue. **G-5:** TIN check. **G-6:** rule for buyers with no TIN |
| SL-5 | Schema | `cfg.party.phone` | Print only |
| SL-6 | Ready | `{YY}` and `{MMM}` tokens; `MMM` is always English upper case (`Mon` in PostgreSQL ignores locale) | Uses the document date; see G-7 on date of issue |
| SL-7 | Ready (18 Dec) | `{CODE}` token with a per-series code of 1 to 15 letters or digits (migration 0022); `{BRANCH}` still works | The branch code still allows `-`; use `{CODE}` for Sri Lanka series |
| SL-8 | Ready (18 Dec) | `{SEQ}` is digits only; restart Never, CalendarMonth, Monthly (fiscal period), Yearly, FiscalYear; `variant` gives tax and non-tax invoices separate counters | The invoice issue must pass the variant (step 5) |
| SL-9 | Ready | Pattern has no spaces; `max_length` 40 checked when the number is taken | Nothing |
| SL-10 | Gap | `document_date`, `issued_at` | **G-7:** decide whether a tax invoice's date must equal its issue date. **G-8:** print date format per template (screens keep "17 Dec 2026") |
| SL-11 | Schema | `doc.document.place_of_supply` | API, screen, print |
| SL-12 | Schema | `doc.document.date_of_supply` | Mandatory on tax invoices (pack rule), API, screen, print |
| SL-13 | Schema | Lines with description, quantity, rate, net amount, service | A line reference field (service code by default) |
| SL-14 | Schema | `net_total`, `tax_total`, `gross_total`; `doc.document_tax_line` keeps code, rate and amount; money rounded to 2 decimals by the server | Totals calculation in the invoice API (tax engine, PRD 3.7) |
| SL-15 | Gap | None | Amount in words (PRD 3.8 number format): "Rupees … and cents …" |
| SL-16 | Schema | `cfg.payment_mode` with types; `doc.document.payment_mode_id` | API, screen, print. "Expected mode" is the same field |
| SL-17 | Gap | `doc.document_subtype` exists | **G-2:** tax and non-tax invoices as separate subtypes with their own series, and a pack rule that a tax invoice holds only VAT-able lines |
| SL-18, SL-19 | Schema | Template per branch and language | Template editor or upload, logo |
| SL-20 | Partly | `tax.pack_version` with `effective_from` and citations, insert-only | **G-9:** the document rules themselves (title, required fields, date format, checks) are not in the pack yet |

## 4. The gaps, and why each matters

| Gap | Problem | Change |
|---|---|---|
| **G-1** Party snapshot | The gazette asks for details "as in the VAT registration certificate". If a customer later changes name or address, a reprint or a RAMIS resend would show the new details on an old invoice | On issue, store supplier and purchaser TIN, name, address and phone on the document (`doc.document_party` snapshot, insert-only). Print and authority payload read only the snapshot |
| **G-2** One counter for tax and non-tax invoices (done) | Both are `SALES_INVOICE` with one series per branch, so tax invoice numbers would have holes where non-tax invoices took a number | Series keyed by document subtype as well (`TAX_INVOICE`, `NON_TAX_INVOICE`), each with its own pattern |
| **G-3** Monthly restart follows fiscal periods (done) | `cycle_key('Monthly')` uses the fiscal period number. Periods may start on any day (the periods screen allows it), so the restart would not match the calendar month the gazette means | Add a `CalendarMonth` cycle keyed `YYYY-MM` from the date; packs choose it |
| **G-4** QQQQ only from the branch (done) | The gazette allows sections, units, projects, customers or any classification | A series-level `entity_code` and a `{CODE}` token. The code comes from a source chosen per series: branch code, segment code, or a fixed code. Validated 1 to 15 alphanumeric characters |
| **G-5** No tax ID rule | Nothing checks the 9-digit TIN | Pack rule `tax_id_pattern` (`^[0-9]{9}$` for LK), checked on company, branch and party save, and again at issue |
| **G-6** Buyers without a TIN | The gazette lists the purchaser TIN as required. Retail buyers have none (PRD OQ-2) | Pack rule decides: block, allow with "Not registered", or issue a non-tax invoice. Needs the adviser's answer |
| **G-7** Invoice date vs issue date | The gazette defines the invoice date as the date of issue. Our drafts carry a document date that can be earlier, and the number takes YY and MMM from it | Pack rule for tax invoices: the document date is set to the issue date when issued, or issue is refused if they differ. Needs a decision |
| **G-8** Print date format | Screens use "17 Dec 2026" (UI rules); the gazette needs `MM/DD/YYYY` on paper | Date format is a template setting (PRD 3.2 already says print format is per template) |
| **G-9** Rules not in the pack | Title, mandatory fields, checks and formats would end up in code, and the Commissioner can change them | Section 5: a versioned document specification in the pack |

## 5. System plan: a configurable document specification

The aim: when the IRD changes the format, we ship a **new pack version with an effective date**, not a code release. Invoices issued before that date keep the version they were issued under.

### 5.1 Data (new pack content, insert-only like `tax.pack_version`)

| Table | Holds | LK pack values (from this gazette) |
|---|---|---|
| `tax.doc_spec` | Per pack version and document subtype: printed title, date print format, required header fields, line rules, numbering defaults | `TAX_INVOICE`: title "TAX INVOICE", date `MM/DD/YYYY`, required supplier TIN, purchaser TIN, date of supply; only VAT-able lines; pattern `{YY}{MMM}_{CODE}_{SEQ}`, max 40, restart Never |
| `tax.doc_spec_field` | Field key, label, required or optional, check (regex or rule name), where it prints | `supplier.tin` required `^[0-9]{9}$`; `purchaser.phone` optional; `place_of_supply` optional; `amount_in_words` optional |
| `tax.pack_rule` | Named rules with parameters | `tax_id_pattern`, `tax_invoice_lines = vatable_only`, `invoice_date = issue_date`, `buyer_without_tin = <OQ-2>` |
| `doc.document.pack_version_id`, `doc.document.spec_id` | Which rules the document was issued under | Set at issue |
| `doc.document_party` | Supplier and purchaser snapshot (G-1) | Set at issue |
| `ledger.number_series` | `variant`, `code`, cycle `CalendarMonth` (done in 0022). Later: code from the segment | One series per variant and QQQQ |

The rules are checked **in one place on the server** (the document service, with database checks for the hard rules), at save as warnings and at issue as errors. The API returns field paths, so the screen marks the exact field. The screen reads the spec to put "*" on required fields; it never repeats the rules itself.

### 5.2 Flow of a tax invoice

1. Draft: user picks the customer, branch, segment, services. Lines get tax codes from the service. The API says whether this is a tax or a non-tax invoice from the lines (SL-17). If they are mixed, it proposes splitting into two documents.
2. Submit and approve, if an approval rule applies (existing maker-checker).
3. Issue, in one transaction:
   - check the spec;
   - fix the invoice date (G-7);
   - take the number from the subtype's series;
   - snapshot the parties;
   - calculate the tax;
   - post the voucher;
   - write the outbox events for the PDF and RAMIS.
4. Worker: render the PDF from the branch's template for the document's spec version, then store and hash it. A RAMIS submission follows when sync is on (PRD 4.11, outside this gazette).
5. Correction: a credit note only. No edit and no delete after issue.

### 5.3 Print

- One HTML template per branch, subtype and language, rendered to PDF by Gotenberg with Noto fonts (Sinhala, Tamil).
- The template gets a fixed data object: the spec, the snapshot, lines, totals, tax lines and amount in words. It does not read the database.
- The default LK template follows the gazette specimen exactly. Companies may add a logo, extra columns and footer text (SL-18, SL-19). The mandatory blocks are locked, so a custom template cannot drop them.
- `VAT Amount (Total Value of Supply @ VAT Rate)` prints the rate. If one invoice ever carries two VAT rates, print one line per rate. SSCL placement waits for OQ-2.

## 6. Work plan

| Step | Work | Who | Depends on |
|---|---|---|---|
| 1 | Answers: G-6 buyer without TIN, G-7 invoice date, SSCL on the invoice (OQ-2), VAT then SSCL order (OQ-1), which gazette date applies | Product, finance, Sri Lanka adviser | None |
| 2 | Migration: `doc_spec`, `doc_spec_field`, `pack_rule`, `document_party`. Series `code`, `variant` and `CalendarMonth` are **done** (0022); a code taken from the segment instead of a fixed value is still open | Backend | None |
| 3 | LK pack version 2026.1 loaded with the section 5.1 values and the citation of 2481/22 (and 2500/106) | Backend | 1, 2 |
| 4 | Customer API and screens (party with TIN check) | Backend, frontend | 2 |
| 5 | Sales invoice API: draft, totals, tax from service codes, tax or non-tax split, issue with snapshot and number | Backend | 2, 3, 4, tax engine basics |
| 6 | Sales invoice screens: list, form driven by the spec, detail, issue | Frontend | 5 |
| 7 | PDF worker (Gotenberg), default LK template, amount in words, `MM/DD/YYYY` | Backend | 5 |
| 8 | Number series screen: code, variant and calendar-month restart are **done**; preview already existed | Frontend | 2 |
| 9 | Credit note against a tax invoice | Backend, frontend | 5 |
| 10 | Acceptance tests (section 7), and a sign-off of a printed sample by the adviser | QA, adviser | 7 |

Steps 2, 4 and 8 can start now. Step 5 also needs the tax engine from PRD 3.7 (rates by effective date, order, rounding).

## 7. Acceptance tests

1. The first tax invoice in July 2026 from branch `BR03`, restart Never, gets `26JUL_BR03_1`; the next in August gets `26AUG_BR03_2`. With restart CalendarMonth, the August one gets `26AUG_BR03_1`.
2. A non-tax invoice between them does not use a tax invoice number (no gap in the tax invoice sequence).
3. A series whose code source is a segment `FTL` produces `26JUL_FTL_1`.
4. A pattern that would produce 41 characters, or a code with a space or `_`, is refused when the series is saved.
5. A customer TIN of 8 digits is refused on save; a 9-digit TIN with spaces is stored and printed as 9 digits.
6. An invoice with one VAT-able and one exempt line cannot be issued as a tax invoice. The API offers to split it.
7. The PDF shows "TAX INVOICE", supplier TIN, name and address top left, purchaser details top right, both dates as `MM/DD/YYYY`, lines with quantity, unit price and amount excluding VAT, and the three totals in LKR to 2 decimals.
8. Changing the customer's address after issue does not change a reprint of the issued invoice.
9. A new pack version effective 1 Jan 2027 with a changed title applies to invoices issued from that date only; older reprints keep the old title.
10. Issuing twice with the same idempotency key returns the same invoice and number.

## 8. Open questions

| Id | Question | Owner |
|---|---|---|
| OQ-2 | Purchaser with no TIN: block, print "Not registered", or non-tax invoice? Is SSCL printed, and where? | Sri Lanka adviser |
| SLM-1 | Does a tax invoice's date have to equal its issue date, or may a draft be issued later with its original date? | Adviser, finance |
| SLM-2 | 2481/22 says 1 July 2026; 2500/106 says 1 October 2026. Which applies to the pilot's first invoices? | Adviser |
| SLM-3 | The gazette text says QQQQ "shall consist of at least one digit". Does it really require a digit (BR03 has one, HO does not), or does it just mean 1 to 15 characters? | Adviser |
| SLM-4 | One QQQQ code per series: is it per branch for the pilot, or per segment (FTL, PTL)? | Finance |
| SLM-5 | Restart: Never (gazette default) or monthly/yearly for the pilot company? | Finance |
| SLM-6 | Template points T-1 to T-13 (section 9.2), above all T-3 (underscores), T-6 (TIN or VAT number under "Supplier's TIN") and T-10 (VAT base with SSCL) | Client, adviser |

## 9. The client's two templates

Reviewed on 18 Dec 2026: `Tax Invoice Template - 26JUNADET00001.docx` and `Non Tax Invoice template - 26JUNADEN00002.odt`, for Alliance Finance Co. Plc.

### 9.1 What the templates show

| Part | Tax invoice | Non-tax invoice |
|---|---|---|
| Title | "Tax Invoice" | "Invoice" |
| Number label | "Tax Invoice No.:" | "Tax Invoice No.:" (same label) |
| Number on the page | `26JULYDETL0001` | `26JULYDENT00002` |
| Number in the file name | `26JUNADET00001` | `26JUNADEN00002` |
| Date of invoice | 06/30/2026 | 06/30/2026 |
| Supplier block | "Supplier's TIN: 124003261 - 7000", name, address, telephone | Same |
| Purchaser block | TIN, name, address, telephone (empty in the sample) | Same |
| Second date | "Date of Delivery: 06/29/2026" | Same |
| Also | Place of supply, Additional information, lines (Reference, Description, Quantity, Unit price, Amount excluding VAT (Rs.)) | Same |
| Totals | Total value of supply 100.00; SSCL (Total value of Supply @ 2.5%) 00; Total amount including SSCL 100.00; VAT amount (Total Value of Supply @ 18%) 18.00; Total amount including VAT 118.00 | Same rows, VAT 00, total 100.00 |
| Amount in words | "LKR One Hundred Eighteen only." | "LKR One Hundred only." |
| Mode of payment | "Cash / Cheque / Bank Transfer" | Same |

### 9.2 Problems in the templates to raise with the client

These go back to the client and the adviser before printing goes live. The app follows the gazette unless they confirm otherwise.

| # | Finding | Gazette | Proposal |
|---|---|---|---|
| T-1 | The month in the printed numbers is `JULY` (4 letters) | MMM is the **first three** letters | `JUN`, `JUL`. The app always prints three letters |
| T-2 | The printed numbers say JULY but the invoice is dated 06/30 (June); the file names say JUN | YY and MMM come from the month of issue | The app takes YY and MMM from the invoice date, so they always agree |
| T-3 | The numbers have no `_` between parts: `26JUNADET00001` | `YYMMM_QQQQ_XXXXX`, example `26JUL_BR03_1`; "mandatory numbers, characters and symbols" | `26JUN_ADET_00001`. The pattern is a setting, so dropping `_` stays possible if the adviser confirms it |
| T-4 | The code part differs: `ADET` and `ADEN` in file names, `DETL` and `DENT` on the page | QQQQ: 1 to 15 letters or digits | One code per series, set once: `ADET` for tax and `ADEN` for non-tax invoices (to confirm) |
| T-5 | The running number has 4 digits on one page and 5 on the other, and the non-tax sample is 00002 after tax 00001, as if one counter served both | Tax invoice numbers continue without gaps | Separate counters (variant TAX and NON_TAX), 5 digits each. Both start at 00001 |
| T-6 | "Supplier's TIN: 124003261 - 7000" | TIN of nine digits | `124003261-7000` is the VAT registration number (TIN followed by 7000). Store the 9-digit TIN and the VAT number as separate fields, and let the template choose which to print under which label (to confirm) |
| T-7 | "Date of Delivery" | "Date of Supply" | Print the gazette label "Date of Supply". Labels are template settings, so the client may rename it if the adviser agrees |
| T-8 | Title "Tax Invoice" in normal case | "TAX INVOICE", bold or highlighted | Print "TAX INVOICE" in bold |
| T-9 | Zero amounts print as `00` | LKR to two decimals | `0.00` |
| T-10 | SSCL sits before VAT and the total includes SSCL before VAT is added, but VAT is labelled "(Total Value of Supply @ 18%)" | Not covered (PRD OQ-1, OQ-2) | Which base VAT uses (value of supply, or value plus SSCL) changes the VAT reported. Totals rows and their bases are bill-term settings; the adviser must choose |
| T-11 | The non-tax invoice still has "Tax Invoice No." and a "VAT Amount 00" row, and says "Amount Excluding VAT" | A tax invoice holds only VAT-able supplies; a non-tax invoice must not look like one | Non-tax: title "INVOICE", label "Invoice No.", no VAT rows, column "Amount (Rs.)". SSCL rows stay if SSCL applies |
| T-12 | Mode of payment "Cash / Cheque / Bank Transfer" | One mode, or the expected mode | Allow several expected modes on one invoice; print them joined with " / " |
| T-13 | Amount in words "LKR … only." with no cents | Optional | Format "LKR One Hundred Eighteen only." and, with cents, "LKR One Hundred Eighteen and Cents Fifty only." (to confirm) |
| T-14 | The documents are Word and LibreOffice files | Any layout that keeps the mandatory items | The app renders its own PDF from a layout setting (9.4), using these files as the visual reference. It does not fill Word files |

### 9.3 Is the app ready for these two invoices?

No. Readiness by area:

| Area | Tax invoice | Non-tax invoice | Status |
|---|---|---|---|
| Number `26JUN_ADET_00001` and `26JUN_ADEN_00001`, separate counters | Yes | Yes | **Done 18 Dec** (series code, variant, calendar-month restart) |
| Supplier block (TIN, VAT number, name, address, phone) | Partly | Partly | Company has TIN, address, phone. Missing: separate VAT number field, snapshot at issue (G-1), TIN check (G-5) |
| Purchaser block | No | No | Customer API and screens missing; snapshot at issue (G-1) |
| Date of invoice, date of supply, place of supply, additional information | Schema only | Schema only | Sales invoice API and form missing. "Additional information" needs a column (`doc.document.additional_info`) |
| Lines: reference, description, quantity, unit price, amount | Schema only | Schema only | Line reference column missing |
| Totals: value of supply, SSCL, total with SSCL, VAT, total with VAT | No | No (SSCL only) | Tax engine and bill-term order (PRD 3.7, OQ-1) |
| Amount in words | No | No | Not built |
| Mode of payment, several | No | No | `payment_mode_id` holds one; needs a list |
| Choosing tax or non-tax | No | No | Rule: VAT-able lines only on a tax invoice (SL-17) |
| PDF in this layout, `MM/DD/YYYY` | No | No | Print engine and layout settings (9.4) |

### 9.4 Plan: one layout engine, two layouts

The layouts are **settings**, not code. One renderer turns a layout and an invoice into HTML, then Gotenberg turns that into a PDF. The client can rename labels, add a logo, extra rows or a footer. The renderer refuses a layout that drops a block the pack marks mandatory (title, supplier, purchaser, number, dates, lines, totals).

Layout setting, per pack version, document variant, branch and language (`cfg.document_template` gets a `layout jsonb` beside the uploaded file):

```json
{
  "title": "TAX INVOICE",
  "dateFormat": "MM/DD/YYYY",
  "numberLabel": "Tax Invoice No.",
  "header": [
    ["dateOfInvoice", "number"],
    ["supplier", "purchaser"],
    ["dateOfSupply", "placeOfSupply"],
    ["additionalInfo"]
  ],
  "supplier": { "taxIdLabel": "Supplier's TIN", "taxIdField": "vatNumber" },
  "labels": { "dateOfSupply": "Date of Supply" },
  "lineColumns": ["reference", "description", "quantity", "unitPrice", "netAmount"],
  "totals": ["valueOfSupply", "tax:SSCL", "subtotal:SSCL", "tax:VAT", "grandTotal"],
  "amountInWords": { "show": true, "format": "LKR {words} only." },
  "paymentModes": { "show": true, "joiner": " / " },
  "footer": null
}
```

The non-tax layout is the same with `"title": "INVOICE"`, `"numberLabel": "Invoice No."`, `netAmount` labelled "Amount (Rs.)" and no `tax:VAT` row (T-11). `totals` names rows only. The amounts come from the document's tax lines, calculated by the tax engine in bill-term order, so the print can never disagree with the ledger.

### 9.5 Build order for these two invoices

| Step | Work | Status |
|---|---|---|
| A | Number series: `{CODE}`, variant, calendar-month restart; screen fields; API checks | **Done 18 Dec** (migration 0022) |
| B | Company: separate VAT registration number field; TIN check from the pack (`^[0-9]{9}$`), VAT number check (`^[0-9]{9}-?7000$`, to confirm) | Next, no blocker |
| C | Customers: API and screens on `cfg.party` and `cfg.customer`, with TIN and VAT number | Next, no blocker |
| D | Amount in words for LKR in the API, with tests | Next, no blocker |
| E | Document columns: `additional_info`, line `reference`, several payment modes; `doc.document_party` snapshot | Next, no blocker |
| F | Tax engine: VAT and SSCL from service tax codes, rates by date, order and base from bill terms | Blocked on T-10 (OQ-1) |
| G | Sales invoice API: draft, tax or non-tax choice, issue with the variant's number, snapshot, posting | After E and F |
| H | Sales invoice screens | After G |
| I | Layout renderer and Gotenberg worker; the two layouts in 9.4 | After G |
| J | Credit note against a tax invoice | After G |

## 10. Progress

| Date | Done | Checked by |
|---|---|---|
| 18 Dec 2026 (recheck) | Create-time rules: the pattern must print what a restart changes (`CalendarMonth` needs year and month, `FiscalYear` needs `{FY}`, and so on), and a second variant with the same pattern and code is refused (409), because both would print the same numbers | Upgrade test: a database at 0021 with posted journals took 0022; the old series kept its settings, the next journal was `JV_26DEC_KTM_2`, and the database refused a code change on the used series. Rules checked through the API; 31 frontend tests; full e2e suite on a fresh database |
| 18 Dec 2026 | Migration `0022_number_series_code_variant.sql`: series `code` (QQQQ, `{CODE}` token), `variant` (separate counters, for example TAX and NON_TAX), restart `CalendarMonth`; code and variant frozen after the first number; existing callers unchanged. API: `code`, `variant`, `CalendarMonth` on create, with checks (code required with `{CODE}`, letters and digits only). Number series screen: Code and Variant fields, plain-language restart names. OpenAPI updated | Fresh database migrated; a tax series gave `26JUN_ADET_00001`, `26JUL_ADET_00002`, `26JUL_ADET_00003` (never restarts) and a non-tax series `26JUN_ADEN_00001`, `26JUL_ADEN_00001` (calendar month), while journals kept their own counter; preview gave `26JUN_ADET_00001`; duplicate active series refused; full e2e suite (7 tests) and frontend checks pass |

## 11. Sri Lanka rules are settings, not defaults

Nepal invoices differ (see [nepal_mandate.md](nepal_mandate.md)). Everything in this document that is specific to Sri Lanka is a country-pack setting or a layout, and is off for a Nepal company:

| Sri Lanka rule | Where it lives | Nepal value |
|---|---|---|
| Tax invoice holds VAT-able lines only (SL-17) | Pack rule `tax_invoice_lines = vatable_only` | `mixed` (taxable and non-taxable on one invoice) |
| Number `YYMMM_QQQQ_XXXXX`, at most 40 characters | Number series pattern and maximum length | `UCC-SI/{SEQ}/{FY}`, restart each fiscal year |
| Calendar-month restart (`CalendarMonth`) | Series restart cycle | `FiscalYear`. `Monthly` restarts on fiscal periods, so on Bikram Sambat months once those periods are set up; but there is no period token yet, and `{MM}` is the AD month, so a monthly-restart Nepal pattern could repeat numbers (nepal_mandate.md R-3) |
| Dates `MM/DD/YYYY`, date of supply | Layout `dates` | AD date and Bikram Sambat Miti |
| SSCL rows and ledgers | Pack tax codes; starter chart loads SSCL only for LKR books (done 18 Dec) | None |
| TIN 9 digits, VAT number `TIN-7000` | Pack tax id label and pattern | PAN 9 digits, printed as "VAT No" |
| Non-tax invoice as a separate variant | Series variant `NON_TAX` | Not needed when lines are mixed; abbreviated tax invoice variant instead |
| "LKR … only." in words, two decimals | Layout `amountInWords`, `amountDecimals` | "… rupees only", decimals to confirm (nepal_mandate.md N-3) |

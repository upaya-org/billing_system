# Document print templates

HTML templates for printed documents. The worker fills a template with a data object, then Gotenberg turns the HTML into a PDF (PRD 9.1, `docs/srilanka_mandate.md` 5.3 and 9.4).

```
templates/
  print.css                  shared by every template; send it to Gotenberg beside index.html
  lk/                        Sri Lanka pack
    invoice.html             SALES_INVOICE (TAX and NON_TAX), CREDIT_NOTE, DEBIT_NOTE: one layout from the company's
                             sample templates (Gazette 2481/22); only the title and number label differ
    journal-voucher.html     JOURNAL and CONTRA
    en.json si.json ta.json  printed labels per language, plus default titles and number labels
```

One template per document, labels per language: the template prints `{{t.key}}`, the language file fills it. Language codes match `cfg.document_template.language`. Nepal goes in `np/`. Render with `renderPrint(country, lang, kind, data)` in `src/modules/documents/application/print-template.ts`. `renderPrintPage` gives the same as one page with the stylesheet inlined; `GET /v1/documents/{sales-invoices|credit-notes|debit-notes}/{id}/print?lang=en|si|ta` returns it as `{ html }` for an issued document, and the web app prints it.

The Sinhala and Tamil labels are a first draft: have a native speaker check them against the gazette's Sinhala and Tamil editions before go-live. Data values (party names, total row labels, tax ID labels, amount in words) are not translated by the template; the renderer's caller passes them in the print language.

## Syntax

[Mustache](https://mustache.github.io/mustache.5.html): `{{field}}` escapes HTML, `{{#x}}…{{/x}}` repeats over a list or shows a block when `x` is set. Templates hold no logic and never read the database.

## Data object

The renderer prepares everything as **ready-to-print strings**: dates in the pack's print format (`MM/DD/YYYY` for Sri Lanka), amounts to 2 decimals with thousands separators. The template formats nothing, so a print can never disagree with the ledger.

| Field | Used by | Meaning |
|---|---|---|
| `doc.title` | all | Optional: from the pack's doc spec. Defaults to the language file's `titles`, such as "TAX INVOICE" |
| `doc.number`, `doc.numberLabel` | all | Document number; the label defaults to the language file's `numberLabels` |
| `doc.date` | all | Date of invoice / issue (SL-10) |
| `doc.currency` | all | Shown in column headings, such as "Rs." |
| `doc.copyLabel` | all | Set on reprints only, such as "COPY OF ORIGINAL" |
| `doc.dateOfSupply`, `doc.placeOfSupply`, `doc.additionalInfo` | invoices, notes | SL-12 (printed "Date of Supply", required on a tax invoice), SL-11, SL-18 |
| `doc.netTotal` | invoices, notes | Total Value of Supply |
| `doc.amountInWords` | all | "LKR One Hundred Eighteen only." |
| `doc.paymentModes` | invoices, notes | Joined with " / " |
| `doc.reason` | notes | Reason code name |
| `doc.footerText` | sales side | Company footer text (SL-19) |
| `original.number`, `original.date`, `original.vendor` | notes | The invoice the note corrects; `vendor` true on a debit note (prints "Supplier's Invoice No.") |
| `supplier.*`, `purchaser.*` | invoices, notes | `name`, `address` (newlines kept), `taxId`, `phone`. Should come from an issue-time snapshot (mandate G-1); read live today |
| `lines[]` | sales side, notes | `reference`, `description`, `quantity`, `unitPrice`, `amount` |
| `taxes[]` | invoices, notes | In calc order: `label`, `rate`, `amount`, `runningTotal`, `last`. Each prints "<label> Amount (Total Value of Supply @ <rate>%)", or with `compoundOf` (a compound tax, charged on the total including the earlier taxes, setup plan S8) "<label> Amount (Total Value of Supply including <compoundOf> @ <rate>%)" then "Total Amount including <label>"; every document-level tax prints, at 0.00 when unused |
| `company.name`, `company.branch`, `company.logoUrl` | journal | Header |
| `doc.segment`, `doc.status`, `doc.narration`, `doc.externalReference`, `doc.reversalOf` | journal | Header |
| `lines[]` | journal | `accountCode`, `accountName`, `dimensions`, `subLedger`, `narration`, `debit`, `credit` (one of the two empty) |
| `doc.totalDebit`, `doc.totalCredit`, `doc.preparedBy`, `doc.approvedBy`, `doc.issuedAt` | journal | Footer |
| `print.note`, `print.printedBy`, `print.printedAt` | journal | Footer line |

For a debit note, `supplier` is the vendor and `purchaser` is our company (the issuer).

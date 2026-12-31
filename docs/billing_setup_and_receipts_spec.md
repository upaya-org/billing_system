# First-time setup guide, and bank and cash receipts

For the developer of `billing_system`. Written 31 Dec 2026 against `main` at `381f3a6`.

This file covers two features:

- **Part A: the setup guide.** A new client's super user is led through 13 setup steps, one by one, before billing opens.
- **Part B: receipts, payments and the customer debit note.** Bank and cash receipts, the matching vendor payments, and a debit note to customers.

Statements about what the system does today come from reading the code. The app was not run. The product owner agreed the steps, the guide and the scope. Table names, routes, error codes and permission names marked "suggested" are yours to change.

## Contents

1. [Summary](#1-summary)
2. [Before the first sign-in](#2-before-the-first-sign-in)
3. [How the guide works on screen](#3-how-the-guide-works-on-screen)
4. [The setup lock](#4-the-setup-lock)
5. [The 13 steps](#5-the-13-steps)
6. [Data migration](#6-data-migration)
7. [Receipts and payments](#7-receipts-and-payments)
8. [Customer debit note](#8-customer-debit-note)
9. [Sri Lankan invoice rules](#9-sri-lankan-invoice-rules)
10. [Build order](#10-build-order)
11. [Tests on a cleared database](#11-tests-on-a-cleared-database)
12. [Open points](#12-open-points)

---

# Part A: the setup guide

## 1. Summary

| # | Step | Menu page | Required? |
|---|---|---|---|
| 1 | Company details | Configurations > Company | Yes |
| 2 | Open the books | Open the books screen | Yes |
| 3 | Fiscal year | Accounts > Periods and Close | Yes |
| 4 | Business segments | Configurations > Business Segments | Yes |
| 5 | Branches | Configurations > Branches | Yes |
| 6 | General ledger and ledger roles | Configurations > General Ledger, Ledger Roles | Yes |
| 7 | Taxes | Configurations > Tax | Yes. VAT is mandatory, SSCL can be "No" |
| 8 | Service types and services | Configurations > Services | Yes |
| 9 | Numbering | Configurations > Numbering Series | Yes |
| 10 | Reason codes and payment modes | Configurations > Billing | Yes |
| 11 | Users and approvals | Administration > Users, Approval Rules | Yes, or confirm "I work alone" |
| 12 | First customer and first vendor | Sales > Customers, Purchase > Vendors | Yes |
| 13 | Opening balances | Periods and Close > Opening Balances | Can be left for later |

Setup supports VAT-registered businesses only. A business that is not VAT registered can't finish it.

Not in the guide: dimensions, bill terms, tax categories, document templates and driver ledgers.

## 2. Before the first sign-in

**Problem.** After the database is cleared, nobody can sign in. `create-admin.ts` stops when `cfg.company` is empty, but the company page is behind sign-in.

**Build.** One install command that runs in this order:

1. Run the migrations.
2. Create the company row with placeholder values. The user completes them in step 1.
3. Load the team's own seed of roles and permissions.
4. Create the first administrator and send the invite link.

**The seed must include** at least one role that can approve documents, because step 11 asks who approves.

**Email must work before release.** Production sign-in needs `MAIL_TRANSPORT=ses`. Without it, invites and sign-in codes don't arrive.

## 3. How the guide works on screen

### 3.1 The flow

1. **Welcome popup.** On first sign-in the user sees "Let's set up your billing system", the 13 steps and a **Start setup** button.
2. **Arrow to the page.** The screen dims, the right menu item is highlighted, and an arrow says, for example, "Step 3 of 13: open Fiscal Year".
3. **Arrow on the page.** The highlight moves to each required field in turn, then to **Save**. Optional fields are not highlighted.
4. **Next step.** After saving, the step gets a tick and the arrow points to the next page.
5. **Progress panel.** A side panel always lists the 13 steps as Done, Current or Locked.
6. **Going back.** Users can reopen a finished step. They can't jump ahead.
7. **Leaving partway.** The user returns to the first unfinished step.
8. **No Skip button.** Only step 13 has "Do this later".

### 3.2 Who sees what

| Person | What they see during setup |
|---|---|
| Can do setup | The guide |
| Can't do setup | "Setup is in progress" and who to contact |
| Approver of the opening balances (step 13) | The same message, plus the opening balances waiting for them |

The approver exception matters. Without it, step 13 waits for someone who can't open the approval.

### 3.3 Final popup

> **Setup is complete**
> You can now create sales and purchase invoices, credit and debit notes, receipts, payments and journals.
> **[Create first invoice]** **[Go to dashboard]**

- It appears once.
- It lists only documents that are ready to use. If Part B is released later, leave receipts, payments and customer debit notes out until then.
- If opening balances were left for later, the dashboard shows a reminder until they are done.

### 3.4 Faint examples in every field

- Each empty box shows a faint grey example, such as `e.g. Colombo Head Office`. It disappears when the user types.
- An example is never saved. A box that shows only an example counts as empty.
- The field label stays visible above the box.
- Drop-downs, dates and tick boxes show the example as a small grey line underneath.
- Examples follow the country chosen in step 1.

The examples are in each step below. All people, companies, tax numbers and phone numbers in them are made up.

### 3.5 Screen notes

- `BooksGate` in `frontend/src/App.tsx` already sends a new company to "Open the books" and hides everything else. Replace it with a gate that reads the setup status, because step 1 now comes before the books.
- Point the arrows at stable markers on the elements (for example `data-setup="fiscal-year.code"`), not at labels or positions.
- Menu items sit inside panels that open from the top bar (`frontend/src/components/nav.ts`). The guide must open the panel before it points at an item.
- On small screens the progress panel folds into a bar that shows "Step 3 of 13".
- Follow `prefers-reduced-motion`, keep the highlighted field reachable by keyboard, and read the arrow text to screen readers.

## 4. The setup lock

### 4.1 What is locked

Until setup is complete:

- **Screens:** sales, purchases, journals and reports are greyed out with "Finish setup first".
- **Server:** creating or posting a document is refused. The screen lock alone can be bypassed through the API or an API key.

### 4.2 What must still work while locked

| Allowed | Why |
|---|---|
| Opening balances: draft, submit, approve, issue and reverse | Step 13 happens during setup |
| Unpaid invoices and bills entered in step 13 | Same |
| The team's data migration | It runs before setup is complete |
| All setup pages and masters | They are the setup |

### 4.3 Where to put the server lock

Every voucher goes through `ledger.post_voucher`, so put the check there. It covers invoices, notes, journals, `POST /v1/ledger/journals` and `POST /v1/ledger/vouchers`. Add the same check where the API creates drafts, so users don't build drafts they can't issue.

The check passes when any of these is true:

1. Setup is complete.
2. The voucher type is `OPENING_BALANCE`. Its reversal goes through `ledger.reverse_voucher`, so don't lock that function for opening balances.
3. The caller is the migration user, who holds a special permission (suggested `setup.migrate`). Remove that permission after the migration.

Otherwise it fails with a clear error (suggested `SETUP_INCOMPLETE`).

### 4.4 Setup status

Work out progress from the saved data, so it can't disagree with reality. Store only what the data can't show (suggested table `cfg.setup_state`, one row per company):

| Stored value | Used by |
|---|---|
| Ledger roles confirmed | Step 6 |
| SSCL answer | Step 7 |
| Number preview confirmed | Step 9 |
| Reasons and payment modes confirmed | Step 10 |
| "I work alone" | Steps 11 and 13 |
| Balances answer: No, Yes, Migrated, or Later | Step 13 |
| Migration finished at | Step 13 |
| Setup completed at, and by whom | The lock |

Suggested routes: `GET /v1/setup/status` (each step, its state, and what is missing) and `POST /v1/setup/complete` (checks all steps again, then sets the completed date).

**Once complete, always complete.** Billing stays unlocked if someone later switches off a service or branch.

**Companies already in use.** The database migration that adds the lock must mark any company that already has posted vouchers as complete. Otherwise their billing stops.

## 5. The 13 steps

### Step 1: Company details

| Field | Required | Example, Sri Lanka | Example, Nepal |
|---|---|---|---|
| Legal name | Yes | Lanka Cargo (Private) Limited | Himal Cargo Pvt. Ltd. |
| Address | Yes | No. 25, Galle Road, Colombo 03 | Sinamangal, Kathmandu |
| Tax number, 9 digits | Yes | 123456789 (TIN) | 123456789 (PAN) |
| Country | Yes, from a list | Sri Lanka | Nepal |
| Registration number | No | PV 00123456 | 123456/080/081 |
| Phone | No | +94 11 234 5678 | +977 1 400 0000 |
| Email | No | accounts@example.com | accounts@example.com |

- Choosing the country fills in currency (LKR or NPR), time zone (Asia/Colombo or Asia/Kathmandu) and calendar.
- For Sri Lanka, show "As on the VAT registration certificate" under name, address and tax number.
- **Warn:** country, currency, calendar and decimals lock after the first posting.
- **Done when:** all required fields are saved.

**Developer**
- Remove "Bill Number Prefix". It is required today (`cfg.company.bill_prefix`) but nothing uses it.
- Remove the "more than one branch" setting from the form. Turn it on automatically when a second branch is added.

### Step 2: Open the books

- Name and currency come from step 1 and are read-only. There is one button: **Open the books**.
- It always loads the starter chart (37 ledgers for Sri Lanka, 35 for Nepal) and the ledger roles. Remove the option to skip the chart.
- **Warn:** this runs once, and the currency can't be changed afterwards.
- **Done when:** the books exist.

### Step 3: Fiscal year

| Field | Required | Suggested, Sri Lanka | Suggested, Nepal |
|---|---|---|---|
| Code | Yes | 2026/27 | 83-84 |
| Start date | Yes | 1 Apr 2026 | 17 Jul 2026 |
| End date | Yes | 31 Mar 2027 | 16 Jul 2027 |

- The guide suggests the year that contains today. The dates can be changed.
- Always create the full year, even for a client who joins partway through.
- Show the 12 periods and ask the user to confirm, because a saved year can't be edited or deleted.
- The Nepal code prints on every invoice number, so it must be `83-84`, not `2083/84`.
- **Done when:** a fiscal year covers today and today's period is open.

**Developer:** Nepal periods follow Nepali months. Load the month boundaries into `cfg.calendar_month`; they are not loaded today.

### Step 4: Business segments

First question: **"Do you group your lines of business under divisions?"**

- **No** (suggested): create one level, "Business Segment", automatically.
- **Yes:** create two levels, Division and Business Segment.

| Field | Required | Example |
|---|---|---|
| Division code and name | Only with divisions | FUL, Fulfillment |
| Segment code and name | Yes | FTL, Full Truck Load |
| More segments | No | CONTRACT, Contractual. ONDEMAND, On-demand |

- **Warn:** divisions can't be added above segments after the first posting. Segments can be renamed or switched off, not deleted, and can't move once used.
- **Done when:** at least one active segment exists.

**Developer:** hide the Hierarchy Levels page, "Required on documents" and "Default Income Ledger". The last two are not used.

### Step 5: Branches

| Field | Required | Example, Sri Lanka | Example, Nepal |
|---|---|---|---|
| Code | Yes | CMB | KTM |
| Name | Yes | Colombo Head Office | Sinamangal Head Office |
| Address | Yes | No. 25, Galle Road, Colombo 03 | Sinamangal, Kathmandu |
| Default segment | Yes | FTL | FTL |
| Tax number | No, Nepal only | Not shown | Leave empty to use the company's |

- The first branch is prefilled with the company address and the first segment. **Add another branch** covers the rest.
- **Warn:** the code locks after the branch's first document. Branches can be switched off, not deleted.
- **Done when:** at least one active branch exists.

**Developer**
- Hide the branch tax number for Sri Lanka. When filled in, invoices print it instead of the company's TIN.
- For Sri Lanka, allow only letters and digits in the code.

### Step 6: General ledger and ledger roles

**Bank and cash accounts**

| Field | Required | Example, Sri Lanka | Example, Nepal |
|---|---|---|---|
| Bank account name | Yes | Commercial Bank Current Account | Citizens Bank Fulfilment |
| Cash account name | Yes, prefilled "Cash in Hand" | Central Cashier | Central Cashier |

The first bank name renames ledger 110201, "Bank Current Account". **Add another** creates more, with codes suggested by the system (110202 and so on).

**Income ledgers.** The chart has "Service Income" (4101). The user can keep it, rename it or add more, for example "Delivery Charge Income".

**Ledger roles.** Show a read-only list with a **Looks right** button. There are 16 roles for Sri Lanka and 14 for Nepal, all filled in by the starter chart. Changing one stays on the Ledger Roles page.

- **Ledger rule from the product owner:** a ledger can be renamed only until its first posted voucher. After that it can be disabled, never renamed or deleted.
- **Warn:** show that rule before saving.
- **Done when:** at least one named bank ledger and one cash ledger are active, every role has an active ledger, and the user has confirmed the list.

**Developer**
- **Lock the name and code after the first posting.** Both can be changed at any time today (`updateAccount` in `chart.service.ts`). `ledger.guard_account` is the place, using `has_postings`. Deleting is already impossible.
- **Hide the technical boxes:** Control, Cash, Bank, Contra, Manual Journals Allowed and Balance May Go Negative. Ask "What is it? Bank, Cash, Income, Expense, Other" and set them from the answer.
- **Protect linked ledgers.** A ledger that plays a role, such as Trade Receivables or Output VAT, can be switched off today. Refuse that while the role uses it.
- **Check role choices.** The server accepts almost any active ledger for some roles, such as Default Income.

### Step 7: Taxes

This step can't be skipped.

| Question | Sri Lanka | Nepal |
|---|---|---|
| VAT rate | 18% | 13% |
| Are you registered for SSCL? | Yes (2.5%) or No | Not asked |
| Rates apply from | 1 Apr 2026 | 17 Jul 2026 |
| Name on bills | VAT, SSCL | VAT |

There is no "No" for VAT. From the answers, create the tax types, codes and rates and link the ledgers:

| | Sri Lanka VAT | Sri Lanka SSCL | Nepal VAT |
|---|---|---|---|
| Tax type code | `VAT` | `LEVY` | `VAT` |
| Slug | `vat-18` | `sscl-2-5` | `vat-13` |
| Calculation order | 2 | 1 | 1 |
| Compound | Yes, when SSCL is on | No | No |
| Output ledger | 2102 | 2104 | 2102 |
| Input ledger | 1105 | 1106 | 1105 |
| Can be claimed back on purchases | Yes | No, see open point 3 | Yes |

- Also create an exempt and a zero-rated VAT code with a 0 rate. Step 8 needs the exempt one.
- The VAT tax type code must be exactly `VAT`. Tax and non-tax numbering depends on it (`doc.invoice_variant`).
- "Compound" means VAT is charged on the amount including SSCL. See [Open points](#12-open-points), number 1.
- Hide slug, calculation order and compound from the user.
- **Warn:** a saved rate can't be edited or deleted. A new rate is added with a new start date.
- **Done when:** the questions are answered and each chosen tax has a rate covering today and its ledgers linked.

### Step 8: Service types and services

| Field | Required | Example |
|---|---|---|
| Service type code and name | Yes | ECOM, E-Commerce Delivery |
| Service name | Yes | FTL Delivery Charges |
| Business segment | Yes, first one preselected | FTL |
| Income ledger | Yes, "Service Income" preselected | Delivery Charge Income |
| Default rate | No. Empty means it is typed on each invoice | 250.00 |
| Unit | No | Trip |
| Narration | No | Door-to-door parcel delivery |

**Taxes on this service.** Every tax from step 7 is a tick box, ticked by default. Show a small preview, for example "250.00 + VAT 13% = 282.50". Unticking VAT asks "Are you sure this service is exempt?" and links the exempt VAT code.

- **Each segment needs its own service.** An invoice has one segment and accepts only that segment's services (`doc.line_problem`). Two services can't share a name, so use names like "FTL Delivery Charges" and "On-demand Delivery Charges".
- **Warn:** a service can be switched off, not deleted, and can't move to another segment once used.
- **Done when:** every active segment has at least one active service with an income ledger and its taxes confirmed.

**Developer**
- **Build the link between services and taxes.** `tax.service_tax_code` exists and invoices read it, but no screen or API fills it. Without it, an invoice left on its default tax setting charges no tax and shows no warning. The invoice form also allows only one tax to be picked by hand, so VAT with SSCL depends on this link.
- **Link the exempt code, never nothing.** The untaxed-line check planned in `docs/qa_revised_plan.md` (item 2) will block lines with no VAT code.
- **On the invoice, show only matching services** for the chosen segment and branch.
- **Label:** the service's "Description" field becomes "Narration".
- **Hide** Tax Category, the service type's Default Income Ledger, and Branch (empty means every branch).
- Set the sales return ledger to 4102 automatically.

### Step 9: Numbering

A document can't be issued without an active number series for its type and branch.

| Field | Sri Lanka example | Nepal example |
|---|---|---|
| Company short code | Not asked | UCC |
| Invoice code, per branch | CMB | Not asked |
| Next invoice number, only when moving from another system | 1 | 1 |

One click creates every series. The user then confirms a preview of the first numbers:

| Document | Voucher type | Sri Lanka | Nepal |
|---|---|---|---|
| Tax invoice | `SALES_INVOICE`, variant `TAX` | 26DEC_CMBT_00001 | UCC-SI/0000001/83-84 |
| Non-tax invoice | `SALES_INVOICE`, variant `NON_TAX` | 26DEC_CMBN_00001 | Same series as above |
| Credit note | `CREDIT_NOTE` | 26DEC_CMBC_00001 | UCC-CN/0000001/83-84 |
| Debit note to a customer | New type, see section 8 | 26DEC_CMBD_00001 | UCC-DN/0000001/83-84 |
| Debit note to a vendor | `DEBIT_NOTE` | 26DEC_CMBR_00001 | UCC-PR/0000001/83-84 |
| Receipt, bank and cash | `RECEIPT` | RC_26DEC_CMB_00001 | UCC-RC/0000001/83-84 |
| Payment, bank and cash | `PAYMENT` | PY_26DEC_CMB_00001 | UCC-PY/0000001/83-84 |
| Journal | `JOURNAL` | JV_26DEC_CMB_00001 | UCC-JV/0000001/83-84 |

Also create `PURCHASE_INVOICE`, `CONTRA`, `OPENING_BALANCE`, `REVERSAL`, `VOID` and `YEAR_END_CLOSE` in the same style, each with its own prefix.

| Setting | Sri Lanka | Nepal |
|---|---|---|
| Invoice pattern | `{YY}{MMM}_{CODE}_{SEQ}` | `UCC-SI/{SEQ}/{FY}` |
| Digits | 5 | 7 |
| Restart | Never | Each fiscal year |
| Maximum length | 40 | 40 |

- The Sri Lankan code is letters and digits only, up to 14 characters, because the system adds a letter and the legal limit is 15.
- **Warn:** the format can't change after the first number is used.
- **Done when:** every active branch has a series for every document type, and the preview is confirmed.

**Developer**
- **Second Nepal branch.** Two branches with the same pattern both produce `UCC-SI/0000001/83-84`, and the second is refused. Put the branch code in the pattern for later branches: `UCC-SI-PKR/{SEQ}/{FY}`.
- **New branches** added later must get their series too.
- **Next number is new work.** `ledger.number_counter` always starts at 1. Let a series carry a starting number for its first cycle only.
- The number form suggests a journal pattern (`JV_...`) for every document type. The one-click set replaces it in the guide.

### Step 10: Reason codes and payment modes

Both lists come filled in. The user unticks what they don't need, adds their own, and confirms.

| Reason | Applies to |
|---|---|
| Wrong rate charged | Credit and debit notes |
| Service not delivered | Credit and debit notes |
| Shipment cancelled | Credit and debit notes |
| Entered by mistake | Credit and debit notes, voids, reversals |

| Country | Payment modes |
|---|---|
| Sri Lanka | Cash, Bank Transfer, Cheque, Credit/Debit Card, Mobile Payment, Online Payment |
| Nepal | Cash, Bank Transfer, Cheque, Credit/Debit Card, QR Payment, Online Payment |

Examples when adding one: "Damaged in transit" for a reason, "Fonepay QR" for a payment mode.

- **Done when:** active reasons cover credit notes, debit notes and reversals, at least one payment mode is active, and both lists are confirmed.

**Developer**
- Load both lists. Neither exists on a new system.
- Reversing a receipt or payment needs a reason that applies to `REVERSAL`.
- **Store the payment mode on the invoice.** Today a Sri Lankan invoice prints every active mode, because the chosen one isn't saved. `doc.document.payment_mode_id` already exists.
- Make the payment mode's type a fixed list. It is free text today.

### Step 11: Users and approvals

The team's own seed supplies the roles and permissions. The guide does not create roles.

**Invite the team**

| Field | Required | Example, Sri Lanka | Example, Nepal |
|---|---|---|---|
| Name | Yes | Nimal Perera | Sita Sharma |
| Email | Yes | nimal@example.com | sita@example.com |
| Role | Yes, from the seeded roles | | |

The invite link works for 48 hours.

**Which documents need a second person's approval?**

| Document | Suggested | From amount |
|---|---|---|
| Credit and debit notes | On | Every note |
| Payments to vendors | On | 100,000.00 |
| Sales invoices | Off | |
| Purchase invoices | Off | |
| Journals | Off | |

The user picks which seeded role approves.

- **Warn:** nobody can approve their own document, so approvals need two people.
- **"I work alone"** turns approvals off. Explain the effect: a note larger than the invoice's unpaid balance, such as a refund on a paid invoice, can't be issued without an approver.
- **Done when:** a second person with the approver role has been invited, or "I work alone" is confirmed. The person doesn't need to have signed in yet.

**Developer**
- Replace the approval rule form with this table. The form asks for a module that `iam.approval_rule_for` ignores, so a rule with no document type applies to every document.
- **Administrators skip approval today.** The super admin role holds `post_without_approval` for sales invoices and journals. Decide in the seed whether that is wanted.

### Step 12: First customer and first vendor

| Field | Required | Customer example | Vendor example |
|---|---|---|---|
| Legal name | Yes | Ceylon Retail (Pvt) Ltd | Lanka Transport Services |
| Code | Yes, suggested | CUST-001 | VEND-001 |
| VAT registered? | Yes | Yes | Yes |
| TIN or PAN, 9 digits | If VAT registered | 123456789 | 123456789 |
| Address | If VAT registered | No. 10, Main Street, Kandy | No. 5, Station Road, Galle |
| Phone | **Yes, always** | 081 000 0000 | 091 000 0000 |
| Email | No | accounts@example.com | billing@example.com |
| Days to pay | No | 30 | 30 |

For Nepal, use: Himal Retail Pvt. Ltd., Lakeside, Pokhara, 061-000000 and Kathmandu Transport Services, Teku, Kathmandu, 01-0000000.

- **Warn:** the code can't change once saved. Customers and vendors can be switched off, not deleted.
- **Done when:** at least one active customer and one active vendor exist.

**Developer**
- Require phone always, and address for VAT-registered customers and vendors. Only the TIN is checked today.
- Use "Days to pay" to fill in the invoice's due date. It is saved but unused today.
- Leave Credit Limit out of the guide. The form promises a warning on invoices, but none exists.
- Hide the separate VAT Number field.

### Step 13: Opening balances

First question: **"Are you moving balances from another system?"**

| Answer | What happens |
|---|---|
| No | The step is complete |
| Yes | The user enters balances as below |
| Our data is being migrated | Nothing to type. See [section 6](#6-data-migration) |
| Do this later | Setup can finish. The dashboard shows a reminder |

**First day on this system**, for example 1 Jan 2027. Balances are dated the day before, 31 Dec 2026.

**Unpaid invoices and bills**, one by one:

| Field | Required | Example |
|---|---|---|
| Customer or vendor | Yes | Ceylon Retail (Pvt) Ltd |
| Old invoice number | Yes | INV-0457 |
| Invoice date | Yes | 10 Dec 2026 |
| Due date | No | 9 Jan 2027 |
| Amount still unpaid, including tax | Yes | 45,000.00 |

**All other balances**, for each branch and segment: ledger, debit or credit, amount (example: bank, 150,000.00), narration (example: "Opening balance from the previous system").

- Trade Receivables and Trade Payables are filled in from the unpaid list and can't be typed.
- Someone starting partway through the year also enters income and expenses so far, so the year's Profit & Loss is complete.
- Debits and credits must match. Otherwise the user fixes them, or ticks a box to put the difference in Opening Balance Equity (3103). The box starts unticked.
- A second person approves. With "I work alone", the user confirms it themselves.
- **Warn:** approved balances can't be edited, only reversed and entered again.
- **Done when:** the answer is No, the balances are approved, the migration is marked finished, or "Do this later" is chosen.

**Developer**
- **Build item 5 of `docs/qa_revised_plan.md` first.** Dates before the first fiscal year are refused today, and balances post at once with no draft or approval.
- **One change to that plan (D10):** it always needs a second approver. Allow self-confirmation when "I work alone" is set.
- **Unpaid invoices need open items.** `OPENING_BALANCE` creates none, so a receipt would have nothing to match. An open item must belong to a document, so create one `OPENING_BALANCE` document per old invoice or bill, with the old number in `external_reference`.
- **Keep the original dates on the open item.** A document's posting date must equal its document date, so the document takes the opening date. Put the old invoice date and due date on `treasury.open_item`, so ageing and oldest-first matching are right.
- **Suggested posting:** each old invoice posts Trade Receivables against Opening Balance Equity (bills use Trade Payables). The other balances post their difference to the same ledger. When everything matches, Opening Balance Equity ends at zero. Check debits and credits over the whole set, not per document.
- Old invoices must not take a number from the live series and must not charge VAT again.

## 6. Data migration

The team runs its own migration to bring over remaining balances and records. This section covers only how it fits with the guide.

**When it runs:** after step 11 and before the first document. Migrated customers and vendors also complete step 12.

**While it runs:** step 13 shows "Your data is being migrated". Billing stays locked until the team marks the migration as finished.

**What it must respect**

- Unpaid invoices and bills come in one by one, with their original numbers and unpaid amounts.
- Debits and credits match, on a single opening date.
- Each number series continues after the last migrated number.
- Phone is filled in for everyone, plus a 9-digit TIN or PAN and an address for VAT-registered customers and vendors.
- Balances are not entered twice. A migrated client never sees the manual balance form.
- It posts through the system's own posting functions, not straight into the ledger tables. Those tables carry running balances and an audit trail that direct inserts would break.
- It runs as the migration user from section 4.3, and that access is removed afterwards.

---

# Part B: receipts, payments and customer debit note

## 7. Receipts and payments

This builds on item 3 of `docs/qa_revised_plan.md` and section 5 of `docs/posting-rules.md`.

### 7.1 What exists today

- Document types `RECEIPT` and `PAYMENT`, with subtypes Bank and Cash, are seeded.
- `treasury.open_item` and `treasury.allocation` exist. A trigger updates the unpaid amount when an allocation is added.
- There is no way to allocate, no API and no screen.

### 7.2 First version

| In | Later |
|---|---|
| Bank receipt and cash receipt from one customer | Group receipts for several customers |
| Bank payment and cash payment to one vendor | Payment runs and bank files |
| Matching to invoices, oldest first or by hand | Withholding tax |
| Advances | Exchange differences and bank charges |
| Cheque as a payment mode label | Tracking cheques: deposited, cleared, bounced |

Expenses with no vendor stay as journals in this version.

### 7.3 Receipt form

Menu: **Sales > Receipts**. Two buttons: **New bank receipt** and **New cash receipt**. They share one form and one number series. The only difference is which accounts can be picked.

| Field | Required | Rule | Example |
|---|---|---|---|
| Customer | Yes | Active customers | Ceylon Retail (Pvt) Ltd |
| Date | Yes | Today by default, in an open period | 31 Dec 2026 |
| Received into | Yes | Bank receipt: bank ledgers. Cash receipt: cash ledgers | Commercial Bank Current Account |
| Amount received | Yes | More than zero | 45,000.00 |
| Payment mode | Yes | Bank receipt: every mode except Cash. Cash receipt: Cash, preselected | Bank Transfer |
| Reference number | Bank only | Transfer, cheque or card reference | TRF-20261231-01 |
| Branch | Yes | The user's branch by default | Colombo Head Office |
| Business segment | Yes | The first matched invoice's segment. For an advance, the branch's default | FTL |
| Narration | No | | Payment for December invoices |

Below the fields, a table lists the customer's unpaid invoices:

| Invoice | Date | Due | Total | Unpaid | Amount to match |
|---|---|---|---|---|---|
| 26DEC_CMBT_00001 | 10 Dec 2026 | 9 Jan 2027 | 60,000.00 | 45,000.00 | 45,000.00 |

- **Match oldest first** fills the amounts by due date, then invoice date.
- The user can type the amounts instead.
- A line shows "Matched 45,000.00. Left as advance 0.00."
- Old invoices from step 13 or the migration appear here with their original numbers.

### 7.4 Payment form

Menu: **Purchase > Payments**, with **New bank payment** and **New cash payment**. It mirrors the receipt form:

| Receipt | Payment |
|---|---|
| Customer | Vendor |
| Received into | Paid from |
| Unpaid sales invoices | Unpaid purchase invoices |
| Approval off | Approval from 100,000.00, or as set in step 11 |

A cash payment that would make the cash ledger negative is refused. The ledger already checks this for ledgers that may not go negative.

### 7.5 What posts

| Document | Debit | Credit |
|---|---|---|
| Bank receipt | Bank ledger | Trade Receivables (customer) |
| Cash receipt | Cash ledger | Trade Receivables (customer) |
| Bank payment | Trade Payables (vendor) | Bank ledger |
| Cash payment | Trade Payables (vendor) | Cash ledger |

**Matching never posts to the ledger.** It only records which invoice was paid. Income and VAT were already posted by the invoice.

**Advances** stay as a credit on the customer's account, in Trade Receivables. Matching one to a later invoice posts nothing.

### 7.6 Rules

1. The matched total can't exceed the amount received or an invoice's unpaid amount.
2. Matching works only within one customer or vendor.
3. The matching date can't be before either document's date. The trigger already checks this.
4. Issuing and matching happen in one transaction. If one fails, neither is saved.
5. An issued receipt can't be edited or deleted. It is reversed with a reason, which makes its invoices unpaid again. `doc.reverse_document` already undoes the matching.
6. A match can be undone without reversing the receipt. This needs a reason and leaves a record.
7. If two people match the same invoice at once, the second is refused when nothing is left unpaid.
8. A receipt needs an active `RECEIPT` number series for its branch, and a payment needs `PAYMENT`.

### 7.7 Credit and debit notes must reduce the unpaid amount

Today, issuing a credit note does not reduce the invoice's unpaid amount. An invoice of 1,000 with a credit note of 200 still shows 1,000 unpaid, plus a separate 200 credit. The receipt screen would then ask for too much.

**Build:** when a note is issued, match it automatically to its original invoice, up to the unpaid amount. Anything left stays as a credit the user can match to another invoice. Do the same for vendor debit notes and purchase invoices.

### 7.8 Database and API (suggested)

The next free migration number is 0030.

| Function | Purpose |
|---|---|
| `doc.allocate(settling, targets, method)` | Match a receipt, payment or note to invoices |
| `doc.allocate_oldest_first(settling)` | Match by due date, then invoice date |
| `doc.unallocate(allocation, reason)` | Undo a match with a reversing row |

| Route | Purpose |
|---|---|
| `/v1/documents/receipts`, `/v1/documents/payments` | List, create, edit, submit, issue, reverse, view |
| `GET /v1/treasury/open-items?partyId=&side=` | Unpaid invoices and unused advances |
| `POST /v1/documents/receipts/:id/allocations` | Match an advance later |
| `DELETE /v1/documents/receipts/:id/allocations/:allocationId` | Undo a match, with a reason |

Payments get the same two matching routes. Suggested permissions: `documents.receipts.view`, `.draft`, `.issue`, and the same three for `documents.payments`. Add them to the team's role seed.

`treasury.allocation` has no column for the reason in rule 6, so add one or record it in the audit log.

### 7.9 Other screens

- **Invoice page:** show Paid, Unpaid and the list of receipts matched to it.
- **Customer and vendor pages:** show unpaid total and unused advances.
- **Receipt print:** company name, address and TIN, receipt number, date, customer, amount in figures and words, payment mode, reference and matched invoices. Title it "RECEIPT". It must not look like a tax invoice.

### 7.10 Tests

| Test | Expected |
|---|---|
| Invoice 1,000, bank receipt 600 | Unpaid 400 |
| Then a cash receipt of 500 | 400 matched, 100 advance, invoice fully paid |
| Match the 100 advance to a new invoice | No new ledger entry |
| Reverse the 600 receipt | First invoice shows 600 unpaid again |
| Match more than the unpaid amount | Refused |
| Match to another customer's invoice | Refused |
| Cash payment larger than the cash balance | Refused |
| Payment of 150,000 with the approval rule on | Needs a second person |
| Invoice 1,000 with a credit note of 200 | Unpaid 800 |
| Receipt against a step 13 opening invoice | Matches, unpaid amount goes down |
| Ledger checks after all of the above | `ops.chk_open_items` and `ledger.invariant_violations()` return nothing |

## 8. Customer debit note

The system's debit note goes to a **vendor**, for purchase returns. The Sri Lankan debit note template shows our company as the supplier, so it is a note that charges a **customer** more. Keep the vendor one and add this one.

| | Debit note to a vendor (exists) | Debit note to a customer (new) |
|---|---|---|
| Menu | Purchase > Debit Notes | Sales > Debit Notes |
| Based on | A purchase invoice | A sales invoice |
| Effect | We owe the vendor less | The customer owes us more |
| Debit | Trade Payables | Trade Receivables |
| Credit | Expense ledger, Input VAT | Income ledger, Output VAT, SSCL |
| Print | Vendor as supplier | Our company as supplier |

**Rules**

- It needs an issued sales invoice, a reason and at least one line with an amount.
- Customer, branch and segment are copied from the invoice. Tax uses the invoice's own rates.
- Unlike a credit note, the amount is not limited to the unpaid balance, because it adds to it.
- It creates its own unpaid item, so receipts can be matched to it.
- It follows the approval choice for credit and debit notes in step 11.

**Developer**

- It needs its own document type and voucher type (suggested `CUSTOMER_DEBIT_NOTE`), its own number series, and rows in `doc.document_type`, its status and transition tables, and the reason code list.
- `doc.snapshot_parties` (0029) copies the supplier and customer details only for the types it names. Add the new type, with our company as supplier.
- Rename the menu items or titles so the two notes can't be confused.

**Test:** invoice 1,000 plus VAT, customer debit note 100 plus VAT. The customer owes both, Output VAT rises, and a receipt can pay either one.

---

# Reference

## 9. Sri Lankan invoice rules

Source: Gazette 2481/22 of 27 March 2026. Its start date was moved to 1 October 2026 by Gazette 2500/106, so it applies now.

The mandate covers tax invoices only. Credit notes, debit notes and non-tax invoices follow the company's templates. Where the two disagree, follow the mandate.

| Topic | Mandate | Templates | State today |
|---|---|---|---|
| Number | `YYMMM_CODE_NUMBER`, up to 40 characters, for example 26JUL_BR03_1 | 26JULYDETL0001 | Supported. Step 9 sets it up |
| Month | Three letters, from the date of issue | Four letters | Supported |
| Title | "TAX INVOICE", bold or highlighted | "Tax Invoice" | Prints "Tax Invoice". Change it |
| Second date | "Date of Supply", required | "Date of Delivery" | Prints "Date of Delivery", and the field is optional. Change both |
| Date format | MM/DD/YYYY | Same | Done |
| Supplier's TIN | Nine digits | Nine digits plus "- 7000" | Prints what is saved. Save nine digits |
| Customer's TIN, name, address | Required for a registered customer | Shown | TIN enforced since 0029. Address is not |
| Contents | VAT-able lines only | Separate non-tax invoice | Done |
| Value of supply | Net amount payable, excluding VAT | SSCL shown first, VAT on the value before SSCL | See open point 1 |
| Payment mode | Optional | "Cash / Cheque / Bank Transfer" | Prints every active mode. See step 10 |

A tax invoice to an unregistered customer is allowed and prints "Not registered" (since 0029).

If VAT is charged on the amount including SSCL, the printed label "VAT Amount (Total Value of Supply @ 18%)" must change to match.

## 10. Build order

| # | Work | Needed for |
|---|---|---|
| 1 | Install command: company, seed, first administrator | Signing in on a cleared database |
| 2 | Service to tax link, exempt codes | Steps 7 and 8, correct invoices |
| 3 | One-click number series, starting number | Step 9 |
| 4 | Starter reasons, payment modes, payment mode on invoices | Step 10 |
| 5 | Approval table | Step 11 |
| 6 | Opening year, opening balance drafts, unpaid items | Step 13 and the migration |
| 7 | Smaller fixes listed in each step | Steps 1 to 12 |
| 8 | Setup status, server lock, guide, popups | The guide itself |
| 9 | Matching, receipts and payments | Part B |
| 10 | Customer debit note | Part B |

Items 1 to 7 are useful without the guide. Item 9 can be built alongside them.

**Known gap:** invoices can't be printed for Nepal yet. The print templates cover Sri Lanka only.

## 11. Tests on a cleared database

Run the whole guide twice, once for Sri Lanka and once for Nepal.

1. Clear the database, run the install command, and sign in as the first administrator.
2. The welcome popup appears, and only step 1 is open.
3. Before finishing, try to create an invoice through the screen, the API and an API key. All three are refused.
4. Sign out at step 6 and sign in again. The guide resumes at step 6.
5. Sign in as an invited user during setup. They see "Setup is in progress".
6. Enter opening balances. The approver can open and approve them while everything else is locked.
7. Separately, choose "Our data is being migrated". Migration postings work, ordinary documents are refused, and billing opens only after the migration is marked finished and setup is completed.
8. Finish setup. The popup appears once and lists only working documents.
9. Issue one of each document in the popup. Each gets the number shown in the step 9 preview.
10. Switch off the only service. Billing stays unlocked.
11. **Sri Lanka:** an invoice of 100.00 with SSCL and VAT gives the total the tax adviser confirms: 120.95 if VAT includes SSCL, 120.50 if not.
12. **Nepal:** an invoice of 250.00 with VAT gives 282.50.
13. Upgrade a copy of a company already in use. Its billing is not locked.

## 12. Open points

| # | Question | Who answers | Used until answered |
|---|---|---|---|
| 1 | Sri Lanka: is VAT charged on the amount including SSCL? | Tax adviser | Yes: SSCL first, then VAT on the total. 100.00 becomes 120.95. The template's way gives 120.50 |
| 2 | Sri Lanka: should SSCL be billed at 2.5%, or about 2.564% to recover the full levy? | Tax adviser | 2.5% |
| 3 | Sri Lanka: can SSCL paid on purchases be claimed back, or is it a cost? | Tax adviser | A cost |
| 4 | Sri Lanka: does an advance receipt create VAT before the invoice is issued? | Tax adviser | No VAT on receipts |
| 5 | Sri Lanka: must credit and debit notes follow the same number format and required details? | Tax adviser | Same format, as in step 9 |
| 6 | Nepal: does the new 5% VAT rate affect courier or logistics services? | Tax adviser | 13% |
| 7 | Should administrators be able to issue sales invoices and journals without approval? | Product owner, in the role seed | Yes, as today |
| 8 | What wording does the Sri Lankan system's own DBS setup use? | Product owner | The examples in this file |

Requirements document `beta_prd_updated.md` (section 3) still says VAT first, then SSCL. Update it once point 1 is answered.

On hold and not part of this file: creating customer, vendor and driver ledgers automatically from the portals.

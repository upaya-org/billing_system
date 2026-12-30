# Frontend progress

What the web app does today, what is left, and what is blocked on someone else. Update this file in the same change as the code.

Last updated: 18 Dec 2026.

## Status in one paragraph

The web app covers every endpoint the API (`apps/api`, `docs/api/ledger.openapi.yaml`, `docs/api/README.md`) offers today: books set-up, chart of accounts, sub-ledgers, account roles, fiscal years, period close, opening balances and year-end close, numbering series, journals as documents with maker-checker approval and templates, posted vouchers and reversal, the dashboard, all ledger reports (profit and loss, balance sheet, cash flow, day book, cash and bank books, trial balance, account statement, sub-ledger report, integrity), and Setup and Administration on the Configuration API (company, masters, approval rules, roles, role assignments). Sales, Purchases, Cash and bank and Tax have no API yet, so they have no screens. Sign-in works in development with a signed test token and in production through the backend-for-frontend.

## Checks

- `npm run check` (typecheck, lint, 29 unit and component tests) passes.
- `npm run e2e` (Playwright, `e2e/`) passes against the real API on a fresh PostgreSQL 17 database: journal drafted, issued and seen in the trial balance; every fixed-path screen at 1360px and phone size with no console error and no failed API call, no sideways scroll at 360, 768, 1280 and 1440 px and a visible focus ring; a view-only user sees no action it cannot use; modal Cancel closes the form. Runs in CI (`.github/workflows/e2e.yml`).
- `npm run build` passes: one chunk per screen, 288 kB vendor chunk (94 kB gzip).
- Smoke test on 16 Dec 2026: every screen and the main flows (sign in, post a journal with a sub-ledger line, reverse, soft close, edit an account, map a role, number preview, all three reports, sign out) ran in headless Chromium against a mock of the ledger API. No console errors and no runtime errors. The requests matched the API contract (Idempotency-Key on every create, `rowVersion` plus only changed fields on PATCH, amounts as strings). - Run against the real API and a fresh database on 17 Dec 2026 (API under `npm run dev`, headless Chromium, 1360px and 390px): maker drafts a journal and submits it, checker approves it from Approvals and it posts; template saved from a journal and used to start another; company profile created and edited; a branch added and renamed, then offered in the journal form; every report, the dashboard, roles and permissions, role assignments, periods with year-end close, opening balances. No console errors, no failed requests.

## PRD coverage

Checked on 18 Dec 2026 against [beta_prd_updated.md](../beta_prd_updated.md). "Waiting on" says who must move first: **API** means the backend has no endpoint yet, **Frontend** means the screen can be built now, **Decision** means product, finance or an adviser must answer first.

**Done:** 3.3 (most), 3.4, 3.5, 3.8 numbering and monthly periods, 4.1 for journals, 4.7 (except allocation journals), 4.10 ledger reports, 4.12 (most), 4.13 dashboard, 5 roles, scopes and approvals for journals.
**Not started (no API yet):** 4.2 to 4.6.1, 4.8 except journals and contra, 4.9, 4.11, 6 country-pack documents and connectors, 11 onboarding import.

| PRD | Requirement | Done in the web app | Remaining | Waiting on |
|---|---|---|---|---|
| 3.1, 3.2 | System and user settings | Calendar, quantity and rate decimals on Setup > Company | Date and time format settings (screens use the UI rules' "17 Dec 2026" and 24-hour time, while PRD 3.2 says 12-hour by default); print date format per template; amount decimals; user date display and language | API (settings store), Decision (12-hour or 24-hour) |
| 3.3 | Company details and options | Setup > Company: every field, plus country, time zone, calendar and the four company options. View-only users see plain text | Onboarding fiscal year field; opening days as a weekday checklist (a bit-mask number today); base currency locked after the first posting shown in the form | Frontend (checklist), API (fiscal year field, lock flag) |
| 3.4 | Hierarchy, branches, dimensions | Hierarchy levels and nodes, branches and dimensions with their values (Setup > Masters); one segment per journal; segment-tied dimension values filtered on journal lines | Tree view of the hierarchy; check that a node with postings cannot be moved | Frontend |
| 3.5 | Chart of accounts and sub-ledgers | Groups of any depth, ledgers with flags, sub-ledger types, sub-ledgers with search and paging, locks after posting, account roles, base chart on set-up | Reclassification journal to move a ledger across natures (FR-UT-2); chart import template and export; starter charts by industry and country | API |
| 3.6 | Services, items, GL mapping | Service types and services as masters | Deferral of advance income; GL resolution on document lines (needs sales documents) | API |
| 3.7 | Tax engine | Tax types, codes, rates and categories as masters | Calculation on documents, SSCL switch, including or excluding tax per line, Non-Tax Invoice | API, Decision (OQ-1 VAT and SSCL order) |
| 3.8 | Numbering | Number series per branch, fiscal year and voucher type, pattern checked like the API, next-number preview; restart cycles | Invoice and note templates per branch and language | API |
| 3.8 | Periods | Fiscal years with monthly periods (Bikram Sambat ends editable); Open, Soft-closed and Closed; history | Bikram Sambat dates on screen (Nepal pack, phase 3) | Frontend, later |
| 3.8 | Number format and amount in words | Lakh grouping for NPR and INR books, international otherwise | Company number-format setting, names in words (lakh, crore), separators, KPI short form ("NPR 24.5 L"), amount in words on print | API (setting) |
| 3.8 | Bill terms, payment modes | Both as masters | Drag-and-drop order of bill terms per document type; payment-mode logo | Frontend (order), API (logo upload) |
| 4.1 | Core ledger rules for documents | Journals: draft, submit, withdraw, discard, approve or reject, issue; number at issue; reversal of posted vouchers; posting into soft-closed periods only with the permission | Void with the special permission; the Voided status; same flow for invoices and notes | API |
| 4.2, 4.3 | Sales invoices, returns, credit and debit notes | None | Everything, including invoice with attached journal (FR-BI-6) | API |
| 4.4, 4.5 | Purchases, customers and vendors | Customer and vendor sub-ledgers on the Sub-ledgers screen | Purchase invoices and returns; customer and vendor masters with tax ID, terms, credit limit; statements and ageing | API |
| 4.6, 4.6.1 | Receipts, payments, withholding | None | Receipts and payments with allocation, post difference, group documents, post-dated cheques, payment runs, cash-negative block, withholding and certificates | API |
| 4.7 | Journals and contra | Manual and contra journals with sub-ledgers and dimensions, templates, reversing through Reverse, maker-checker | Allocation journals | Decision (what an allocation journal means here) |
| 4.9 | Bank and gateway reconciliation | None | Statement import, matching, exceptions queue, gateway fees | API |
| 4.10 | Ledgers, books, statements | Trial balance, profit and loss, balance sheet, cash flow, day book, cash book, bank book, account statement, sub-ledger report, integrity check; branch and segment filters; drill from trial balance to account to voucher; CSV and print | Filter by dimension value; day book summary view; aggregated ledgers; drill to the source document; sales reports (FR-RE-4); custom report builder (FR-RE-5); ageing, party statements, PDC register | API (most), Frontend (dimension filter where the API takes it) |
| 4.11 | Tax reports and authority sync | None | Tax books and summaries, RAMIS and CBMS connector settings and sync status | API |
| 4.12 | Period close | Soft close, hard close, reopen with a reason, year-end close to retained earnings, opening balances | Soft-close checklist (unreconciled items, pending submissions, sub-ledger mismatches, suspense balance); reopen of a hard-closed period going through approval | API |
| 4.13 | Dashboard, audit, utilities | Dashboard: cash, bank, receivables, payables, revenue, profit, tax due, branch filter | KPI cards that open their list; entry log and system log screens; import of masters and opening balances (FR-UT-1); notifications (FR-NT-1) | Frontend (KPI links), API (rest) |
| 5 | Roles, permissions, approvals | Roles and permissions, role assignments with data scope, approval rules; menu and actions removed per permission; nobody approves their own journal | Field-level restrictions (bank details, cost prices); API clients and webhooks; sessions and devices; final role-to-module matrix (proposal G2) | API, Decision (G2) |
| 6 | Country packs | Country and calendar on the company | Sri Lanka Tax Invoice layout (6.2.1), Sinhala and Tamil templates, Nepal pack | API, Decision (FIN-8, OQ-2) |
| 7 | Extensibility | Every screen uses the public REST API with an idempotency key on each write | Developer portal, webhooks UI (phase 2) | Later |
| 8.3 | Security | Sign-in through the backend-for-frontend, idle sign-out shared across tabs, strict CSP, no tokens in local storage | Step-up MFA screens | API (own sign-in, email 2FA) |
| 8.5 | Localisation and accessibility | WCAG 2.1 AA basics checked by e2e: keyboard focus, labels, `th scope`, native dialog focus trap, no sideways scroll down to 360px | Sinhala, Tamil and Nepali output; right-to-left readiness; Bikram Sambat display; a full accessibility audit | Decision (UI text translated or only output?), Frontend |
| 9.1 | Virtualised data grid | Paged lists of 100 rows with "Load more" | A virtualised grid when a screen must show thousands of rows at once | Frontend, when needed |
| 11 | Onboarding | Open the books (set-up with the base chart), opening balances | Guided set-up wizard (country, industry, hierarchy, taxes, numbering, users); import templates with row-level errors; history import | API |

## Done

**18 Dec 2026, Nepal fixes.** A Nepal (NPR) book loads no SSCL ledgers and the dashboard no longer warns about them; the company screen accepts `Asia/Kathmandu`; the number series hint shows the Nepal pattern `UCC-SI/{SEQ}/{FY}`. Nepal invoice plan: [docs/nepal_mandate.md](../docs/nepal_mandate.md).

**18 Dec 2026, number series for Sri Lanka invoices.** Number series screen: Code (the QQQQ part, printed by `{CODE}`), Variant (separate counters such as TAX and NON_TAX) and a calendar-month restart, with readable restart names (API migration 0022). Plan for the tax and non-tax invoice templates: [docs/srilanka_mandate.md](../docs/srilanka_mandate.md) section 9.

**18 Dec 2026, UI rules section 9 (build rules and screen checklist).** Raw widths left in `styles.css` became tokens (`--w-filter`, `--w-amount`, `--w-picker`, `--modal-wide`). Table cells that showed nothing for a missing group, sub-ledger type or fiscal year now show "–". Modal forms get Cancel on the left through the shared `ModalActions` row. The e2e screens test now also fails on sideways scroll at 360, 768, 1280 and 1440 px and on a missing focus ring, and a new Viewer run (view permissions only) checks that the menu and every screen it can open show no action it cannot use. Audited with no change needed: no browser `alert`/`confirm`/`prompt`, no inline styles or colours in components, web addresses carry only IDs, one orange button.

**18 Dec 2026, Upaya UI rules.** The UI now follows the shared Upaya UI rules, adopted as [docs/ui_guidelines.md](../docs/ui_guidelines.md) with this project's table filled in. Tokens renamed to the rules' set (`--brand`, `--accent`, `--ink`, `--line`, `--surface`, status solid, tint and ink), 15px body and the rules' type scale, sentence case everywhere (no uppercase table headings or menu groups), 8px corners, shadows only on things that float. Orange only for the dashboard's key action and the active menu marker (heading bars removed); the accent button is true Upaya orange with a bold 19px label; danger is a red outline; focus ring is 2px blue, white on blue. Sign-in is a centred card on blue (pattern removed); the sidebar shows the white logo with "Billing" beside it; below 900px the sidebar is a drawer opened from a menu button. `PageHeader` takes a back link; main actions sit last. One `StatusBadge` maps every status to the five tones (Inactive and Closed grey, Open blue, Draft and Pending approval amber). Skeleton loading (`Loading`) replaces the spinner. Dates show as "17 Dec 2026" and times 24-hour; empty values as "–"; counts with the right plural; NPR and INR amounts in lakh grouping. Modals close on the backdrop and Esc unless something was typed; toasts last 4 seconds. People who can only view the company profile see plain text. Checked with the e2e suite (every screen, desktop and phone) and screenshots against the real API. Known gaps are listed in appendix B of the guidelines.

**17 Dec 2026, tests and cross-tab idle.** Playwright suite in `e2e/` seeded through the API, run in CI against a fresh database. Component tests (Vitest + Testing Library + jsdom) for the account form and journal form. Idle sign-out shares activity across tabs over a `BroadcastChannel`: work in one tab keeps every tab alive, and "Stay signed in" in one tab clears the warning in all.

**17 Dec 2026, wired to the new API.** Journals are documents now: `/journals/new` saves a draft (`POST`/`PUT /v1/documents/journals`), and the draft's page submits, withdraws, discards or issues it; "Journal drafts" lists them, "Approvals" is the checker's queue (approve, or reject with a reason; the final approval posts). "Start from template" and "Save lines as template" on the journal form, plus a templates list. Opening balances (`/periods/opening-balances`) and "Close the year" on Periods. The dashboard shows cash, bank, receivables, payables, revenue, profit and tax due, with a branch filter and a note when account roles are not mapped. One page per report: profit and loss, balance sheet, cash flow, day book, cash book, bank book (CSV and print). Setup > Company and Setup > Masters (17 masters on one spec-driven list and form, `features/configuration/masterSpecs.ts`); Administration > Roles and permissions, Role assignments (with data scope), Approval rules. In bff mode the idle sign-out uses the server's idle window and keeps the server session alive while the user is active.

**17 Dec 2026, Upaya branding.** The whole UI follows the Upaya Brand & Visual Style Guide, written up in [docs/ui_guidelines.md](../docs/ui_guidelines.md): brand tokens in `styles.css`, Montserrat (self-hosted), the vector logo traced from the guide (`components/Brand.tsx`), brand-blue sidebar, orange heading bars, sign-in and set-up screens on a branded split layout, print letterhead, favicon and tab title "Upaya Billing". New shared components (`Button`, `ButtonLink`, `Card`, `StatTile`, `Table`, `Alert`, `LoadMore`, `Logo`, `BrandPattern`, `AuthShell`) replace hand-written markup in every screen. Checked with screenshots of each main screen against a mocked API, desktop and mobile. Superseded on 18 Dec by the Upaya UI rules (heading bars, split sign-in and the pattern are gone).

| Area | Screen | API | Notes |
|---|---|---|---|
| Platform | App shell, menu, lazy routes, error boundaries | - | Menu groups follow `docs/menu-structure.md`; items hidden without the view permission |
| Platform | API client | all | Timeout 30 s, abort, correlation id per request, problem+json mapped to `ApiError`, 401 ends the session |
| Platform | Auth | API guard | dev-token mode working; `none` mode (dev only, needs API `AUTH_DISABLED=true`) skips sign-in; bff mode on `/bff/*` |
| Platform | Idle sign-out | `/bff/session` | 30 min default (bff: the server's idle window), warning 60 s before, keep-alive while active |
| Platform | Shared masters cache | book, reference, groups, accounts, sub-ledger types | `ReferenceProvider` |
| Setup | Open the books | `POST /setup`, `GET /book` | Shown automatically when the book does not exist (404) |
| Home | Dashboard | `GET /dashboard`, `GET /periods` | Cash, bank, receivables, payables, revenue, profit, tax due, cash and bank accounts, current period; branch filter |
| Accounting | Journal vouchers list | `GET /vouchers` | Date range, type, branch, segment; keyset "Load more" |
| Accounting | New journal / contra | `POST`/`PUT /v1/documents/journals` | Saved as a draft; templates; Debit and credit columns, live totals with decimal.js, sub-ledger search, dimensions (segment-tied values filtered), client checks matching the API, server field errors mapped to rows, unsaved-work warning |
| Accounting | Voucher detail | `GET /vouchers/{id}` | Lines, dimensions, reversal links, print |
| Accounting | Reverse | `POST /vouchers/{id}/reverse` | Ledger-owned types only, reason required |
| Accounting | Periods and close | fiscal years, periods, state, history | Any start and end date; periods split monthly from the start day, each end editable (Bikram Sambat boundaries), sent as explicit periods. Soft close, reopen, hard close, reopen with reason; buttons per permission |
| Reports | Trial balance | `GET /trial-balance` | Branch and segment filter, drill to account, CSV, print, alert if not balanced |
| Reports | Account statement | `GET /accounts/{id}/balance`, `/entries` | Opening and running balance, sub-ledger filter, drill to voucher |
| Reports | Sub-ledger report | `GET /accounts/{id}/sub-ledger-balances` | Reconciliation badge, CSV |
| Reports | Integrity check | `GET /integrity` | On demand |
| Setup | Chart of accounts | groups and accounts CRUD | Tree, search, flags, defaults (control: no manual JV; cash: no negative), locks after posting |
| Setup | Account roles | `GET/PUT /account-roles` | Control roles only offer accounts of the matching sub-ledger type |
| Setup | Sub-ledgers and types | list, create, edit | Keyset paged, search |
| Setup | Numbering series | list, create, edit, preview | Pattern checked like the API |
| Setup | Ledger reference data | `GET /reference` | Read-only view of the ledger's copies; edited under Setup > Masters |

## Next (frontend work that can start now)

1. **UI rules gaps** (appendix B of `docs/ui_guidelines.md`): stacked-card tables below 600px, sortable columns and page sizes, "More" menu, KPI cards that open their list, auto-saved drafts and a warning when leaving the journal form inside the app (closing the tab already warns), an icon set, official logo files.
2. **Number format setting** (menu: Setup > Company > Number format). `formatAmount` picks lakh grouping from the book's currency today (NPR, INR); move it to the setting, with the KPI short form ("NPR 24.5 L"), when the API stores it.
3. **User preferences** (date display, language) from the user menu, once the API stores them.
4. **Error tracking.** `ErrorBoundary` logs to the console only; send to the tracker once one is chosen.
5. **Virtualised grid** (PRD 9 names one). Lists are paged 100 rows at a time, which keeps the DOM small, so it is not needed yet. Add it when a screen must show thousands of rows at once (for example a full general ledger export view).
6. **More end-to-end flows**: maker-checker with two tokens (draft, submit, approve as a second user), reversal, period close. The suite has one posting flow plus the screen sweep today.
7. **Bikram Sambat dates** with the Nepal pack (phase 3): display only, from `cfg.calendar_month`.
8. **Translations** (Sinhala, Tamil, Nepali UI text) if the UI itself must be translated; the PRD names templates and output, not UI text. Ask product.

## Still blocked on the API

| Needed | For |
|---|---|
| Parties (customers, vendors) | Sales > Customers, Purchases > Vendors. Customer and vendor sub-ledgers can be created on the Sub-ledgers screen meanwhile |
| Sales, Purchases, Treasury, Tax, Recon modules | Their menus |
| Sessions list, audit log, step-up MFA | Administration menu |
| Principal display names before first sign-in | Role assignments lists people only after they have signed in once |

## Hosting notes for whoever deploys `dist/`

- Staging and production: S3 behind the same CloudFront distribution as the API; step by step in [docs/deploy-staging.md](../docs/deploy-staging.md), section 6.
- Serve `dist/` from the same origin as `/v1` and `/bff`; the API has no CORS on purpose.
- Fall back to `index.html` for unknown paths (client-side routes).
- `assets/*` are content-hashed: cache for a year, immutable. Do not cache `index.html`.
- Headers (security 5.3): `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`. The build has no inline scripts or styles, so this CSP works as is.

## Decisions taken here

| Decision | Why |
|---|---|
| No data-fetching or state library | Three small hooks (`useAsync`, `useCursorList`, `useMutation`) and one context cover every screen; fewer dependencies to patch |
| No UI component library | Native `<dialog>`, `<select>` and `<input type="date">` give accessibility for free; one stylesheet. Our own thin components (`components/`) carry the brand |
| Montserrat from `@fontsource-variable/montserrat` | Brand typeface, self-hosted so the CSP (`default-src 'self'`) holds; one variable file per script subset |
| No client-side form schema library | The API validates and returns field paths; the UI repeats only the checks users hit most (amounts, balance, dates, patterns) |
| Pages lazy-loaded, vendor in one chunk | First load stays small; vendor rarely changes, so it caches well |
| Frontend is its own npm project, not in the root workspaces | Keeps the API's dependency tree untouched. Add `"frontend"` to the root `workspaces` later if one lockfile is wanted |
| Dev token in `sessionStorage` | Development only, tab-scoped; production builds force BFF mode and lint bans `localStorage` |

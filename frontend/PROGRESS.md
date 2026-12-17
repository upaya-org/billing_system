# Frontend progress

What the web app does today, what is left, and what is blocked on someone else. Update this file in the same change as the code.

Last updated: 17 Dec 2026.

## Status in one paragraph

The web app covers every endpoint the ledger API (`apps/api`, `docs/api/ledger.openapi.yaml`) offers today: books set-up, chart of accounts, sub-ledgers, account roles, fiscal years and period close, numbering series, manual journals and contras, voucher list, detail and reversal, trial balance, account statement, sub-ledger report and the integrity check. Sales, Purchases, Cash and bank, Tax and Administration have no API yet, so they have no screens. Sign-in works in development with a signed test token; the production sign-in (backend-for-frontend) needs API work first.

## Checks

- `npm run check` (typecheck, lint, 8 unit tests) passes.
- `npm run build` passes: one chunk per screen, 288 kB vendor chunk (94 kB gzip).
- Smoke test on 16 Dec 2026: every screen and the main flows (sign in, post a journal with a sub-ledger line, reverse, soft close, edit an account, map a role, number preview, all three reports, sign out) ran in headless Chromium against a mock of the ledger API. No console errors and no runtime errors. The requests matched the API contract (Idempotency-Key on every create, `rowVersion` plus only changed fields on PATCH, amounts as strings). It has **not** been run against the real API and database yet; see "Next".

## Done

**17 Dec 2026, Upaya branding.** The whole UI follows the Upaya Brand & Visual Style Guide, written up in [docs/ui_guidelines.md](../docs/ui_guidelines.md): brand tokens in `styles.css`, Montserrat (self-hosted), the vector logo traced from the guide (`components/Brand.tsx`), brand-blue sidebar, orange heading bars, sign-in and set-up screens on a branded split layout, print letterhead, favicon and tab title "Upaya Billing". New shared components (`Button`, `ButtonLink`, `Card`, `StatTile`, `Table`, `Alert`, `LoadMore`, `Logo`, `BrandPattern`, `AuthShell`) replace hand-written markup in every screen. Checked with screenshots of each main screen against a mocked API, desktop and mobile.

| Area | Screen | API | Notes |
|---|---|---|---|
| Platform | App shell, menu, lazy routes, error boundaries | - | Menu groups follow `docs/menu-structure.md`; items hidden without the view permission |
| Platform | API client | all | Timeout 30 s, abort, correlation id per request, problem+json mapped to `ApiError`, 401 ends the session |
| Platform | Auth | API guard | dev-token mode working; `none` mode (dev only, needs API `AUTH_DISABLED=true`) skips sign-in; bff mode written against a proposed contract (below) |
| Platform | Idle sign-out | - | 30 min default, warning 60 s before |
| Platform | Shared masters cache | book, reference, groups, accounts, sub-ledger types | `ReferenceProvider` |
| Setup | Open the books | `POST /setup`, `GET /book` | Shown automatically when the book does not exist (404) |
| Home | Dashboard | `GET /periods` | Book, current period state, active accounts, quick actions |
| Accounting | Journal vouchers list | `GET /vouchers` | Date range, type, branch, segment; keyset "Load more" |
| Accounting | New journal / contra | `POST /journals` | Debit and credit columns, live totals with decimal.js, sub-ledger search, dimensions (segment-tied values filtered), client checks matching the API, server field errors mapped to rows, unsaved-work warning |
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
| Setup | Branches, segments, dimensions | `GET /reference` | Read-only (owned by Configuration) |

## Next (frontend work that can start now)

1. **Run against the real API.** Start `apps/api` with a database and `AUTH_DEV_SHARED_SECRET`, open the books, and go through every screen. Fix any gap between the mock and the API.
2. **End-to-end tests.** Turn the smoke script into a Playwright suite in `frontend/e2e/` that runs against the real API in CI.
3. **Component tests** for the journal form and account form (Vitest + Testing Library + jsdom).
4. **Number format setting** (menu: Setup > Company > Number format). `formatAmount` uses 1,234,567.89 grouping only; Nepal uses lakh grouping (12,34,567.89). Add when the setting exists in the API.
5. **User preferences** (date display, language) from the user menu, once the API stores them.
6. **Idle timeout across tabs.** Activity in one tab does not yet keep other tabs alive (use `BroadcastChannel`).
7. **Error tracking.** `ErrorBoundary` logs to the console only; send to the tracker once one is chosen.
8. **Virtualised grid** (PRD 9 names one). Lists are paged 100 rows at a time, which keeps the DOM small, so it is not needed yet. Add it when a screen must show thousands of rows at once (for example a full general ledger export view).
9. **Bikram Sambat dates** with the Nepal pack (phase 3): display only, from `cfg.calendar_month`.
10. **Translations** (Sinhala, Tamil, Nepali UI text) if the UI itself must be translated; the PRD names templates and output, not UI text. Ask product.

## Blocked on the API

| Needed | For | Proposed contract |
|---|---|---|
| BFF session endpoints (security 2.3) | Production sign-in | `GET /bff/session` returns `{ user: { id, name }, permissions: string[], csrfToken, expiresAt? }` or 401; `GET /bff/login?returnTo=` redirects to Keycloak (Authorization Code + PKCE); `POST /bff/logout` returns 204. Writes send `X-CSRF-Token`. Implemented in `src/auth/session.ts`; change it there if the API picks another shape |
| Current user's display name and scope | Header, data scope filters | Part of `/bff/session` |
| Draft, submit and approve for journals (Documents module) | Maker-checker, "My tasks: approvals" | The form posts directly today, as the API does |
| Journal templates | FR-JV-1 | No endpoint |
| Year-end close, opening balances | FR-PC, onboarding | Voucher types exist; no user-facing endpoint |
| Balances by account role (cash, receivables, payables, revenue, tax due) | Dashboard tiles (FR-DB-1, G3) | A dashboard summary endpoint |
| Profit and loss, balance sheet, cash flow, day book, cash and bank books | Reports menu | Trial balance exists; the others do not |
| Configuration module (company, branches, hierarchy, dimensions, services, tax codes, bill terms, payment modes, reason codes, templates, approval rules) | Setup menu | Branches, segments and dimensions are read-only until then |
| Parties (customers, vendors) | Sales > Customers, Purchases > Vendors | Customer and vendor sub-ledgers can be created on the Sub-ledgers screen meanwhile |
| Sales, Purchases, Treasury, Tax, Recon modules | Their menus | - |
| IAM (users, roles, sessions) and audit log | Administration menu | - |

## Hosting notes for whoever deploys `dist/`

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

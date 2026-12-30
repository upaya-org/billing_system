# Core Finance Platform: web app

React 19 + TypeScript (strict) + Vite web app for the Core Finance Platform. It is a client of the API in `apps/api` and contains no backend logic: every rule (balancing, periods, numbering, permissions) is enforced by the API and PostgreSQL. The UI checks the same rules early so users see a problem before they submit.

What is built and what is left: [PROGRESS.md](PROGRESS.md). Keep that file up to date with every change.

## Run it

Needs Node 22.12 or later (`.nvmrc` says 24). The system default here is Node 16, so run `nvm use` first.

```bash
cd frontend
nvm use                 # Node 24
npm install
cp .env.example .env.local
npm run dev             # http://localhost:5173
```

The dev server proxies `/v1`, `/health` and `/bff` to the API at `VITE_API_PROXY_TARGET` (default `http://localhost:3010`). Start the API as the root README says (`npm run start -w apps/api` after build and migrate).

| Script | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Typecheck, then production build to `dist/` (one chunk per screen, one vendor chunk) |
| `npm run preview` | Serve the production build |
| `npm run typecheck` | `tsc -b` |
| `npm run lint` | ESLint, including the security rules below |
| `npm test` | Vitest unit tests (money, dates, journal lines) and component tests in jsdom (account form, journal form, idle timeout) |
| `npm run check` | typecheck + lint + test; run before every commit |
| `npm run e2e` | Playwright end-to-end tests in `e2e/` against a running API (below) |

### End-to-end tests

`e2e/` drives the real app against the real API: one journal drafted, issued and found in the trial balance, and every screen opened at desktop and phone size with no console error and no failed API call. CI runs it on every pull request (`.github/workflows/e2e.yml`) on a fresh PostgreSQL.

Locally, start the API against a **fresh, throwaway** database (never a shared one: the tests write to the ledger) with `AUTH_DEV_SHARED_SECRET` and `AUTH_ISSUER` set, then:

```bash
npx playwright install chromium   # once
E2E_API_URL=http://localhost:3010 E2E_DEV_SECRET="$AUTH_DEV_SHARED_SECRET" E2E_ISSUER="$AUTH_ISSUER" npm run e2e
```

`e2e/global-setup.ts` mints a token with `scripts/dev-token.mjs` and, when the books do not exist yet, seeds them through the API: company, base chart, a segment, branch `KTM`, this year's fiscal year and journal and contra number series. `E2E_TENANT_ID` defaults to the `.env.example` tenant.

### Signing in during development

Servers use the backend-for-frontend session: email and password, with email 2FA when on (see Auth below, and `docs/deploy-staging.md`). Locally you can also use `VITE_AUTH_MODE=dev-token`:

1. Set `AUTH_DEV_SHARED_SECRET` (32+ characters) in `apps/api/.env`. The API then accepts HS256 tokens signed with it, outside production only.
2. Make a token:
   ```bash
   node scripts/dev-token.mjs --secret "$AUTH_DEV_SHARED_SECRET" --issuer "$AUTH_ISSUER" --audience cfp-api --tenant "$TENANT_ID"
   ```
   Without `--roles` it holds every ledger permission. Pass `--roles ledger.chart.view,ledger.vouchers.view` to try a narrower role.
3. Paste it on the sign-in screen. It stays in `sessionStorage` for that tab only.

Production builds ignore `VITE_AUTH_MODE` and always use `bff`.

## Structure

```
src/
  main.tsx, App.tsx      Providers, auth gate, books gate, lazy routes
  styles.css             One stylesheet: Upaya brand tokens (CSS variables), all classes, print styles
  config/env.ts          VITE_* settings, read once
  api/
    client.ts            ApiClient class: fetch, timeout, abort, auth headers, idempotency, error mapping
    errors.ts            ApiError (stable code, field errors, user message, correlation id)
    types.ts             The ledger contract (mirrors docs/api/ledger.openapi.yaml)
    ledger.ts            One typed function per ledger endpoint
  auth/                  AuthProvider, session (bff and dev token), permissions, IdleTimeout, guards, login
  hooks/                 useAsync, useMutation, useCursorList, useDebouncedValue, useDocumentTitle
  lib/                   money (decimal.js), dates, text (counts), csv
  components/            Brand (Logo, AuthShell), Button, Surfaces (Card, StatTile, Table), Feedback (PageHeader,
                         Alert, ErrorAlert, StatusBadge, Badge, EmptyState, Loading, LoadMore), Field, Modal, Toast, Pickers, Layout
  features/<area>/       One folder per menu area; each page is a default export loaded with React.lazy
```

## Conventions

**Components.** Function components with hooks by default. Class components where React or the job calls for one: `ErrorBoundary` (React only supports error boundaries as classes) and `IdleTimeout` (long-lived window listeners and timers that map to mount and unmount, and must not re-render on every key press). Pages are default exports so `React.lazy` can split them; everything else uses named exports.

**Data loading.** No data library. Three hooks cover it:
- `useAsync(loader, enabled)` for a screen's data. The loader must be wrapped in `useCallback`; when its inputs change the old request is aborted, so a slow answer never overwrites a newer one and nothing updates after unmount.
- `useCursorList(fetchPage, enabled)` for the API's keyset-paged lists (`{ items, nextCursor }`) with "Load more".
- `useMutation(action)` for writes. It holds one `Idempotency-Key` per form until the write succeeds, so a retry after a timeout replays the stored result instead of posting twice. Double clicks are ignored.

Masters that most screens need (book, branches, segments, dimensions, groups, accounts, sub-ledger types) are loaded once by `ReferenceProvider` and shared. Call `refresh()` after changing one. Sub-ledgers are searched on demand because there can be thousands.

**Money.** Amounts are decimal strings end to end; arithmetic uses `decimal.js`; the browser never rounds (PRD 3.8). Display with `formatAmount`, `formatBalance`, `formatNonZero`; validate input with `isValidAmount(value, scale)`, where `scale` comes from the book.

**Dates.** AD `YYYY-MM-DD` strings built from local date parts (`todayIso()`), never `toISOString()`, which is UTC and gives the wrong day in Sri Lanka and Nepal before 05:30 / 05:45.

**Errors.** Every failure is an `ApiError` with the API's stable `code`. `<ErrorAlert error={...} />` shows plain words for codes a user can act on, field errors for `VALIDATION_FAILED`, and the correlation id for support. A 401 anywhere ends the session. Render errors are caught per screen by the `ErrorBoundary` in the layout.

**Writes.** Creates send an `Idempotency-Key`; edits send only changed fields plus `rowVersion`, and a stale one comes back as `STALE_ROW_VERSION` ("someone else changed this record"). Posted vouchers are read-only; the only action is Reverse (PRD 4.1).

**Permissions.** `useAuth().can(P.X)` hides menu items, buttons and routes the user cannot use. This is convenience only; the API denies by default. Permission names in `auth/permissions.ts` mirror `apps/api/src/modules/ledger/domain/ledger-permissions.ts`.

**Look and feel.** Every screen follows [docs/ui_guidelines.md](../docs/ui_guidelines.md), the shared Upaya UI rules: blue leads, orange only for the one key action, Montserrat, statuses in five fixed tones, built from the shared components. Colours, sizes and spacing come only from the tokens in `src/styles.css`; no hex values or inline styles anywhere else. Appendix A maps each rule to its component; appendix B lists the rules not met yet.

**Adding a screen.**
1. Add the endpoint types to `api/types.ts` and a function to `api/ledger.ts` (or a new `api/<module>.ts`).
2. Create `features/<area>/<Name>Page.tsx` with a default export.
3. Add a lazy import and a guarded `<Route>` in `App.tsx`, and a menu entry in `components/Layout.tsx`.
4. Update `PROGRESS.md`.

## Security

From `docs/security.md`:
- Tokens never live in the browser in production: the BFF keeps them server-side and the browser holds only an HttpOnly session cookie. Writes carry an `X-CSRF-Token` header in bff mode.
- `dangerouslySetInnerHTML` and `localStorage` are banned by lint (5.3, 2.3).
- Same-origin only: the API sends no CORS headers, so the app must be served from the same origin as `/v1` (Vite proxy in development, load balancer in production).
- Idle sign-out after `VITE_IDLE_TIMEOUT_MINUTES` (30 proposed, S-11) with a one-minute warning.
- No customer data in URLs: routes carry ids only.
- CSV exports neutralise cells that a spreadsheet would run as formulas.
- Security headers (CSP, HSTS, frame-ancestors) are set by whatever serves `dist/` (see PROGRESS.md).

## Accessibility

Target WCAG 2.1 AA (PRD 8.5): labels wrap every control, native `<dialog>` for modals (focus trap and Escape), native `<select>` for pickers (type-ahead), `role="alert"` on errors, a skip link, visible focus, and reduced motion respected.

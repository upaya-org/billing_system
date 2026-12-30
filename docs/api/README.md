# API reference

`ledger.openapi.yaml` is the full contract of the ledger engine. The endpoints below were added on 17 Dec 2026 and are not in an OpenAPI file yet (follow-up). Conventions are the ledger's: JSON bodies are validated strictly (unknown fields are refused), amounts are decimal strings, every `POST` that creates something needs an `Idempotency-Key` header, edits send the `rowVersion` they loaded (409 `STALE_ROW_VERSION` otherwise), errors are `application/problem+json` with a stable `code`.

## Sign-in and browser sessions (`/auth`, `/bff`, docs/security.md 2.3)

| Method and path | Result |
|---|---|
| `POST /auth/login` `{email, password}` | `{status: 'signedIn'}` with the session cookie, or `{status: 'mfaRequired', challenge, sentTo}` after emailing a 6-digit code. 401 `INVALID_CREDENTIALS` for a wrong password, an unknown email or a locked account (5 tries, 15 minutes) |
| `POST /auth/mfa` `{challenge, code}` | `{status: 'signedIn'}` with the cookie; 401 `INVALID_CODE` (10 minutes, 5 tries, single use) |
| `POST /auth/password/forgot` `{email}` | 202 always; emails a reset link (1 hour) when the email has an account |
| `POST /auth/password/set` `{token, password}` | Invite or reset link: sets the password, ends every session. 400 `LINK_INVALID`, or `VALIDATION_FAILED` on `password` |
| `GET /bff/session` | `{ user: { id, name }, permissions, csrfToken, expiresAt, idleExpiresAt }` or 401. Permissions come from the user's roles on each request |
| `POST /bff/logout` | 200; needs `X-CSRF-Token` |

Integrations send `Authorization: Bearer upk_<prefix>_<secret>` (an API key); its roles decide its permissions.

## Configuration (`/v1/configuration`)

| Method and path | Permission |
|---|---|
| `GET`, `PUT /company` | view; `configuration.company.manage`. The first `PUT` creates the profile; later ones need `rowVersion` |
| `GET /{resource}`, `GET /{resource}/{id}` | `configuration.masters.view`. Filters per resource, plus `active=true\|false` |
| `POST /{resource}`, `PATCH /{resource}/{id}` | view, plus the resource's own permission below |
| `GET /permissions` | view: the database permission catalogue (`iam.permission`) |
| `GET /principals`, `GET`/`PUT /roles/{id}/permissions` | `configuration.users.manage` |
| `GET`, `POST /role-assignments`, `DELETE /role-assignments/{id}` | `configuration.users.manage`. Scope `All`, `Own`, `Branches` (`branchIds`) or `Nodes` (`nodeIds`) |
| `GET /users`, `GET /users/{id}` | `configuration.users.manage`. `{id, name, email, active, mfaRequired, passwordSet, locked, lastSeenAt, roles, rowVersion}` |
| `POST /users` `{name, email, roleIds, mfaRequired}` | `configuration.users.manage`. Gives the roles with scope All and emails an invite link (48 hours). 409 `USER_EXISTS` for a used email |
| `PATCH /users/{id}` `{name?, email?, active?, mfaRequired?, roleIds?, rowVersion}` | `configuration.users.manage`. A role, email or disable change ends the user's sessions; 409 `SELF_CHANGE` for your own roles or disable |
| `POST /users/{id}/send-link`, `POST /users/{id}/end-sessions` | `configuration.users.manage`. Invite when no password is set yet, else a reset link |
| `GET`, `PUT /security` `{mfaEmail}` | `configuration.users.manage`. The company switch for email 2FA |
| `GET /api-keys`, `POST /api-keys` `{name, roleIds, ipAllowlist}`, `DELETE /api-keys/{id}` | `configuration.users.manage`. The key is in the `POST` answer only |
| `GET /customers`, `GET /customers/{id}` (`q`, `active`) | view. The id is the customer's sub-ledger id (a document's `partyId`) |
| `POST /customers`, `PATCH /customers/{id}` | `configuration.customers.manage`. Body: `code` (create only), `legalName`, `tradeName`, `taxId` (stored normalised), `vatNumber`, `registrationStatus` (`Registered`, `Unregistered`), `address`, `phone`, `email`, `active`, `creditLimit`, `creditDays`; `rowVersion` on `PATCH`. Opens or renames the sub-ledger in the same transaction. A tax id that fails the pack pattern, or a Registered party without one, is 400 `VALIDATION_FAILED` on `taxId` ("TIN must have 9 digits"); the database refuses the same with 422 `TAX_ID_INVALID` |
| `GET /vendors`, `GET /vendors/{id}`, `POST /vendors`, `PATCH /vendors/{id}` | Same, with `configuration.vendors.manage` and `paymentDays` instead of the credit fields |

| Resource | Write permission | Filters | Notes |
|---|---|---|---|
| `branches` | `configuration.structure.manage` | | Registered with the ledger in the same transaction |
| `hierarchy-levels` | structure | | One segment level |
| `hierarchy-nodes` | structure | `levelId`, `parentId` | Segment-level nodes are registered with the ledger as segments |
| `dimensions`, `dimension-values` | structure | `dimensionId`, `segmentId` | Registered with the ledger |
| `service-types`, `services` | `configuration.services.manage` | `nodeId`, `typeId`, `branchId` | |
| `tax-types`, `tax-codes`, `tax-categories` | `configuration.tax.manage` | `taxTypeId` | A tax code's `slug` never changes |
| `tax-rates` | tax | `taxCodeId` | Effective-dated; only `effectiveTo` can be set, once |
| `bill-terms`, `payment-modes`, `reason-codes` | `configuration.billing.manage` | | |
| `document-templates` | billing | `branchId`, `docType` | Insert-only; `active` can be switched off |
| `approval-rules` | `configuration.approvals.manage` | `docType` | `module` is `documents` for journals |
| `roles` | `configuration.users.manage` | | |

Field names are the camelCase form of the columns in `db/migrations/0006` to `0009` and `0007`; `apps/api/src/modules/configuration/domain/masters.ts` lists exactly which can be set.

## Journal documents (`/v1/documents`, maker-checker)

| Method and path | Permission | Notes |
|---|---|---|
| `GET /journals?status=&mine=true&cursor=&limit=` | `documents.journals.view` | Only documents in the caller's data scope |
| `GET /journals/{id}` | view | Lines, totals and the latest approval with its decisions |
| `POST /journals` | `documents.journals.draft` | Body as `POST /v1/ledger/journals`, with `documentDate` |
| `PUT /journals/{id}` | draft | Replaces header and lines of a Draft or Rejected journal |
| `POST /journals/{id}/submit`, `/withdraw`, `/discard` | draft | Body `{ rowVersion }`. Submit needs an approval rule that applies (409 `APPROVAL_REQUIRED` otherwise: issue directly) |
| `POST /journals/{id}/issue` | `documents.journals.issue` | Posts it. Draft only if no rule applies; Submitted only once approved |
| `GET /approvals` | `documents.approvals.decide` | My tasks: pending requests whose approver role I hold and did not raise |
| `POST /approvals/{requestId}/decision` | decide | `{ decision: Approve\|Reject, reason, issue: true }`. The final approval issues at once when the approver also holds the issue permission |
| `GET`, `POST /journal-templates`, `GET`, `PATCH /journal-templates/{id}` | view; `documents.journal_templates.manage` | FR-JV-1. Line `amount` may be null |

The database decides who may approve (the approver must hold the rule's role in `iam.role_assignment`) and refuses self-approval. Data scope comes from the caller's role assignments; with none, a person sees only the journals they created.

## Ledger additions (`/v1/ledger`)

| Method and path | Permission |
|---|---|
| `GET /dashboard?asOf=&branchId=&segmentId=` | `ledger.reports.view`: cash, bank, receivables, payables, revenue, expenses and profit for the fiscal year to date, tax payable and recoverable by role |
| `GET /reports/profit-and-loss?from=&to=` | reports view |
| `GET /reports/balance-sheet?asOf=` | reports view. Income and Expense not yet closed show as one Equity line |
| `GET /reports/cash-flow?from=&to=` | reports view. Direct method by voucher type |
| `GET /reports/day-book?from=&to=&voucherType=&cursor=` | reports view |
| `GET /reports/cash-book`, `/reports/bank-book?from=&to=` | reports view. Per account; detail is `GET /accounts/{id}/entries` |
| `POST /opening-balances` | `ledger.opening_balances.post`. A difference goes to `OPENING_BALANCE_EQUITY` unless `balanceToEquity: false` |
| `POST /fiscal-years/{id}/close` | `ledger.year_end.close`. Safe to repeat |

All report filters also take `branchId` and `segmentId`.

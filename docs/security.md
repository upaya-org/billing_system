# Security design

Status: draft for review by Subash. Nothing here is built yet; this is the design the code and the Terraform module must follow.
Source: `beta_prd_updated.md` (sections 5, 7, 8.3, 8.4, 9, 10), the Technical Plan (sections 4, 5, 9, 10, 11), `docs/menu-structure.md` and `docs/posting-rules.md`, plus the platform decisions in the project goal.

## Recommendation in one page

The goal is that no one reads or changes a customer's books without being allowed to, and that any attempt is seen and can be proved afterwards. With 2 to 5 engineers we get there by pushing the hard rules down into the layers that cannot forget them, not by adding more tools.

1. **One cloud account per customer stack.** Each customer gets its own account (or project/subscription) with its own network, database, keys and backups. A bug or a stolen credential in one stack cannot reach another. Shared services (CI/CD, monitoring, log archive) live in separate accounts.
2. **PostgreSQL is the last line of defence.** The app connects as a role that cannot bypass row-level security, cannot update or delete issued documents, vouchers or audit rows, and cannot change the schema. A bug in NestJS then fails closed instead of leaking or rewriting data.
3. **Deny by default in the API.** Every endpoint declares the permission it needs (action on module, PRD 5); an endpoint without a declaration does not start. Data scope is applied in SQL and backed by row-level security.
4. **Tokens never live in the browser.** The web app uses a backend-for-frontend session (HttpOnly, Secure, SameSite cookie); integrators use OAuth 2.0 client credentials with short-lived tokens, preferably signed with a private key instead of a shared secret.
5. **MFA for everyone, step-up for dangerous actions.** All users have MFA. Void, bank-detail change, period reopen, role change and API client creation ask for MFA again.
6. **No standing access to production.** Engineers get time-limited, logged access through SSO when a ticket needs it. Reading customer data in production needs a second person.
7. **Tamper evidence everywhere.** Hash-chained audit log with daily anchors in write-once storage (already in the Technical Plan), cloud audit logs shipped to a separate log-archive account the stack cannot delete.
8. **Supply chain is locked.** Lockfiles, pinned images and actions, dependency and image scanning that blocks merges, branch protection with required review, and no long-lived cloud keys in CI.
9. **Prove it before the pilot.** An external penetration test (including cross-tenant and permission tests), a restore test, and an incident tabletop are pilot go-live gates.

Section 16 lists what must be in place for the Sri Lanka pilot and what can wait. Section 17 lists the decisions this document needs (S-1 to S-12).

## How to read this

- **Recommendation** marks a choice this document proposes. Anything already decided in the project goal or the Technical Plan is stated as fact.
- Cloud services are named generically (key service, secret store, object storage with object lock) because the cloud is not chosen yet (S-1). Where an example helps, AWS names are given in brackets; Azure and GCP have equivalents.
- Legal and data-protection points are marked **verify with local adviser**. This document does not state what any law requires.
- Numbers (timeouts, retention, patch windows) are proposals to confirm, not requirements of any standard.

## 1. What we protect and from whom

### 1.1 Assets

| Asset | Why it matters | Where it lives |
|---|---|---|
| Ledger and issued documents | The legal books; tampering is fraud, loss is an audit failure | PostgreSQL, PDFs in object storage |
| Party data (customers, vendors, contacts, tax IDs, bank details) | Personal and commercial data; bank details enable payment fraud | PostgreSQL, bank details field-encrypted |
| Tax authority credentials (RAMIS, later CBMS) | Let someone file or alter returns in the customer's name | Secret store, field-encrypted in DB |
| User identities and sessions | Every other control depends on them | `iam.principal`, `iam.credential`, `iam.session` (2.1) |
| API client credentials | Machine access to post documents | `iam.api_client` (hashed keys) |
| Audit log and anchors | Proof of who did what | PostgreSQL plus write-once storage |
| Encryption keys | Unlock all of the above | Cloud key service |
| Source code, CI/CD, Terraform state | A compromise here reaches every customer at once | GitHub, CI, state bucket |
| Backups | A full copy of the books outside the live controls | Backup vault, second region |

### 1.2 Threats we design against

| Actor | Example | Main controls |
|---|---|---|
| External attacker on the internet | Credential stuffing, API abuse, injection, scanning for exposed admin consoles | email 2FA, account lockout, WAF and rate limits, private admin endpoints, input validation (sections 2, 5, 9) |
| Authenticated user overreaching | Reading another branch's data by changing an id in the URL; approving own invoice | Permission guard, data scope in SQL plus RLS, no self-approval in the DB (sections 3, 6) |
| Malicious insider at the customer | Changing a vendor's bank details then approving a payment; voiding to hide a sale | Segregation of duties, approval on bank-detail change, step-up MFA, hash-chained audit, alerts (sections 3, 7, 11) |
| Malicious or careless operator (us) | Engineer editing data in production; leaked cloud key | No standing access, two-person data access, no long-lived keys, separate log archive (sections 10, 12) |
| Compromised integrator | Stolen API client secret used to post or read | Short-lived tokens, private-key client auth, scopes, per-client rate limits, IP allowlist option, anomaly alerts (section 4) |
| Supply-chain attacker | Malicious npm package, poisoned base image or GitHub Action | Lockfiles, pinning, scanning, review, least-privilege CI (section 8) |
| Cross-tenant leak (future pooled mode) | Query without tenant filter | `tenant_id` on every key plus RLS on `tenant_id` from day one, isolation tests in CI (section 6) |

## 2. Identity and authentication (own sign-in)

Changed 30 Dec 2026 (QA plan item 4): Keycloak is removed. Each deployment signs people in itself, with an email and password and email 2FA, and integrations use API keys. Identity data stays in the customer's own database, so there is no shared identity service to harden. SSO with a customer's identity provider (SAML or OIDC) is a later option.

### 2.1 What is stored

| Data | Where | How |
|---|---|---|
| Users | `iam.principal` (kind `User`), sign-in email unique per tenant (case-insensitive) | Created on Administration > Users or with `npm run users:create-admin` |
| Passwords | `iam.credential.password_hash` | scrypt (N=2^15, r=8, p=1, 16-byte salt), parameters stored with the hash; constant-time compare; a missing password costs the same time as a wrong one |
| Invite and reset links, 2FA challenges | `iam.auth_token` | Random 256-bit values, stored as sha256 only, single use: invite 48 hours, reset 1 hour, 2FA code 10 minutes and 5 tries |
| API keys | `iam.api_client` | `upk_<prefix>_<secret>`; the prefix and the sha256 of the secret are kept, the key is shown once |
| Rights | `iam.role_permission` by name (`iam.permission.name`, 0028) | Read on every request through `iam.permissions_of`, so role changes apply at once |

### 2.2 User sign-in

| Control | Setting |
|---|---|
| Password | 10 to 128 characters, not the email, at least 4 different characters. No forced periodic change. Breached-password check: not done yet |
| Email 2FA | A 6-digit code emailed after the password. On for everyone with the company switch (Administration > Users, Sign-in Security; `cfg.company.mfa_email`), or per user (Require Email 2FA) |
| Brute force | 5 wrong passwords lock the account for 15 minutes (audited). The error never says whether the email exists. Per-IP limits: at the proxy or WAF (section 9) |
| Account recovery | "Forgot password" emails a reset link; the answer is the same whether or not the email has an account. Admins can send an invite or reset link from Users |
| Joiners and leavers | Disabling a user, changing their roles or email, or setting a new password ends all their sessions at once |
| First admin | Empty database: `npm run setup:install -- --country LK --email ... --name ...` (or `NP`) (migrations, placeholder company, `iam.seed_roles`, then the admin). Otherwise `npm run users:create-admin -- --email ... --name ...` gives SUPER_ADMIN and prints and emails a set-password link; also the way back in if every admin is locked out |
| Email | AWS SES v2 (`MAIL_TRANSPORT=ses`, `MAIL_FROM`, `AWS_REGION`, credentials from the AWS chain). `MAIL_TRANSPORT=log` prints emails to the API log and is refused in production when sign-in is on |
| Quarterly access review | Report per customer: users, roles, last seen, API keys and last use. Tenant Admin signs it off (PRD 8.3) |

### 2.3 Web sessions

Backend-for-frontend: the browser holds only an HttpOnly session cookie; there are no tokens in `localStorage` or JavaScript.

| Setting | Value |
|---|---|
| Cookie | `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-` prefix, no `Domain` attribute (plain `cfp_session` only when `PUBLIC_ORIGIN` is http, for local work) |
| Session store | `iam.session`; session id is random 256-bit, stored as sha256 |
| Idle timeout | 30 minutes (`SESSION_IDLE_MINUTES`) |
| Absolute lifetime | 12 hours (`SESSION_ABSOLUTE_HOURS`), then sign in again |
| CSRF | SameSite cookie plus `X-CSRF-Token` (HMAC of the session id with `SESSION_SECRET`) on every request other than GET, HEAD and OPTIONS |
| Logout | Ends the session |

In `apps/api/src/platform/auth` (`bff.controller.ts`, `sign-in.service.ts`, `sessions.ts`, `api-keys.ts`, `auth.guard.ts`), switched on by `PUBLIC_ORIGIN` and `SESSION_SECRET`:

- `POST /auth/login {email, password}` gives `{status: 'signedIn'}` and the cookie, or `{status: 'mfaRequired', challenge, sentTo}` after emailing a code; `POST /auth/mfa {challenge, code}` then sets the cookie. Wrong password, unknown email and locked account all answer 401 `INVALID_CREDENTIALS`.
- `POST /auth/password/forgot {email}` (always 202) and `POST /auth/password/set {token, password}` (invite or reset link; ends other links and all sessions).
- `GET /bff/session` returns `{ user: { id, name }, permissions, csrfToken, expiresAt, idleExpiresAt }` or 401. `POST /bff/logout` needs the CSRF token.
- The guard accepts the session cookie, an API key (`Authorization: Bearer upk_...`), or outside production a development HS256 token (`AUTH_DEV_SHARED_SECRET`; its permissions come from the token).
- Not done yet: the "Devices and sessions" screen, step-up MFA (2.4), TOTP or passkeys as a second factor.

### 2.4 Step-up authentication

These actions ask for MFA again if the last MFA is older than 5 minutes, and are logged with the reason:

- Void an issued document.
- Change a party's bank details or tax ID (also needs approval, PRD 5).
- Reopen a period, hard close, year-end close.
- Create or change a role, assign a role, create an API client or rotate its secret.
- Change tax authority credentials or posting rules.
- Export of a full ledger, party master or audit trail.

## 3. Authorization: permissions, scope and segregation of duties

Decided: a permission is an action on a module limited by a data scope (PRD 5); one check in the Identity and Access module; data scope in SQL backed by RLS; the database refuses self-approval (Technical Plan 10).

### 3.1 Enforcement points

1. **Route guard (deny by default).** Every controller method carries a decorator such as `@RequirePermission('sales_invoice', 'issue')`. A global guard rejects any request to a method without one, and a CI test lists all routes and fails if any is undecorated. Public routes (health check, OIDC callback) are an explicit, reviewed allow-list.
2. **Object-level check.** Loading a record by id always goes through the scoped repository, so `GET /invoices/{id}` for an invoice outside the user's branch returns 404, not 403 (do not confirm existence). This is the main defence against OWASP API1 (broken object-level authorization).
3. **Field-level check.** Responses are built from explicit DTOs per permission. Bank details, cost prices and credentials are only in the DTO when the caller holds the field permission (PRD 5 "field-level restrictions"). No entity is serialized directly.
4. **Database.** Row-level security on every business table, driven by session settings the app sets at the start of each transaction (`SET LOCAL app.tenant_id`, `app.user_id`, `app.scope_nodes`). If the app forgets the filter, RLS still filters. If the settings are missing, policies return no rows.
5. **State rules in the database.** Triggers refuse: changes to issued documents, vouchers or audit rows; approval by the creator; posting into a Closed period; posting into a Soft-closed period without the permission flag set for the transaction. These already appear in the PRD and posting rules as business rules; here they are also security controls.

### 3.2 Role matrix

`docs/menu-structure.md` proposes the default role-to-module mapping (gap G2). Security adds the following segregation-of-duties conflicts. **Recommendation:** the role editor warns when a role combines a conflicting pair, and the quarterly access review lists every user who holds one. The accountant should confirm the list (S-6).

| Conflict | Why |
|---|---|
| Change vendor bank details + approve payment or payment run | Classic payment-redirection fraud |
| Create vendor + approve purchase invoice | Fictitious vendor |
| Create receipt + bank reconciliation finalise | Hiding a skimmed receipt |
| Issue invoice + void | Issuing and then cancelling a sale to hide it |
| Manage users and roles + any posting or approval permission | An admin can grant themselves anything; Tenant Admin should not also be an approver |
| Create journal voucher + approve journal voucher | Already blocked per document by "no self-approval", but the role pairing should be visible |
| Configure tax masters or posting rules + issue documents | Changing the rule, then using it |

Small customers may have to accept some combinations. The warning plus review keeps that a visible, signed-off choice rather than an accident.

### 3.3 Operator access is not a role

Our own staff are not users in a customer realm. Support that needs to see a customer's screen uses a "support access" grant: the Tenant Admin approves it for a fixed window (for example 4 hours), it is read-only by default, it appears in the customer's System log, and it expires on its own (S-7).

## 4. API security for integrators

Decided: OAuth 2.0 client credentials; API clients carry roles and scopes like users; idempotency key on every write; secrets rotated and stored hashed (PRD 7, Technical Plan 9, 10).

| Control | Design |
|---|---|
| Client authentication | **Recommendation:** `private_key_jwt` (the integrator keeps a private key, we hold only the public key) as the preferred method; client secret allowed for simple integrators, shown once, minimum 32 random bytes |
| Token lifetime | Access token 10 minutes, no refresh token for client credentials |
| Token audience | Tokens carry `aud` for this customer's API; the API rejects tokens issued by another realm or for another audience |
| One client per integration | Each integrating system gets its own client, role and scopes, so it can be revoked alone and its activity is attributable |
| Scopes | Coarse scopes (for example `invoices:write`, `reports:read`) on top of the role; a token needs both |
| Rotation | Secrets and keys rotated at least yearly (proposal) and immediately on suspicion; two keys valid during rotation |
| IP allowlist | Optional per client; recommended for bank and payment gateway integrations |
| Rate limits | Per client and per user (section 5.5) |
| Idempotency | Idempotency key unique per tenant and client; replay with a different body is rejected (409) |
| Webhooks (Phase 2) | HMAC-SHA256 signature with timestamp, receivers reject events older than 5 minutes; secret per endpoint; customer-entered URLs pass an SSRF check (no private, loopback or link-local addresses, HTTPS only) and go through an egress proxy |
| API inventory | OpenAPI spec generated from code is the only source; CI fails if a route is missing from it; deprecated versions listed with end dates (PRD 7: 18 months) |

## 5. Application security (OWASP)

### 5.1 OWASP API Security Top 10 (2023) mapping

| Risk | Where it is handled |
|---|---|
| API1 Broken object level authorization | Scoped repositories plus RLS (3.1 items 2 and 4); automated tests that try every id-based route with a user from another scope |
| API2 Broken authentication | scrypt passwords, email 2FA, lockout, BFF sessions, hashed API keys (2, 4) |
| API3 Broken object property level authorization | Explicit request and response DTOs; unknown fields rejected; no mass assignment (5.2) |
| API4 Unrestricted resource consumption | Rate limits, page size caps, body size limits, report and export run as background jobs with quotas (5.5) |
| API5 Broken function level authorization | Deny-by-default route guard with CI check (3.1 item 1) |
| API6 Unrestricted access to sensitive business flows | Approvals, step-up MFA, limits on export volume, alerts on void and bank-detail spikes (2.4, 11) |
| API7 Server-side request forgery | Webhook URL checks; PDF renderer has no network access (5.4); egress allow-list (9) |
| API8 Security misconfiguration | Terraform policy checks, security headers, no debug endpoints, error messages without stack traces (5.3, 9.3) |
| API9 Improper inventory management | OpenAPI as the single inventory; no undocumented routes (4) |
| API10 Unsafe consumption of APIs | Tax authority and bank responses validated against a schema; timeouts; never trusted as instructions (connectors) |

The web app is also covered against the OWASP Top 10 (2021) web risks: injection (5.2), XSS (5.3), CSRF (2.3), cryptographic failures (7), vulnerable components (8), logging failures (11).

### 5.2 Input validation and injection

- Every request body, query and path parameter is validated at the edge against a schema (Zod or class-validator with `whitelist` and `forbidNonWhitelisted`). Unknown fields are rejected, not ignored.
- Amounts are strings matching a decimal pattern, parsed with decimal.js, range-checked; never `Number` (decided).
- Dates, ids (UUID), enums, lengths and string character sets are checked. Free-text fields have maximum lengths matching the database.
- **SQL:** Kysely with bound parameters only. Raw SQL is allowed (ledger code needs it) but must use Kysely's `sql` template with parameters; a lint rule bans string concatenation into `sql.raw`. Dynamic sort and filter columns come from an allow-list.
- **File imports** (masters, opening balances, bank statements): size limit, type check by content not extension, parsed in a worker, never executed. CSV and Excel parsing libraries are kept patched (they are a common attack path).
- **CSV and Excel exports:** cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed so a spreadsheet does not run them as formulas (CSV injection).

### 5.3 Browser side

- React escapes output by default; `dangerouslySetInnerHTML` is banned by lint. Rich text (invoice notes, templates) is sanitized server-side with an allow-list.
- Security headers on every response: strict `Content-Security-Policy` (no inline scripts, `frame-ancestors 'none'`), `Strict-Transport-Security` with a long max-age, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` off for camera, microphone and geolocation.
- Errors shown to users carry a correlation id, never a stack trace or SQL.
- No customer data in URLs (it ends up in logs and browser history); search filters go in the body or are short-lived ids.

### 5.4 PDF rendering (Gotenberg)

Gotenberg runs headless Chromium on HTML that contains user-entered text. That is an SSRF and file-read risk if left open.

- Gotenberg runs in its own container with **no outbound network** and is reachable only from the worker.
- Templates are rendered by our code with escaping; fonts and images are bundled or passed as files, never fetched by URL.
- Chromium options disable JavaScript where templates do not need it; file URLs are blocked.

### 5.5 Rate limiting and abuse

| Layer | Limit (proposal, tune after load test) |
|---|---|
| Edge (WAF or load balancer) | Per-IP request rate; managed rule sets for common attacks; geo or IP restrictions only if a customer asks |
| `/auth/login`, `/auth/mfa` | Account lockout (2.2); add a per-IP rate limit at the proxy |
| App, per user | For example 20 requests/s burst, lower for exports and reports |
| App, per API client | Set per client; default sized to the PRD burst (500 documents/s for 10 minutes) only for clients that need it |
| Expensive work | Reports, exports and imports run as Graphile Worker jobs with per-tenant concurrency limits |

Without Redis, app-level limits are per container. That is acceptable for 2 to 4 containers; the Technical Plan already adds Valkey when shared limits are needed.

## 6. Database security (PostgreSQL)

The database enforces ledger rules (decided). It also enforces who can do what.

### 6.1 Roles

| Role | Used by | Can | Cannot |
|---|---|---|---|
| `owner` | Migrations in the release pipeline only | Own schemas and tables, run DDL | Log in from the app; credentials only in CI's deploy step |
| `app` | NestJS API and workers | `SELECT`, `INSERT`; `UPDATE` only on draft tables and named columns (status transitions through functions) | Bypass RLS, `DELETE` or `UPDATE` issued documents, vouchers, voucher lines or audit rows, `TRUNCATE`, DDL |
| `audit_writer` | Hash-chain worker | Insert hash values into the audit chain table | Change audit entries |
| `report_ro` | Reports on the read replica, BI export (Phase 3) | `SELECT` through scoped views | Write anything |
| `ops_ro` | Engineers under time-limited access (10) | `SELECT` on masked views | See bank details, credentials, personal fields in clear |
| `break_glass` | Emergencies only, two-person | Full access | Used without an incident ticket and alert |

- No role used by the app is a superuser or has `BYPASSRLS`. RLS is set to `FORCE` on business tables so even the table owner is filtered.
- `SECURITY DEFINER` functions (numbering, posting) pin `search_path` and are owned by a role with only the rights they need.
- `pgaudit` (or the cloud's equivalent) logs DDL and role changes, and all statements by `ops_ro` and `break_glass`.
- Database credentials come from the secret store, rotated every 90 days (proposal) or use the cloud's IAM database authentication where available.

### 6.2 Tenant isolation

One company per deployment (decided), but `tenant_id` leads every key (PRD 9.2). **Recommendation:** turn RLS on `tenant_id` on now, not only when pooled mode arrives. It costs little, it means pooled mode is already tested, and the CI isolation suite (PRD 8.2 "automated cross-tenant tests on every release") has something real to test.

### 6.3 Network access to the database

The database has no public endpoint, lives in isolated subnets, accepts only TLS connections, and accepts connections only from the app and worker security groups and the operations access path (9, 10).

## 7. Encryption and key management

| Data | Protection |
|---|---|
| In transit, public | TLS 1.2 minimum, TLS 1.3 preferred; HSTS; certificates from the cloud's certificate service, auto-renewed |
| In transit, internal | TLS from app to PostgreSQL (`sslmode=verify-full`), to object storage, to SES; Gotenberg on a private network only |
| At rest, database and backups | Cloud storage encryption with a customer-managed key per customer stack |
| At rest, object storage | Server-side encryption with the stack's key; object lock for issued PDFs, authority payloads and audit anchors (decided) |
| Bank details, tax authority credentials, webhook secrets | Field-level envelope encryption: a data key per record type wrapped by the stack's key in the key service; AES-256-GCM; key id stored with the ciphertext so keys can rotate |
| API client secrets, session ids | Stored as hashes only (decided for client secrets) |
| Passwords | scrypt hashes in `iam.credential`; never logged, never returned |

Key management:

- One customer-managed key set per customer stack, in that stack's account (Technical Plan 11). Our operators cannot use a customer's key outside the audited access path.
- Automatic yearly rotation of key versions; old versions kept to decrypt old data.
- Key deletion needs a waiting period (for example 30 days) and two people. Deleting a key destroys the books, so it is alerted.
- **Recommendation (S-4):** keep keys in the cloud key service for the pilot. Customer-held keys (bring your own key) only if a contract demands it.

## 8. Secrets and software supply chain

### 8.1 Secrets

- Secrets live in the cloud secret store of each stack; containers read them at start through their workload identity. No secrets in the repo, in Docker images, in Terraform variables files, or in plain environment files on disk.
- `gitleaks` (or GitHub secret scanning with push protection) runs on every push and blocks commits with secrets.
- CI reaches the cloud through **OIDC federation** (GitHub Actions to the cloud's identity), not stored access keys.
- A leaked secret is rotated first and investigated second; rotation is scripted for every secret type.

### 8.2 Dependencies and builds

| Control | Rule |
|---|---|
| Lockfile | `package-lock.json` (or pnpm lock) committed; CI uses `npm ci`; install scripts disabled by default (`ignore-scripts`) and allowed per package when needed |
| Dependency updates | Renovate or Dependabot, grouped weekly; security updates immediately |
| Scanning | `npm audit` or OSV-Scanner and container image scanning (for example Trivy) in CI; a critical or high finding with a fix blocks merge |
| New dependencies | A new direct dependency needs a reviewer to check maintenance, downloads and licence; prefer fewer, well-known packages |
| Base images | Minimal official images pinned by digest; rebuilt weekly so OS patches flow in; containers run as non-root with a read-only root filesystem |
| GitHub Actions | Third-party actions pinned to a commit SHA; `GITHUB_TOKEN` permissions set to read-only by default per workflow |
| SBOM and signing | SBOM generated per image; images signed (cosign); the deploy step refuses unsigned images |
| Static analysis | ESLint security rules, TypeScript strict, Semgrep (or CodeQL) on every PR |
| Dynamic scan | OWASP ZAP baseline against a test stack nightly |

### 8.3 Code review and AI tools

- `main` is protected: pull request required, at least one approving review, all checks green, no force-push, signed commits recommended.
- CODEOWNERS: changes to auth, permissions, RLS policies, migrations, crypto, Terraform and CI workflows need review by a named security owner (S-8). This extends the Technical Plan's rule that ledger, tax and numbering code needs the ledger lead.
- AI coding tools are used without customer data or production secrets in prompts. AI-written code in the paths above gets the same human review as any other code, plus a test that proves the control (for example a test that a user from another branch gets 404).

## 9. Infrastructure and network

### 9.1 Accounts

| Account | Holds | Who can reach it |
|---|---|---|
| Organization root | Billing and account guardrails only | Two named owners, hardware MFA, no daily use |
| Shared services | CI/CD runners if self-hosted, monitoring, container registry | Operators through SSO |
| Log archive | Cloud audit logs, database audit logs, audit anchors copy; object lock | Write from all accounts, read by security owner; nobody can delete |
| Backup vault | Cross-account backup copies with lock | Restore role only |
| One per customer stack | Network, app containers, PostgreSQL, storage, keys, secrets | Pipeline and time-limited operator access |
| Internal and staging stacks | Same module as customers, synthetic data only | Engineers |

Organization-wide guardrails (AWS: service control policies; Azure: policy; GCP: organization policy): deny disabling audit logging, deny leaving the organization, deny public buckets, restrict regions to the ones chosen for residency (S-3), deny root user use.

### 9.2 Network in one customer stack

```
Internet ── WAF + load balancer (public subnets, TLS ends here, re-encrypted inside)
               │
               ▼
          API containers ──► Gotenberg (no egress)
          Worker containers ──► egress proxy / NAT with allow-list ──► tax authority, banks, email, webhook targets
               │
               ▼
          PostgreSQL primary + standby (isolated subnets, no internet route)
          Object storage and key service through private endpoints
```

- Only the load balancer is public. App and worker containers are in private subnets; the database is in isolated subnets with no route to the internet.
- Security groups allow only the flows in the diagram. No SSH, no RDP; containers have no shell access in production except through the audited access path (10).
- Outbound traffic goes through NAT with an allow-list of destinations where the cloud supports it (tax authority endpoints, bank endpoints, email provider). Webhooks to customer URLs go through an egress proxy that blocks private address ranges.
- Object storage and the key service are reached through private endpoints, and bucket policies deny access from outside the stack's network and roles.
- DNS: the public zone has only the API and web hostnames per customer; DNSSEC on if the registrar supports it.

### 9.3 Infrastructure as code guardrails

Terraform module per customer stack (decided). Rules:

- All infrastructure changes go through Git: plan is posted on the pull request, apply runs only from CI after merge. No console changes in production; console is read-only for engineers.
- State is in an encrypted, versioned bucket with locking, in the shared-services account, readable only by the pipeline role. State contains secrets, so it is treated as one.
- Policy checks in CI (Checkov, tfsec or OPA) block: public buckets, unencrypted storage, databases with public access, security groups open to `0.0.0.0/0` except the load balancer on 443, missing logging, missing deletion protection on the database and key.
- Nightly drift detection runs `terraform plan` against each stack and alerts on any difference.
- Deletion protection on the database, backup vault and keys; destroying a customer stack needs a separate, two-person pipeline.

### 9.4 Data residency and hosting

Open in the project goal: data residency for the Sri Lanka tenant. The Technical Plan says to choose the first cloud by where the Sri Lanka partner's data must live.

- **Recommendation (S-3):** confirm residency before choosing the cloud. Check whether the chosen cloud has a region in the required country; if in-country hosting is required and no major cloud region qualifies, the stack can run on a local data centre with MinIO (Technical Plan 5), and every control here still applies, but key management, object lock and audit log shipping need to be re-checked for that platform. **Verify with local adviser** whether Sri Lankan law or the technology transfer agreement requires in-country storage, including for backups and logs.
- Backups and logs follow the same residency rule as the live data. A second region for disaster recovery (RTO 4 hours, decided) must also be allowed by that rule.

## 10. Access to production

Under the technology transfer agreement we operate the Sri Lanka pilot, so our own staff are the biggest privileged-access risk. The rule is: nobody has standing access to customer data.

| Access | How | Approval | Logged |
|---|---|---|---|
| Deploy a release | CI pipeline only | Merge to `main` plus release tag | Yes, pipeline and cloud audit log |
| Read metrics, logs, traces | Grafana and Sentry through SSO | Role | Yes |
| Read infrastructure state (console, read-only) | SSO role, MFA | Role | Yes |
| Change infrastructure | Terraform through CI only | Pull request review | Yes |
| Read customer data (masked) | Time-limited `ops_ro` session (for example 2 hours) through a session manager, no direct DB endpoint | Ticket plus a second engineer approves | Every statement |
| Write customer data | Never by hand. Corrections are documents posted through the API by the customer | - | - |
| Break-glass full access | Sealed credentials, two people | Incident commander | Every statement, alert to all owners |

- All operator accounts: SSO with hardware-key MFA, named not shared, removed the day someone leaves.
- Operator laptops: full-disk encryption, screen lock, OS updates on, password manager; no customer data stored locally.
- Customer data is never copied to development or staging. Test data is synthetic. A production database copy for debugging needs the customer's written approval and is masked.
- **Verify with local adviser** and the TTA: which of our operators may access the Sri Lanka tenant's data, from which country, and what the customer must be told (S-5).

## 11. Logging, monitoring and alerting

### 11.1 What is logged

| Log | Content | Retention (proposal) | Where |
|---|---|---|---|
| Entry log (PRD FR-AU-1) | Every document and voucher state change, before and after, actor, time, IP or client id, reason | Statutory retention per country pack (to verify) | PostgreSQL, hash-chained, daily anchor in write-once storage |
| System log | Configuration changes, logins, failed logins, permission and role changes, API client activity, support access grants | Same as entry log | PostgreSQL, hash-chained |
| Application logs | Requests (method, route, status, latency, user or client id, correlation id), errors | 90 days hot, 1 year archive | Grafana Loki, then log archive |
| Cloud audit logs | Every control-plane action in every account | 1 year hot, longer in archive | Log archive account, object lock |
| Database audit | DDL, role changes, all `ops_ro` and `break_glass` statements | 1 year | Log archive |
| Sign-in events | Lockouts, password sets, user and role changes (`audit.entry`) | 1 year | Log archive |

Logs must never contain: passwords, tokens, session ids, full bank account numbers, tax authority credentials or full request bodies. A logging helper redacts known fields, and a test checks it.

### 11.2 Alerts

Security alerts page the on-call engineer and are also visible to the customer's Tenant Admin where they concern that customer.

| Alert | Trigger (proposal) |
|---|---|
| Login attack | Failed logins for one realm above normal, or lockouts on several accounts |
| Privilege change | New Tenant Admin, role granting Void or user management, MFA reset |
| New or rotated API client | Any |
| Sensitive business actions | Void, period reopen, bank-detail change approved, more than N in an hour |
| Bulk data out | Export of more than N rows, or many exports in a short time by one user or client |
| Authorization failures | Spike in 403/404 on id-based routes from one user (probing for BOLA) |
| RLS or trigger refusal | Any refused write on an issued document or audit row (should never happen from the app) |
| Audit chain | Hash chain verification fails, or daily anchor missing |
| Ledger invariant | Any imbalance (already in PRD 8.2) |
| Infrastructure | Audit logging disabled, security group opened, bucket made public, key scheduled for deletion, Terraform drift, root user sign-in |
| Operator access | Any `ops_ro` or `break_glass` session start |
| Dependency | New critical vulnerability in a deployed image |

## 12. Patching and vulnerability management

| Item | Target (proposal) |
|---|---|
| Critical vulnerability with a known exploit, internet-facing | Fixed or mitigated in 72 hours |
| Critical | 7 days |
| High | 30 days |
| Medium and low | Next regular update |
| Node.js | Supported LTS only; upgrade before end of life |
| PostgreSQL | Managed minor versions applied within 30 days; major version before end of support |
| Base images | Rebuilt and redeployed weekly |

A vulnerability register (a simple tracked list) records each finding, its owner, due date and closure, so an auditor can see the history.

## 13. Backups and restore

Decided (Technical Plan 10): RPO 5 minutes or less by continuous WAL archiving plus daily snapshots; RTO 1 hour (zone), 4 hours (region); monthly scripted restore test per stack that must pass the ledger invariant checks; object lock on storage.

Security additions:

- Backups are copied to the separate backup-vault account with object lock, so an attacker or a mistake in the customer stack cannot delete or encrypt them (ransomware case).
- Backups are encrypted with a key in the backup-vault account.
- The restore test also verifies the audit hash chain and that restored RLS policies and role grants match the source.
- Restores into any environment other than production are treated as production data (same access rules, no copy to development).

## 14. Incident response

| Step | What happens |
|---|---|
| Detect | Alert (11.2), customer report, vulnerability report to a published security contact (`security@` address and a `security.txt` file) |
| Triage | On-call engineer classifies within 1 hour: SEV1 confirmed data breach or unauthorized access; SEV2 likely compromise or exploitable vulnerability; SEV3 suspicious, contained |
| Contain | Revoke sessions and API clients, rotate secrets, block IPs, take the stack read-only if needed. Do not destroy evidence |
| Preserve evidence | Snapshot affected volumes and database, export relevant logs to the log archive before changes |
| Notify | Customer within an agreed time from confirmation (S-9). Regulator and data-subject notification as the law and contract require: **verify with local adviser** (Sri Lanka Personal Data Protection Act No. 9 of 2022, which parts are in force, PRD OQ-6; for Nepal, the Individual Privacy Act 2075 (2018)) |
| Recover | Restore from known-good state, verify ledger invariants and audit chain |
| Learn | Written post-incident review within 10 working days; actions tracked to closure |

Roles: incident commander (one of the senior engineers), communicator (Subash or delegate), scribe. A one-page runbook and contact list per customer stack is kept outside the production systems. A tabletop exercise runs before pilot go-live and yearly after.

## 15. Testing and assurance

| Activity | When |
|---|---|
| Unit and integration tests for each control (permission guard, RLS, triggers, redaction, CSRF) | Every PR |
| Authorization test suite: every route called as a user without the permission, and with a user from another scope or tenant; every must fail | Every PR (extends PRD 8.2 isolation tests) |
| SAST, dependency and image scans | Every PR |
| ZAP baseline DAST | Nightly on staging |
| Terraform policy checks and drift detection | Every PR and nightly |
| Restore test | Monthly per stack (decided) |
| External penetration test (web app, API, sign-in, cloud configuration) | Before pilot go-live, then yearly and after major changes (PRD 8.3) |
| Access review | Quarterly (PRD 8.3) |
| Incident tabletop | Before pilot go-live, then yearly |
| ISO 27001 readiness | After the pilot (Technical Plan 10) |

The penetration test brief should name the highest-value targets: object-level authorization, segregation-of-duties bypass, void and bank-detail flows, API key handling, sign-in and password reset flows, PDF rendering SSRF, and cross-tenant access.

## 16. Pilot must-haves versus later

Keeping this achievable for 2 to 5 engineers. Effort is in addition to the Technical Plan's estimates unless noted.

| Control | Pilot (Sri Lanka) | Later |
|---|---|---|
| Account per stack, log archive, backup vault, org guardrails | Yes | - |
| Email 2FA (company switch or per user), lockout | Yes | TOTP or WebAuthn as a stronger factor |
| BFF sessions, CSRF, security headers, step-up MFA | Yes | - |
| Deny-by-default guard, scoped repositories, RLS (scope and tenant), DB roles and triggers | Yes | - |
| SoD conflict warnings in role editor | Warning in access review report | Warning in role editor |
| API clients with client secret, scopes, rate limits | Yes | `private_key_jwt`, IP allowlist |
| Webhook signing and SSRF checks | With webhooks (Phase 2) | - |
| Field-level encryption for bank details and credentials | Yes | - |
| Secrets in secret store, OIDC from CI, gitleaks | Yes | - |
| Lockfile, Renovate, dependency and image scans, pinned actions, branch protection, CODEOWNERS | Yes | SBOM and image signing enforced at deploy |
| WAF and edge rate limits | Yes | Valkey-backed shared limits |
| Logging, redaction, alerts in 11.2 | Yes | Anomaly baselines tuned on real traffic |
| Time-limited operator access, masked views | Yes | - |
| Terraform policy checks, drift detection | Yes | - |
| Penetration test, restore test, tabletop | Yes, go-live gates | Yearly |
| ISO 27001 or SOC 2 | - | After pilot |

Rough added effort: about 4 to 6 engineer-weeks across Phase 0 and Phase 1 (account setup and guardrails, sign-in hardening, authorization test suite, logging and alerts), plus the external penetration test as a purchase. This is an estimate to confirm when the build plan is made.

## 17. Decisions needed

| ID | Question | Recommendation | Who |
|---|---|---|---|
| S-1 | Which cloud for the Sri Lanka pilot? | Decide after S-3; any major cloud fits this design | Subash |
| S-2 | ~~Keep one shared Keycloak with a realm per customer?~~ | Closed 30 Dec 2026: Keycloak removed; each deployment signs people in itself (2) | Subash |
| S-3 | Data residency for the Sri Lanka tenant, including backups, logs and the DR region | Confirm before choosing the cloud; **verify with local adviser** and the TTA | Subash, Sri Lanka adviser |
| S-4 | Keys held by us in the cloud key service, or by the customer? | Cloud key service per stack for the pilot | Subash |
| S-5 | Which of our staff may access the pilot's data, from where, and what the customer is told | Named operators only, time-limited, masked by default; put it in the TTA | Subash, legal |
| S-6 | Confirm the segregation-of-duties conflict list (3.2) | Accept as the starting list | Accountant |
| S-7 | Support access to a customer's screens: allowed, and on what terms? | Tenant Admin grants a time-limited read-only window | Subash |
| S-8 | Who is the named security owner for CODEOWNERS and alerts? | One senior engineer, with a deputy | Subash |
| S-9 | Breach notification time to the customer, and regulator notification duties | Contract: within 72 hours of confirmation (proposal); regulator duties **verify with local adviser** | Subash, legal |
| S-10 | Statutory retention periods for audit logs and documents per country | Per country pack, PRD OQ-6; **verify with local adviser** | Advisers |
| S-11 | Session idle timeout: 15 or 30 minutes? | 30 minutes, step-up for dangerous actions | Subash |
| S-12 | Budget and timing for the external penetration test | Book a firm in Phase 1 so the test runs at least 4 weeks before go-live | Subash |

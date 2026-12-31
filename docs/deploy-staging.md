# Deploying to staging

For the DevOps engineer. The backend runs as one Docker image (API, worker and migration runner) next to a PostgreSQL database. The web app is static files on S3, served through CloudFront. Checked on 18 Dec 2026: the image builds, runs migrations, starts the API and worker in production mode, and answers `/health/ready`.

```
Browser ──https──> CloudFront ──/v1/*, /auth/*, /bff/*, /health/*──> API (container, port 3010) ──> PostgreSQL 17
                      │                                       worker (same image)  ──┘
                      └──everything else──> S3 bucket (frontend/dist)
API ──https──> AWS SES (sign-in codes, invites, password resets)
```

**Why one CloudFront distribution for both:** the API has no CORS on purpose, and the sign-in session is a cookie. Both only work when the browser sees the web app and the API on **one origin**. Do not give the API its own public domain for the browser.

## 1. Before the first deploy

| # | Item | Who | Check |
|---|---|---|---|
| 1 | Server or container host with Docker and Compose (or ECS; the image is the same) | DevOps | `docker compose version` |
| 2 | PostgreSQL 17 (RDS is fine) with the `btree_gist`, `ltree` and `pg_trgm` extensions available. Automated backups and point-in-time restore on | DevOps | `select * from pg_available_extensions where name in ('btree_gist','ltree','pg_trgm')` |
| 3 | The database is reachable from the API host only, not from the internet | DevOps | security group / firewall |
| 4 | TLS in front of the API (ALB or reverse proxy). The API speaks plain HTTP on 3010; never expose 3010 to the internet | DevOps | |
| 5 | SES set up (section 3): the `MAIL_FROM` address or domain verified, out of the SES sandbox (or staff addresses verified), and the API host's role may `ses:SendEmail` | DevOps | `aws sesv2 get-account` from the API host |
| 6 | Secrets generated and stored in the secret store, not in git: two database passwords, `SESSION_SECRET` | DevOps | `openssl rand -base64 48` for `SESSION_SECRET` |
| 7 | CloudFront domain decided (for example `https://billing-staging.example.com`). It becomes `PUBLIC_ORIGIN` | DevOps | |

## 2. Database, once

As the database admin (RDS master user or a superuser), on the new, empty database:

```bash
psql "<admin connection>" -v ON_ERROR_STOP=1 -f apps/api/db/bootstrap.sql
psql "<admin connection>" -c "ALTER ROLE migrator PASSWORD '<secret>'" -c "ALTER ROLE app_login PASSWORD '<secret>'"
```

This creates three logins: `migrator` (owns the schema, runs migrations), `app_login` (the API and worker) and `report_login` (read only). The migration runner grants the application roles to the logins itself.

**Do not** make the application login a superuser or the database owner, whatever a local note says. The API must run as `app_login` so that the database's grants and row-level security apply (security 6.1). Run `bootstrap.sql` only once: a second run stops at `CREATE ROLE`.

## 3. Email and the first admin

People sign in with an email and password (security 2). The API emails 2FA codes, invites and reset links through AWS SES v2:

1. In SES (the `AWS_REGION` below), verify the sender domain or address used in `MAIL_FROM`. While the account is in the SES sandbox, verify each staff address too, or request production access.
2. Give the API host's instance role `ses:SendEmail` on that identity. No access keys in `.env`: the SDK uses the instance role.
3. On an empty database, install: `docker compose run --rm api node dist/src/install.js --country LK --email <you> --name "<Your Name>"` (runs the migrations, creates a placeholder company and the seeded roles, and the first admin). On a database that already has the company, create the admin instead: `docker compose run --rm api node dist/src/create-admin.js --email <you> --name "<Your Name>"`. It prints and emails a set-password link (48 hours). Create at least two admins for staging, because nobody may approve their own journal; add the second on Administration > Users.

## 4. Settings (`apps/api/.env` on the host)

Copy `apps/api/.env.example` and fill it in. Single-quote URLs; percent-encode special characters in passwords (README, section 2).

| Setting | Staging value |
|---|---|
| `NODE_ENV` | `production` (also the image default). The API then refuses `AUTH_DISABLED`, `AUTH_DEV_SHARED_SECRET` and a non-https `PUBLIC_ORIGIN` at start-up |
| `TENANT_ID` | One UUID for this deployment. Never change it after the first data |
| `DATABASE_URL` | `postgres://app_login:<pw>@<db-host>:5432/billing` |
| `MIGRATION_DATABASE_URL` | `postgres://migrator:<pw>@<db-host>:5432/billing` |
| `MAIL_TRANSPORT` | `ses` (required in production with sign-in on) |
| `MAIL_FROM` | `'Upaya Billing <no-reply@<verified domain>>'` |
| `AWS_REGION` | The SES region, e.g. `ap-south-1` |
| `PUBLIC_ORIGIN` | The CloudFront URL, https |
| `SESSION_SECRET` | 32+ random characters |
| `AUTH_DISABLED`, `AUTH_DEV_SHARED_SECRET`, `AUTH_ISSUER`, `AUTH_AUDIENCE` | Leave out (development tokens only) |

Check the file before starting anything. It prints nothing when the settings are valid, and names each bad setting otherwise:

```bash
docker run --rm --env-file apps/api/.env billing-api:latest node -e "require('./dist/src/env').loadConfig()"
```

## 5. Build and start the backend

From the repository root on the host (or in CI, then push the image to ECR and pull it on the host):

```bash
export IMAGE_TAG=$(git rev-parse --short HEAD)
docker compose build                                  # billing-api:$IMAGE_TAG
docker compose --profile migrate run --rm migrate     # take a database snapshot first
docker compose up -d                                  # api on ${API_PORT:-3010}, and the worker
docker compose ps                                     # api turns "healthy"
docker compose logs -f api worker
```

- Health: `/health/live` (process up) for liveness, `/health/ready` (database reachable) for the load balancer.
- Run one worker to start with; more are safe, because jobs are locked in the database.
- Logs are plain lines on stdout; collect them from Docker.

## 6. Frontend on S3 and CloudFront

Build (Node 24):

```bash
cd frontend && npm ci && npm run build      # output in frontend/dist; production builds always use the server sign-in
aws s3 sync dist/assets s3://<bucket>/assets --cache-control "public,max-age=31536000,immutable"
aws s3 sync dist s3://<bucket> --exclude "assets/*" --cache-control "no-cache" --delete
aws cloudfront create-invalidation --distribution-id <id> --paths "/index.html"
```

CloudFront distribution:

| Part | Setting |
|---|---|
| Origin 1 | The S3 bucket, private, through Origin Access Control |
| Origin 2 | The API's TLS endpoint (ALB or proxy), HTTPS only |
| Behaviours `/v1/*`, `/auth/*`, `/bff/*`, `/health/*` | Origin 2. All HTTP methods. Cache policy **CachingDisabled**. Origin request policy **AllViewerExceptHostHeader**, so cookies, query strings and the `Authorization`, `X-CSRF-Token` and `Idempotency-Key` headers reach the API |
| Default behaviour | Origin 1, GET and HEAD, cached. A CloudFront Function on viewer request sends app routes to `/index.html` (below) |
| Response headers policy (default behaviour) | `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, plus HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()` |

Do **not** use the distribution's custom error responses (403 or 404 to `/index.html`) for client-side routes. They apply to the API paths too and would turn the API's JSON errors into the web page. Use this function on the default behaviour instead:

```js
function handler(event) {
  var r = event.request;
  if (r.uri.indexOf('.') === -1) r.uri = '/index.html'; // app routes such as /journals/new
  return r;
}
```

## 7. Check the deploy

| Check | Passes when |
|---|---|
| `curl https://<origin>/health/ready` | `{"status":"ok"}` through CloudFront |
| `curl -i https://<origin>/v1/ledger/book` | `401` with a JSON problem body, not the web page |
| Open `https://<origin>/journals` | The sign-in page asks for email and password; with Email 2FA on, a code arrives by email and signs you in |
| `docker compose logs worker` | `Worker connected and looking for jobs` |
| `select name from migration.schema_migration order by name desc limit 1` | The newest file in `apps/api/db/migrations` |

## 8. Updates and rollback

- **Update:** pull, set `IMAGE_TAG`, `docker compose build`, snapshot the database, run the migrate step, `docker compose up -d`. Then publish the frontend (section 6).
- **Roll back the code:** `IMAGE_TAG=<previous> docker compose up -d`.
- **Migrations only go forward.** The runner refuses an edited migration. To undo a migration, restore the snapshot taken before it or ship a new migration. The previous image works with the new schema only when the migration only added things, which is the rule for this repository.

## 9. Known limits on staging

- Access is decided by app roles (Administration > User Roles, Users, Role Assignments); changes apply at once.
- Sign-in has account lockout but no per-IP limit; add a rate limit on `/auth/*` at CloudFront or a WAF.
- Sales, purchases, receipts and payments, tax and reconciliation have no API yet (`frontend/PROGRESS.md`, PRD coverage).

## 10. Automatic deploys from the `staging` branch

`.github/workflows/deploy-staging.yml` runs on every push to `staging` (a merged pull request is a push). A change under `apps/api/` (or the root `package*.json`, `docker-compose.yml`, `.dockerignore`) deploys the backend; a change under `frontend/` deploys the web app. Actions > deploy-staging > Run workflow deploys the changed parts, or `api`, `frontend` or `both` as chosen.

- **Backend:** typecheck and unit tests, then over SSH, in the server's own git clone: fast-forward to `origin/staging`, `docker compose build`, the migrate step, `docker compose up -d --wait`. `apps/api/.env` is untracked, so git never touches it. Images are tagged with the commit; the last five are kept for rollback. Server setup step by step: `docs/deploy_be_ci.md`.
- **Frontend:** lint, unit tests, build, upload to S3 (as in section 6), CloudFront invalidation.

Migrations run on every backend deploy unless the variable `STAGING_RUN_MIGRATIONS` is `false`. Take database snapshots on a schedule (RDS automated backups), since CI does not take one.

### One-time setup

1. **Branch:** create `staging` from `main` and push it. Optional: protect it (pull requests only).
2. **Server:** see `docs/deploy_be_ci.md` (a git clone that can `git fetch` without a password, the user in the `docker` group, an SSH key for CI, the host key).
3. **AWS** (frontend):
   - IAM identity provider `token.actions.githubusercontent.com`, audience `sts.amazonaws.com` (once per AWS account).
   - A role trusted only by this repository's `staging` environment: trust condition `token.actions.githubusercontent.com:sub` = `repo:upaya-org/billing_system:environment:staging`, `aud` = `sts.amazonaws.com`.
   - Its policy: `s3:ListBucket` on `arn:aws:s3:::<bucket>`; `s3:PutObject`, `s3:DeleteObject` on `arn:aws:s3:::<bucket>/*`; `cloudfront:CreateInvalidation` on the distribution.
4. **GitHub** > Settings > Environments > New environment `staging` (optionally limit it to the `staging` branch), then add:

| Kind | Name | Value |
|---|---|---|
| Secret | `STAGING_SSH_KEY` | Contents of the private key `deploy_staging` |
| Secret | `STAGING_SSH_KNOWN_HOSTS` | The `ssh-keyscan` output |
| Variable | `STAGING_SSH_HOST` | Server address |
| Variable | `STAGING_SSH_USER` | The user who owns the clone |
| Variable | `STAGING_SSH_PORT` | Optional, default 22 |
| Variable | `STAGING_APP_DIR` | Absolute path of the clone, e.g. `/home/ubuntu/billing_system` |
| Variable | `STAGING_HEALTH_URL` | Optional: `https://<origin>/health/ready`, checked after the backend deploy |
| Variable | `STAGING_RUN_MIGRATIONS` | Optional: `false` to skip migrations |
| Variable | `STAGING_AWS_ROLE_ARN` | The role from step 3 |
| Variable | `STAGING_AWS_REGION` | The bucket's region, for example `ap-south-1` |
| Variable | `STAGING_S3_BUCKET` | Bucket name |
| Variable | `STAGING_CLOUDFRONT_ID` | Optional: distribution id |
| Variable | `STAGING_VITE_API_BASE` | Optional: overrides `VITE_API_BASE` in `frontend/.env.production`; leave unset when CloudFront routes `/v1` and `/auth` to the API (section 6) |

**Rollback:** backend: on the server, `IMAGE_TAG=<older commit sha> docker compose up -d` (`docker images billing-api` lists them). Frontend: revert the commit on `staging` and push.

# Deploying to staging

For the DevOps engineer. The backend runs as one Docker image (API, worker and migration runner) next to a PostgreSQL database. The web app is static files on S3, served through CloudFront. Checked on 18 Dec 2026: the image builds, runs migrations, starts the API and worker in production mode, and answers `/health/ready`.

```
Browser ──https──> CloudFront ──/v1/*, /bff/*, /health/*──> API (container, port 3010) ──> PostgreSQL 17
                      │                                       worker (same image)  ──┘
                      └──everything else──> S3 bucket (frontend/dist)
API and browser ──https──> Keycloak (staging realm)
```

**Why one CloudFront distribution for both:** the API has no CORS on purpose, and the sign-in session is a cookie. Both only work when the browser sees the web app and the API on **one origin**. Do not give the API its own public domain for the browser.

## 1. Before the first deploy

| # | Item | Who | Check |
|---|---|---|---|
| 1 | Server or container host with Docker and Compose (or ECS; the image is the same) | DevOps | `docker compose version` |
| 2 | PostgreSQL 17 (RDS is fine) with the `btree_gist`, `ltree` and `pg_trgm` extensions available. Automated backups and point-in-time restore on | DevOps | `select * from pg_available_extensions where name in ('btree_gist','ltree','pg_trgm')` |
| 3 | The database is reachable from the API host only, not from the internet | DevOps | security group / firewall |
| 4 | TLS in front of the API (ALB or reverse proxy). The API speaks plain HTTP on 3010; never expose 3010 to the internet | DevOps | |
| 5 | Keycloak staging realm set up (section 3). The API host can reach the Keycloak URL (it fetches keys and swaps the sign-in code there) | DevOps + backend | `curl <AUTH_ISSUER>/.well-known/openid-configuration` from the API host |
| 6 | Secrets generated and stored in the secret store, not in git: two database passwords, `AUTH_CLIENT_SECRET`, `SESSION_SECRET` | DevOps | `openssl rand -base64 48` for `SESSION_SECRET` |
| 7 | CloudFront domain decided (for example `https://billing-staging.example.com`). It becomes `PUBLIC_ORIGIN` | DevOps | |

## 2. Database, once

As the database admin (RDS master user or a superuser), on the new, empty database:

```bash
psql "<admin connection>" -v ON_ERROR_STOP=1 -f apps/api/db/bootstrap.sql
psql "<admin connection>" -c "ALTER ROLE migrator PASSWORD '<secret>'" -c "ALTER ROLE app_login PASSWORD '<secret>'"
```

This creates three logins: `migrator` (owns the schema, runs migrations), `app_login` (the API and worker) and `report_login` (read only). The migration runner grants the application roles to the logins itself.

**Do not** make the application login a superuser or the database owner, whatever a local note says. The API must run as `app_login` so that the database's grants and row-level security apply (security 6.1). Run `bootstrap.sql` only once: a second run stops at `CREATE ROLE`.

## 3. Keycloak staging realm

1. Client `cfp-web`: OpenID Connect, client authentication on (confidential), standard flow on, everything else off.
   - Valid redirect URI: `<PUBLIC_ORIGIN>/bff/callback`
   - Web origin: `<PUBLIC_ORIGIN>`
   - Copy the secret from the Credentials tab into `AUTH_CLIENT_SECRET`.
2. Audience mapper on `cfp-web` (dedicated client scope, Add mapper, Audience): included audience `cfp-api`.
3. Realm roles named exactly like the permissions (the list is in `frontend/scripts/dev-token.mjs`), and composite business roles (Accountant, Viewer and so on) that hold them. Access comes **only** from these roles in the token.
4. Users: add them, set a password, assign a business role. After a user signs in once, an admin gives them a role with a data scope under Administration, Role assignments in the app.
5. Brute-force detection on; OTP required for admins.

## 4. Settings (`apps/api/.env` on the host)

Copy `apps/api/.env.example` and fill it in. Single-quote URLs; percent-encode special characters in passwords (README, section 2).

| Setting | Staging value |
|---|---|
| `NODE_ENV` | `production` (also the image default). The API then refuses `AUTH_DISABLED`, `AUTH_DEV_SHARED_SECRET` and a non-https `PUBLIC_ORIGIN` at start-up |
| `TENANT_ID` | One UUID for this deployment. Never change it after the first data |
| `DATABASE_URL` | `postgres://app_login:<pw>@<db-host>:5432/billing` |
| `MIGRATION_DATABASE_URL` | `postgres://migrator:<pw>@<db-host>:5432/billing` |
| `AUTH_ISSUER` | `https://auth-staging.upaya.com.np/realms/<realm>` |
| `AUTH_AUDIENCE` | `cfp-api` |
| `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET` | `cfp-web` and its secret |
| `PUBLIC_ORIGIN` | The CloudFront URL, https |
| `SESSION_SECRET` | 32+ random characters |
| `AUTH_DISABLED`, `AUTH_DEV_SHARED_SECRET` | Leave out |

Check the file before starting anything. It prints nothing when the settings are valid, and names each bad setting otherwise:

```bash
docker run --rm --env-file apps/api/.env billing-api:latest node -e "require('./dist/src/config').loadConfig()"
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
| Behaviours `/v1/*`, `/bff/*`, `/health/*` | Origin 2. All HTTP methods. Cache policy **CachingDisabled**. Origin request policy **AllViewerExceptHostHeader**, so cookies, query strings and the `Authorization`, `X-CSRF-Token` and `Idempotency-Key` headers reach the API |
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
| Open `https://<origin>/journals` | The sign-in page loads; "Sign in" goes to Keycloak and comes back signed in |
| `docker compose logs worker` | `Worker connected and looking for jobs` |
| `select name from migration.schema_migration order by name desc limit 1` | The newest file in `apps/api/db/migrations` |

## 8. Updates and rollback

- **Update:** pull, set `IMAGE_TAG`, `docker compose build`, snapshot the database, run the migrate step, `docker compose up -d`. Then publish the frontend (section 6).
- **Roll back the code:** `IMAGE_TAG=<previous> docker compose up -d`.
- **Migrations only go forward.** The runner refuses an edited migration. To undo a migration, restore the snapshot taken before it or ship a new migration. The previous image works with the new schema only when the migration only added things, which is the rule for this repository.

## 9. Known limits on staging

- Access is decided only by Keycloak roles. Administration, Roles and permissions in the app saves permissions that the API does not read yet; do not rely on it.
- No user-management screen in the app yet; users are created in Keycloak.
- Sales, purchases, receipts and payments, tax and reconciliation have no API yet (`frontend/PROGRESS.md`, PRD coverage).

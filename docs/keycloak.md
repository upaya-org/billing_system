# Keycloak: sign-in and users

How people sign in to Billing, and how to set up a realm and its first users. For the rest of the deployment see [deploy-staging.md](deploy-staging.md).

## Next steps for staging (as of 25 Dec 2026)

The database was reset on 25 Dec 2026: the company is Alliance Finance Private Limited (LK, LKR), with its books, FY2026-27 and a business segment level. No users exist yet, and the API still runs with `AUTH_DISABLED=true` (no sign-in, everyone has every permission). In order:

1. **Realm.** In `https://auth-staging.upaya.com.np`, realm `customer`: import the client and roles (below, "Set up a realm", step 2), with the web app's real origin.
2. **API settings.** In the server's `apps/api/.env`: `AUTH_CLIENT_ID=cfp-web`, `AUTH_CLIENT_SECRET` (step 3), `PUBLIC_ORIGIN`, `SESSION_SECRET` (32+ random characters), `NODE_ENV=production`, and remove `AUTH_DISABLED` and `AUTH_DEV_SHARED_SECRET`. Keep `TENANT_ID=00000000-0000-7000-8000-000000000001`: the company's data is under it.
3. **Setup data.** Create branches and business segments (Setup menu) before giving anyone a branch or segment scope.
4. **Users.** Run the script ("Create users with the script" below) with at least two Tenant admins, scope `All`: nobody may approve their own journal.
5. **Restart the API** and sign in with each admin; change the temporary password when Keycloak asks.
6. **Tidy up.** Remove `KC_ADMIN_PASSWORD` from `.env` and delete or move `users.csv`.

## How sign-in works

1. The person opens the web app. Not signed in, they see our **Sign in** page with one button.
2. The button goes to `/bff/login` on the API, which sends the browser to the **Keycloak sign-in page** for the realm. The username and password form, "Forgot password", MFA and lockout after failed tries all live there.
3. Keycloak sends the browser back to `/bff/callback`. The API checks the answer, keeps the tokens on the server and gives the browser a session cookie only. The browser never holds a token.
4. If sign-in fails or is cancelled, the person lands on our Sign in page with "Sign-in did not finish".

Our app has no password form of its own, on purpose. Collecting passwords in the app would skip Keycloak's MFA, lockout and password rules, and the password grant it needs is deprecated in OAuth 2.1. To make the Keycloak page look like Upaya, give the realm a login theme (Realm settings, Themes); that is styling only.

## What decides access

| Where | What it controls |
|---|---|
| Keycloak realm roles in the sign-in token | **What a person can do.** One realm role per permission (`ledger.chart.view`, `documents.journals.issue`, ...). Business roles such as Tenant admin are composite roles that hold them. The menu, the buttons and every API call follow these |
| Administration, Role assignments in the app | **Which data a person sees and what they approve.** A role with a data scope: all, selected branches or selected segments. Approval rules pick approvers by this role. Without an assignment a person sees only documents they created |

Administration, Roles and permissions in the app saves permissions that the API does not read yet. Change access in Keycloak.

## Set up a realm (once per environment)

1. **Realm.** In the Keycloak admin console create the realm, for example `customer`. Its URL is the API's `AUTH_ISSUER`: `https://<keycloak-host>/realms/customer`.
2. **Import the client and roles.** From the repository root:
   ```bash
   npm run build -w apps/api
   node apps/api/scripts/keycloak-import.mjs https://<web-app-origin> > keycloak-import.json
   ```
   In the realm: Realm settings, Action (top right), Partial import, choose the file, "If a resource exists: Skip", Import. This creates:
   - the confidential client `cfp-web`, code flow with PKCE only, redirect URI `<origin>/bff/callback`, and an audience mapper that puts `cfp-api` in access tokens;
   - one realm role per permission the API checks;
   - two business roles: **Tenant admin** (every permission) and **Viewer** (every view permission).

   Run the script again after a release adds permissions, and import with "Skip" so existing roles stay.
3. **Client secret.** Clients, `cfp-web`, Credentials: copy the secret into the API's `AUTH_CLIENT_SECRET`. Set `AUTH_CLIENT_ID=cfp-web` and `PUBLIC_ORIGIN=<web-app-origin>` too, then restart the API.
4. **Security settings.** Realm settings, Security defenses: brute-force detection on. Authentication, Policies: a password policy (length 12 or more). Authentication, Required actions: "Configure OTP" on, and make it a default action for admins.
5. **More business roles.** Accountant, Billing executive, Cashier, AP officer, Approver and Auditor wait for the role matrix (proposal G2 in `menu-structure.md`). Until then, create them in Realm roles as composite roles that hold the right permission roles, or add them to `keycloak-import.mjs` so every environment gets the same set.

## Manage users from the app

Administration > Users adds people, gives and changes their Keycloak roles (what they can do), resets passwords and disables accounts, without the Keycloak console. Which data they see is still set in Administration > Role assignments. New users get a temporary password and must choose their own at first sign-in. Changing someone's roles or disabling them signs them out, so the change applies at once. Nobody can change their own roles or disable themselves.

The API does this as the `cfp-web` client's service account. Once per realm, in the Keycloak console:

1. Clients, `cfp-web`, Settings, Capability config: **Client authentication** on and **Service accounts roles** ticked (keep Standard flow). Save.
2. Clients, `cfp-web`, **Service accounts roles** tab, Assign role, Filter by clients: `realm-management` **manage-users**, **view-users**, **query-users** and **view-realm**. Assign.

That service account can manage every user in the realm, so keep `AUTH_CLIENT_SECRET` in the secret store only. The page lists realm roles except Keycloak's defaults: business roles (composite, such as Tenant admin) first, single permission roles folded below.

## Login page theme

`keycloak/themes/upaya` makes Keycloak's sign-in pages (sign in, choose a new password, one-time code, forgot password) look like the app: a centred card on Upaya blue (UI rules 5, "Sign-in"). It keeps Keycloak's own pages and scripts and replaces only the layout (`login/template.ftl`), the styles (`login/resources/css/upaya.css`) and some wording (`login/messages/messages_en.properties`). Open `keycloak/preview.html` in a browser to see the sign-in page without Keycloak. Written for Keycloak 22 and later. Check each page after installing it and after every Keycloak upgrade.

Install it once per Keycloak server, then after every change:

1. **Copy the theme.** Either copy the folder to `/opt/keycloak/themes/upaya` (Docker: mount `./keycloak/themes/upaya:/opt/keycloak/themes/upaya:ro`), or run `keycloak/build-theme-jar.sh` and copy `upaya-theme.jar` to `/opt/keycloak/providers/`. With the jar on an optimized image, run `kc.sh build` before starting.
2. **Restart Keycloak.** Themes are cached in production mode.
3. **Choose it.** Realm `customer`, Realm settings, Themes, Login theme: **upaya**. Save. The `master` realm and the admin console keep Keycloak's look.

## Create users with the script

`apps/api/scripts/keycloak-users.mjs` does the console steps below for a list of people in one run, and records them in the app straight away, so nobody has to sign in before you set up their access. For each person it:

1. creates the Keycloak user (email verified, a temporary password they must change at first sign-in), unless the username exists already: then the password is left alone;
2. grants the Keycloak business role (what they can do);
3. records them in the app under their Keycloak id, the same row the API writes at their first sign-in;
4. creates the app role if it is missing and gives them a role assignment with the data scope (which data they see, whether they can approve). The system log records it as `role_assignment.granted`.

It is safe to run again: people and assignments that exist are skipped, so after a failure fix the line and rerun the whole file.

**Before the first run**

- The realm has the `cfp-web` client and the roles (section above, step 2). A missing role stops that line with "realm role ... not found".
- The company is saved (Setup > Company). For a branch or segment scope, the branches and segments exist in Setup.
- These settings are in `apps/api/.env` on the machine that runs the script (git-ignored; take them out again after use):

  | Setting | Value |
  |---|---|
  | `AUTH_ISSUER`, `TENANT_ID`, `DATABASE_URL` | Already there: the realm, the company, the app's database |
  | `KC_ADMIN_USER`, `KC_ADMIN_PASSWORD` | A Keycloak admin who can manage users in the realm |
  | `KC_ADMIN_REALM` | The admin's own realm. Leave it out for `master` |
  | `KC_TEMP_PASSWORD` | The first password every new user gets. Must meet the realm's password policy; they change it at first sign-in |

**Run it**

```bash
cp apps/api/scripts/users.example.csv apps/api/scripts/users.csv   # git-ignored: it holds names and emails
# edit users.csv, one person per line
npm run keycloak:users -w apps/api -- scripts/users.csv            # Node 20.6 or later
```

| Column | What to put |
|---|---|
| `username`, `email`, `firstName`, `lastName` | As the person signs in. No commas inside a value |
| `keycloakRole` | `Tenant admin` (every permission) or `Viewer` (read only), or another realm role you created |
| `appRole` | The app role for the assignment, such as `Head office`. Created on first use |
| `scope` | `All`, `Own`, `branches:CMB;KDY` or `segments:RET;FTL` (codes from Setup, separated by `;`) |

Each line prints what it did. Then send each person the web app address, their username and the temporary password, by a different channel from each other where you can.

To change someone later, use Administration > Role assignments in the app (scope) and the Keycloak console (business role, disable, reset password).

## Create the first users by hand

1. **The first admin.** Users, Add user: username, email, first and last name, "Email verified" on, Create. Credentials: Set password, "Temporary" on so they choose their own. Role mapping: Assign role, Filter by realm roles, **Tenant admin**.
2. **Sign in once** at the web app with that user. This records them in the app.
3. **Give them data access.** In the app, Administration, Roles and permissions: create a role such as "Head office" if none exists. Then Administration, Role assignments: give the admin that role with the scope **All**. They can now see every document and can be named as an approver.
4. **Everyone else.** Repeat step 1 with the business role they need (Viewer for read-only testers), have them sign in once, then give them a role assignment with the right branches or segments.

For a staging test, create at least two users with Tenant admin: maker-checker approval refuses self-approval, so one drafts and submits a journal and the other approves it.

## When a user leaves

Users, the user: turn **Enabled** off (Sessions, Sign out all sessions, to end it at once). In the app, revoke their role assignments. Never delete a user who has posted: their name stays on the records.

## Development without Keycloak

Locally the API can accept signed test tokens instead (`AUTH_DEV_SHARED_SECRET`, `frontend/scripts/dev-token.mjs`) or skip sign-in (`AUTH_DISABLED=true`). Both are refused when `NODE_ENV=production`. See `frontend/README.md`, "Signing in during development".

## If sign-in fails

| Symptom | Likely cause |
|---|---|
| Keycloak says "Invalid parameter: redirect_uri" | The client's redirect URI is not exactly `<PUBLIC_ORIGIN>/bff/callback` |
| Back on our page with "Sign-in did not finish" | The person cancelled on the Keycloak page, or took more than 10 minutes to sign in |
| A JSON error on `/bff/callback` instead of the app | Wrong client secret, or the access token has no `cfp-api` audience (the audience mapper is missing). The message and the API log say which |
| Signed in, but the menu is empty and every screen says no access | The user has no business role in Keycloak |
| `/bff/login` answers 503 | The API cannot reach Keycloak at `AUTH_ISSUER` |
| `/bff/login` answers 404 | `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, `PUBLIC_ORIGIN` or `SESSION_SECRET` is not set on the API |
| Signed in, but no documents appear | No role assignment in the app yet (step 3 above) |

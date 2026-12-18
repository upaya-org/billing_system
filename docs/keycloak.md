# Keycloak: sign-in and users

How people sign in to Billing, and how to set up a realm and its first users. For the rest of the deployment see [deploy-staging.md](deploy-staging.md).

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

## Create the first users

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

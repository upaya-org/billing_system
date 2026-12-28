#!/usr/bin/env node
// Creates users in Keycloak and records them in the app in one go (docs/keycloak.md, "Create users with the script").
//
//   npm run keycloak:users -w apps/api -- path/to/users.csv
//
// Per CSV row:
//   1. Keycloak: creates the user (email verified, temporary password, must change it at first
//      sign-in) if the username is new, and grants the Keycloak business role (what they can do).
//   2. App: records the person in iam.principal under their Keycloak id, the same row the API
//      writes at their first sign-in, so access can be set up before they ever sign in.
//   3. App: creates the app role if missing and gives them a role assignment with the data
//      scope (which data they see, who can approve).
// Safe to run again: existing users keep their password, existing assignments are left alone.
//
// CSV, header row first (example: scripts/users.example.csv):
//   username,email,firstName,lastName,keycloakRole,appRole,scope
//   keycloakRole  a realm role: "Tenant admin" or "Viewer" (from keycloak-import.mjs)
//   appRole       the app role for the assignment, e.g. "Head office"; created if missing
//   scope         All | Own | branches:CMB;KDY | segments:RET;FTL   (codes as in Setup)
//
// Settings, read from apps/api/.env: AUTH_ISSUER (https://<host>/realms/<realm>), TENANT_ID,
// DATABASE_URL, KC_ADMIN_USER, KC_ADMIN_PASSWORD, KC_TEMP_PASSWORD; optional KC_ADMIN_REALM
// (the admin's realm, default master).
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require('pg');

const env = (name) => {
  const v = process.env[name];
  if (!v) fail(`set ${name} in apps/api/.env`);
  return v;
};
function fail(message) {
  console.error(message);
  process.exit(1);
}

const file = process.argv[2] ?? fail('usage: npm run keycloak:users -w apps/api -- users.csv');
const issuer = env('AUTH_ISSUER').replace(/\/$/, '');
const match = issuer.match(/^(https?:\/\/.+)\/realms\/([^/]+)$/) ?? fail('AUTH_ISSUER must look like https://<host>/realms/<realm>');
const [, base, realm] = match;
const tenant = env('TENANT_ID');
const tempPassword = env('KC_TEMP_PASSWORD');
const SYSTEM_PRINCIPAL = '00000000-0000-7000-8000-000000000000';

// ponytail: naive CSV split (no quoted commas); names and emails here do not need them.
const [header, ...lines] = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const cols = header.split(',').map((c) => c.trim());
const users = lines.map((l, i) => {
  const cells = l.split(',').map((c) => c.trim());
  const row = Object.fromEntries(cols.map((c, j) => [c, cells[j] ?? '']));
  for (const c of ['username', 'email', 'firstName', 'keycloakRole', 'appRole', 'scope']) {
    if (!row[c]) fail(`line ${i + 2}: ${c} is empty`);
  }
  return row;
});

// --- Keycloak admin REST ---------------------------------------------------------------
const tokenRes = await fetch(`${base}/realms/${process.env.KC_ADMIN_REALM || 'master'}/protocol/openid-connect/token`, {
  method: 'POST',
  body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: env('KC_ADMIN_USER'), password: env('KC_ADMIN_PASSWORD') }),
});
if (!tokenRes.ok) fail(`Keycloak admin sign-in failed: ${tokenRes.status} ${await tokenRes.text()}`);
const { access_token } = await tokenRes.json();

async function kc(method, path, body) {
  const res = await fetch(`${base}/admin/realms/${realm}${path}`, {
    method,
    headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Keycloak ${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
}

async function keycloakUser(u) {
  // Role first, so a typo creates no half-set-up user.
  let role;
  try {
    role = await (await kc('GET', `/roles/${encodeURIComponent(u.keycloakRole)}`)).json();
  } catch {
    throw new Error(`realm role "${u.keycloakRole}" not found: import keycloak-import.mjs first (docs/keycloak.md)`);
  }
  const found = await (await kc('GET', `/users?exact=true&username=${encodeURIComponent(u.username)}`)).json();
  let id = found[0]?.id;
  if (!id) {
    const res = await kc('POST', '/users', {
      username: u.username, email: u.email, firstName: u.firstName, lastName: u.lastName,
      enabled: true, emailVerified: true, requiredActions: ['UPDATE_PASSWORD'],
      credentials: [{ type: 'password', value: tempPassword, temporary: true }],
    });
    id = res.headers.get('location').split('/').pop();
    console.log(`  keycloak: created ${u.username}`);
  } else {
    console.log(`  keycloak: ${u.username} exists, password unchanged`);
  }
  await kc('POST', `/users/${id}/role-mappings/realm`, [{ id: role.id, name: role.name }]);
  return id.toLowerCase();
}

// --- App database --------------------------------------------------------------------
const db = new Client({ connectionString: env('DATABASE_URL'), application_name: 'keycloak-users' });
await db.connect();

async function appUser(u, principalId) {
  await db.query('BEGIN');
  try {
    // Same context the API sets per transaction (RLS and the audit log read it).
    await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.principal_id', $2, true),
                           set_config('app.correlation_id', $3, true)`, [tenant, SYSTEM_PRINCIPAL, `keycloak-users:${randomUUID()}`]);
    if ((await db.query('SELECT 1 FROM cfg.company')).rowCount === 0) throw new Error('save the company (Setup > Company) first');

    const name = [u.firstName, u.lastName].filter(Boolean).join(' ');
    // Same row as Principals.ensure at first sign-in.
    await db.query(`
      INSERT INTO iam.principal (tenant_id, id, kind, keycloak_subject, display_name, email, created_by)
      VALUES ($1, $2::uuid, 'User', $2::text, $3, $4, $2::uuid)
      ON CONFLICT (tenant_id, id) DO UPDATE SET display_name = EXCLUDED.display_name, email = EXCLUDED.email`,
      [tenant, principalId, name, u.email]);

    const code = u.appRole.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
    const role = (await db.query(`
      INSERT INTO iam.role (tenant_id, id, code, name, created_by) VALUES ($1, platform.uuid_v7(), $2, $3, $4)
      ON CONFLICT (tenant_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [tenant, code, u.appRole, SYSTEM_PRINCIPAL])).rows[0].id;

    const [kind, list = ''] = u.scope.split(':');
    const scopeKind = { all: 'All', own: 'Own', branches: 'Branches', segments: 'Nodes' }[kind.toLowerCase()];
    if (!scopeKind) throw new Error(`scope "${u.scope}": use All, Own, branches:CODE;CODE or segments:CODE;CODE`);
    const codes = list.split(';').map((c) => c.trim()).filter(Boolean);
    if ((scopeKind === 'Branches' || scopeKind === 'Nodes') !== codes.length > 0) throw new Error(`scope "${u.scope}" needs codes for branches/segments only`);
    const table = scopeKind === 'Branches' ? 'cfg.branch' : 'cfg.hierarchy_node';
    const ids = codes.length
      ? (await db.query(`SELECT id, code FROM ${table} WHERE upper(code) = ANY($1)`, [codes.map((c) => c.toUpperCase())])).rows
      : [];
    if (ids.length !== codes.length) throw new Error(`unknown code in "${u.scope}": create it in Setup first`);

    const existing = await db.query(`SELECT 1 FROM iam.role_assignment
      WHERE principal_id = $1 AND role_id = $2 AND scope_kind = $3 AND revoked_at IS NULL`, [principalId, role, scopeKind]);
    if (existing.rowCount) {
      console.log(`  app: ${u.username} already has ${u.appRole} (${scopeKind})`);
    } else {
      const assignment = (await db.query(`
        INSERT INTO iam.role_assignment (tenant_id, id, principal_id, role_id, scope_kind, granted_by)
        VALUES ($1, platform.uuid_v7(), $2, $3, $4, $5) RETURNING id`, [tenant, principalId, role, scopeKind, SYSTEM_PRINCIPAL])).rows[0].id;
      const col = scopeKind === 'Branches' ? 'branch_id' : 'node_id';
      for (const { id } of ids) {
        await db.query(`INSERT INTO iam.role_assignment_scope (tenant_id, assignment_id, id, ${col}) VALUES ($1, $2, platform.uuid_v7(), $3)`, [tenant, assignment, id]);
      }
      // Same audit entry as POST /v1/configuration/role-assignments.
      await db.query(`SELECT audit.record('System', 'role_assignment.granted', 'role_assignment', $1, NULL, $2::jsonb, 'keycloak-users script')`,
        [assignment, JSON.stringify({ principalId, roleId: role, scopeKind, codes })]);
      console.log(`  app: ${u.username} given ${u.appRole} (${scopeKind}${codes.length ? ' ' + codes.join(', ') : ''})`);
    }
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }
}

let failed = 0;
for (const u of users) {
  console.log(u.username);
  try {
    await appUser(u, await keycloakUser(u));
  } catch (e) {
    failed++;
    console.error(`  FAILED: ${e.message}`);
  }
}
await db.end();
console.log(failed ? `\n${failed} of ${users.length} failed; fix and run again (safe to repeat)` : `\n${users.length} user(s) done`);
process.exitCode = failed ? 1 : 0;

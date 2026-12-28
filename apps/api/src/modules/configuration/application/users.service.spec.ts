// Run: npx tsx --test src/modules/configuration/application/users.service.spec.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppConfig } from '../../../config';
import type { RequestContext } from '../../../platform/context';
import type { DatabaseService } from '../../../platform/database/database.service';
import { UsersService } from './users.service';

const USER = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const ctx = { tenantId: 't', principalId: ADMIN, permissions: new Set(), correlationId: 'c' } as RequestContext;
const config = {
  auth: { issuer: 'https://kc.example/realms/customer' },
  bff: { clientId: 'cfp-web', clientSecret: 'secret' },
} as unknown as AppConfig;
// No database in this check: the transaction body is skipped.
const database = { tx: async () => undefined } as unknown as DatabaseService;

const realmRoles = [
  { id: 'r-admin', name: 'Tenant admin', composite: true },
  { id: 'r-viewer', name: 'Viewer', composite: true },
  { id: 'r-default', name: 'default-roles-customer', composite: true },
];

function fakeKeycloak(current: string[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname + new URL(url).search;
    const method = init.method ?? 'GET';
    calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (path.endsWith('/token')) return json({ access_token: 'tok', expires_in: 300 });
    if (path.startsWith('/admin/realms/customer/roles')) return json(realmRoles);
    if (path.endsWith('/role-mappings/realm') && method === 'GET') return json(realmRoles.filter((r) => current.includes(r.name)));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return calls;
}

test('setRoles adds and removes only app roles, never Keycloak defaults', async () => {
  const calls = fakeKeycloak(['Viewer', 'default-roles-customer']);
  const result = await new UsersService(config, database).setRoles(ctx, USER, { roles: ['Tenant admin'] });
  assert.deepEqual(result.roles, ['Tenant admin']);
  const add = calls.find((c) => c.method === 'POST' && c.path.endsWith('/role-mappings/realm'));
  const remove = calls.find((c) => c.method === 'DELETE');
  assert.deepEqual((add?.body as { name: string }[]).map((r) => r.name), ['Tenant admin']);
  assert.deepEqual((remove?.body as { name: string }[]).map((r) => r.name), ['Viewer']);
});

test('refuses unknown or default roles, and changes to yourself', async () => {
  fakeKeycloak([]);
  const users = new UsersService(config, database);
  await assert.rejects(users.setRoles(ctx, USER, { roles: ['Root'] }), /does not exist/);
  await assert.rejects(users.setRoles(ctx, USER, { roles: ['default-roles-customer'] }), /does not exist/);
  await assert.rejects(users.setRoles(ctx, ADMIN, { roles: ['Viewer'] }), /your own roles/);
});

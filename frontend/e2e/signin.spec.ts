import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Needs the API's email log (MAIL_TRANSPORT=log): E2E_API_LOG is the file its output goes to.
const log = process.env.E2E_API_LOG;
const apiUrl = process.env.E2E_API_URL ?? 'http://localhost:3010';

const fromLog = (re: RegExp) => [...readFileSync(log!, 'utf8').matchAll(re)].pop()?.[1];
async function waitFor(re: RegExp, after: string | undefined) {
  for (let i = 0; i < 50; i++) {
    const v = fromLog(re);
    if (v && v !== after) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`nothing new in the API log for ${re}`);
}
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${process.env.E2E_TOKEN}`, ...(body ? { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

test('a new user sets a password from the invite, signs in with the emailed code and signs out', async ({ page }) => {
  test.skip(!log, 'set E2E_API_LOG to the API log (MAIL_TRANSPORT=log)');
  const LINK = /set-password\?token=([A-Za-z0-9_-]{43})/g;
  const CODE = /sign-in code is (\d{6})/g;
  const roles = await call<{ items: { id: string; code: string; active: boolean }[] }>('GET', '/v1/configuration/roles');
  // SUPER_ADMIN: the app shell needs ledger.chart.view; created by 0024 or users:create-admin.
  const role = roles.items.find((r) => r.code === 'SUPER_ADMIN') ?? roles.items.find((r) => r.active)!;
  const email = `e2e-${Date.now()}@example.test`;
  const oldLink = fromLog(LINK);
  await call('POST', '/v1/configuration/users', { name: 'E2E Person', email, roleIds: [role.id], mfaRequired: true });
  const link = await waitFor(LINK, oldLink);

  await page.goto(`/set-password?token=${link}`);
  await page.getByLabel(/^New password/).fill('a long e2e passphrase');
  await page.getByLabel('Repeat password').fill('a long e2e passphrase');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByText('Your password is set.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong password here');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/wrong email or password/)).toBeVisible();

  const oldCode = fromLog(CODE);
  await page.getByLabel('Password').fill('a long e2e passphrase');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/We emailed a 6-digit code to e\*\*\*@example\.test/)).toBeVisible();
  await page.getByLabel('Code').fill(await waitFor(CODE, oldCode));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const me = page.getByRole('button', { name: 'Signed in as E2E Person' });
  await expect(me).toBeVisible();

  await page.reload(); // the session is a cookie: it survives a reload
  await expect(me).toBeVisible();
  await me.click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
});

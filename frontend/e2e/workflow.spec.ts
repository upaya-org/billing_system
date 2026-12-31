import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

/**
 * Setup spec steps 9 and 11 from the screens: one-click number series with their first numbers,
 * and the approvals table. Runs last: once the one-click series exist, invoices take them.
 */
const api = process.env.E2E_API_URL ?? 'http://localhost:3010';
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};
const now = new Date();
const yymmm = `${String(now.getFullYear()).slice(2)}${now.toLocaleString('en', { month: 'short' }).toUpperCase()}`;

test('create all number series from the preview', async ({ page }) => {
  const problems = watchForErrors(page);
  await signIn(page);
  await page.goto('/numbering');
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Create all series' }) });
  await expect(panel.getByRole('textbox', { name: /^Invoice code/ }).first()).toHaveValue('CMB');
  await panel.getByRole('textbox', { name: /^Next invoice number/ }).fill('458');
  await panel.getByRole('button', { name: 'Show the first numbers' }).click();
  await expect(panel.getByRole('row', { name: new RegExp(`Tax invoice ${yymmm}_CMBT_00458 New`) })).toBeVisible();
  await expect(panel.getByRole('row', { name: new RegExp(`Receipt RC_${yymmm}_CMB_00001 New`) })).toBeVisible();
  await expect(panel.getByRole('row', { name: /Journal .* Exists, kept/ })).toBeVisible();
  await panel.getByRole('button', { name: /^Confirm and create \d+ series$/ }).click();
  await expect(page.getByText(/series created; \d+ kept as they were/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Tax invoice CMB', exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('approval rules: suggested table, then "I work alone"', async ({ page }) => {
  const run = randomUUID().slice(0, 5).toUpperCase();
  await call('POST', '/v1/configuration/roles', { code: `APR${run}`, name: `Approver ${run}` });
  const problems = watchForErrors(page);
  await signIn(page);
  await page.goto('/admin/approval-rules');
  await expect(page.getByText('These are the suggested rules.')).toBeVisible();
  await expect(page.getByLabel('Credit and debit notes need approval')).toBeChecked();
  await expect(page.getByLabel('Payments to vendors from amount')).toHaveValue('100000');
  await expect(page.getByLabel('Sales invoices need approval')).not.toBeChecked();
  await page.getByLabel('Credit and debit notes approver role').selectOption({ label: `Approver ${run}` });
  await page.getByLabel('Payments to vendors approver role').selectOption({ label: `Approver ${run}` });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Approval rules saved.')).toBeVisible();
  await expect(page.getByText('These are the suggested rules.')).toBeHidden();
  const saved = await call<{ rules: { docTypes: string[]; from: string }[] }>('GET', '/v1/configuration/approvals');
  expect(saved.rules.map((r) => `${r.docTypes[0]} ${Number(r.from)}`).sort()).toEqual(['CREDIT_NOTE 0', 'DEBIT_NOTE 0', 'PAYMENT 100000']);

  await page.getByLabel(/^I work alone/).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Approvals are off.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/^I work alone/)).toBeChecked();
  expect((await call<{ rules: unknown[] }>('GET', '/v1/configuration/approvals')).rules).toEqual([]);
  expect(problems).toEqual([]);
});

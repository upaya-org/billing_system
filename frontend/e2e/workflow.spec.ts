import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

/**
 * Setup spec steps 9, 11 and 13 from the screens: one-click number series with their first numbers,
 * the approvals table, and opening balances (posted directly: the approvals test ends working alone).
 * Runs last: once the one-click series exist, invoices take them.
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
  // global-setup made a receipt series by hand for setup step 9: it is kept.
  await expect(panel.getByRole('row', { name: /Receipt .* Exists, kept/ })).toBeVisible();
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

test('opening balances: an unpaid old invoice and the other balances, posted together', async ({ page }) => {
  const run = randomUUID().slice(0, 5).toUpperCase();
  const customer = await call<{ code: string }>('POST', '/v1/configuration/customers', { code: `OB${run}`, legalName: `Old Customer ${run}`, phone: '0771234567' });
  const problems = watchForErrors(page);
  await signIn(page);
  await page.goto('/periods/opening-balances');
  await page.getByLabel(/^Yes, I will enter them here/).check();
  await page.getByRole('button', { name: 'Create Opening Period' }).click();
  await page.getByLabel(/^Branch/).selectOption({ label: 'CMB · Colombo' });

  const invoices = page.locator('section', { has: page.getByRole('heading', { name: 'Unpaid Invoices' }) });
  await invoices.getByLabel('Customer search').fill(customer.code);
  await invoices.getByLabel('Customer', { exact: true }).selectOption({ label: `${customer.code} · Old Customer ${run}` });
  await invoices.getByLabel(/^Old Invoice No\./).fill(`OLD-${run}`);
  await invoices.getByLabel(/^Invoice Date/).fill('2025-11-15');
  await invoices.getByLabel(/^Due Date/).fill('2025-12-15');
  await invoices.getByLabel(/^Unpaid Amount/).fill('1000');
  await invoices.getByRole('button', { name: 'Add Invoice' }).click();
  await expect(invoices.getByRole('row', { name: new RegExp(`OLD-${run}`) })).toContainText('Draft');

  await page.getByLabel('Line 1 ledger').selectOption({ label: '1101 · Cash in Hand' });
  await page.getByLabel('Line 1 debit').fill('500');
  await expect(page.getByLabel('Line 2 ledger').locator('option', { hasText: 'Trade Receivables' })).toHaveCount(0);
  await page.getByLabel('Line 2 ledger').selectOption({ label: '3101 · Stated Capital' });
  await page.getByLabel('Line 2 credit').fill('1500');
  await page.getByRole('button', { name: 'Save Other Balances' }).click();
  const totals = page.locator('section', { has: page.getByRole('heading', { name: 'Totals' }) });
  await expect(totals).toContainText('Balanced');
  await expect(page.getByLabel(/^Put the difference in Opening Balance Equity/)).not.toBeChecked();
  await totals.getByRole('button', { name: 'Post Opening Balances' }).click();
  await expect(page.getByText('2 opening balances posted.')).toBeVisible();
  await expect(invoices.getByRole('row', { name: new RegExp(`OLD-${run}`) })).toContainText('Issued');

  await page.goto('/periods');
  const years = page.getByLabel('Fiscal Year');
  const opening = years.locator('option', { hasText: /^Opening balances/ });
  await expect(opening).toHaveCount(1);
  await years.selectOption((await opening.getAttribute('value')) ?? '');
  await expect(page.getByText(/^This is the opening period/)).toBeVisible();
  expect(problems).toEqual([]);
});

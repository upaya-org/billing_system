import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

/**
 * Setup spec step 8: a service charges SSCL and VAT by default (100.00 + 2.5% + 18% on both = 120.95),
 * and an invoice line without VAT is flagged with a Mark exempt shortcut.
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

test('a service with SSCL and VAT previews 120.95; an untaxed line offers Mark exempt', async ({ page }) => {
  const run = randomUUID().slice(0, 5).toUpperCase();
  await call('POST', '/v1/configuration/tax-setup', { sscl: true, effectiveFrom: `${new Date().getUTCFullYear()}-01-01` });
  await call('POST', '/v1/configuration/service-types', { code: `S${run}`, name: `Delivery ${run}` });
  const problems = watchForErrors(page);
  await signIn(page);

  await page.goto('/setup/services');
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill(`FTL Delivery ${run}`);
  await dialog.getByLabel(/^Service Type/).selectOption({ label: `S${run} · Delivery ${run}` });
  await dialog.getByLabel(/^Business Segment/).selectOption({ index: 1 });
  await dialog.getByRole('textbox', { name: /^Default Rate/ }).fill('100');
  await expect(dialog.getByLabel(/^Income Ledger/)).not.toHaveValue('');
  // Earlier tests add their own VAT code; pick the setup pack's (one VAT code at most).
  await expect(dialog.getByRole('checkbox', { name: /VAT/ }).first()).toBeChecked();
  await dialog.getByRole('checkbox', { name: 'VAT 18%', exact: true }).check();
  await dialog.getByRole('checkbox', { name: /SSCL/ }).check();
  await expect(dialog.getByText(/= 120\.95$/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();

  // The saved taxes come back on edit.
  await page.getByRole('row', { name: new RegExp(`FTL Delivery ${run}`) }).getByRole('button', { name: 'Edit' }).click();
  await expect(dialog.getByRole('checkbox', { name: /SSCL/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'VAT 18%', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Invoice line: picking "No tax" flags it; Mark exempt fixes it.
  await page.goto('/sales-invoices/new');
  await page.getByLabel('Line 1 service').selectOption({ label: `FTL Delivery ${run}` });
  await page.getByLabel('Line 1 tax').selectOption('none');
  await expect(page.getByText("No VAT code: this line can't be issued.")).toBeVisible();
  await page.getByRole('button', { name: 'Mark exempt' }).click();
  await expect(page.getByLabel('Line 1 tax')).toHaveValue(/[0-9a-f-]{36}/);
  await expect(page.getByText("No VAT code: this line can't be issued.")).toBeHidden();
  expect(problems).toEqual([]);
});

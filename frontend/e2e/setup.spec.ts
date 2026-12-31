import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

/**
 * The setup guide on a freshly installed Sri Lanka company (tech plan phase 6, spec 3): the welcome
 * popup, the arrow through the top-bar menu and field by field to Save, the progress panel, the
 * locked menus, "Do this later" and the final popup. Steps without a new screen go through the API.
 * Run with playwright.setup.config.ts against its own database (see that file).
 */
const api = process.env.E2E_SETUP_API_URL ?? 'http://localhost:3012';
const tenant = process.env.E2E_TENANT_ID ?? '00000000-0000-7000-8000-000000000001';
const script = fileURLToPath(new URL('../scripts/dev-token.mjs', import.meta.url));
const mint = (name: string, roles?: string) =>
  execFileSync(process.execPath, [script, '--secret', process.env.E2E_DEV_SECRET!, '--issuer', process.env.E2E_ISSUER!, '--tenant', tenant, '--name', name, ...(roles ? ['--roles', roles] : [])], {
    encoding: 'utf8',
  }).trim();
const token = mint('Setup Admin');
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};
type Row = { id: string; slug?: string; code?: string };

const callout = (page: Page) => page.locator('.guide-callout');
const live = (page: Page) => page.locator('.guide [aria-live="polite"]');
const step = (page: Page, n: number, state: string) => page.locator('.setup-step').nth(n - 1).locator('.setup-step-state', { hasText: state });

test.describe.configure({ mode: 'serial' });

test('someone who cannot do setup is told who to contact', async ({ page }) => {
  await signIn(page, mint('Setup Viewer', 'configuration.masters.view'));
  await expect(page.getByRole('heading', { name: 'Setup is in progress' })).toBeVisible();
  await expect(page.getByText(/Contact .*admin@setup\.test/)).toBeVisible();
});

test('the guide leads through the 13 steps to "Setup is complete"', async ({ page }) => {
  test.setTimeout(120_000);
  const problems = watchForErrors(page);
  await signIn(page, token);

  // Welcome, then step 1 on its own screen (no books yet): focus on the first required field.
  const welcome = page.getByRole('dialog', { name: "Let's set up your billing system" });
  await expect(welcome.getByRole('listitem')).toHaveCount(13);
  await welcome.getByRole('button', { name: 'Start setup' }).click();
  await expect(live(page)).toHaveText('Step 1 of 13: fill in Legal Name, as on the VAT registration certificate');
  const name = page.getByRole('textbox', { name: /^Legal Name/ });
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('placeholder', 'e.g. Lanka Cargo (Private) Limited');
  await expect(step(page, 1, 'Current')).toBeVisible();
  await expect(step(page, 2, 'Locked')).toBeVisible();
  await name.fill('Lanka Cargo (Private) Limited');
  await page.keyboard.press('Tab');
  await expect(live(page)).toHaveText('Step 1 of 13: fill in Address');
  await expect(page.getByRole('textbox', { name: /^Address/ })).toBeFocused();
  await page.getByRole('textbox', { name: /^Address/ }).fill('No. 25, Galle Road, Colombo 03');
  await page.getByRole('textbox', { name: /^Tax Registration Number/ }).fill('123456789');
  await page.getByRole('button', { name: 'Save' }).click();

  // Step 2: the name comes from step 1; one button.
  await expect(live(page)).toHaveText(/^Step 2 of 13/);
  await expect(page.getByText('Lanka Cargo (Private) Limited')).toBeVisible();
  await page.getByRole('button', { name: 'Open the books' }).click();

  // Step 3: the guide opens the Accounts panel and points at the menu item. Journals stay locked.
  await expect(live(page)).toHaveText('Step 3 of 13: open Periods and Close');
  const accounts = page.locator('#nav-accounts-menu');
  await expect(accounts).toBeVisible();
  await expect(accounts.locator('.nav-locked', { hasText: 'Journal Drafts' })).toContainText('Finish setup first');
  await accounts.getByRole('link', { name: 'Periods and Close' }).click();
  await expect(live(page)).toHaveText('Step 3 of 13: create the fiscal year that contains today');
  await page.getByRole('button', { name: 'Create Fiscal Year' }).click();
  const year = new Date().getMonth() < 3 ? new Date().getFullYear() - 1 : new Date().getFullYear();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: /^Code/ })).toBeFocused();
  await dialog.getByRole('textbox', { name: /^Code/ }).fill(`${year}/${String(year + 1).slice(2)}`);
  await dialog.getByLabel('Start Date').fill(`${year}-04-01`);
  await dialog.getByLabel('End Date').fill(`${year + 1}-03-31`);
  await dialog.getByRole('button', { name: 'Create' }).click();

  // Step 4: a guide page outside the menu: the arrow offers a button. Escape hides the guide.
  await expect(live(page)).toHaveText('Step 4 of 13: open Business segments');
  await page.keyboard.press('Escape');
  await expect(callout(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the guide' }).click();
  await callout(page).getByRole('button', { name: 'Open Business segments' }).click();
  await expect(page.getByRole('radio', { name: /^No \(suggested\)/ })).toBeChecked();
  await page.getByRole('textbox', { name: /^Segment code/ }).first().fill('FTL');
  await page.getByRole('textbox', { name: /^Segment name/ }).first().fill('Full Truck Load');
  await page.getByRole('button', { name: 'Save segments' }).click();

  // Step 5 from the branch form the guide opens on; the small-screen bar says where we are.
  await expect(live(page)).toHaveText(/^Step 5 of 13/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Step 5 of 13' })).toBeVisible();
  await page.setViewportSize({ width: 1360, height: 900 });
  const segment = (await call<{ items: Row[] }>('GET', '/v1/configuration/hierarchy-nodes')).items[0]!;
  const branch = await call<Row>('POST', '/v1/configuration/branches', { code: 'CMB', name: 'Colombo Head Office', address: 'No. 25, Galle Road, Colombo 03', defaultSegmentId: segment.id });
  await page.reload(); // saved outside the browser: the guide re-reads the status on load

  // Step 6: rename the bank ledger, then "Looks right" on the roles.
  await expect(live(page)).toHaveText('Step 6 of 13: open General Ledger');
  await callout(page).getByRole('button', { name: 'Open General Ledger' }).click();
  await expect(live(page)).toHaveText('Step 6 of 13: name your bank account');
  await page.locator('[data-setup="accounts.edit-110201"]').click();
  await page.getByRole('dialog').getByRole('textbox', { name: /^Name/ }).fill('Commercial Bank Current Account');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(live(page)).toHaveText('Step 6 of 13: open Ledger Roles');
  await callout(page).getByRole('button', { name: 'Open Ledger Roles' }).click();
  await page.getByRole('button', { name: 'Looks right' }).click();

  // Step 7: VAT always, the SSCL question in Sri Lanka.
  await expect(live(page)).toHaveText('Step 7 of 13: open Taxes');
  await callout(page).getByRole('button', { name: 'Open Taxes' }).click();
  await page.getByRole('radio', { name: 'No' }).check();
  await expect(page.getByLabel(/^Rates apply from/)).toHaveValue(`${year}-04-01`);
  await page.getByRole('button', { name: 'Set up taxes' }).click();

  // Steps 8 and 9 through the API (their screens are phases 2 and 3).
  await expect(live(page)).toHaveText(/^Step 8 of 13/);
  const type = await call<Row>('POST', '/v1/configuration/service-types', { code: 'ECOM', name: 'E-Commerce Delivery' });
  const accountsList = await call<{ id: string; code: string }[]>('GET', '/v1/ledger/accounts');
  const service = await call<Row>('POST', '/v1/configuration/services', { nodeId: segment.id, name: 'FTL Delivery Charges', typeId: type.id, salesLedgerId: accountsList.find((a) => a.code === '4101')!.id });
  const codes = await call<{ items: Row[] }>('GET', '/v1/configuration/tax-codes');
  await call('PUT', `/v1/configuration/services/${service.id}/taxes`, { taxCodeIds: codes.items.filter((c) => c.slug === 'vat-18').map((c) => c.id) });
  await call('POST', '/v1/ledger/number-series/defaults', { branchCodes: { [branch.id]: 'CMB' } });
  await page.reload();

  // Step 10: the seeded lists, confirmed as they are.
  await expect(live(page)).toHaveText('Step 10 of 13: open Reason codes and payment modes');
  await callout(page).getByRole('button', { name: 'Open Reason codes and payment modes' }).click();
  await expect(page.getByRole('checkbox', { name: /Entered by mistake/ })).toBeChecked();
  await page.getByRole('button', { name: 'These are right' }).click();

  // Steps 11 and 12 through the API.
  await expect(live(page)).toHaveText(/^Step 11 of 13/);
  await call('POST', '/v1/setup/answers', { worksAlone: true });
  await call('POST', '/v1/configuration/customers', { code: 'CUST-001', legalName: 'Ceylon Retail (Pvt) Ltd', phone: '0812223333' });
  await call('POST', '/v1/configuration/vendors', { code: 'VEND-001', legalName: 'Lanka Transport Services', phone: '0912224444' });
  await page.reload();

  // Step 13 can wait; then the one Finish button, and the final popup lists only what is built.
  await expect(live(page)).toHaveText(/^Step 13 of 13/);
  await expect(step(page, 12, 'Done')).toBeVisible();
  await page.getByRole('button', { name: 'Do this later' }).click();
  await expect(step(page, 13, 'Later')).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  const done = page.getByRole('dialog', { name: 'Setup is complete' });
  await expect(done).toContainText('You can now create sales and purchase invoices, credit and debit notes and journals.');
  await expect(done).not.toContainText('receipts');
  await done.getByRole('button', { name: 'Go to dashboard' }).click();
  await expect(page.getByText('Opening balances are not entered yet')).toBeVisible();
  await expect(page.locator('.setup-progress')).toHaveCount(0);
  await page.getByRole('button', { name: 'Accounts' }).click();
  await expect(page.locator('#nav-accounts-menu').getByRole('link', { name: 'Journal Drafts' })).toBeVisible();
  // Before step 2, GET /v1/ledger/book answers 404 (no books yet), and the browser logs that 404 too.
  expect(problems.filter((p) => !p.includes('/v1/ledger/book') && !p.includes('status of 404'))).toEqual([]);
});

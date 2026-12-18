import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

test('draft a journal, issue it, and see it in the ledger', async ({ page }) => {
  const problems = watchForErrors(page);
  await signIn(page);
  const narration = `E2E capital ${Date.now()}`;

  await page.goto('/journals/new');
  await page.getByLabel('Branch').selectOption({ label: 'KTM · Kathmandu' });
  await expect(page.getByLabel('Business segment')).toHaveValue(/.+/); // filled from the branch default
  await page.getByLabel('Narration', { exact: true }).fill(narration);
  await page.getByLabel('Line 1 account').selectOption({ label: '1101 · Cash in Hand' });
  await page.getByLabel('Line 1 debit').fill('2500');
  await page.getByLabel('Line 2 account').selectOption({ label: '3101 · Stated Capital' });
  await page.getByLabel('Line 2 credit').fill('2500');
  await expect(page.getByText('Balanced')).toBeVisible();
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page).toHaveURL(/\/journals\/drafts\/[^/]+$/);
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Issue and post' }).click();
  const posted = page.getByText('Posted as voucher');
  await expect(posted).toBeVisible();
  await posted.getByRole('link').click();

  await expect(page).toHaveURL(/\/journals\/[^/]+$/);
  await expect(page.getByText(narration).first()).toBeVisible();
  await expect(page.getByText('2,500.00').first()).toBeVisible();

  await page.goto('/reports/trial-balance');
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('cell', { name: /Cash in Hand/ }).first()).toBeVisible();
  await expect(page.getByText(/not balanced/i)).toHaveCount(0);

  expect(problems).toEqual([]);
});

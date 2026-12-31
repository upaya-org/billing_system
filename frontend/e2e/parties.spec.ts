import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

/** Customers keep the TIN the tax invoice prints (QA plan 1a): a short TIN is refused, spaces are dropped. */
test('a customer is created with a 9-digit TIN', async ({ page }) => {
  const run = randomUUID().slice(0, 5).toUpperCase();
  const problems = watchForErrors(page);
  await signIn(page);
  await page.goto('/customers');
  await page.getByRole('button', { name: 'Create Customer' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create Customer' });
  await dialog.getByRole('textbox', { name: /^Code/ }).fill(`C${run}`);
  await dialog.getByRole('textbox', { name: /^Legal Name/ }).fill(`Customer ${run} (Pvt) Ltd`);
  await dialog.getByRole('textbox', { name: /^Phone/ }).fill('0771234567');
  await dialog.getByRole('combobox', { name: /^VAT Status/ }).selectOption('Registered');
  await dialog.getByRole('textbox', { name: /^TIN/ }).fill('12345678');
  await dialog.getByRole('textbox', { name: /^Address/ }).fill('No. 1, Galle Road, Colombo 03');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.getByText('TIN must have 9 digits').first()).toBeVisible();
  problems.length = 0; // the 400 above is the point of the test

  await dialog.getByRole('textbox', { name: /^TIN/ }).fill('123 456 789');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(`C${run}`) });
  await expect(row).toContainText('123456789');
  await expect(row).toContainText('Registered');
  expect(problems).toEqual([]);
});

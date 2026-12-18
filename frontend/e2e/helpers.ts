import { expect, type Page } from '@playwright/test';

/** Signs in through the dev-token form. The token lives in sessionStorage, so every new page signs in. */
export async function signIn(page: Page) {
  const token = process.env.E2E_TOKEN;
  if (!token) throw new Error('E2E_TOKEN is not set; global setup did not run');
  await page.goto('/');
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
}

/** Collects console errors, page errors and failed API calls, for an end-of-test assertion. */
export function watchForErrors(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/v1/') && r.status() >= 400) problems.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return problems;
}

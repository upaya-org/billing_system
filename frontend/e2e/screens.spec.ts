import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

// Every screen with a fixed path (App.tsx). Each must render its heading with no console
// error, no uncaught error and no failed API call.
const SCREENS = [
  '/', '/journals', '/journals/new', '/journals/drafts', '/journals/templates', '/approvals', '/periods',
  '/periods/opening-balances', '/accounts', '/account-roles', '/sub-ledgers', '/numbering', '/reference',
  '/reports/trial-balance', '/reports/sub-ledger', '/reports/integrity', '/reports/profit-and-loss',
  '/reports/balance-sheet', '/reports/cash-flow', '/reports/day-book', '/reports/cash-book', '/reports/bank-book',
  '/setup', '/setup/company', '/setup/branches', '/admin/approval-rules', '/admin/roles', '/admin/role-assignments',
];

test('every screen loads cleanly', async ({ page }) => {
  const problems = watchForErrors(page);
  await signIn(page);
  for (const path of SCREENS) {
    await test.step(path, async () => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(problems, path).toEqual([]);
    });
  }
});

/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';
import { signIn, watchForErrors } from './helpers';

// Every screen with a fixed path (App.tsx). Each must render its heading with no console
// error, no uncaught error and no failed API call (UI rules 9, "Before a screen is done").
const SCREENS = [
  '/', '/journals', '/journals/new', '/journals/drafts', '/approvals', '/periods',
  '/periods/opening-balances', '/accounts', '/account-roles', '/sub-ledgers', '/numbering', '/reference',
  '/reports/trial-balance', '/reports/sub-ledger', '/reports/integrity', '/reports/profit-and-loss',
  '/reports/balance-sheet', '/reports/cash-flow', '/reports/day-book', '/reports/cash-book', '/reports/bank-book',
  '/setup', '/setup/company', '/setup/branches', '/setup/tax-codes', '/admin/approval-rules', '/admin/roles', '/admin/role-assignments', '/admin/users', '/admin/api-keys',
  '/customers', '/vendors',
];

// The screens a Viewer may open (the view permissions in global-setup.ts).
const VIEWER_SCREENS = [
  '/', '/journals', '/journals/drafts', '/periods', '/accounts', '/account-roles', '/sub-ledgers',
  '/numbering', '/reference', '/reports/trial-balance', '/reports/sub-ledger', '/reports/profit-and-loss',
  '/reports/balance-sheet', '/reports/cash-flow', '/reports/day-book', '/reports/cash-book', '/reports/bank-book',
  '/setup', '/setup/company', '/setup/branches', '/customers', '/vendors',
];

const WIDTHS = [360, 768, 1280, 1440];

/** The page never scrolls sideways (UI rules 3.3): wide tables scroll inside their own box. */
async function expectNoSidewaysScroll(page: Page, path: string) {
  const size = page.viewportSize();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} at ${width}px scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
  }
  if (size) await page.setViewportSize(size);
}

/** The first few Tab stops each show a focus ring (UI rules 8). */
async function expectVisibleFocus(page: Page, path: string) {
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return 'nothing focused';
      const s = getComputedStyle(el);
      return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 ? 'ok' : `${el.tagName} "${el.textContent?.trim()}" has no ring`;
    });
    expect(ring, path).toBe('ok');
  }
}

test('every screen loads cleanly', async ({ page, isMobile }) => {
  test.setTimeout(240_000); // 28 screens, each at four widths
  const problems = watchForErrors(page);
  await signIn(page);
  for (const path of SCREENS) {
    await test.step(path, async () => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      if (!isMobile) {
        await expectNoSidewaysScroll(page, path);
        await expectVisibleFocus(page, path);
      }
      expect(problems, path).toEqual([]);
    });
  }
});

test('a viewer sees no actions they cannot use', async ({ page }) => {
  const problems = watchForErrors(page);
  await signIn(page, process.env.E2E_VIEWER_TOKEN);
  // Menu items a role cannot use are removed, not greyed out (UI rules 3.1).
  for (const hidden of ['/journals/new', '/approvals', '/reports/integrity', '/admin/roles', '/admin/role-assignments']) {
    await expect(page.locator(`nav a[href="${hidden}"]`), hidden).toHaveCount(0);
  }
  for (const path of VIEWER_SCREENS) {
    await test.step(path, async () => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // Actions a role cannot use are removed from the page (UI rules 9.5).
      const actions = page.locator('main').getByRole('button', { name: /^(new|add|edit|save|delete|discard|submit|issue|post|reverse|assign)\b/i });
      expect(await actions.allInnerTexts(), path).toEqual([]);
      await expect(page.locator('main').getByRole('link', { name: /^new\b/i }), path).toHaveCount(0);
      expect(problems, path).toEqual([]);
    });
  }
});

test('a modal form has Cancel on the left and closes with it', async ({ page }) => {
  await signIn(page);
  await page.goto('/sub-ledgers');
  await page.getByRole('button', { name: 'Create Sub Ledger', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Sub Ledger' });
  const buttons = dialog.locator('.actions button');
  await expect(buttons.first()).toHaveText('Cancel');
  await buttons.first().click();
  await expect(dialog).toBeHidden();
});

test('configuration pages keep the side menu, so the next master is one click away', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/setup/tax-codes');
  const side = page.getByRole('navigation', { name: 'Configurations' });
  await expect(side.getByRole('link', { name: 'Tax Codes' })).toHaveClass(/active/);
  const trail = page.getByRole('navigation', { name: 'You are here' });
  await expect(trail).toContainText('Configurations');
  await expect(trail).toContainText('Tax');

  await side.getByRole('link', { name: 'Tax Rates' }).click();
  await expect(page).toHaveURL(/\/setup\/tax-rates$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tax Rates');
  await side.getByRole('link', { name: 'Ledger Roles' }).click();
  await expect(page).toHaveURL(/\/account-roles$/);
  await expect(trail).toContainText('Ledger');

  await trail.getByRole('link', { name: 'Configurations' }).click();
  await expect(page).toHaveURL(/\/setup$/);

  // Narrow screens: the side menu folds behind a button naming the page.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/setup/tax-rates');
  const toggle = page.getByRole('button', { name: /Tax Rates/ });
  await expect(side.getByRole('link', { name: 'Tax Codes' })).toBeHidden();
  await toggle.click();
  await side.getByRole('link', { name: 'Tax Codes' }).click();
  await expect(page).toHaveURL(/\/setup\/tax-codes$/);
});

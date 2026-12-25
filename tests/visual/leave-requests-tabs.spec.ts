import { expect, test } from '@playwright/test';

// Task 63: whoever can see the company list gets "my leave" and "all company
// requests" as tabs (my leave first) instead of two stacked sections; whoever
// cannot see the company list gets no tab bar at all.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('mcap.locale', 'ar'));
});

test('leave sections are tabs with my leave selected first', async ({ page }, testInfo) => {
  await page.goto('/?qa=leaveRequests#leaveRequests');
  const tabs = page.getByRole('tablist', { name: 'طلبات الإجازة' });
  const mineTab = tabs.getByRole('tab', { name: 'إجازاتي', exact: true });
  const allTab = tabs.getByRole('tab', { name: 'كل طلبات الشركة', exact: true });
  await expect(mineTab).toHaveAttribute('aria-selected', 'true');
  await expect(allTab).toHaveAttribute('aria-selected', 'false');

  // My balances and requests show; the company panel stays mounted but hidden.
  await expect(page.locator('.leave-balances-table')).toBeVisible();
  await expect(page.locator('#leave-mine-panel')).toBeVisible();
  await expect(page.locator('#leave-all-panel')).toBeHidden();

  await allTab.click();
  await expect(allTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#leave-all-panel')).toBeVisible();
  await expect(page.locator('#leave-mine-panel')).toBeHidden();
  await expect(page.locator('#leave-all-panel select')).toBeVisible();

  // Arrow keys move between the tabs, as on the other section-tab pages.
  await allTab.press('ArrowLeft');
  await expect(mineTab).toHaveAttribute('aria-selected', 'true');
  await expect(mineTab).toBeFocused();
  await expect(page.locator('#leave-mine-panel')).toBeVisible();

  if (testInfo.project.name === 'mobile-390') {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});

test('without hr.leave.view there are no tabs, only my leave', async ({ page }) => {
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, permissions: body.permissions.filter((permission: string) => permission !== 'hr.leave.view') },
    });
  });
  await page.goto('/?qa=leaveRequests#leaveRequests');
  await expect(page.locator('.leave-balances-table')).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'إجازاتي', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'كل طلبات الشركة', exact: true })).toHaveCount(0);
});

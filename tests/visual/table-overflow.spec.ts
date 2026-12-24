import { expect, test } from '@playwright/test';

// Task 55 at phone width: single-page pagination disappears, a scrollable
// table shadows its clipped reading-direction edge until the end is
// reached, and leave balances/actions stay visible as cards under 600px.
// The leave and customers fixtures already exist in the visual mock, so
// item 16 (payroll / purchase requests and orders mock coverage) is not
// needed here and stays with task 58.
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'phone-width contract');
  await page.addInitScript(() => window.localStorage.setItem('mcap.locale', 'ar'));
});

test('leave balance and actions are visible cards at 390px, with no single-page pagination', async ({ page }) => {
  await page.goto('/?qa=leaveRequests#leaveRequests');
  await expect(page.locator('.leave-balances-table')).toBeVisible();
  await expect(page.locator('.workspace-page .loading')).toHaveCount(0);

  // Current balance (21.5 in the mock) inside the viewport, named by its heading.
  const balance = page.locator('.leave-balance-remaining');
  await expect(balance).toContainText('21.5');
  await expect(balance).toHaveAttribute('data-label', 'الرصيد الحالي');
  const balanceBox = await balance.boundingBox();
  expect(balanceBox).not.toBeNull();
  expect(balanceBox!.x).toBeGreaterThanOrEqual(0);
  expect(balanceBox!.x + balanceBox!.width).toBeLessThanOrEqual(391);

  // The draft request's actions are reachable without horizontal scrolling.
  const submit = page.getByRole('button', { name: 'إرسال للاعتماد' }).first();
  await expect(submit).toBeVisible();
  const submitBox = await submit.boundingBox();
  expect(submitBox).not.toBeNull();
  expect(submitBox!.x).toBeGreaterThanOrEqual(0);
  expect(submitBox!.x + submitBox!.width).toBeLessThanOrEqual(391);

  // Cards do not scroll sideways, and one page of requests shows no pagination.
  const wraps = page.locator('.leave-requests-workspace .data-table-wrap');
  await expect(wraps.first()).toBeVisible();
  const overflowing = await wraps.evaluateAll((elements) =>
    elements.filter((element) => element.scrollWidth > element.clientWidth + 1).length);
  expect(overflowing).toBe(0);
  await expect(page.locator('.pagination')).toHaveCount(0);
});

test('scrollable table shadows the clipped edge and drops it at the end', async ({ page }) => {
  await page.goto('/?qa=customers#customers');
  await expect(page.locator('.workspace-page .loading')).toHaveCount(0);
  const wrap = page.locator('.data-table-wrap').first();
  await expect(wrap).toBeVisible();
  await expect.poll(() => wrap.evaluate((element) => element.scrollWidth > element.clientWidth + 1)).toBe(true);

  // Arabic reads right to left: before scrolling the hidden content is on
  // the inline-end (left) edge, and the inset shadow marks that edge.
  await expect(wrap).toHaveAttribute('data-clipped-end', 'true');
  await expect(wrap).not.toHaveAttribute('data-clipped-start', 'true');
  const shadowAtStart = await wrap.evaluate((element) => getComputedStyle(element).boxShadow);
  expect(shadowAtStart).toContain('inset');

  await wrap.evaluate((element) => { element.scrollLeft = -element.scrollWidth; });
  await expect(wrap).not.toHaveAttribute('data-clipped-end', 'true');
  await expect(wrap).toHaveAttribute('data-clipped-start', 'true');

  // One customer fits on one page: no pagination controls.
  await expect(page.locator('.pagination')).toHaveCount(0);
});

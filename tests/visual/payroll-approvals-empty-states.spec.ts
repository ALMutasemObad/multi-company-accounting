import { expect, test } from "@playwright/test";

// Task 58 (items 11, 12, 16): payroll and approvals empty states, the approvals
// status tabs, and visual-QA mock coverage for payroll and purchase
// requests/orders. The mock returns empty lists for all of them.
test("payroll empty cards name the next step and there is no refresh button", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });
  await page.addInitScript(() => window.localStorage.setItem("mcap.locale", "ar"));
  await page.goto("/#payroll");
  await expect(page.getByRole("heading", { name: "مسير الرواتب", exact: true })).toBeVisible();

  await expect(page.getByText("لا توجد اتفاقيات رواتب بعد", { exact: true })).toBeVisible();
  await expect(page.getByText(/الخطوة التالية: أضف اتفاقية راتب لكل موظف/)).toBeVisible();
  await expect(page.getByRole("button", { name: "إضافة اتفاقية راتب", exact: true })).toHaveCount(1);
  await expect(page.getByText("لا توجد مسيرات رواتب بعد", { exact: true })).toBeVisible();
  await expect(page.getByText(/الخطوة التالية: اختر الشهر في الأعلى ثم أنشئ المسير/)).toBeVisible();
  await expect(page.getByText(/يراها مالك المؤسسة فقط/)).toBeVisible();
  await expect(page.getByText(/فلا صلاحية إضافية تمنحها/)).toBeVisible();

  // Every payroll action reloads its data on success, so no refresh button.
  await expect(page.getByRole("button", { name: "تحديث", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  expect(writes).toEqual([]);
});

test("approvals status is small tabs and the empty state stays generic", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });
  await page.addInitScript(() => window.localStorage.setItem("mcap.locale", "ar"));
  await page.goto("/#approvals");
  await expect(page.getByRole("heading", { name: "صندوق الموافقات", exact: true })).toBeVisible();

  const tabs = page.getByRole("tablist", { name: "حالة الطلب", exact: true });
  await expect(tabs).toBeVisible();
  await expect(page.getByRole("combobox", { name: "حالة الطلب", exact: true })).toHaveCount(0);
  // ADR-134: each tab name carries its status count.
  for (const label of ["بانتظار القرار", "معتمد", "مرفوض", "ملغى", "كل الحالات"]) {
    await expect(tabs.getByRole("tab", { name: new RegExp(`^${label}: \\d+ طلب$`) })).toBeVisible();
  }
  await expect(tabs.getByRole("tab", { name: /^بانتظار القرار: \d+ طلب$/ })).toHaveAttribute("aria-selected", "true");
  expect(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(page.getByText("لا توجد طلبات في هذه الحالة", { exact: true })).toBeVisible();
  await expect(page.getByText(/ستظهر الطلبات المرسلة للمراجعة هنا/)).toBeVisible();
  await expect(page.locator(".empty-state")).not.toContainText("الإقفال");

  await tabs.getByRole("tab", { name: /^معتمد: \d+ طلب$/ }).click();
  await expect(tabs.getByRole("tab", { name: /^معتمد: \d+ طلب$/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("لا توجد طلبات في هذه الحالة", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  expect(writes).toEqual([]);
});

test("purchase requests and orders render their empty states from the visual mock", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("mcap.locale", "ar"));
  await page.goto("/#purchases");
  await page.getByRole("tab", { name: "طلبات الشراء", exact: true }).click();
  await expect(page.getByText("لا توجد طلبات شراء بعد.", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "أوامر الشراء", exact: true }).click();
  await expect(page.getByText("لا توجد أوامر شراء بعد.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

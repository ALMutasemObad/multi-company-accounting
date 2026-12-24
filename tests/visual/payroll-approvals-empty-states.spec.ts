import { expect, test } from "@playwright/test";

// Task 58 (items 11, 12, 16): payroll and approvals empty states, the approvals
// status tabs, and visual-QA mock coverage for payroll and purchase
// requests/orders. The mock returns empty lists for all of them.
test("payroll empty cards name the next step and refresh is not full width", async ({ page }) => {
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

  const refresh = page.getByRole("button", { name: "تحديث", exact: true });
  await expect(refresh).toBeVisible();
  const box = await refresh.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.width).toBeLessThan(viewport!.width * 0.6);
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
  for (const label of ["بانتظار القرار", "معتمد", "مرفوض", "ملغى", "كل الحالات"]) {
    await expect(tabs.getByRole("tab", { name: label, exact: true })).toBeVisible();
  }
  await expect(tabs.getByRole("tab", { name: "بانتظار القرار", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(page.getByText("لا توجد طلبات في هذه الحالة", { exact: true })).toBeVisible();
  await expect(page.getByText(/ستظهر الطلبات المرسلة للمراجعة هنا/)).toBeVisible();
  await expect(page.locator(".empty-state")).not.toContainText("الإقفال");

  await tabs.getByRole("tab", { name: "معتمد", exact: true }).click();
  await expect(tabs.getByRole("tab", { name: "معتمد", exact: true })).toHaveAttribute("aria-selected", "true");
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

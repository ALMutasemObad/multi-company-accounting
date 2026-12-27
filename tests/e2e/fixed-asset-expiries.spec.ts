import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// Task 167 (#397): fixed-asset warranty and insurance expiries. No e2e
// spec mentioned expiries before this file; fixed-assets.spec.ts covers
// the register and depreciation, not this report. Covers the rows and
// totals, showing expired cover only on request, the within-days and
// category filters re-querying, and the Excel download carrying the
// applied filters. Shapes follow FixedAssetExpiriesReport in
// packages/contracts/openapi.yaml.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = ["warehouses.view", "branches.view", "fixed_assets.view", "fixed_assets.manage"];
const branch = { id: "7", code: "E2E-EX-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-EX Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
const category = {
  id: "51", code: "FAC-E2E-EX-0001", nameAr: "معدات الانتهاءات", nameEn: "E2E-EX Equipment",
  assetAccount: { id: "61", code: "E2E-EX-ACC", nameAr: "حساب المعدات", nameEn: "E2E-EX Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};
const categoryReference = { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn };

const warrantyToday = {
  id: "71", code: "FA-E2E-EX-0001", nameAr: "حاسوب الانتهاءات", nameEn: "E2E-EX Laptop",
  branch: reference(branch), category: categoryReference, status: "IN_USE",
  kind: "WARRANTY", endDate: "2026-08-30", daysRemaining: 0,
  insurerName: null, insurancePolicyNumber: null,
};
const insuranceSoon = {
  id: "72", code: "FA-E2E-EX-0002", nameAr: "خادم الانتهاءات", nameEn: "E2E-EX Server",
  branch: reference(branch), category: categoryReference, status: "IN_STORAGE",
  kind: "INSURANCE", endDate: "2026-09-29", daysRemaining: 30,
  insurerName: "E2E-EX Insurance Co", insurancePolicyNumber: "POL-E2E-EX-1",
};
const warrantyExpired = {
  id: "73", code: "FA-E2E-EX-0003", nameAr: "طابعة الانتهاءات", nameEn: "E2E-EX Printer",
  branch: reference(branch), category: categoryReference, status: "UNDER_MAINTENANCE",
  kind: "WARRANTY", endDate: "2026-08-25", daysRemaining: -5,
  insurerName: null, insurancePolicyNumber: null,
};

async function mockExpiries(page: Page) {
  const queries: string[] = [];
  const downloads: string[] = [];
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) =>
      route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/branches") return json({ data: [branch], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/fixed-asset-categories") return json({ data: [category], meta: meta(1) });
    if (path === "/fixed-assets") return json({ data: [], meta: meta(0) });
    if (path === "/reports/fixed-asset-expiries.xlsx") {
      downloads.push(url.searchParams.toString());
      return route.fulfill({
        status: 200,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers: { "Content-Disposition": 'attachment; filename="fixed-asset-expiries-2026-08-30.xlsx"' },
        body: "e2e-expiries-workbook",
      });
    }
    if (path === "/reports/fixed-asset-expiries") {
      queries.push(url.searchParams.toString());
      const includeExpired = url.searchParams.get("includeExpired") === "true";
      const data = includeExpired ? [warrantyExpired, warrantyToday, insuranceSoon] : [warrantyToday, insuranceSoon];
      return json({
        asOf: "2026-08-30",
        withinDays: Number(url.searchParams.get("withinDays") ?? "60"),
        includeExpired,
        generatedAt: "2026-08-30T09:00:00.000Z",
        data,
        totals: {
          rowCount: data.length,
          warrantyCount: data.filter((row) => row.kind === "WARRANTY").length,
          insuranceCount: data.filter((row) => row.kind === "INSURANCE").length,
          expiredCount: data.filter((row) => row.daysRemaining < 0).length,
        },
        meta: { page: 1, pageSize: 25, total: data.length, totalPages: 1 },
      });
    }
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return { queries, downloads };
}

async function openExpiries(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();
  await page.getByRole("button", { name: "Warranty & insurance expiries", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Asset warranty and insurance expiries" })).toBeVisible();
}

test("lists warranty and insurance expiries, and expired cover appears only when requested (task 167)", async ({ page }) => {
  const mocked = await mockExpiries(page);
  await openExpiries(page);

  const warrantyRow = page.getByRole("row").filter({ hasText: "FA-E2E-EX-0001" });
  await expect(warrantyRow).toContainText("Warranty");
  await expect(warrantyRow).toContainText("Ends today");
  const insuranceRow = page.getByRole("row").filter({ hasText: "FA-E2E-EX-0002" });
  await expect(insuranceRow).toContainText("Insurance");
  await expect(insuranceRow).toContainText("E2E-EX Insurance Co");
  await expect(insuranceRow).toContainText("POL-E2E-EX-1");
  await expect(insuranceRow.locator("td").nth(7)).toHaveText("30");
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-EX-0003" })).toHaveCount(0);
  expect(mocked.queries.at(-1)).toContain("withinDays=60");
  expect(mocked.queries.at(-1)).not.toContain("includeExpired");

  await page.getByLabel("Show expired").check();
  const expiredRow = page.getByRole("row").filter({ hasText: "FA-E2E-EX-0003" });
  await expect(expiredRow).toContainText("Expired");
  await expect(expiredRow).toContainText("Under maintenance");
  expect(mocked.queries.at(-1)).toContain("includeExpired=true");
});

test("within-days and category filters re-query, and the download carries the applied filters (task 167)", async ({ page }) => {
  const mocked = await mockExpiries(page);
  await openExpiries(page);
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-EX-0001" })).toBeVisible();

  await page.getByLabel("Within (days)").fill("30");
  await expect.poll(() => mocked.queries.at(-1)).toContain("withinDays=30");
  await page.getByLabel("Category", { exact: true }).selectOption(category.id);
  await expect.poll(() => mocked.queries.at(-1)).toContain(`categoryId=${category.id}`);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("fixed-asset-expiries-2026-08-30.xlsx");
  await expect(page.getByRole("status").filter({ hasText: "Warranty and insurance expiries downloaded." })).toBeVisible();
  expect(mocked.downloads).toHaveLength(1);
  expect(mocked.downloads[0]).toContain("withinDays=30");
  expect(mocked.downloads[0]).toContain(`categoryId=${category.id}`);
  expect(mocked.downloads[0]).not.toContain("page=");
});

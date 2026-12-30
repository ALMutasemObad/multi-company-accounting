import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// Task 169 (#399): the fixed-asset register report as of a date. No e2e
// spec mentioned this report before this file; reports-center.spec.ts
// covers the trial balance, not the asset register. Covers rows and
// totals, the as-of/status filters re-querying, the Excel download
// carrying the applied filters, and the translated too-large refusal.
// Shapes follow FixedAssetRegisterReport in
// packages/contracts/openapi.yaml.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = ["warehouses.view", "branches.view", "fixed_assets.view", "fixed_assets.manage"];
const branch = { id: "7", code: "E2E-RG-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-RG Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });
const category = {
  id: "51", code: "FAC-E2E-RG-0001", nameAr: "معدات السجل", nameEn: "E2E-RG Equipment",
  assetAccount: { id: "61", code: "E2E-RG-ACC", nameAr: "حساب المعدات", nameEn: "E2E-RG Equipment account" },
  accumulatedDepreciationAccount: null, depreciationExpenseAccount: null,
  usefulLifeMonths: 60, isActive: true, version: 0,
};
const categoryReference = { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn };

const inUseRow = {
  id: "71", code: "FA-E2E-RG-0001", nameAr: "حاسوب السجل", nameEn: "E2E-RG Laptop",
  branch: reference(branch), category: categoryReference, status: "IN_USE",
  acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
  openingAccumulatedDepreciation: "1000.0000", postedDepreciation: "500.0000",
  accumulatedDepreciation: "1500.0000", netBookValue: "10500.0000",
};
const inStorageRow = {
  id: "72", code: "FA-E2E-RG-0002", nameAr: "خادم السجل", nameEn: "E2E-RG Server",
  branch: reference(branch), category: categoryReference, status: "IN_STORAGE",
  acquisitionDate: "2026-02-01", acquisitionCost: "9000.0000",
  openingAccumulatedDepreciation: "0.0000", postedDepreciation: "300.0000",
  accumulatedDepreciation: "300.0000", netBookValue: "8700.0000",
};

async function mockRegister(page: Page, options: { tooLarge?: boolean } = {}) {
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
    if (path === "/fixed-asset-register-report.xlsx") {
      downloads.push(url.searchParams.toString());
      return route.fulfill({
        status: 200,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers: { "Content-Disposition": 'attachment; filename="fixed-asset-register-2026-08-31.xlsx"' },
        body: "e2e-register-workbook",
      });
    }
    if (path === "/fixed-asset-register-report") {
      queries.push(url.searchParams.toString());
      if (options.tooLarge) {
        return json({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "FIXED_ASSET_REGISTER_REPORT_TOO_LARGE" }, 422);
      }
      const status = url.searchParams.get("status");
      const data = [inUseRow, inStorageRow].filter((row) => !status || row.status === status);
      const sum = (key: "acquisitionCost" | "accumulatedDepreciation" | "netBookValue") =>
        data.reduce((total, row) => total + Number(row[key]), 0).toFixed(4);
      return json({
        asOf: url.searchParams.get("asOf") ?? "2026-08-31",
        generatedAt: "2026-08-31T09:00:00.000Z",
        data,
        totals: {
          rowCount: data.length,
          acquisitionCost: sum("acquisitionCost"),
          accumulatedDepreciation: sum("accumulatedDepreciation"),
          netBookValue: sum("netBookValue"),
        },
        meta: { page: 1, pageSize: 25, total: data.length, totalPages: 1 },
      });
    }
    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });
  return { queries, downloads };
}

async function openRegisterReport(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();
  await page.getByRole("button", { name: "Register as of", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register as of a date" })).toBeVisible();
}

test("lists register rows with cost, depreciation and net book value totals (task 169)", async ({ page }) => {
  await mockRegister(page);
  await openRegisterReport(page);

  const laptop = page.getByRole("row").filter({ hasText: "FA-E2E-RG-0001" });
  await expect(laptop).toContainText("In use");
  await expect(laptop).toContainText("12,000.00");
  await expect(laptop).toContainText("1,000.00");
  await expect(laptop).toContainText("500.00");
  await expect(laptop).toContainText("1,500.00");
  await expect(laptop).toContainText("10,500.00");
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-RG-0002" })).toContainText("In storage");
  // Totals across both rows: NBV 19,200 and cost 21,000.
  await expect(page.locator(".metric-card").filter({ hasText: "Net book value" })).toContainText("19,200.00");
  await expect(page.locator(".metric-card").filter({ hasText: "Net book value" })).toContainText("Assets: 2");
  await expect(page.locator(".metric-card").filter({ hasText: "Accumulated depreciation" })).toContainText("21,000.00");
});

test("as-of and status filters re-query, and the download carries the applied filters (task 169)", async ({ page }) => {
  const mocked = await mockRegister(page);
  await openRegisterReport(page);
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-RG-0001" })).toBeVisible();

  await page.getByLabel("As of", { exact: true }).fill("2026-08-31");
  await expect.poll(() => mocked.queries.at(-1)).toContain("asOf=2026-08-31");
  await page.getByLabel("Status", { exact: true }).selectOption("IN_STORAGE");
  await expect.poll(() => mocked.queries.at(-1)).toContain("status=IN_STORAGE");
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-RG-0001" })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "FA-E2E-RG-0002" })).toBeVisible();
  await expect(page.locator(".metric-card").filter({ hasText: "Net book value" })).toContainText("8,700.00");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("fixed-asset-register-2026-08-31.xlsx");
  await expect(page.getByRole("status").filter({ hasText: "Asset register downloaded." })).toBeVisible();
  expect(mocked.downloads).toHaveLength(1);
  expect(mocked.downloads[0]).toContain("asOf=2026-08-31");
  expect(mocked.downloads[0]).toContain("status=IN_STORAGE");
  expect(mocked.downloads[0]).not.toContain("page=");
});

test("shows the translated too-large refusal instead of the raw reason (task 169)", async ({ page }) => {
  await mockRegister(page, { tooLarge: true });
  await openRegisterReport(page);

  await expect(page.getByRole("alert"))
    .toContainText("The register holds more than 5,000 assets. Narrow the filters and try again.");
  await expect(page.getByText("FIXED_ASSET_REGISTER_REPORT_TOO_LARGE")).toHaveCount(0);
});

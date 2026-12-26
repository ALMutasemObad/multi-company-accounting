import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 94: depreciation preview and run are already covered end to end by
 * tests/e2e/fixed-assets.spec.ts (preview, draft, post, reverse); the
 * uncovered path is the read-only forecast (ADR-102, projecting the ADR-046
 * engine). This file covers only that, through the real UI with a mocked
 * API whose state lives only in this test. Mock bodies carry all required
 * fields of FixedAssetDepreciationForecast, its row, FixedAssetCategory and
 * FixedAssetReference in packages/contracts/openapi.yaml, with no invented
 * fields. The mock answers per months/categoryId, so a filter the UI
 * forgets to send fails here, and it records writes: the forecast must
 * create no depreciation run.
 */
const permissions = ["warehouses.view", "fixed_assets.view"];

const branch = { id: "7", code: "E2E-DF-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-DF Head office" };
const category = {
  id: "71",
  code: "FAC-71",
  nameAr: "معدات",
  nameEn: "E2E-DF Equipment",
  assetAccount: { id: "61", code: "1510", nameAr: "أصول", nameEn: "Assets" },
  accumulatedDepreciationAccount: null,
  depreciationExpenseAccount: null,
  usefulLifeMonths: 60,
  isActive: true,
  version: 0,
};
const categoryRef = { id: category.id, code: category.code, nameAr: category.nameAr, nameEn: category.nameEn };

function forecast(months: number, categoryId: string | null) {
  const monthList = Array.from({ length: months }, (_, index) => {
    const date = new Date(Date.UTC(2027, index, 1));
    return date.toISOString().slice(0, 7);
  });
  const monthly = monthList.map(() => "200.0000");
  const total = (200 * months).toFixed(4);
  const data = categoryId && categoryId !== category.id ? [] : [{
    id: "81",
    code: "FA-E2E-81",
    nameAr: "آلة",
    nameEn: "E2E-DF Machine",
    branch,
    category: categoryRef,
    status: "IN_USE",
    residualValue: "0.0000",
    netBookValueAtStart: "12000.0000",
    monthlyAmounts: monthly,
    totalForecast: total,
    netBookValueAtEnd: (12000 - 200 * months).toFixed(4),
  }];
  return {
    fromMonth: "2027-01",
    months,
    monthList,
    generatedAt: "2026-12-26T09:00:00.000Z",
    data,
    totals: {
      rowCount: data.length,
      totalForecast: data.length ? total : "0.0000",
      byMonth: monthList.map((month) => ({ month, amount: data.length ? "200.0000" : "0.0000" })),
      byCategory: data.length ? [{ category: categoryRef, amount: total }] : [],
      byBranch: data.length ? [{ branch, amount: total }] : [],
    },
  };
}

async function setup(page: Page, options: { tooLargeOnce?: boolean } = {}) {
  const queries: string[] = [];
  const writes: string[] = [];
  let tooLargePending = options.tooLargeOnce ?? false;
  await mockWave4Api(page, {
    permissions,
    modules: ["INVENTORY"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (method !== "GET") writes.push(`${method} ${path}`);
      if (path === "/fixed-asset-categories" && method === "GET") {
        await respond.json({ data: [category], meta: listMeta(1) });
        return true;
      }
      if (path === "/reports/fixed-asset-depreciation-forecast" && method === "GET") {
        queries.push(url.searchParams.toString());
        if (tooLargePending) {
          await respond.json(
            { status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "FIXED_ASSET_DEPRECIATION_FORECAST_TOO_LARGE" },
            422,
          );
          return true;
        }
        await respond.json(forecast(Number(url.searchParams.get("months") ?? "12"), url.searchParams.get("categoryId")));
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/reports/fixed-asset-depreciation-forecast.xlsx*", async (route) => {
    queries.push(`xlsx?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": 'attachment; filename="forecast-e2e.xlsx"' },
      body: "E2E-DF forecast workbook",
    });
  });
  return { queries, writes };
}

async function openForecast(page: Page) {
  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await page.getByRole("button", { name: "Depreciation forecast", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset depreciation forecast" })).toBeVisible();
}

test("projects monthly depreciation with totals and creates no run (ADR-046/102)", async ({ page }) => {
  const { queries, writes } = await setup(page);
  await openForecast(page);

  const row = page.locator("tbody tr").filter({ hasText: "E2E-DF Machine" });
  await expect(row).toContainText("12,000");
  await expect(row).toContainText("200");
  await expect(page.getByText("2027-01", { exact: true })).toBeVisible();
  expect(queries.some((query) => query.includes("months=12"))).toBe(true);
  expect(writes).toHaveLength(0);
});

test("changing months and category re-requests the forecast (ADR-046/102)", async ({ page }) => {
  const { queries } = await setup(page);
  await openForecast(page);
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-DF Machine" })).toContainText("2,400");

  await page.getByLabel("Months", { exact: true }).fill("3");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-DF Machine" })).toContainText("600");
  await expect(page.getByText("2027-03", { exact: true })).toBeVisible();
  await expect(page.getByText("2027-04", { exact: true })).toHaveCount(0);
  expect(queries.some((query) => query.includes("months=3"))).toBe(true);

  await page.getByLabel("Category", { exact: true }).selectOption(category.id);
  await expect.poll(() => queries.some((query) => query.includes(`categoryId=${category.id}`))).toBe(true);
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-DF Machine" })).toBeVisible();
});

test("downloads the forecast workbook with the applied filters (ADR-046/102)", async ({ page }) => {
  const { queries, writes } = await setup(page);
  await openForecast(page);
  await page.getByLabel("Months", { exact: true }).fill("3");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-DF Machine" })).toContainText("600");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("forecast-e2e.xlsx");
  expect(queries.some((query) => query.startsWith("xlsx?") && query.includes("months=3"))).toBe(true);
  expect(writes).toHaveLength(0);
});

test("shows the translated too-large error instead of the raw reason (ADR-046/102)", async ({ page }) => {
  await setup(page, { tooLargeOnce: true });
  await openForecast(page);

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("More than 5,000 assets. Narrow the filters and try again.");
  await expect(alert).not.toContainText("FIXED_ASSET_DEPRECIATION_FORECAST_TOO_LARGE");
});

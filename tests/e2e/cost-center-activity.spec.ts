import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 156 (#386): actual cost-center activity in the report center
 * through the real UI with a mocked API. Mock bodies carry all required
 * fields of CostCenterActivityReport / CostCenterActivityGroup /
 * CostCenterActivityAccount / CostCenter (and the cash-flow report the
 * center loads first) in packages/contracts/openapi.yaml, with no
 * invented fields. The mock answers per costCenterId/range, so a filter
 * the UI forgets to send fails here. No existing spec covered
 * /reports/cost-centers (searched tests/e2e before writing).
 */
const permissions = ["reports.cash_flow.view", "reports.cost_centers.view", "cost_centers.manage"];

const cashFlow = (dateFrom: string, dateTo: string) => ({
  range: { dateFrom, dateTo },
  company: { name: e2eCompany.name },
  baseCurrency: { id: "1", code: "SAR", nameAr: "ريال", decimals: 2 },
  sections: {
    operating: { netIncome: "0.0000", adjustments: [], adjustmentsTotal: "0.0000", workingCapital: [], workingCapitalTotal: "0.0000", total: "0.0000" },
    investing: { rows: [], total: "0.0000" },
    financing: { rows: [], total: "0.0000" },
  },
  cash: { opening: "0.0000", netChange: "0.0000", closing: "0.0000", calculatedNetChange: "0.0000", calculatedClosing: "0.0000", difference: "0.0000", reconciled: true },
  mapping: { complete: true, cashAccountCount: 1, unmappedAccounts: [] },
});

const centers = [
  { id: "61", parentId: null, code: "OPS", nameAr: "العمليات", nameEn: "E2E-CC Operations", isActive: true, version: 0 },
  { id: "62", parentId: null, code: "MKT", nameAr: "التسويق", nameEn: "E2E-CC Marketing", isActive: true, version: 0 },
];
const groups = [
  {
    month: "2026-01",
    costCenter: { id: "61", parentId: null, code: "OPS", nameAr: "العمليات", nameEn: "E2E-CC Operations" },
    accounts: [
      { accountId: "31", code: "6110", nameAr: "رواتب", nameEn: "E2E-CC Salaries", movementLineCount: 4, debit: "8000.0000", credit: "0.0000", net: "8000.0000" },
      { accountId: "32", code: "6120", nameAr: "إيجار", nameEn: "E2E-CC Rent", movementLineCount: 1, debit: "2000.0000", credit: "500.0000", net: "1500.0000" },
    ],
    totals: { movementLineCount: 5, debit: "10000.0000", credit: "500.0000", net: "9500.0000" },
  },
  {
    month: "2026-06",
    costCenter: { id: "62", parentId: null, code: "MKT", nameAr: "التسويق", nameEn: "E2E-CC Marketing" },
    accounts: [
      { accountId: "33", code: "6210", nameAr: "إعلان", nameEn: "E2E-CC Advertising", movementLineCount: 2, debit: "3000.0000", credit: "0.0000", net: "3000.0000" },
    ],
    totals: { movementLineCount: 2, debit: "3000.0000", credit: "0.0000", net: "3000.0000" },
  },
];

function activityFor(url: URL) {
  const dateFrom = url.searchParams.get("dateFrom") ?? "";
  const dateTo = url.searchParams.get("dateTo") ?? "";
  const costCenterId = url.searchParams.get("costCenterId");
  const data = groups
    .filter((group) => (!costCenterId || group.costCenter.id === costCenterId)
      && group.month >= dateFrom.slice(0, 7) && group.month <= dateTo.slice(0, 7))
    .map(({ month: _month, ...group }) => group);
  const sum = (field: "debit" | "credit" | "net") =>
    data.reduce((total, group) => total + Number(group.totals[field]), 0).toFixed(4);
  return {
    range: { dateFrom, dateTo },
    filter: { costCenterId: costCenterId ?? null, basis: "POSTED_LEDGER" },
    company: { name: e2eCompany.name },
    baseCurrency: { id: "1", code: "SAR", nameAr: "ريال", decimals: 2 },
    data,
    totals: {
      costCenterCount: data.length,
      accountCount: data.reduce((total, group) => total + group.accounts.length, 0),
      movementLineCount: data.reduce((total, group) => total + group.totals.movementLineCount, 0),
      debit: sum("debit"),
      credit: sum("credit"),
      net: sum("net"),
    },
  };
}

async function setup(page: Page, perms: readonly string[] = permissions) {
  // The mocked figures are dated 2026, and the reports open on the current year.
  await page.clock.setFixedTime("2026-12-30T09:00:00Z");
  const queries: string[] = [];
  await mockWave4Api(page, {
    permissions: perms,
    modules: ["REPORTING", "CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path === "/reports/cost-centers" && method === "GET") {
        queries.push(url.searchParams.toString());
        await respond.json(activityFor(url));
        return true;
      }
      if (path === "/cost-centers" && method === "GET") {
        await respond.json({ data: centers, meta: listMeta(centers.length) });
        return true;
      }
      if (path === "/reports/cash-flow" && method === "GET") {
        await respond.json(cashFlow(url.searchParams.get("dateFrom") ?? "", url.searchParams.get("dateTo") ?? ""));
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/reports/cost-centers/export/csv*", async (route) => {
    queries.push(`export?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "text/csv",
      headers: { "Content-Disposition": 'attachment; filename="cost-center-activity-e2e.csv"' },
      body: "costCenter,net\r\nMKT,3000.0000\r\n",
    });
  });
  return { queries };
}

async function openActivity(page: Page) {
  await page.goto("/#reports");
  await expect(page.getByRole("heading", { name: "Report center", exact: true })).toBeVisible();
  const tab = page.getByRole("tab", { name: "Cost centers", exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Actual cost-center activity", exact: true })).toBeVisible();
}

test("groups posted movement by cost center and account with center and period totals (task 156)", async ({ page }) => {
  await setup(page);
  await openActivity(page);

  await expect(page.locator("tr").filter({ hasText: "E2E-CC Operations" }).first()).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Salaries" })).toContainText("8,000");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Rent" })).toContainText("1,500");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Advertising" })).toContainText("3,000");
  await expect(page.locator("tfoot tr")).toContainText("12,500");
  await expect(page.getByText("Based on posted and reversed ledger entries; unassigned lines are excluded.")).toBeVisible();
  await expect(page.getByText(/Period net movement: 12,500/)).toBeVisible();
});

test("cost-center picker filter is sent and keeps only the chosen center (task 156)", async ({ page }) => {
  const { queries } = await setup(page);
  await openActivity(page);
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Salaries" })).toBeVisible();

  await page.getByRole("combobox", { name: "Cost center", exact: true }).click();
  await page.getByRole("option", { name: /E2E-CC Marketing/ }).click();
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Advertising" })).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Salaries" })).toHaveCount(0);
  expect(queries.some((query) => query.includes("costCenterId=62"))).toBe(true);
});

test("date range narrows to the June center, a quiet month is empty, and CSV carries the range (task 156)", async ({ page }) => {
  const { queries } = await setup(page);
  await openActivity(page);
  await page.getByLabel("From date", { exact: true }).fill("2026-06-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-06-30");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Advertising" })).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Salaries" })).toHaveCount(0);
  expect(queries).toContain("dateFrom=2026-06-01&dateTo=2026-06-30");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("cost-center-activity-e2e.csv");
  expect(queries).toContain("export?dateFrom=2026-06-01&dateTo=2026-06-30");

  await page.getByLabel("From date", { exact: true }).fill("2026-07-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-07-31");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();
  await expect(page.getByText("No cost-center movement")).toBeVisible();
});

// Characterization of current behavior, documented in the PR body and not
// fixed here: the picker reads /cost-centers, whose permission is
// cost_centers.manage, so a viewer with only reports.cost_centers.view
// sees the report but cannot use its center filter.
test("without cost_centers.manage the center picker is disabled while the report still loads (task 156)", async ({ page }) => {
  await setup(page, ["reports.cash_flow.view", "reports.cost_centers.view"]);
  await openActivity(page);

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CC Salaries" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Cost center", exact: true })).toBeDisabled();
});

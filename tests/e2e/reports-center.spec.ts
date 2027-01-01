import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 92: the report center through the real UI with a mocked API whose
 * state lives only in this test. Mock bodies carry all required fields of
 * IndirectCashFlowReport (the default tab) and TrialBalanceReport /
 * TrialBalanceRow / ReportRange in packages/contracts/openapi.yaml, with no
 * invented fields. The trial-balance mock answers per requested range, so a
 * filter change the UI forgets to send fails here.
 */
const permissions = ["reports.cash_flow.view"];

const cashFlow = (dateFrom: string, dateTo: string) => ({
  range: { dateFrom, dateTo },
  company: { name: e2eCompany.name },
  baseCurrency: { id: "1", code: "SAR", nameAr: "ريال", decimals: 2 },
  sections: {
    operating: {
      netIncome: "5000.0000",
      adjustments: [],
      adjustmentsTotal: "0.0000",
      workingCapital: [],
      workingCapitalTotal: "0.0000",
      total: "5000.0000",
    },
    investing: { rows: [], total: "0.0000" },
    financing: { rows: [], total: "0.0000" },
  },
  cash: {
    opening: "1000.0000",
    netChange: "5000.0000",
    closing: "6000.0000",
    calculatedNetChange: "5000.0000",
    calculatedClosing: "6000.0000",
    difference: "0.0000",
    reconciled: true,
  },
  mapping: { complete: true, cashAccountCount: 1, unmappedAccounts: [] },
});

const trialBalance = (dateFrom: string, dateTo: string) => {
  const narrowed = dateFrom >= "2026-06-01";
  const data = narrowed
    ? [
        {
          accountId: "11",
          code: "1110",
          nameAr: "النقدية",
          nameEn: "E2E-REP Cash",
          accountClass: "ASSET",
          debit: "6000.0000",
          credit: "0.0000",
          balance: "6000.0000",
        },
      ]
    : [
        {
          accountId: "11",
          code: "1110",
          nameAr: "النقدية",
          nameEn: "E2E-REP Cash",
          accountClass: "ASSET",
          debit: "6000.0000",
          credit: "0.0000",
          balance: "6000.0000",
        },
        {
          accountId: "12",
          code: "4110",
          nameAr: "الإيرادات",
          nameEn: "E2E-REP Revenue",
          accountClass: "REVENUE",
          debit: "0.0000",
          credit: "6000.0000",
          balance: "-6000.0000",
        },
      ];
  return {
    range: { dateFrom, dateTo },
    data,
    totals: { debit: "6000.0000", credit: narrowed ? "0.0000" : "6000.0000" },
  };
};

async function setup(page: Page, options: { trialForbiddenOnce?: boolean } = {}) {
  // The mocked figures are dated 2026, and the reports open on the current year.
  await page.clock.setFixedTime("2026-12-30T09:00:00Z");
  const queries: string[] = [];
  let forbiddenPending = options.trialForbiddenOnce ?? false;
  await mockWave4Api(page, {
    permissions,
    modules: ["REPORTING", "CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      const dateFrom = url.searchParams.get("dateFrom") ?? "";
      const dateTo = url.searchParams.get("dateTo") ?? "";
      if (path === "/reports/cash-flow" && method === "GET") {
        queries.push(`cash?${url.searchParams.toString()}`);
        await respond.json(cashFlow(dateFrom, dateTo));
        return true;
      }
      if (path === "/reports/trial-balance" && method === "GET") {
        queries.push(`trial?${url.searchParams.toString()}`);
        if (forbiddenPending) {
          forbiddenPending = false;
          await respond.json({ status: 403, code: "FORBIDDEN", reason: "FORBIDDEN" }, 403);
          return true;
        }
        await respond.json(trialBalance(dateFrom, dateTo));
        return true;
      }
      return false;
    },
  });
  // The CSV export is a file download, answered in front of the JSON mock.
  await page.route("**/api/v1/reports/trial-balance/export/csv*", async (route) => {
    queries.push(`export?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "text/csv",
      headers: { "Content-Disposition": 'attachment; filename="trial-balance-e2e.csv"' },
      body: "code,name,debit,credit\r\n1110,E2E-REP Cash,6000.0000,0.0000\r\n",
    });
  });
  return { queries };
}

async function openTrialBalance(page: Page) {
  await page.goto("/#reports");
  await expect(page.getByRole("heading", { name: "Report center", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Indirect cash flow statement" })).toBeVisible();
  const trialTab = page.getByRole("tab", { name: "Trial balance", exact: true });
  await trialTab.click();
  await expect(trialTab).toHaveAttribute("aria-selected", "true");
}

test("opens the report center and a trial balance with its rows and totals (task 92)", async ({ page }) => {
  const { queries } = await setup(page);
  await openTrialBalance(page);

  await expect(page.locator("tbody tr").filter({ hasText: "E2E-REP Cash" })).toContainText("6,000.00");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-REP Revenue" })).toBeVisible();
  expect(queries.some((query) => query.startsWith("cash?dateFrom="))).toBe(true);
  expect(queries.some((query) => query.startsWith("trial?dateFrom="))).toBe(true);
});

test("changing the date filter re-requests the report for the new range (task 92)", async ({ page }) => {
  const { queries } = await setup(page);
  await openTrialBalance(page);
  await expect(page.locator("tbody tr")).toHaveCount(2);

  await page.getByLabel("From date", { exact: true }).fill("2026-06-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-06-30");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("E2E-REP Cash");
  expect(queries).toContain("trial?dateFrom=2026-06-01&dateTo=2026-06-30");
});

test("exports the filtered trial balance as a CSV download (task 92)", async ({ page }) => {
  const { queries } = await setup(page);
  await openTrialBalance(page);
  await page.getByLabel("From date", { exact: true }).fill("2026-06-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-06-30");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("trial-balance-e2e.csv");
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString("utf8")).toContain("1110,E2E-REP Cash,6000.0000");
  // The export carries the applied filter, not the page defaults.
  expect(queries).toContain("export?dateFrom=2026-06-01&dateTo=2026-06-30");
});

test("shows the translated error when the report is forbidden, then recovers on retry (task 92)", async ({ page }) => {
  await setup(page, { trialForbiddenOnce: true });
  await openTrialBalance(page);

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("You do not have permission to perform this action.");
  await expect(alert).not.toContainText("FORBIDDEN");
  await alert.getByRole("button").click();
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-REP Cash" })).toBeVisible();
});

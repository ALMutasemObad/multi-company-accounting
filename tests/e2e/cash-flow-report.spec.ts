import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 155 (#385): the indirect cash-flow statement in the report center,
 * beyond the default-tab smoke coverage already in reports-center.spec.ts
 * (task 92: heading visible + request sent, with empty sections). This
 * file covers the sections/totals, reconciliation and unmapped-account
 * notices, the account-mapping modal save, date filtering, CSV export and
 * the forbidden-error retry — none of which task 92 asserts. Mock bodies
 * carry all required fields of IndirectCashFlowReport / CashFlowLine /
 * CashFlowMapping in packages/contracts/openapi.yaml, with no invented
 * fields.
 */
const permissions = ["reports.cash_flow.view"];

const line = (accountId: string, code: string, nameEn: string, amount: string) => ({
  accountId, code, nameAr: nameEn, nameEn, amount,
});

async function setup(page: Page, options: { forbidden?: boolean } = {}) {
  // The mocked figures are dated 2026, and the reports open on the current year.
  await page.clock.setFixedTime("2026-12-30T09:00:00Z");
  const queries: string[] = [];
  const mappingBodies: unknown[] = [];
  let forbiddenPending = options.forbidden ?? false;
  let mapped = false;
  const mappingRow = () => ({
    accountId: "19", code: "1590", nameAr: "E2E-CF Unmapped asset", nameEn: "E2E-CF Unmapped asset",
    accountClass: "ASSET", normalBalance: "DEBIT",
    classification: mapped ? "INVESTING" : null,
    source: mapped ? "EXPLICIT" : "UNMAPPED",
    version: mapped ? 1 : 0, editable: true,
  });
  const reportFor = (url: URL) => {
    const dateFrom = url.searchParams.get("dateFrom") ?? "";
    const dateTo = url.searchParams.get("dateTo") ?? "";
    const june = dateFrom >= "2026-06-01";
    return {
      range: { dateFrom, dateTo },
      company: { name: e2eCompany.name },
      baseCurrency: { id: "1", code: "SAR", nameAr: "ريال", decimals: 2 },
      sections: {
        operating: {
          netIncome: june ? "1000.0000" : "5000.0000",
          adjustments: [line("13", "6120", "E2E-CF Depreciation", "400.0000")],
          adjustmentsTotal: "400.0000",
          workingCapital: [line("14", "1210", "E2E-CF Receivables", "-900.0000")],
          workingCapitalTotal: "-900.0000",
          total: june ? "500.0000" : "4500.0000",
        },
        investing: { rows: june ? [] : [line("15", "1510", "E2E-CF Equipment", "-2000.0000")], total: june ? "0.0000" : "-2000.0000" },
        financing: { rows: june ? [] : [line("16", "2510", "E2E-CF Loan", "1500.0000")], total: june ? "0.0000" : "1500.0000" },
      },
      cash: {
        opening: "1000.0000",
        netChange: june ? "500.0000" : "4300.0000",
        closing: june ? "1500.0000" : "5300.0000",
        calculatedNetChange: june ? "500.0000" : "4000.0000",
        calculatedClosing: june ? "1500.0000" : "5000.0000",
        difference: june || mapped ? "0.0000" : "300.0000",
        reconciled: june || mapped,
      },
      mapping: {
        complete: mapped,
        cashAccountCount: 1,
        unmappedAccounts: mapped ? [] : [{ accountId: "19", code: "1590", nameAr: "E2E-CF Unmapped asset", nameEn: "E2E-CF Unmapped asset", change: "300.0000" }],
      },
    };
  };
  await mockWave4Api(page, {
    permissions,
    modules: ["REPORTING", "CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url, body } = request;
      if (path === "/reports/cash-flow" && method === "GET") {
        queries.push(url.searchParams.toString());
        if (forbiddenPending) {
          await respond.json({ status: 403, code: "FORBIDDEN", reason: "FORBIDDEN" }, 403);
          return true;
        }
        await respond.json(reportFor(url));
        return true;
      }
      if (path === "/reports/cash-flow/mappings" && method === "GET") {
        await respond.json({ data: [mappingRow()] });
        return true;
      }
      if (path === "/reports/cash-flow/mappings/19" && method === "PUT") {
        mappingBodies.push(body);
        mapped = body.classification === "INVESTING";
        await respond.json(mappingRow());
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/reports/cash-flow/export/csv*", async (route) => {
    queries.push(`export?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "text/csv",
      headers: { "Content-Disposition": 'attachment; filename="cash-flow-e2e.csv"' },
      body: "section,total\r\noperating,500.0000\r\n",
    });
  });
  return { queries, mappingBodies, allow: () => { forbiddenPending = false; } };
}

async function openReport(page: Page) {
  await page.goto("/#reports");
  await expect(page.getByRole("heading", { name: "Report center", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Indirect cash flow statement", exact: true })).toBeVisible();
}

test("shows operating, investing and financing sections with totals and the unreconciled notice (task 155)", async ({ page }) => {
  await setup(page);
  await openReport(page);

  await expect(page.getByRole("heading", { name: "Operating activities", exact: true })).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasText: "Net profit or loss" })).toContainText("5,000");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CF Depreciation" })).toContainText("400");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CF Receivables" })).toContainText("900");
  await expect(page.locator("tr").filter({ hasText: "Net cash from operating activities" })).toContainText("4,500");
  await expect(page.locator("tbody tr").filter({ hasText: "E2E-CF Equipment" })).toContainText("2,000");
  await expect(page.locator("tr").filter({ hasText: "Net cash from financing activities" })).toContainText("1,500");
  await expect(page.locator(".metric-card").filter({ hasText: "Closing cash" })).toContainText("5,300");
  await expect(page.getByText("The statement needs mapping review")).toBeVisible();
  await expect(page.getByText("There are 1 moved accounts without a cash-flow classification.")).toBeVisible();
});

test("classifying the unmapped account in the mapping modal saves and reconciles the statement (task 155)", async ({ page }) => {
  const { mappingBodies } = await setup(page);
  await openReport(page);

  await page.getByRole("button", { name: "Account mapping", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Cash-flow account mapping" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("tbody tr").filter({ hasText: "E2E-CF Unmapped asset" })).toContainText("Needs classification");
  await dialog.getByLabel("Classification: E2E-CF Unmapped asset", { exact: true }).selectOption("INVESTING");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(dialog.getByText("The classification was saved.")).toBeVisible();
  expect(mappingBodies).toEqual([{ classification: "INVESTING", version: 0 }]);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("Cash balances reconcile")).toBeVisible();
  await expect(page.getByText(/without a cash-flow classification/)).toHaveCount(0);
});

test("date filter re-requests, empties quiet sections, and the CSV export carries the range (task 155)", async ({ page }) => {
  const { queries } = await setup(page);
  await openReport(page);
  await page.getByLabel("From date", { exact: true }).fill("2026-06-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-06-30");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tr").filter({ hasText: "Net cash from operating activities" })).toContainText("500");
  await expect(page.getByText("No movements in this section for the selected period.")).toHaveCount(2);
  expect(queries).toContain("dateFrom=2026-06-01&dateTo=2026-06-30");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("cash-flow-e2e.csv");
  expect(queries).toContain("export?dateFrom=2026-06-01&dateTo=2026-06-30");
});

test("shows the translated error when forbidden, then recovers on retry (task 155)", async ({ page }) => {
  const { allow } = await setup(page, { forbidden: true });
  await page.goto("/#reports");

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The report could not be prepared");
  await expect(alert).toContainText("You do not have permission to perform this action.");
  await expect(alert).not.toContainText("FORBIDDEN");
  allow();
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Indirect cash flow statement", exact: true })).toBeVisible();
});

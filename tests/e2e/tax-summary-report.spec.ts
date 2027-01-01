import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 154 (#384): the tax summary tab of the report center through the
 * real UI with a mocked API. ZATCA / e-invoicing is out of scope and no
 * such path is requested. Mock bodies carry all required fields of
 * TaxSummaryReport / TaxSummaryRow (and the cash-flow report the center
 * loads first) in packages/contracts/openapi.yaml, with no invented
 * fields. The mock answers per status/range, so a filter the UI forgets
 * to send fails here. No existing spec covered /reports/tax-summary
 * (reports-center.spec.ts covers only the cash-flow default and trial
 * balance tabs).
 */
const permissions = ["reports.cash_flow.view", "reports.tax_summary.view"];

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

const allRows = [
  { usage: "OUTPUT", documentType: "SALES_INVOICE", status: "POSTED", taxRateId: "71", taxCode: "VAT15", taxNameAr: "ضريبة القيمة المضافة", rate: "15.0000", documentCount: 3, taxableBase: "10000.0000", taxBase: "1500.0000", month: "2026-01" },
  { usage: "INPUT", documentType: "PURCHASE_INVOICE", status: "POSTED", taxRateId: "71", taxCode: "VAT15", taxNameAr: "ضريبة القيمة المضافة", rate: "15.0000", documentCount: 2, taxableBase: "4000.0000", taxBase: "600.0000", month: "2026-01" },
  { usage: "OUTPUT", documentType: "SALES_CREDIT_NOTE", status: "REVERSED", taxRateId: "71", taxCode: "VAT15", taxNameAr: "ضريبة القيمة المضافة", rate: "15.0000", documentCount: 1, taxableBase: "-1000.0000", taxBase: "-150.0000", month: "2026-06" },
];

function taxSummaryFor(url: URL) {
  const dateFrom = url.searchParams.get("dateFrom") ?? "";
  const dateTo = url.searchParams.get("dateTo") ?? "";
  const status = url.searchParams.get("status");
  const rows = allRows
    .filter((row) => (!status || row.status === status) && row.month >= dateFrom.slice(0, 7) && row.month <= dateTo.slice(0, 7))
    .map(({ month: _month, ...row }) => row);
  const sum = (usage: string, field: "taxableBase" | "taxBase") =>
    rows.filter((row) => row.usage === usage).reduce((total, row) => total + Number(row[field]), 0).toFixed(4);
  const outputTax = Number(sum("OUTPUT", "taxBase"));
  const inputTax = Number(sum("INPUT", "taxBase"));
  return {
    range: { dateFrom, dateTo },
    filter: status ? { status, basis: "STATUS_FILTER" } : { status: null, basis: "LEDGER" },
    company: { name: e2eCompany.name },
    baseCurrency: { id: "1", code: "SAR", nameAr: "ريال", decimals: 2 },
    totals: {
      outputTaxable: sum("OUTPUT", "taxableBase"),
      outputTax: outputTax.toFixed(4),
      inputTaxable: sum("INPUT", "taxableBase"),
      inputTax: inputTax.toFixed(4),
      netTaxDue: (outputTax - inputTax).toFixed(4),
      documentCount: rows.reduce((total, row) => total + row.documentCount, 0),
    },
    rows,
  };
}

async function setup(page: Page) {
  // The mocked figures are dated 2026, and the reports open on the current year.
  await page.clock.setFixedTime("2026-12-30T09:00:00Z");
  const queries: string[] = [];
  const paths: string[] = [];
  await mockWave4Api(page, {
    permissions,
    modules: ["REPORTING", "CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      paths.push(path);
      if (path === "/reports/tax-summary" && method === "GET") {
        queries.push(url.searchParams.toString());
        await respond.json(taxSummaryFor(url));
        return true;
      }
      if (path === "/reports/cash-flow" && method === "GET") {
        await respond.json(cashFlow(url.searchParams.get("dateFrom") ?? "", url.searchParams.get("dateTo") ?? ""));
        return true;
      }
      return false;
    },
  });
  await page.route("**/api/v1/reports/tax-summary/export/csv*", async (route) => {
    queries.push(`export?${new URL(route.request().url()).searchParams.toString()}`);
    await route.fulfill({
      status: 200,
      contentType: "text/csv",
      headers: { "Content-Disposition": 'attachment; filename="tax-summary-e2e.csv"' },
      body: "usage,taxBase\r\nOUTPUT,1500.0000\r\n",
    });
  });
  return { queries, paths };
}

async function openTaxSummary(page: Page) {
  await page.goto("/#reports");
  await expect(page.getByRole("heading", { name: "Report center", exact: true })).toBeVisible();
  const tab = page.getByRole("tab", { name: "Tax summary", exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Tax summary", exact: true })).toBeVisible();
}

test("shows output and input tax with the net due and the jurisdiction notice (task 154)", async ({ page }) => {
  const { paths } = await setup(page);
  await openTaxSummary(page);

  await expect(page.locator("tbody tr")).toHaveCount(3);
  const sales = page.locator("tbody tr").filter({ hasText: "Sales invoice" });
  await expect(sales).toContainText("Output");
  await expect(sales).toContainText("VAT15");
  await expect(sales).toContainText("1,500");
  await expect(page.locator("tbody tr").filter({ hasText: "Purchase invoice" })).toContainText("Input");
  await expect(page.locator(".metric-card").filter({ hasText: "Net tax due" })).toContainText("750");
  await expect(page.getByText("Posted tax effect, including reversals on their reversal dates.")).toBeVisible();
  await expect(page.getByText("This is an internal reconciliation summary, not a jurisdiction-specific tax return.")).toBeVisible();
  expect(paths.some((path) => path.includes("e-invoicing") || path.toLowerCase().includes("zatca"))).toBe(false);
});

test("posting-status filter is sent and drops the reversed row (task 154)", async ({ page }) => {
  const { queries } = await setup(page);
  await openTaxSummary(page);
  await expect(page.locator("tbody tr")).toHaveCount(3);

  await page.getByLabel(/Posting event/).selectOption("POSTED");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody tr").filter({ hasText: "Sales credit note" })).toHaveCount(0);
  await expect(page.getByText("Posting event: Posted")).toBeVisible();
  await expect(page.locator(".metric-card").filter({ hasText: "Net tax due" })).toContainText("900");
  expect(queries.some((query) => query.includes("status=POSTED"))).toBe(true);
});

test("date range narrows the summary and the CSV export carries range and status (task 154)", async ({ page }) => {
  const { queries } = await setup(page);
  await openTaxSummary(page);
  await page.getByLabel("From date", { exact: true }).fill("2026-06-01");
  await page.getByLabel("To date", { exact: true }).fill("2026-06-30");
  await page.getByLabel(/Posting event/).selectOption("REVERSED");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toContainText("Sales credit note");
  expect(queries).toContain("dateFrom=2026-06-01&dateTo=2026-06-30&status=REVERSED");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("tax-summary-e2e.csv");
  expect(queries).toContain("export?dateFrom=2026-06-01&dateTo=2026-06-30&status=REVERSED");
});

test("a status with no movements shows the empty state and zero totals (task 154)", async ({ page }) => {
  await setup(page);
  await openTaxSummary(page);
  await page.getByLabel(/Posting event/).selectOption("CANCELLED");
  await page.getByRole("button", { name: "Prepare report", exact: true }).click();

  await expect(page.getByText("No tax movements match the selected period and status.")).toBeVisible();
  await expect(page.locator(".metric-card").filter({ hasText: "Net tax due" })).toContainText("0");
});

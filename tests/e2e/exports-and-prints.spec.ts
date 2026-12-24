import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 23 (Issue #114): browser coverage for the two document outputs that
 * already exist on main — the budget-vs-actual export (#157) and quotation
 * printing (#160) — through the real UI with a mocked API whose state lives
 * only in this test. The export buttons must request the variance export
 * path for the budget on screen with the through-period the user picked,
 * and the print button must mount the quotation sheet with the quotation's
 * own data, visible under print media and gone after printing.
 *
 * Purchase-order printing (task 18) is deliberately absent: it was not
 * merged into main when this spec was written, so there is no sheet to
 * assert yet. Add its scenario here once that change lands.
 */

const fiscalYear = {
  id: "5",
  name: "E2E-EP 2026",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
  status: "OPEN",
  periods: Array.from({ length: 12 }, (_, index) => ({
    id: String(51 + index),
    fiscalYearId: "5",
    periodNumber: index + 1,
    name: `E2E-EP Period ${index + 1}`,
    startDate: `2026-${String(index + 1).padStart(2, "0")}-01`,
    endDate: `2026-${String(index + 1).padStart(2, "0")}-28`,
    status: "OPEN",
    closedAt: null,
    reopenedAt: null,
    reopenReason: null,
    version: 0,
  })),
};

const budget = {
  id: "7",
  fiscalYearId: fiscalYear.id,
  fiscalYearName: fiscalYear.name,
  branchId: null,
  branch: null,
  name: "E2E-EP Operating budget",
  status: "APPROVED",
  notes: null,
  lineCount: 12,
  version: 3,
  approvedAt: "2026-01-05T08:00:00.000Z",
};

const varianceFigures = { budget: "3000.0000", actual: "2750.0000", variance: "-250.0000", variancePercent: "-8.3333", favourable: false };

test("budget-vs-actual export buttons request the export path with the chosen through-period", async ({ page }) => {
  const varianceRequests: string[] = [];
  const exportRequests: string[] = [];

  await mockWave4Api(page, {
    permissions: ["fiscal_periods.view", "budgets.view"],
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, url } = request;
      if (path === "/fiscal-years" && method === "GET") {
        await respond.json({ data: [fiscalYear], meta: listMeta(1) });
        return true;
      }
      if (path === "/budgets" && method === "GET") {
        expect(url.searchParams.get("fiscalYearId")).toBe(fiscalYear.id);
        await respond.json({ data: [budget] });
        return true;
      }
      if (path === `/budgets/${budget.id}/variance` && method === "GET") {
        varianceRequests.push(`${path}${url.search}`);
        const throughPeriod = Number(url.searchParams.get("throughPeriod") ?? "12");
        await respond.json({
          budget,
          throughPeriod,
          periods: fiscalYear.periods.slice(0, throughPeriod).map((period) => ({
            fiscalPeriodId: period.id,
            periodNumber: period.periodNumber,
            name: period.name,
          })),
          accounts: [{
            ...varianceFigures,
            accountId: "31",
            accountCode: "E2E-EP-REV",
            accountNameAr: "إيراد الاختبار",
            accountNameEn: "E2E-EP Revenue",
            accountClass: "REVENUE",
          }],
          totals: {
            revenue: varianceFigures,
            expense: { budget: "0.0000", actual: "0.0000", variance: "0.0000", variancePercent: null, favourable: null },
            netIncome: varianceFigures,
          },
        });
        return true;
      }
      return false;
    },
  });

  // The wave-4 shell answers JSON only, so the file download is served in
  // front of it: the request is captured exactly as the browser sent it and
  // answered like the real export, with a disposition filename and a body.
  await page.route(`**/api/v1/budgets/${budget.id}/variance/export/*`, async (route) => {
    const url = new URL(route.request().url());
    exportRequests.push(`${url.pathname.replace(/^\/api\/v1/u, "")}${url.search}`);
    const format = url.pathname.split("/").at(-1);
    await route.fulfill({
      status: 200,
      contentType: format === "csv" ? "text/csv" : "application/octet-stream",
      headers: { "Content-Disposition": `attachment; filename="budget-variance-${budget.id}.${format}"` },
      body: `account,budget,actual\nE2E-EP-REV,${varianceFigures.budget},${varianceFigures.actual}\n`,
    });
  });

  await page.goto("/#fiscal");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Budgets", exact: true }).click();

  const budgetRow = page.locator("tbody tr").filter({ hasText: budget.name });
  await expect(budgetRow).toContainText("Approved");
  await budgetRow.getByRole("button", { name: "Budget vs actual", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Budget vs actual: ${budget.name}` })).toBeVisible();
  await expect(dialog.getByText("E2E-EP-REV — E2E-EP Revenue")).toBeVisible();
  // The screen opens on the full year; picking period 3 refetches the
  // report through that period before anything is exported.
  await expect(dialog.getByLabel("Through period")).toHaveValue("12");
  await dialog.getByLabel("Through period").selectOption("3");
  await expect.poll(() => varianceRequests).toEqual([
    `/budgets/${budget.id}/variance`,
    `/budgets/${budget.id}/variance?throughPeriod=3`,
  ]);

  // Every format button downloads from the same path shape, carrying the
  // chosen period — never the full-year default the screen opened with.
  for (const [label, format] of [["Download CSV", "csv"], ["Download Excel", "xlsx"], ["Download PDF", "pdf"]] as const) {
    const downloadPromise = page.waitForEvent("download");
    await dialog.getByRole("button", { name: label, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`budget-variance-${budget.id}.${format}`);
    const savedPath = await download.path();
    expect(savedPath).toBeTruthy();
    expect(await readFile(savedPath!, "utf8")).toContain("E2E-EP-REV");
  }
  expect(exportRequests).toEqual([
    `/budgets/${budget.id}/variance/export/csv?throughPeriod=3`,
    `/budgets/${budget.id}/variance/export/xlsx?throughPeriod=3`,
    `/budgets/${budget.id}/variance/export/pdf?throughPeriod=3`,
  ]);
});

const quotation = {
  id: "61",
  quotationCode: "QT-000061",
  orderCode: null,
  status: "SENT",
  customerId: "9",
  customerName: "E2E-EP Customer",
  warehouse: null,
  currency: { id: "1", code: "SAR" },
  quotationDate: "2026-12-01",
  validUntil: "2026-12-31",
  total: "1150.0000",
  notes: "E2E-EP delivery within two weeks",
  sentAt: "2026-12-01T08:00:00.000Z",
  confirmedAt: null,
  closedAt: null,
  cancelledAt: null,
  cancelReason: null,
  version: 2,
  lines: [
    {
      lineNumber: 1,
      inventoryItemId: "43",
      description: "E2E-EP Widget",
      quantity: "10.000000",
      unitPrice: "100.0000",
      discountAmount: "50.0000",
      netAmount: "950.0000",
      revenueAccountId: "31",
      costCenterId: null,
      taxRateId: null,
      invoicedQuantity: "0.000000",
      deliveredQuantity: "0.000000",
    },
    {
      lineNumber: 2,
      inventoryItemId: null,
      description: "E2E-EP Installation",
      quantity: "2.500000",
      unitPrice: "80.0000",
      discountAmount: "0.0000",
      netAmount: "200.0000",
      revenueAccountId: "31",
      costCenterId: null,
      taxRateId: null,
      invoicedQuantity: "0.000000",
      deliveredQuantity: "0.000000",
    },
  ],
  invoices: [],
  deliveries: [],
};

test("printing a quotation shows its sheet with the quotation data, then unmounts after printing", async ({ page }) => {
  await mockWave4Api(page, {
    permissions: [
      "sales_invoices.view",
      "sales_orders.view",
      "customers.view",
      "warehouses.view",
      "inventory_catalog.view",
      "accounts.view",
      "fiscal_periods.view",
      "currencies.view",
    ],
    modules: ["CORE_ACCOUNTING", "SALES", "INVENTORY"],
    handler: async (request, respond) => {
      const { path, method } = request;
      if (path === "/sales-invoices" && method === "GET") {
        await respond.json({ data: [], meta: listMeta(0) });
        return true;
      }
      if (path === "/fiscal-periods") {
        await respond.json({ data: [fiscalYear.periods[0]], meta: listMeta(1) });
        return true;
      }
      if (path === "/currencies") {
        await respond.json({ data: [{ id: "1", code: "SAR", nameAr: "ريال سعودي", nameEn: "Saudi Riyal", decimals: 2, isBase: true }] });
        return true;
      }
      if (path === "/sales-orders" && method === "GET") {
        await respond.json({ data: [quotation], meta: listMeta(1) });
        return true;
      }
      return false;
    },
  });

  // Headless Chromium has no print dialog to close, so window.print is
  // counted instead; the sheet itself is asserted in the DOM and under
  // print-media emulation below.
  await page.addInitScript(() => {
    const counter = window as unknown as { __e2ePrintCalls: number };
    counter.__e2ePrintCalls = 0;
    window.print = () => { counter.__e2ePrintCalls += 1; };
  });

  await page.goto("/#sales");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Quotations and sales orders", exact: true }).click();

  const quotationRow = page.locator("tbody tr").filter({ hasText: quotation.quotationCode });
  await expect(quotationRow).toContainText(quotation.customerName);
  await quotationRow.getByRole("button", { name: "Open", exact: true }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: new RegExp(quotation.quotationCode, "u") })).toBeVisible();
  const sheet = page.locator(".sales-quotation-print");
  await expect(sheet).toHaveCount(0);

  await dialog.getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __e2ePrintCalls: number }).__e2ePrintCalls)).toBe(1);
  await expect(sheet).toHaveCount(1);
  // On screen the sheet never shows; it exists only for the print dialog.
  await expect(sheet).toBeHidden();

  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  // The sheet is aria-hidden (paper only), so its heading is read directly.
  await expect(sheet.locator("h1")).toHaveText("Quotation");
  await expect(sheet).toContainText(quotation.quotationCode);
  await expect(sheet).toContainText(quotation.customerName);
  await expect(sheet).toContainText(quotation.quotationDate);
  await expect(sheet).toContainText(quotation.validUntil);
  const widgetRow = sheet.locator("tbody tr").filter({ hasText: "E2E-EP Widget" });
  // Quantities print without their six-decimal padding; money as quoted.
  await expect(widgetRow.locator("td").nth(2)).toHaveText("10");
  await expect(widgetRow.locator("td").nth(3)).toHaveText("100.00");
  await expect(widgetRow.locator("td").nth(4)).toHaveText("50.00");
  await expect(widgetRow.locator("td").nth(5)).toHaveText("950.00");
  const installationRow = sheet.locator("tbody tr").filter({ hasText: "E2E-EP Installation" });
  await expect(installationRow.locator("td").nth(2)).toHaveText("2.5");
  await expect(installationRow.locator("td").nth(5)).toHaveText("200.00");
  await expect(sheet).toContainText("Total: 1,150.00 SAR");
  await expect(sheet).toContainText(quotation.notes);

  // Closing the print dialog unmounts the sheet; the dialog stays usable.
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(sheet).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Print", exact: true })).toBeVisible();
});

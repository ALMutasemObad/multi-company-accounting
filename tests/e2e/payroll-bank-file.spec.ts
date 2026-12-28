import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 78 (Issue #114): the payroll bank transfer file (#238, ADR-111)
 * through the real UI against a mocked API. Mock bodies follow the OpenAPI
 * contract (PayrollBankFileReadiness) with no invented fields. The panel
 * shows only for a POSTED run to an owner with payroll.runs.manage; when an
 * employee has no bank account the downloads stay disabled and the missing
 * employees are named; when ready, Excel/CSV request the export endpoints.
 */
const runId = "11111111-1111-4111-8111-111111111111";
const missingEmployeeId = "22222222-2222-4222-8222-222222222222";

type Readiness = {
  runId: string; period: string; currencyCode: string; employeeCount: number;
  total: string; ready: boolean;
  missing: Array<{ employeeId: string; employeeNumber: string; nameAr: string }>;
  // ADR-112: whether the WPS wages file can be made; not exercised here.
  wps: { settingsReady: boolean; currencyIsSar: boolean; ready: boolean; issues: [] };
};

async function openPostedRun(
  page: Page,
  options: { permissions: string[]; readiness?: Readiness; readinessStatus?: number },
) {
  const run = {
    id: runId, periodStart: "2026-11-01", periodEndExclusive: "2026-12-01",
    status: "POSTED", version: 4, employeeCount: 2, makerUserId: "other", approvedByUserId: null,
  };
  const seen: string[] = [];
  await mockWave4Api(page, {
    permissions: options.permissions,
    modules: ["CORE_ACCOUNTING", "PAYROLL"],
    handler: async ({ path, method }, respond) => {
      if (!path.startsWith("/payroll/")) return false;
      seen.push(`${method} ${path}`);
      if (path === "/payroll/capabilities") {
        await respond.json({ canReadPrivate: true, currencyCode: "SAR", currencyDecimals: 2 });
      } else if (path === "/payroll/agreements") {
        await respond.json({ data: [], meta: listMeta(0) });
      } else if (path === "/payroll/wps-settings") {
        await respond.json({ data: null });
      } else if (path === "/payroll/bank-accounts") {
        await respond.json({ data: [] });
      } else if (path === "/payroll/runs") {
        await respond.json({ data: [run], meta: listMeta(1) });
      } else if (path === `/payroll/runs/${runId}/bank-file`) {
        if (options.readinessStatus) {
          await respond.json({ code: "BUSINESS_RULE_VIOLATION", reason: "PAYROLL_BANK_FILE_NOT_READY" }, options.readinessStatus);
        } else {
          await respond.json(options.readiness);
        }
      } else {
        await respond.json({
          run, financial: { accrual: null, payment: null }, adjustments: [],
          details: {
            schemaVersion: 2, currencyCode: "SAR", grossEarnings: "9000.00",
            expenseReductions: "0.00", withholdings: "0.00", totalDeductions: "0.00",
            netPayable: "9000.00",
            employees: [{
              employeeId: missingEmployeeId, employeeNumber: "EMP-2", nameAr: "خالد",
              agreementId: "a2", agreementVersion: 1, basicSalary: "9000.00",
              fixedAllowance: null, fixedDeduction: null, adjustments: [],
              grossEarnings: "9000.00", totalDeductions: "0.00", netPayable: "9000.00",
            }],
          },
        });
      }
      return true;
    },
  });
  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  return seen;
}

const ready: Readiness = {
  runId, period: "2026-11", currencyCode: "SAR", employeeCount: 2,
  total: "9000.00", ready: true, missing: [],
  wps: { settingsReady: false, currencyIsSar: true, ready: false, issues: [] },
};

test("downloads Excel and CSV bank files for a ready posted run", async ({ page }) => {
  await openPostedRun(page, {
    permissions: ["payroll.view", "payroll.runs.manage", "payroll.agreements.manage"],
    readiness: ready,
  });
  const exportsSeen: string[] = [];
  await page.route("**/api/v1/payroll/runs/*/bank-file/export/*", async (route) => {
    const url = new URL(route.request().url());
    exportsSeen.push(url.pathname.replace(/^\/api\/v1/u, ""));
    const format = url.pathname.split("/").at(-1);
    await route.fulfill({
      status: 200,
      contentType: format === "csv"
        ? "text/csv; charset=utf-8"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": `attachment; filename="payroll-bank-transfer-2026-11.${format}"` },
      body: "employeeNumber,beneficiaryName,iban,bankCode,amount,currency,reference\n",
    });
  });
  const panel = page.locator(".payroll-bank-file");
  await expect(panel.getByRole("heading", { name: "Salary bank transfer file" })).toBeVisible();
  await expect(panel).toContainText("2 employees");
  await expect(panel).toContainText("9,000.00");

  const csvDownload = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download CSV" }).click();
  expect((await csvDownload).suggestedFilename()).toBe("payroll-bank-transfer-2026-11.csv");

  const xlsxDownload = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download Excel" }).click();
  expect((await xlsxDownload).suggestedFilename()).toBe("payroll-bank-transfer-2026-11.xlsx");

  expect(exportsSeen).toEqual([
    `/payroll/runs/${runId}/bank-file/export/csv`,
    `/payroll/runs/${runId}/bank-file/export/xlsx`,
  ]);
});

test("names employees without a bank account and keeps downloads disabled", async ({ page }) => {
  await openPostedRun(page, {
    permissions: ["payroll.view", "payroll.runs.manage", "payroll.agreements.manage"],
    readiness: {
      ...ready, employeeCount: 1, ready: false,
      missing: [{ employeeId: missingEmployeeId, employeeNumber: "EMP-2", nameAr: "خالد" }],
    },
  });
  const panel = page.locator(".payroll-bank-file");
  await expect(panel).toContainText("Add a bank account for these employees before downloading the file:");
  await expect(panel).toContainText("EMP-2 — خالد");
  await expect(panel.getByRole("button", { name: "Download CSV" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Download Excel" })).toBeDisabled();
});

test("shows a translated error with retry when readiness fails", async ({ page }) => {
  await openPostedRun(page, {
    permissions: ["payroll.view", "payroll.runs.manage", "payroll.agreements.manage"],
    readinessStatus: 422,
  });
  const panel = page.locator(".payroll-bank-file");
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Download CSV" })).toHaveCount(0);
});

test("hides the bank file without payroll.runs.manage", async ({ page }) => {
  const seen = await openPostedRun(page, { permissions: ["payroll.view"], readiness: ready });
  await expect(page.locator(".payroll-bank-file")).toHaveCount(0);
  expect(seen.some((entry) => entry.includes("bank-file"))).toBe(false);
});

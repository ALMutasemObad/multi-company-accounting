import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Payslips printed from an approved payroll run (ADR-090 snapshot), through the
 * real UI with a mocked API. Printing reads data already on the page, so it
 * must send no request.
 */
const runId = "11111111-1111-4111-8111-111111111111";
const employees = [
  { employeeId: "e1", employeeNumber: "EMP-1", nameAr: "سارة", agreementId: "a1", agreementVersion: 1, basicSalary: "5000.00", fixedAllowance: "500.00",
    fixedDeduction: "400.00", adjustments: [{ category: "BONUS", kind: "EARNING", amount: "250.00", note: "Owner only note" }],
    grossEarnings: "5750.00", totalDeductions: "400.00", netPayable: "5350.00" },
  { employeeId: "e2", employeeNumber: "EMP-2", nameAr: "خالد", agreementId: "a2", agreementVersion: 1, basicSalary: "4000.00", fixedAllowance: null,
    fixedDeduction: null, adjustments: [], grossEarnings: "4000.00", totalDeductions: "0.00", netPayable: "4000.00" },
];

async function openRun(page: Page, status: "AWAITING_APPROVAL" | "APPROVED") {
  const run = { id: runId, periodStart: "2026-11-01", periodEndExclusive: "2026-12-01", status, version: 3, employeeCount: 2, makerUserId: "other", approvedByUserId: null };
  const seen: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { prints: string[] }).prints = [];
    window.print = () => {
      (window as unknown as { prints: string[] }).prints.push(document.querySelector(".payslip-print")?.textContent ?? "");
    };
  });
  await mockWave4Api(page, {
    permissions: ["payroll.view"],
    modules: ["CORE_ACCOUNTING", "PAYROLL"],
    handler: async ({ path, method }, respond) => {
      if (!path.startsWith("/payroll/")) return false;
      seen.push(`${method} ${path}`);
      if (path === "/payroll/capabilities") await respond.json({ canReadPrivate: true, currencyCode: "SAR", currencyDecimals: 2 });
      else if (path === "/payroll/agreements") await respond.json({ data: [], meta: listMeta(0) });
      else if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
      else await respond.json({ run, financial: { accrual: null, payment: null }, adjustments: [], details: { schemaVersion: 2, currencyCode: "SAR",
        grossEarnings: "9750.00", expenseReductions: "0.00", withholdings: "400.00", totalDeductions: "400.00", netPayable: "9350.00", employees } });
      return true;
    },
  });
  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "EMP-1" })).toBeVisible();
  return seen;
}
const prints = (page: Page) => page.evaluate(() => (window as unknown as { prints: string[] }).prints);

test("prints one employee's payslip without colleagues or owner notes, then all payslips", async ({ page }) => {
  const seen = await openRun(page, "APPROVED");
  const before = seen.length;
  await page.getByRole("button", { name: "Print payslip — سارة", exact: true }).click();
  await expect.poll(async () => (await prints(page)).length).toBe(1);
  const [single] = await prints(page);
  expect(single).toContain("EMP-1");
  expect(single).toContain("5,350.00");
  expect(single).toContain("Bonus");
  expect(single).not.toContain("EMP-2");
  expect(single).not.toContain("Owner only note");
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator(".payslip-print")).toHaveCount(0);

  await page.getByRole("button", { name: "Print all payslips", exact: true }).click();
  await expect.poll(async () => (await prints(page)).length).toBe(2);
  await expect(page.locator(".payslip-print article")).toHaveCount(2);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.getByRole("button", { name: "Print all payslips", exact: true })).toBeEnabled();
  expect(seen.length).toBe(before);
});

test("offers no payslip before the run is approved", async ({ page }) => {
  await openRun(page, "AWAITING_APPROVAL");
  await expect(page.getByRole("button", { name: /payslip/iu })).toHaveCount(0);
});

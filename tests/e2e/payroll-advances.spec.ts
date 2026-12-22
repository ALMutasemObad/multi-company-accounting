import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/** ADR-109: the owner pulls open advance installments into a draft payroll run, through the real UI with a mocked API. */
const runId = "11111111-1111-4111-8111-111111111111";
const employeeId = "22222222-2222-4222-8222-222222222222";
const advanceId = "33333333-3333-4333-8333-333333333333";

test("adds open advance installments to a run once and saves them linked to their advance", async ({ page }) => {
  const run = { id: runId, periodStart: "2026-11-01", periodEndExclusive: "2026-12-01", status: "DRAFT", version: 0, employeeCount: 0, makerUserId: "other", approvedByUserId: null };
  let adjustments: Array<Record<string, unknown>> = [];
  const saved: unknown[] = [];
  await mockWave4Api(page, {
    permissions: ["payroll.view", "payroll.runs.manage"],
    modules: ["CORE_ACCOUNTING", "PAYROLL"],
    handler: async ({ path, method, body }, respond) => {
      if (!path.startsWith("/payroll/")) return false;
      if (path === "/payroll/capabilities") await respond.json({ canReadPrivate: true, currencyCode: "SAR", currencyDecimals: 2 });
      else if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
      else if (path.endsWith("/open-advances")) await respond.json({ data: [{ advanceId, employeeId, employeeNumber: "EMP-1", nameAr: "سارة", purpose: "Rent support",
        dueOn: null, outstandingAmount: "1000.00", availableAmount: "1000.00", suggestedAmount: "300.00" }] });
      else if (path.endsWith("/adjustments") && method === "POST") {
        saved.push(body);
        adjustments = (body as { adjustments: Array<Record<string, unknown>> }).adjustments.map((row) => ({ id: advanceId, employeeNumber: "EMP-1", nameAr: "سارة", note: null, ...row }));
        run.version = 1;
        await respond.json({ id: runId, version: 1 });
      } else if (path === `/payroll/runs/${runId}`) await respond.json({ run, financial: { accrual: null, payment: null }, adjustments, details: null });
      else await respond.json({ data: [], meta: listMeta(0) });
      return true;
    },
  });
  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  const add = page.getByRole("button", { name: "Add advance installments", exact: true });
  await add.click();
  const line = page.getByRole("group", { name: "One-off earnings and deductions 1" });
  await expect(line.getByLabel("Amount")).toHaveValue("300.00");
  // The line stays tied to its advance: only the amount and note can change.
  await expect(line.getByRole("combobox", { name: "Employee" })).toBeDisabled();
  await expect(line.getByRole("combobox", { name: "Employee" })).toContainText("EMP-1 — سارة");
  await expect(line.getByRole("combobox").nth(1)).toBeDisabled();
  await add.click();
  await expect(page.getByText("This run's employees have no other open advances.")).toBeVisible();
  await line.getByLabel("Amount").fill("250.00");
  await page.getByRole("button", { name: "Save adjustments", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toEqual({ expectedVersion: 0, adjustments: [{ employeeId, category: "ADVANCE_RECOVERY", amount: "250.00", note: "Rent support", advanceId }] });
  await expect(line.getByLabel("Amount")).toHaveValue("250.00");
  await expect(page.getByRole("button", { name: "Save adjustments", exact: true })).toBeDisabled();
});

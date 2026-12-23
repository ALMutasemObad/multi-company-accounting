import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-074 annual budgets and budget versus actual, through the real UI with
 * a mocked API whose state lives only in this test. The mock budget,
 * detail, and variance report carry every field of their contracts. A
 * budget creates no entries; the only writes are the budget commands.
 */
const permissions = [
  "budgets.view",
  "budgets.manage",
  "budgets.approve",
  "fiscal_periods.view",
  "accounts.view",
  "branches.view",
];

const periods = [
  { id: "11", fiscalYearId: "1", periodNumber: 1, name: "E2E-B Period 1", startDate: "2026-01-01", endDate: "2026-06-30", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 },
  { id: "12", fiscalYearId: "1", periodNumber: 2, name: "E2E-B Period 2", startDate: "2026-07-01", endDate: "2026-12-31", status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0 },
];
const year = { id: "1", name: "E2E-B 2026", startDate: "2026-01-01", endDate: "2026-12-31", status: "OPEN", periods };
const revenue = { id: "31", code: "E2E-B-REV", nameAr: "إيراد الاختبار", nameEn: "E2E-B Revenue", allowsPosting: true, isActive: true };
const expense = { id: "32", code: "E2E-B-EXP", nameAr: "مصروف الاختبار", nameEn: "E2E-B Expense", allowsPosting: true, isActive: true };
const accounts = [revenue, expense];

type BudgetLine = { accountId: string; fiscalPeriodId: string; amount: string };

test("creates an annual budget, saves period amounts, approves and reopens it, reads variance, and survives a version conflict (ADR-074)", async ({ page }) => {
  let created = false;
  let status: "DRAFT" | "APPROVED" = "DRAFT";
  let version = 1;
  let lines: BudgetLine[] = [];
  const commands: Array<{ action: string; body: Record<string, unknown> }> = [];
  const lineSaves: Array<Record<string, unknown>> = [];
  let createBody: Record<string, unknown> | null = null;
  let conflictNextSave = false;

  const budget = () => ({
    id: "71",
    fiscalYearId: year.id,
    fiscalYearName: year.name,
    branchId: null,
    branch: null,
    name: "E2E-B Budget",
    status,
    notes: null,
    lineCount: lines.length,
    version,
    createdBy: "1",
    createdAt: "2026-12-01T08:00:00.000Z",
    approvedBy: status === "APPROVED" ? "1" : null,
    approvedAt: status === "APPROVED" ? "2026-12-02T08:00:00.000Z" : null,
  });

  const detail = () => ({
    ...budget(),
    lines: lines.map((line) => {
      const account = accounts.find((candidate) => candidate.id === line.accountId)!;
      const period = periods.find((candidate) => candidate.id === line.fiscalPeriodId)!;
      return {
        accountId: line.accountId,
        accountCode: account.code,
        accountNameAr: account.nameAr,
        accountNameEn: account.nameEn,
        fiscalPeriodId: line.fiscalPeriodId,
        periodNumber: period.periodNumber,
        amount: Number(line.amount).toFixed(4),
      };
    }),
  });

  const figures = (budgetAmount: number, actual: number, favourable: boolean) => ({
    budget: budgetAmount.toFixed(4),
    actual: actual.toFixed(4),
    variance: (actual - budgetAmount).toFixed(4),
    variancePercent: (((actual - budgetAmount) / budgetAmount) * 100).toFixed(2),
    favourable,
  });

  const variance = () => ({
    budget: budget(),
    throughPeriod: 2,
    periods: periods.map((period) => ({
      fiscalPeriodId: period.id,
      periodNumber: period.periodNumber,
      name: period.name,
      startDate: period.startDate,
      endDate: period.endDate,
    })),
    accounts: [
      {
        ...figures(2200, 2420, true),
        accountId: revenue.id,
        accountCode: revenue.code,
        accountNameAr: revenue.nameAr,
        accountNameEn: revenue.nameEn,
        accountClass: "REVENUE",
        periods: [
          { periodNumber: 1, budget: "1000.0000", actual: "1100.0000" },
          { periodNumber: 2, budget: "1200.0000", actual: "1320.0000" },
        ],
      },
      {
        ...figures(850, 935, false),
        accountId: expense.id,
        accountCode: expense.code,
        accountNameAr: expense.nameAr,
        accountNameEn: expense.nameEn,
        accountClass: "EXPENSE",
        periods: [
          { periodNumber: 1, budget: "400.0000", actual: "440.0000" },
          { periodNumber: 2, budget: "450.0000", actual: "495.0000" },
        ],
      },
    ],
    totals: {
      revenue: figures(2200, 2420, true),
      expense: figures(850, 935, false),
      netIncome: figures(1350, 1485, true),
    },
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/fiscal-years") { await respond.json({ data: [year], meta: listMeta(1) }); return true; }
      if (path === "/branches") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/accounts") { await respond.json({ data: accounts, meta: listMeta(accounts.length) }); return true; }
      if (path === "/budgets" && method === "GET") {
        await respond.json({ data: created ? [budget()] : [] });
        return true;
      }
      if (path === "/budgets" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(budget(), 201);
        return true;
      }
      if (path === "/budgets/71" && method === "GET") { await respond.json(detail()); return true; }
      if (path === "/budgets/71/lines" && method === "PUT") {
        lineSaves.push(body);
        if (conflictNextSave) {
          conflictNextSave = false;
          await respond.json({ status: 409, code: "VERSION_CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        lines = (body.lines as BudgetLine[] | undefined) ?? [];
        version += 1;
        await respond.json(detail());
        return true;
      }
      if (path === "/budgets/71/variance" && method === "GET") { await respond.json(variance()); return true; }
      const commandMatch = /^\/budgets\/71\/(approve|reopen)$/u.exec(path);
      if (commandMatch && method === "POST") {
        commands.push({ action: commandMatch[1]!, body });
        status = commandMatch[1] === "approve" ? "APPROVED" : "DRAFT";
        version += 1;
        await respond.json(budget());
        return true;
      }
      return false;
    },
  });

  // ADR-131: the question is asked in the in-app dialog; a native browser dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#fiscal");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await page.getByRole("tab", { name: "Budgets", exact: true }).click();
  await expect(page.getByText("No budgets for this year")).toBeVisible();
  await page.getByRole("button", { name: "New budget" }).first().click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Budget name").fill("E2E-B Budget");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  expect(createBody).toEqual({ fiscalYearId: year.id, branchId: null, name: "E2E-B Budget", notes: null });

  // Creating opens the amounts editor: one revenue and one expense account,
  // an amount for each period, saved with the budget's version.
  await expect(dialog.getByRole("heading", { name: "Budget amounts: E2E-B Budget" })).toBeVisible();
  const addAccount = dialog.getByLabel("Choose a revenue or expense account");
  await addAccount.selectOption(revenue.id);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.getByLabel("E2E-B-REV — E2E-B Revenue E2E-B Period 1").fill("1000");
  await dialog.getByLabel("E2E-B-REV — E2E-B Revenue E2E-B Period 2").fill("1200");
  await addAccount.selectOption(expense.id);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.getByLabel("E2E-B-EXP — E2E-B Expense E2E-B Period 1").fill("400");
  await dialog.getByLabel("E2E-B-EXP — E2E-B Expense E2E-B Period 2").fill("450");
  await dialog.getByRole("button", { name: "Save amounts" }).click();

  const budgetRow = page.locator("tbody tr").filter({ hasText: "E2E-B Budget" });
  await expect(budgetRow).toContainText("Draft");
  await expect(budgetRow).toContainText("4");
  expect(lineSaves).toEqual([{
    version: 1,
    lines: [
      { accountId: revenue.id, fiscalPeriodId: "11", amount: "1000" },
      { accountId: revenue.id, fiscalPeriodId: "12", amount: "1200" },
      { accountId: expense.id, fiscalPeriodId: "11", amount: "400" },
      { accountId: expense.id, fiscalPeriodId: "12", amount: "450" },
    ],
  }]);

  // Approving hides editing and shows the approved status; reopening with a
  // reason brings editing back. Each command sends the current version.
  await budgetRow.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(budgetRow).toContainText("Approved");
  await expect(budgetRow.getByRole("button", { name: "Edit amounts" })).toHaveCount(0);
  await budgetRow.getByRole("button", { name: "Reopen", exact: true }).click();
  const reopenQuestion = page.getByRole("dialog", { name: "Reopen budget E2E-B Budget" });
  await expect(reopenQuestion).toBeVisible();
  await reopenQuestion.getByLabel("Reason").fill("E2E-B reopened for correction");
  await reopenQuestion.getByRole("button", { name: "Reopen budget", exact: true }).click();
  await expect(budgetRow).toContainText("Draft");
  expect(nativeDialogs).toEqual([]);
  await expect(budgetRow.getByRole("button", { name: "Edit amounts" })).toBeVisible();
  expect(commands).toEqual([
    { action: "approve", body: { version: 2 } },
    { action: "reopen", body: { version: 3, reason: "E2E-B reopened for correction" } },
  ]);

  // Budget versus actual: the difference and its percent per account, with
  // extra revenue in the company's favour and extra expense against it.
  await budgetRow.getByRole("button", { name: "Budget vs actual" }).click();
  await expect(dialog.getByRole("heading", { name: "Budget vs actual: E2E-B Budget" })).toBeVisible();
  const revenueRow = dialog.locator("tbody tr").filter({ hasText: "E2E-B Revenue" });
  await expect(revenueRow.locator("td").nth(1)).toHaveText("2200.0000");
  await expect(revenueRow.locator("td").nth(2)).toHaveText("2420.0000");
  await expect(revenueRow.locator("td").nth(3)).toHaveText("220.0000");
  await expect(revenueRow.locator("td").nth(3)).toHaveClass(/positive-text/u);
  await expect(revenueRow.locator("td").nth(4)).toHaveText("10.00%");
  const expenseRow = dialog.locator("tbody tr").filter({ hasText: "E2E-B Expense" });
  await expect(expenseRow.locator("td").nth(3)).toHaveText("85.0000");
  await expect(expenseRow.locator("td").nth(3)).toHaveClass(/negative-text/u);
  await expect(expenseRow.locator("td").nth(4)).toHaveText("10.00%");
  const netRow = dialog.locator("tbody tr").filter({ hasText: "Net income" });
  await expect(netRow.locator("td").nth(3)).toHaveText("135.0000");
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();

  // A 409 VERSION_CONFLICT shows the conflict message and keeps what the
  // user typed, so saving again sends the same amounts.
  conflictNextSave = true;
  await budgetRow.getByRole("button", { name: "Edit amounts" }).click();
  await expect(dialog.getByRole("heading", { name: "Budget amounts: E2E-B Budget" })).toBeVisible();
  const revenueFirstPeriod = dialog.getByLabel("E2E-B-REV — E2E-B Revenue E2E-B Period 1");
  await expect(revenueFirstPeriod).toHaveValue("1000.0000");
  await revenueFirstPeriod.fill("1100");
  await dialog.getByRole("button", { name: "Save amounts" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Another user changed this record. Refresh and try again.");
  await expect(revenueFirstPeriod).toHaveValue("1100");
  await dialog.getByRole("button", { name: "Save amounts" }).click();
  await expect(budgetRow).toContainText("Draft");
  expect(lineSaves).toHaveLength(3);
  expect(lineSaves[2]).toEqual(lineSaves[1]);
  expect(lineSaves[1]).toMatchObject({
    version: 4,
    lines: expect.arrayContaining([{ accountId: revenue.id, fiscalPeriodId: "11", amount: "1100" }]),
  });
});

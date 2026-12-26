import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 132 (#313): closing a fiscal period and reopening it, through the
 * real UI with a mocked API whose state lives only in this test. The mock
 * year, periods, readiness, and close runs carry the FiscalYear,
 * FiscalPeriod, FinancialCloseReadiness, and FinancialCloseRun contract
 * fields (openapi.yaml). The January run is already REVIEWED (the checker
 * decision itself belongs to the approvals spec); February shows the
 * blocked -> start -> refresh -> submit-for-approval path and stops at
 * Awaiting approval, where no finalize action may appear.
 * Existing coverage: budgets.spec reopens a budget and the visual audits
 * render the close workspace read-only; no spec closed or reopened a period.
 */
const permissions = [
  "fiscal_periods.view",
  "fiscal_periods.manage",
  "fiscal_periods.close",
  "fiscal_periods.reopen",
];

const checklistCodes = [
  "EARLIER_PERIODS_CLOSED",
  "NO_DRAFT_DOCUMENTS",
  "LEDGER_BALANCED",
  "SUBLEDGERS_RECONCILED",
  "BANK_RECONCILIATION_COMPLETE",
  "INVENTORY_READY",
  "EXCHANGE_RATES_AVAILABLE",
  "RETAINED_EARNINGS_READY",
] as const;

test("closes a reviewed period, reopens it with a reason, and submits a blocked period only after its checks pass", async ({ page }) => {
  let januaryStatus: "OPEN" | "CLOSED" | "REOPENED" = "OPEN";
  let januaryVersion = 3;
  let reopenReason: string | null = null;
  let februaryBlocked = true;
  let februaryRunStatus: "PREPARING" | "AWAITING_APPROVAL" | null = null;
  let februaryRunVersion = 0;
  const bodies: Record<string, Record<string, unknown>> = {};
  const keys: Record<string, string | undefined> = {};
  const mutations: string[] = [];

  const period = (id: string, number: number, name: string, status: string, version: number) => ({
    id,
    fiscalYearId: "1",
    periodNumber: number,
    name,
    startDate: `2026-0${number}-01`,
    endDate: `2026-0${number}-28`,
    status,
    closedAt: status === "CLOSED" ? "2026-02-01T08:00:00.000Z" : null,
    reopenedAt: status === "REOPENED" ? "2026-02-02T08:00:00.000Z" : null,
    reopenReason: id === "11" ? reopenReason : null,
    version,
  });
  const january = () => period("11", 1, "E2E-FP January", januaryStatus, januaryVersion);
  const february = () => period("12", 2, "E2E-FP February", "OPEN", 0);
  const year = () => ({
    id: "1",
    name: "E2E-FP 2026",
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    status: "OPEN",
    periods: [january(), february()],
  });
  const readiness = (periodId: string, periodVersion: number, blocked: boolean) => ({
    periodId,
    periodVersion,
    isYearEnd: false,
    ready: !blocked,
    checkedAt: "2026-02-01T08:00:00.000Z",
    items: checklistCodes.map((code) => ({
      code,
      status: blocked && code === "NO_DRAFT_DOCUMENTS" ? "BLOCKED" : "PASS",
      count: blocked && code === "NO_DRAFT_DOCUMENTS" ? 2 : 0,
      details: [],
    })),
  });
  const run = (id: string, periodId: string, status: string, version: number, blocked: boolean) => ({
    id,
    periodId,
    cycle: 1,
    status,
    checklist: readiness(periodId, periodId === "11" ? januaryVersion : 0, blocked),
    checklistHashSha256: "a".repeat(64),
    closePack: status === "REVIEWED" ? { sealed: true } : null,
    closePackHashSha256: status === "REVIEWED" ? "b".repeat(64) : null,
    closeDocumentId: null,
    startedById: "1",
    reviewedById: status === "REVIEWED" ? "2" : null,
    reviewedAt: status === "REVIEWED" ? "2026-02-01T09:00:00.000Z" : null,
    returnedById: null,
    returnedAt: null,
    returnReason: null,
    closedById: null,
    closedAt: null,
    version,
    createdAt: "2026-02-01T08:00:00.000Z",
    updatedAt: "2026-02-01T08:00:00.000Z",
  });
  const januaryRun = () => run("71", "11", "REVIEWED", 2, false);
  const februaryRun = () => run("72", "12", februaryRunStatus ?? "PREPARING", februaryRunVersion, februaryBlocked);

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/fiscal-years" && method === "GET") {
        await respond.json({ data: [year()], meta: listMeta(1) });
        return true;
      }
      if (path === "/fiscal-periods/11/close-readiness") {
        await respond.json(readiness("11", januaryVersion, false));
        return true;
      }
      if (path === "/fiscal-periods/11/close-run" && method === "GET") {
        await respond.json({ run: januaryRun() });
        return true;
      }
      if (path === "/fiscal-periods/11/close" && method === "POST") {
        bodies.close = body;
        keys.close = headers["idempotency-key"];
        januaryStatus = "CLOSED";
        januaryVersion = 4;
        await respond.json({ period: january(), requestId: "e2e-fp-close", closeRun: januaryRun() });
        return true;
      }
      if (path === "/fiscal-periods/11/reopen" && method === "POST") {
        bodies.reopen = body;
        keys.reopen = headers["idempotency-key"];
        januaryStatus = "REOPENED";
        januaryVersion = 5;
        reopenReason = String(body.reason);
        await respond.json({ period: january(), requestId: "e2e-fp-reopen" });
        return true;
      }
      if (path === "/fiscal-periods/12/close-readiness") {
        await respond.json(readiness("12", 0, februaryBlocked));
        return true;
      }
      if (path === "/fiscal-periods/12/close-run" && method === "GET") {
        await respond.json({ run: februaryRunStatus ? februaryRun() : null });
        return true;
      }
      if (path === "/fiscal-periods/12/close-run" && method === "POST") {
        bodies.startRun = body;
        keys.startRun = headers["idempotency-key"];
        februaryRunStatus = "PREPARING";
        februaryRunVersion = 0;
        await respond.json({ run: februaryRun() }, 201);
        return true;
      }
      if (path === "/financial-close-runs/72/refresh" && method === "POST") {
        bodies.refreshRun = body;
        keys.refreshRun = headers["idempotency-key"];
        februaryBlocked = false;
        februaryRunVersion = 1;
        await respond.json({ run: februaryRun() });
        return true;
      }
      if (path === "/approval-requests" && method === "POST") {
        bodies.approval = body;
        keys.approval = headers["idempotency-key"];
        februaryRunStatus = "AWAITING_APPROVAL";
        februaryRunVersion = 2;
        await respond.json({ id: "91" }, 201);
        return true;
      }
      return false;
    },
  });

  await page.goto("/#fiscal");
  await expect(page.getByRole("heading", { name: "Fiscal years and periods" })).toBeVisible();
  const januaryRow = page.locator("tbody tr").filter({ hasText: "E2E-FP January" });
  const februaryRow = page.locator("tbody tr").filter({ hasText: "E2E-FP February" });
  await expect(januaryRow).toContainText("Open");

  // January is reviewed and sealed: finalize after the confirmation dialog.
  await januaryRow.getByRole("button", { name: "Close", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Financial close workspace — E2E-FP January" })).toBeVisible();
  await expect(dialog.getByText("The period is ready for review")).toBeVisible();
  await expect(dialog.getByText("Reviewed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("The close pack is sealed and integrity-protected.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close period", exact: true }).click();
  const closeQuestion = page.getByRole("dialog", { name: "Close period E2E-FP January" });
  await expect(closeQuestion).toBeVisible();
  await closeQuestion.getByRole("button", { name: "Close period", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(januaryRow).toContainText("Closed");
  expect(bodies.close).toEqual({ version: 3, closeRunId: "71", closeRunVersion: 2 });
  expect(keys.close).toBeTruthy();

  // Reopening needs a reason of at least ten characters and keeps it visible.
  await januaryRow.getByRole("button", { name: "Reopen", exact: true }).click();
  const reopenQuestion = page.getByRole("dialog", { name: "Reopen period E2E-FP January" });
  await expect(reopenQuestion).toBeVisible();
  await reopenQuestion.getByLabel("Reason").fill("E2E-FP correction needed");
  await reopenQuestion.getByRole("button", { name: "Reopen period", exact: true }).click();
  await expect(januaryRow).toContainText("Reopened");
  await expect(januaryRow).toContainText("E2E-FP correction needed");
  await expect(januaryRow.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  expect(bodies.reopen).toEqual({ version: 4, reason: "E2E-FP correction needed" });
  expect(keys.reopen).toBeTruthy();

  // February is blocked by two draft documents: it can start a cycle but
  // cannot be submitted until a refresh shows every check passing.
  await februaryRow.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Financial close workspace — E2E-FP February" })).toBeVisible();
  await expect(dialog.getByText("Some items must be resolved before review")).toBeVisible();
  await expect(dialog.getByText("Items to resolve: 2")).toBeVisible();
  await dialog.getByRole("button", { name: "Start close cycle", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Submit for approval", exact: true })).toBeDisabled();
  expect(bodies.startRun).toEqual({ version: 0 });
  expect(keys.startRun).toBeTruthy();
  await dialog.getByRole("button", { name: "Run checks again", exact: true }).click();
  await expect(dialog.getByText("The period is ready for review")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Submit for approval", exact: true })).toBeEnabled();
  expect(bodies.refreshRun).toEqual({ version: 0 });
  expect(keys.refreshRun).toBeTruthy();
  await dialog.getByRole("button", { name: "Submit for approval", exact: true }).click();
  await expect(dialog.getByText("Awaiting approval", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close period", exact: true })).toHaveCount(0);
  expect(bodies.approval).toEqual({
    subjectType: "FINANCIAL_CLOSE_RUN",
    subjectId: "72",
    subjectVersion: 1,
  });
  expect(keys.approval).toBeTruthy();
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(februaryRow).toContainText("Open");

  expect(mutations).toEqual([
    "POST /fiscal-periods/11/close",
    "POST /fiscal-periods/11/reopen",
    "POST /fiscal-periods/12/close-run",
    "POST /financial-close-runs/72/refresh",
    "POST /approval-requests",
  ]);
});

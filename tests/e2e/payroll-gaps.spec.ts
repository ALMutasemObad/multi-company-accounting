import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api, type MockHandler } from "./wave4-api-mock.js";

/**
 * Task 72: PayrollPage actions the existing payroll specs do not cover,
 * through the real UI with a mocked API. The bank/payment-voucher file flow
 * is deliberately out of scope here and is not exercised at all.
 */
const runId = "11111111-1111-4111-8111-111111111111";
const otherRunId = "44444444-4444-4444-8444-444444444444";
const employeeId = "22222222-2222-4222-8222-222222222222";
const secondEmployeeId = "55555555-5555-4555-8555-555555555555";
const me = "1"; // auth-me-mock user id

type Write = { path: string; body: Record<string, unknown> };

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: runId, periodStart: "2026-11-01", periodEndExclusive: "2026-12-01",
    status: "DRAFT", version: 0, employeeCount: 1, makerUserId: "other", approvedByUserId: null,
    ...overrides,
  };
}

async function mockPayroll(page: Page, permissions: string[], handler: MockHandler) {
  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "PAYROLL", "APPROVALS"],
    handler: async (request, respond) => {
      if (request.path === "/payroll/capabilities" && request.method === "GET") {
        await respond.json({ canReadPrivate: true, currencyCode: "SAR", currencyDecimals: 2 });
        return true;
      }
      return handler(request, respond);
    },
  });
}

const pageMeta = (page: number) => ({ page, pageSize: 10, total: 11, totalPages: 2 });

test("agreement form searches employees, rejects invalid input, saves fixed deduction and end date, and closes", async ({ page }) => {
  const writes: Write[] = [];
  const searches: string[] = [];
  const agreementPages: string[] = [];
  const employees = [
    { id: employeeId, employeeNumber: "EMP-1", nameAr: "سارة" },
    { id: secondEmployeeId, employeeNumber: "EMP-2", nameAr: "خالد" },
  ];
  await mockPayroll(page, ["payroll.view", "payroll.agreements.manage"], async ({ path, method, url, body }, respond) => {
    if (path === "/payroll/agreements" && method === "GET") {
      const requested = url.searchParams.get("page") ?? "1";
      agreementPages.push(requested);
      const row = requested === "2"
        ? { id: "a9", employeeId: "e9", employeeNumber: "EMP-9", nameAr: "نورة", startsOn: "2026-03-01", endsBefore: null, version: 1, basicSalary: "4000.00", fixedAllowance: null, fixedDeduction: null }
        : { id: "a1", employeeId, employeeNumber: "EMP-1", nameAr: "سارة", startsOn: "2026-01-01", endsBefore: "2027-01-01", version: 2, basicSalary: "5000.00", fixedAllowance: null, fixedDeduction: null };
      await respond.json({ data: [row], meta: pageMeta(Number(requested)) });
    } else if (path === "/payroll/agreements" && method === "POST") {
      writes.push({ path, body });
      await respond.json({ id: "a2" });
    } else if (path === "/payroll/employees") {
      const search = url.searchParams.get("search") ?? "";
      searches.push(search);
      await respond.json({ data: search ? employees.filter((row) => row.nameAr.includes(search)) : employees });
    } else if (path === "/payroll/runs") {
      await respond.json({ data: [], meta: listMeta(0) });
    } else return false;
    return true;
  });

  await page.goto("/#payroll");
  await expect(page.getByRole("heading", { name: "Payroll", exact: true })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "EMP-1" })).toBeVisible();

  // The end date cannot be the current exclusive end itself.
  const saveEnd = page.getByRole("button", { name: "Save end date", exact: true });
  await expect(saveEnd).toBeDisabled();
  await page.getByLabel("Ends before (date excluded)", { exact: true }).fill("2026-12-01");
  await expect(saveEnd).toBeEnabled();

  // With agreements already listed, the form opens from the card header.
  await page.getByRole("button", { name: "Add salary agreement", exact: true }).click();
  await page.getByLabel("Search employees", { exact: true }).fill("خالد");
  await expect.poll(() => searches).toContain("خالد");
  const employeeSelect = page.getByRole("combobox", { name: /^Employee/ });
  await employeeSelect.selectOption({ label: "EMP-2 — خالد" });
  // The chosen employee stays selected even when a new search excludes them.
  await page.getByLabel("Search employees", { exact: true }).fill("سارة");
  await expect.poll(() => searches).toContain("سارة");
  await expect(employeeSelect).toHaveValue(secondEmployeeId);
  await page.getByLabel("Effective from", { exact: true }).fill("2026-02-01");
  await page.getByLabel("Ends before (optional)", { exact: true }).fill("2027-02-01");
  await page.getByLabel("Basic salary (SAR)").fill("6000.123");
  await page.getByRole("button", { name: "Save agreement", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Check dates, amounts and currency precision.");
  expect(writes).toEqual([]);

  await page.getByLabel("Basic salary (SAR)").fill("6000.00");
  await page.getByLabel("Fixed monthly deduction (optional)", { exact: true }).fill("250.50");
  await page.getByRole("button", { name: "Save agreement", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({
    path: "/payroll/agreements",
    body: { employeeId: secondEmployeeId, startsOn: "2026-02-01", endsBefore: "2027-02-01", basicSalary: "6000.00", fixedDeduction: "250.50" },
  });

  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Add salary agreement", exact: true })).toHaveCount(0);

  const agreements = page.locator('section[aria-labelledby="payroll-agreements-title"]');
  await agreements.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "EMP-9" })).toBeVisible();
  expect(agreementPages).toContain("2");
});

test("runs pagination clears the open run, December rolls into January, and a calculated run can recalculate", async ({ page }) => {
  const writes: Write[] = [];
  const run = makeRun({ status: "CALCULATED", version: 5, makerUserId: me, periodStart: "2026-12-01", periodEndExclusive: "2027-01-01" });
  const november = makeRun({ periodStart: "2026-11-01", periodEndExclusive: "2026-12-01" });
  const october = makeRun({ id: otherRunId, periodStart: "2026-10-01", periodEndExclusive: "2026-11-01" });
  await mockPayroll(page, ["payroll.view", "payroll.runs.manage"], async ({ path, method, url, body }, respond) => {
    if (path === "/payroll/runs" && method === "GET") {
      const requested = url.searchParams.get("page") ?? "1";
      await respond.json({ data: [requested === "2" ? october : november], meta: pageMeta(Number(requested)) });
    } else if (path === "/payroll/runs" && method === "POST") {
      writes.push({ path, body });
      await respond.json({ id: run.id });
    } else if (path === `/payroll/runs/${run.id}/calculate`) {
      writes.push({ path, body });
      run.version = 6;
      await respond.json({ id: run.id, version: 6 });
    } else if (path.startsWith("/payroll/runs/")) {
      const selected = path.endsWith(otherRunId) ? october : path.endsWith(runId) && writes.length ? run : november;
      await respond.json({ run: selected, financial: { accrual: null, payment: null }, adjustments: [], details: null });
    } else return false;
    return true;
  });

  await page.goto("/#payroll");
  const runs = page.locator('section[aria-labelledby="payroll-runs-title"]');
  await runs.getByRole("button", { name: "Open run", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Period:/ })).toBeVisible();
  // The maker-only calculate action is absent for someone else's draft.
  await expect(page.getByRole("button", { name: "Calculate", exact: true })).toHaveCount(0);

  await runs.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Period:/ })).toHaveCount(0);
  await expect(runs.getByRole("row").filter({ hasText: "October" })).toBeVisible();

  await page.getByLabel("Month", { exact: true }).fill("2026-12");
  await page.getByRole("button", { name: "Create monthly run", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({ path: "/payroll/runs", body: { periodStart: "2026-12-01", periodEndExclusive: "2027-01-01" } });

  await page.getByRole("button", { name: "Calculate", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toEqual({ path: `/payroll/runs/${runId}/calculate`, body: { expectedVersion: 5 } });
  await expect(page.getByRole("button", { name: "Submit for approval", exact: true })).toBeVisible();
});

test("manual adjustments validate amounts, remove lines, and save only the kept lines", async ({ page }) => {
  const writes: Write[] = [];
  const run = makeRun({ version: 2 });
  let adjustments: Array<Record<string, unknown>> = [
    { id: "adj-1", employeeId, employeeNumber: "EMP-1", nameAr: "سارة", category: "BONUS", amount: "100.00", note: "Old" },
  ];
  await mockPayroll(page, ["payroll.view", "payroll.runs.manage", "payroll.agreements.manage"], async ({ path, method, body }, respond) => {
    if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
    else if (path === "/payroll/employees") {
      await respond.json({ data: [
        { id: employeeId, employeeNumber: "EMP-1", nameAr: "سارة" },
        { id: secondEmployeeId, employeeNumber: "EMP-2", nameAr: "خالد" },
      ] });
    } else if (path.endsWith("/open-advances")) await respond.json({ code: "INTERNAL_ERROR" }, 500);
    else if (path.endsWith("/adjustments") && method === "POST") {
      writes.push({ path, body });
      adjustments = (body.adjustments as Array<Record<string, unknown>>).map((row, index) => ({
        id: `adj-${index + 2}`, employeeNumber: "EMP-2", nameAr: "خالد", note: null, ...row,
      }));
      run.version = 3;
      await respond.json({ id: runId, version: 3 });
    } else if (path === `/payroll/runs/${runId}`) {
      await respond.json({ run, financial: { accrual: null, payment: null }, adjustments, details: null });
    } else return false;
    return true;
  });

  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  const save = page.getByRole("button", { name: "Save adjustments", exact: true });
  await expect(save).toBeDisabled();

  // A failed open-advances load is reported and adds no line.
  await page.getByRole("button", { name: "Add advance installments", exact: true }).click();
  await expect(page.getByText("The operation could not be completed because of an unexpected error.")).toBeVisible();
  await expect(page.getByRole("group", { name: /One-off earnings and deductions \d/ })).toHaveCount(1);

  await page.getByRole("button", { name: "Add line", exact: true }).click();
  const line = page.getByRole("group", { name: "One-off earnings and deductions 2" });
  await line.getByRole("combobox", { name: "Employee" }).selectOption({ label: "EMP-2 — خالد" });
  await line.getByRole("combobox").nth(1).selectOption({ label: "Overtime" });
  await line.getByLabel("Amount").fill("10.999");
  await expect(line.getByLabel("Note (optional)")).toHaveAttribute("maxLength", "200");
  await line.getByLabel("Note (optional)").fill("  Extra shift  ");
  await expect(page.getByText("You have unsaved changes.")).toBeVisible();
  await save.click();
  await expect(page.getByRole("alert")).toContainText("Check dates, amounts and currency precision.");
  expect(writes).toEqual([]);

  await line.getByLabel("Amount").fill("150.25");
  await page.getByRole("group", { name: "One-off earnings and deductions 1" })
    .getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("group", { name: /One-off earnings and deductions \d/ })).toHaveCount(1);
  await save.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({
    path: `/payroll/runs/${runId}/adjustments`,
    body: { expectedVersion: 2, adjustments: [{ employeeId: secondEmployeeId, category: "OVERTIME", amount: "150.25", note: "Extra shift" }] },
  });
  await expect(save).toBeDisabled();
  await expect(page.getByLabel("Amount")).toHaveValue("150.25");
});

test("a checker rejects an awaiting run with a reason and sees saved adjustments read-only", async ({ page }) => {
  const writes: Write[] = [];
  const run = makeRun({ status: "AWAITING_APPROVAL", version: 4 });
  await mockPayroll(page, ["payroll.view", "payroll.runs.manage", "approvals.view", "approvals.decide"], async ({ path, method, body }, respond) => {
    if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
    else if (path === "/approval-requests" && method === "GET") {
      await respond.json({ data: [{ id: "appr-1", subjectId: runId, subjectVersion: 4, status: "PENDING", version: 7, requestedBy: { id: "requester" } }], meta: listMeta(1) });
    } else if (path === "/approval-requests/appr-1/reject") {
      writes.push({ path, body });
      run.status = "DRAFT";
      run.version = 5;
      await respond.json({});
    } else if (path === `/payroll/runs/${runId}`) {
      await respond.json({ run, financial: { accrual: null, payment: null }, details: null,
        adjustments: [{ id: "adj-1", employeeId, employeeNumber: "EMP-1", nameAr: "سارة", category: "PENALTY", amount: "50.00", note: "Late" }] });
    } else return false;
    return true;
  });

  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  const savedRow = page.getByRole("row").filter({ hasText: "Penalty" });
  await expect(savedRow).toContainText("EMP-1");
  await expect(savedRow).toContainText("Late");
  await expect(page.getByRole("button", { name: "Add line", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Return the payroll run for correction" })).toBeVisible();
  await page.getByRole("textbox", { name: "Reason", exact: true }).fill("short");
  await page.getByRole("button", { name: "Return the run", exact: true }).click();
  await expect(page.getByText("Write a reason of at least 10 characters.")).toBeVisible();
  expect(writes).toEqual([]);

  await page.getByRole("textbox", { name: "Reason", exact: true }).fill("Please fix the penalty amount");
  await page.getByRole("button", { name: "Return the run", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toEqual({ path: "/approval-requests/appr-1/reject", body: { version: 7, reason: "Please fix the penalty amount" } });
  await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
});

test("the maker and the approval requester are told they cannot decide", async ({ page }) => {
  let makerUserId = me;
  let requestedBy = "requester";
  let subjectVersion = 4;
  await mockPayroll(page, ["payroll.view", "payroll.runs.manage", "approvals.view", "approvals.decide"], async ({ path, method }, respond) => {
    const run = makeRun({ status: "AWAITING_APPROVAL", version: 4, makerUserId });
    if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
    else if (path === "/approval-requests" && method === "GET") {
      await respond.json({ data: [{ id: "appr-1", subjectId: runId, subjectVersion, status: "PENDING", version: 7, requestedBy: { id: requestedBy } }], meta: listMeta(1) });
    } else if (path === `/payroll/runs/${runId}`) {
      await respond.json({ run, financial: { accrual: null, payment: null }, adjustments: [], details: null });
    } else return false;
    return true;
  });

  for (const [maker, requester] of [[me, "requester"], ["other", me]] as const) {
    makerUserId = maker;
    requestedBy = requester;
    await page.goto("/#payroll");
    await page.reload();
    await page.getByRole("button", { name: "Open run", exact: true }).click();
    await expect(page.getByText("The run maker or approval requester cannot decide approval.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
  }

  // A pending request for an older run version decides nothing.
  makerUserId = "other";
  requestedBy = "requester";
  subjectVersion = 3;
  await page.reload();
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  await expect(page.getByText("Awaiting approval", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
  await expect(page.getByText("The run maker or approval requester cannot decide approval.")).toHaveCount(0);
});

test("an approved run posts its accrual and a posted run reverses it", async ({ page }) => {
  const writes: Write[] = [];
  const run = makeRun({ status: "APPROVED", version: 8 });
  let financial: Record<string, unknown> = { accrual: null, payment: null };
  let postAttempts = 0;
  await mockPayroll(page, ["payroll.view", "payroll.runs.manage"], async ({ path, method, body }, respond) => {
    if (path === "/payroll/runs") await respond.json({ data: [run], meta: listMeta(1) });
    else if (path === `/payroll/runs/${runId}/post` && method === "POST") {
      writes.push({ path, body });
      postAttempts += 1;
      if (postAttempts === 1) {
        await respond.json({ code: "VALIDATION", reason: "ACCOUNTING_DEFAULT_MAPPING_MISSING" }, 422);
        return true;
      }
      run.status = "POSTED";
      run.version = 9;
      financial = { accrual: { documentNumber: "JV-1", status: "POSTED", documentDate: "2026-11-30" }, payment: null };
      await respond.json({ id: runId, version: 9 });
    } else if (path === `/payroll/runs/${runId}/bank-file` && method === "GET") {
      // The bank panel auto-loads on a posted run; stub readiness only, no bank-file action is exercised.
      await respond.json({ runId, period: "2026-11", currencyCode: "SAR", employeeCount: 1, total: "5500.00", ready: false, missing: [],
        wps: { settingsReady: false, currencyIsSar: true, ready: false, issues: [] } });
    } else if (path === `/payroll/runs/${runId}/reverse` && method === "POST") {
      writes.push({ path, body });
      run.status = "APPROVED";
      run.version = 10;
      financial = { accrual: { documentNumber: "JV-1", status: "REVERSED", documentDate: "2026-11-30" }, payment: null };
      await respond.json({ id: runId, version: 10 });
    } else if (path === `/payroll/runs/${runId}`) {
      await respond.json({ run, financial, adjustments: [], details: { schemaVersion: 1, currencyCode: "SAR",
        grossEarnings: "5500.00", netPayable: "5500.00", employees: [{ employeeId, employeeNumber: "EMP-1", nameAr: "سارة",
          agreementId: "a1", agreementVersion: 1, basicSalary: "5000.00", fixedAllowance: "500.00", netPayable: "5500.00" }] } });
    } else return false;
    return true;
  });

  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Open run", exact: true }).click();
  // Legacy schema-1 totals carry no deduction columns.
  await expect(page.getByText(/Gross earnings:/)).toContainText("5,500.00");
  await expect(page.getByRole("columnheader", { name: "Total deductions", exact: true })).toHaveCount(0);

  // A definite finance failure names the missing default account and stays retryable by hand.
  await page.getByRole("button", { name: "Post accrual", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The default account for this entry is not set.");
  await expect(page.getByText(/The outcome is uncertain/)).toHaveCount(0);

  await page.getByRole("button", { name: "Post accrual", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[0]).toEqual({ path: `/payroll/runs/${runId}/post`, body: { expectedVersion: 8 } });
  expect(writes[1]).toEqual(writes[0]);
  await expect(page.getByText("Posted to accounts", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/JV-1/)).toBeVisible();

  await page.getByLabel("Reversal date", { exact: true }).fill("2026-12-05");
  await page.getByRole("button", { name: "Reverse accrual", exact: true }).click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toEqual({ path: `/payroll/runs/${runId}/reverse`, body: { expectedVersion: 9, reversalDate: "2026-12-05" } });
  await expect(page.getByRole("button", { name: "Post accrual", exact: true })).toBeVisible();
});

test("a failed read retries, and a definite write failure keeps the form without an uncertain retry", async ({ page }) => {
  const writes: Write[] = [];
  let failCapabilities = true;
  await mockWave4Api(page, {
    permissions: ["payroll.view", "payroll.runs.manage"],
    modules: ["CORE_ACCOUNTING", "PAYROLL"],
    handler: async ({ path, method, body }, respond) => {
      if (path === "/payroll/capabilities") {
        if (failCapabilities) await respond.json({ code: "UNAVAILABLE" }, 500);
        else await respond.json({ canReadPrivate: true, currencyCode: "SAR", currencyDecimals: 2 });
      } else if (path === "/payroll/runs" && method === "GET") await respond.json({ data: [], meta: listMeta(0) });
      else if (path === "/payroll/runs" && method === "POST") {
        writes.push({ path, body });
        await respond.json({ code: "VALIDATION", reason: "ALREADY_EXISTS" }, 422);
      } else return false;
      return true;
    },
  });

  await page.goto("/#payroll");
  await expect(page.getByRole("alert")).toContainText("Could not complete the request. Please retry.");
  failCapabilities = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("No payroll runs yet")).toBeVisible();

  await page.getByLabel("Month", { exact: true }).fill("2026-11");
  await page.getByRole("button", { name: "Create monthly run", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not complete the request. Please retry.");
  await expect.poll(() => writes.length).toBe(1);
  await expect(page.getByText(/The outcome is uncertain/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Month", { exact: true })).toHaveValue("2026-11");
  await expect(page.getByRole("button", { name: "Create monthly run", exact: true })).toBeEnabled();
});

test("without payroll view permission the payroll route never renders the page", async ({ page }) => {
  await mockPayroll(page, [], async () => false);
  await page.goto("/#payroll");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Payroll", exact: true })).toHaveCount(0);
  await expect(page.getByText("Payroll access is not available.")).toHaveCount(0);
});

test("empty cards explain the missing permission instead of naming a next step the user cannot take", async ({ page }) => {
  await mockPayroll(page, ["payroll.view"], async ({ path }, respond) => {
    if (path === "/payroll/agreements" || path === "/payroll/runs") {
      await respond.json({ data: [], meta: listMeta(0) });
      return true;
    }
    return false;
  });
  await page.goto("/#payroll");
  await expect(page.getByText(/Agreements are added with the salary-agreement management permission/)).toBeVisible();
  await expect(page.getByText(/Runs are created with the payroll-run management permission/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add salary agreement", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create monthly run", exact: true })).toHaveCount(0);
});

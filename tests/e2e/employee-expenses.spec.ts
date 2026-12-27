import { expect, test } from "@playwright/test";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * ADR-020 employee expense claims through the real UI with a mocked API whose
 * state lives only in this test. Every mock body follows
 * packages/contracts/openapi.yaml: EmployeeExpenseClaim (with its optional
 * SourceFinancialState), EmployeeExpenseCostCenterListResponse,
 * EmployeeExpenseClaimResponse and ApprovalRequestResponse, with all required
 * fields and no invented ones.
 */
const claimId = "11111111-1111-4111-8111-111111111111";
const readyClaimId = "22222222-2222-4222-8222-222222222222";
const postedClaimId = "33333333-3333-4333-8333-333333333333";
const approvalRequestId = "44444444-4444-4444-8444-444444444444";
const lineId = "55555555-5555-4555-8555-555555555555";
const costCenter = { id: "7", code: "OPS", nameAr: "العمليات", nameEn: "Operations" };

type ClaimStatus = "DRAFT" | "AWAITING_APPROVAL" | "READY_FOR_PAYMENT" | "POSTED";

const claim = (overrides: {
  id: string;
  purpose: string;
  status: ClaimStatus;
  version?: number;
  submittedAt?: string | null;
  approvedAt?: string | null;
  financial?: {
    accrual: { documentNumber: string; status: "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED"; documentDate: string } | null;
    payment: { id: string; documentNumber: string; status: "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED" } | null;
  };
}) => ({
  id: overrides.id,
  employee: { employeeNumber: "EMP-7", nameAr: "سارة", nameEn: "Sara" },
  currency: { code: "SAR", decimals: 2 },
  purpose: overrides.purpose,
  status: overrides.status,
  totalAmount: "125.5000",
  activeSnapshotHashSha256: overrides.status === "DRAFT" ? null : "a".repeat(64),
  submittedAt: overrides.submittedAt ?? null,
  approvedAt: overrides.approvedAt ?? null,
  ownedByCurrentUser: true,
  version: overrides.version ?? 0,
  createdAt: "2026-12-20T08:00:00.000Z",
  updatedAt: "2026-12-20T08:00:00.000Z",
  ...(overrides.financial ? { financial: overrides.financial } : {}),
  lines: [{
    id: lineId,
    lineNumber: 1,
    incurredOn: "2026-12-19",
    merchant: "City Taxi",
    description: "Taxi to the client site",
    receiptReference: "RCPT-42",
    costCenter,
    amount: "125.5000",
  }],
});

const listResponse = (data: unknown[]) => ({
  data,
  meta: { page: 1, pageSize: 10, total: data.length, totalPages: data.length ? 1 : 0 },
});

test("creates a claim draft and sends it for approval (ADR-020)", async ({ page }) => {
  let created: ReturnType<typeof claim> | null = null;
  const posts: Array<{ path: string; body: Record<string, unknown>; key: string | undefined }> = [];

  await mockWave4Api(page, {
    permissions: ["employee_expenses.view", "employee_expenses.submit"],
    modules: ["HUMAN_RESOURCES"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/employee-expense-cost-centers" && method === "GET") {
        await respond.json({ data: [costCenter] });
        return true;
      }
      if (path === "/employee-expense-claims" && method === "GET") {
        await respond.json(listResponse(created ? [created] : []));
        return true;
      }
      if (path === "/employee-expense-claims" && method === "POST") {
        posts.push({ path, body, key: request.headers["idempotency-key"] });
        created = claim({ id: claimId, purpose: "Client visit in Riyadh", status: "DRAFT" });
        await respond.json({ claim: created }, 201);
        return true;
      }
      if (path === "/approval-requests" && method === "POST") {
        posts.push({ path, body, key: request.headers["idempotency-key"] });
        created = claim({
          id: claimId,
          purpose: "Client visit in Riyadh",
          status: "AWAITING_APPROVAL",
          version: 1,
          submittedAt: "2026-12-20T09:00:00.000Z",
        });
        await respond.json({
          approvalRequest: {
            id: approvalRequestId,
            subjectType: "EMPLOYEE_EXPENSE_CLAIM",
            subjectId: claimId,
            subjectVersion: 0,
            subjectSnapshotHashSha256: "a".repeat(64),
            status: "PENDING",
            makerCheckerRequired: true,
            requestedBy: { id: "1", displayName: "E2E User" },
            decision: null,
            version: 0,
            createdAt: "2026-12-20T09:00:00.000Z",
            updatedAt: "2026-12-20T09:00:00.000Z",
          },
        }, 201);
        return true;
      }
      return false;
    },
  });

  await page.goto("/#employeeExpenses");
  await expect(page.getByRole("heading", { name: "Employee expense claims", exact: true })).toBeVisible();
  await page.getByLabel("Claim purpose").fill("Client visit in Riyadh");
  await page.getByLabel("Expense date").fill("2026-12-19");
  await page.getByLabel("Merchant or provider").fill("City Taxi");
  await page.getByLabel("Expense description").fill("Taxi to the client site");
  await page.getByLabel("Cost center").selectOption("7");
  await page.getByLabel("Amount", { exact: true }).fill("125.50");
  await page.getByLabel("Receipt reference (optional)").fill("RCPT-42");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();

  await expect(page.getByText("The expense claim was saved as a draft.")).toBeVisible();
  expect(posts[0]).toMatchObject({
    path: "/employee-expense-claims",
    body: {
      purpose: "Client visit in Riyadh",
      lines: [{
        incurredOn: "2026-12-19",
        merchant: "City Taxi",
        description: "Taxi to the client site",
        receiptReference: "RCPT-42",
        costCenterId: "7",
        amount: "125.50",
      }],
    },
  });
  expect(posts[0]!.key).toBeTruthy();

  const card = page.locator(".employee-expense-claim", { hasText: "Client visit in Riyadh" });
  await expect(card).toContainText("Draft");
  await expect(card).toContainText("125.50");
  await expect(card).toContainText("City Taxi");

  await card.getByRole("button", { name: "Send for review", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Send claim for review" });
  await expect(dialog).toContainText("Another user, not the person who submitted it, reviews it.");
  await dialog.getByRole("button", { name: "Send for review", exact: true }).click();

  await expect(page.getByText("The claim was sent to the approval inbox.")).toBeVisible();
  expect(posts[1]).toMatchObject({
    path: "/approval-requests",
    body: { subjectType: "EMPLOYEE_EXPENSE_CLAIM", subjectId: claimId, subjectVersion: 0 },
  });
  expect(posts[1]!.key).toBeTruthy();
  await expect(card).toContainText("Awaiting approval");
  await expect(card.getByRole("button", { name: "Send for review", exact: true })).toHaveCount(0);
});

test("shows the payment state of ready and posted claims (ADR-020)", async ({ page }) => {
  const claims = [
    claim({
      id: readyClaimId,
      purpose: "Approved taxi claim",
      status: "READY_FOR_PAYMENT",
      version: 2,
      submittedAt: "2026-12-20T09:00:00.000Z",
      approvedAt: "2026-12-21T09:00:00.000Z",
      financial: { accrual: null, payment: null },
    }),
    claim({
      id: postedClaimId,
      purpose: "Posted taxi claim",
      status: "POSTED",
      version: 3,
      submittedAt: "2026-12-20T09:00:00.000Z",
      approvedAt: "2026-12-21T09:00:00.000Z",
      financial: {
        accrual: { documentNumber: "JE-2026-0007", status: "POSTED", documentDate: "2026-12-22" },
        payment: { id: "9", documentNumber: "PV-2026-0003", status: "DRAFT" },
      },
    }),
  ];

  await mockWave4Api(page, {
    permissions: [
      "employee_expenses.view",
      "employee_expenses.review",
      "employee_expenses.fulfill",
      "cash_bank_accounts.view",
    ],
    modules: ["HUMAN_RESOURCES", "TREASURY"],
    handler: async (request, respond) => {
      if (request.path === "/employee-expense-claims" && request.method === "GET") {
        // The reviewer lands on the company scope, like the real screen.
        expect(request.url.searchParams.get("scope")).toBe("company");
        await respond.json(listResponse(claims));
        return true;
      }
      return false;
    },
  });

  await page.goto("/#employeeExpenses");

  const ready = page.locator(".employee-expense-claim", { hasText: "Approved taxi claim" });
  await expect(ready).toContainText("Ready for payment");
  await expect(ready).toContainText("Approved and ready for payment");
  await expect(ready).toContainText("This claim has not been paid.");
  await expect(ready).toContainText("Accounting and payment");
  await expect(ready).toContainText("Accrual entry");
  await expect(ready).toContainText("Payment voucher");
  await expect(ready.getByText("Not created yet")).toHaveCount(2);
  await expect(ready.getByRole("button", { name: "Post accrual", exact: true })).toBeVisible();

  const posted = page.locator(".employee-expense-claim", { hasText: "Posted taxi claim" });
  await expect(posted).toContainText("Posted to accounts");
  await expect(posted).toContainText("JE-2026-0007 · Posted · 2026-12-22");
  await expect(posted).toContainText("PV-2026-0003 · Draft");
  await expect(posted).toContainText("The payment voucher exists; review and post it from Payments.");
  await expect(posted.getByRole("button", { name: "Post accrual", exact: true })).toHaveCount(0);
  await expect(posted.getByRole("button", { name: "Prepare payment voucher", exact: true })).toHaveCount(0);
});

test("hides the action buttons without the required permissions (ADR-020)", async ({ page }) => {
  const claims = [
    claim({ id: claimId, purpose: "My draft claim", status: "DRAFT" }),
    claim({
      id: readyClaimId,
      purpose: "My approved claim",
      status: "READY_FOR_PAYMENT",
      version: 2,
      submittedAt: "2026-12-20T09:00:00.000Z",
      approvedAt: "2026-12-21T09:00:00.000Z",
      financial: { accrual: null, payment: null },
    }),
  ];
  const requestedPaths: string[] = [];

  await mockWave4Api(page, {
    // View only: no submit, no review, no fulfill.
    permissions: ["employee_expenses.view"],
    modules: ["HUMAN_RESOURCES"],
    handler: async (request, respond) => {
      requestedPaths.push(request.path);
      if (request.path === "/employee-expense-claims" && request.method === "GET") {
        expect(request.url.searchParams.get("scope")).toBe("mine");
        await respond.json(listResponse(claims));
        return true;
      }
      return false;
    },
  });

  await page.goto("/#employeeExpenses");
  await expect(page.getByText("My draft claim")).toBeVisible();
  await expect(page.getByText("My approved claim")).toBeVisible();
  await expect(page.getByText("Approved and ready for payment")).toBeVisible();

  // No creation form and no send-for-review without employee_expenses.submit.
  await expect(page.getByLabel("Claim purpose")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save draft", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send for review", exact: true })).toHaveCount(0);
  // No company scope without employee_expenses.review.
  await expect(page.getByLabel("View scope")).toHaveCount(0);
  // No accounting/payment panel or posting without employee_expenses.fulfill.
  await expect(page.getByText("Accounting and payment")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Post accrual", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Prepare payment voucher", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reverse accrual", exact: true })).toHaveCount(0);
  // Cost centers are only loaded for the creation form.
  expect(requestedPaths).not.toContain("/employee-expense-cost-centers");
});

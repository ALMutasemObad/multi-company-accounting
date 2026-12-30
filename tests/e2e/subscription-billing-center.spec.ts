import { expect, test, type Page, type Route } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

// Task 164 (#394): the subscription billing center and collection
// recovery, simulated only — every request is mocked, the provider is a
// sandbox capability, and checkoutUrl stays null so no payment page is
// ever opened and no real payment can happen. subscription-lifecycle
// .spec.ts covers only the empty lists with a disabled provider; this
// file covers invoice/payment rows, the status filter, and retrying a
// failed attempt. Shapes follow CompanySubscriptionBillingInvoicePage
// and PlatformElectronicPaymentPage in packages/contracts/openapi.yaml.
const company = { id: "1", name: "North Star Services", timezone: "Asia/Riyadh" };
const meta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };
const plan = {
  id: "21", planId: "11", planCode: "BASIC_REVIEW", versionNumber: 1,
  displayName: "Basic review", description: "A configured paid plan", billingCycle: "MONTHLY",
  currencyCode: "SAR", recurringFee: "100.0000",
  includedUsers: 5, pricePerAdditionalUser: "10.0000",
  includedEmployees: 10, pricePerAdditionalEmployee: null,
  includedPostedDocuments: 100, pricePerAdditionalPostedDocument: null,
  taxRate: "0.0000", paymentTermsDays: 0, trialDays: 0,
  effectiveFrom: "2026-08-01T00:00:00.000Z", selfServicePolicy: "REQUEST_ONLY",
  publicationStatus: "PUBLISHED", publishedAt: "2026-08-01T00:00:00.000Z", retiredAt: null,
  version: 2,
  modules: [
    { id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", active: true, selectionMode: "INCLUDED", additionalRecurringFee: null, dependencyIds: [] },
  ],
} as const;

const currentChange = {
  id: "9c2cc170-6f32-4eca-9f51-5423428b0f0f", state: "APPROVED", source: "MIGRATION",
  requestedAt: "2026-08-01T00:00:00.000Z", effectiveAt: "2026-08-01T00:00:00.000Z",
  decidedAt: "2026-08-01T00:00:00.000Z", decisionReason: null,
  quote: { currencyCode: "SAR", baseRecurringFee: "100.0000", optionalRecurringFee: "0.0000", totalRecurringFee: "100.0000" },
  plan, modules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", selectionMode: "INCLUDED" }],
};

const snapshot = {
  company,
  subscription: { status: "PAST_DUE", version: 3, startsAt: "2026-08-01T00:00:00.000Z", trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
  current: currentChange,
  effectiveModules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", source: "PLAN" }],
  scheduled: null, pending: null, history: [currentChange], meta, generatedAt: "2026-08-30T00:00:00.000Z",
};

const provider = { available: true, provider: "SANDBOX_PROVIDER", environment: "SANDBOX", developmentOnly: false };
const overdueInvoice = {
  id: "11111111-1111-4111-8111-111111111111", invoiceNumber: "SUB-E2E-164-1", status: "OVERDUE",
  issueDate: "2026-08-01", dueDate: "2026-08-15", currencyCode: "SAR",
  totalAmount: "300.0000", paidAmount: "100.0000", refundedAmount: "25.0000", balance: "175.0000",
  version: 4, latestPaymentState: "FAILED",
};
const paidInvoice = {
  id: "22222222-2222-4222-8222-222222222222", invoiceNumber: "SUB-E2E-164-2", status: "PAID",
  issueDate: "2026-07-01", dueDate: "2026-07-15", currencyCode: "SAR",
  totalAmount: "100.0000", paidAmount: "100.0000", refundedAmount: "0.0000", balance: "0.0000",
  version: 2, latestPaymentState: "PAID",
};
const failedPayment = {
  id: "33333333-3333-4333-8333-333333333333", companyId: company.id,
  invoiceId: overdueInvoice.id, invoiceNumber: overdueInvoice.invoiceNumber, state: "FAILED",
  provider: provider.provider, environment: provider.environment, currencyCode: "SAR",
  amount: "175.0000", amountMinor: "17500", checkoutUrl: null, version: 2,
  lastFailureCode: "CARD_DECLINED", createdAt: "2026-08-20T09:00:00.000Z", updatedAt: "2026-08-20T09:05:00.000Z",
};

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function mockBilling(page: Page) {
  const invoiceQueries: string[] = [];
  const commands: Array<{ path: string; body: unknown; key: string }> = [];
  let retried = false;
  const payments = () => retried
    ? [{ ...failedPayment, id: "44444444-4444-4444-8444-444444444444", state: "CHECKOUT", version: 0, lastFailureCode: null }, failedPayment]
    : [failedPayment];
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    if (path === "/auth/csrf") return json(route, authenticatedCsrfResponse());
    if (path === "/auth/companies") return json(route, { data: [company] });
    if (path === "/auth/me") return json(route, {
      user: { id: "1", displayName: "E2E Operator" }, selectedCompany: company,
      modules: [], permissions: ["subscriptions.view", "subscriptions.manage"],
    });
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/platform/capabilities") return json(route, { platformOperations: false });
    if (path === "/subscription") return json(route, snapshot);
    if (path === "/subscription/usage") return json(route, {
      companyId: company.id, measuredAt: "2026-08-30T00:00:00.000Z", consistency: "BEST_EFFORT",
      plan: { id: plan.id, displayName: plan.displayName, billingCycle: plan.billingCycle },
      period: { kind: "STATISTICAL_MONTH_TO_DATE", timezone: "UTC", startsAt: "2026-08-01T00:00:00.000Z",
        endsAtExclusive: "2026-08-30T00:00:00.000Z", billingPeriodStatus: "NOT_CONFIGURED" },
      metrics: {
        users: { used: 1, included: 5, remaining: 4, excess: 0, state: "WITHIN_LIMIT",
          comparisonBasis: "CURRENT_SNAPSHOT", definition: "ACTIVE_COMPANY_USERS" },
        employees: { used: 1, included: 10, remaining: 9, excess: 0, state: "WITHIN_LIMIT",
          comparisonBasis: "CURRENT_SNAPSHOT", definition: "ACTIVE_OR_ON_LEAVE_EMPLOYEES" },
        postedDocuments: { used: 0, included: 100, remaining: null, excess: null, state: "UNKNOWN",
          comparisonBasis: "UNCONFIRMED_PERIOD", definition: "DOCUMENTS_POSTED_IN_WINDOW" },
      },
    });
    if (path === "/subscription/catalog") return json(route, { plans: [plan], meta });
    if (path === "/subscription/billing/invoices") {
      invoiceQueries.push(url.searchParams.toString());
      const status = url.searchParams.get("status");
      const items = [overdueInvoice, paidInvoice].filter((invoice) => !status || status === "ALL" || invoice.status === status);
      return json(route, { provider, items, meta: { page: 1, pageSize: 10, total: items.length, totalPages: 1 } });
    }
    if (path === "/subscription/billing/payments") {
      const items = payments();
      return json(route, { provider, items, meta: { page: 1, pageSize: 10, total: items.length, totalPages: 1 } });
    }
    if (path === `/subscription/billing/payments/${failedPayment.id}/retry` && request.method() === "POST") {
      commands.push({ path, body: request.postDataJSON(), key: request.headers()["idempotency-key"] ?? "" });
      retried = true;
      return json(route, { payment: payments()[0] }, 201);
    }
    if (request.method() === "GET") return json(route, { data: [], meta: { ...meta, total: 0, totalPages: 0 } });
    return route.fulfill({ status: 204, body: "" });
  });
  return { invoiceQueries, commands };
}

test("lists overdue and paid invoices with balances, and the status filter re-queries (task 164)", async ({ page }) => {
  const mocked = await mockBilling(page);
  await page.goto("/#subscription");

  const center = page.locator(".subscription-billing-center");
  await expect(center.getByRole("heading", { name: "Invoices and electronic payments" })).toBeVisible();
  const overdueRow = center.getByRole("row").filter({ hasText: "SUB-E2E-164-1" });
  await expect(overdueRow).toContainText("Overdue");
  await expect(overdueRow).toContainText("Failed");
  await expect(overdueRow).toContainText("Refunded");
  await expect(overdueRow.getByRole("button", { name: "Pay now", exact: true })).toBeVisible();
  const paidRow = center.getByRole("row").filter({ hasText: "SUB-E2E-164-2" });
  await expect(paidRow).toContainText("Paid");
  // A settled invoice offers no checkout action.
  await expect(paidRow.getByRole("button", { name: "Pay now", exact: true })).toHaveCount(0);

  await center.getByLabel("Invoice status").selectOption("OVERDUE");
  await center.getByRole("button", { name: "Apply", exact: true }).first().click();
  await expect(center.getByRole("row").filter({ hasText: "SUB-E2E-164-2" })).toHaveCount(0);
  await expect(center.getByRole("row").filter({ hasText: "SUB-E2E-164-1" })).toBeVisible();
  expect(mocked.invoiceQueries.at(-1)).toContain("status=OVERDUE");
  expect(mocked.commands).toEqual([]);
});

test("retrying a failed attempt sends its version once and the refreshed list shows the new checkout attempt (task 164)", async ({ page }) => {
  const mocked = await mockBilling(page);
  await page.goto("/#subscription");

  const center = page.locator(".subscription-billing-center");
  const failed = center.locator(".subscription-payment-list article").filter({ hasText: "CARD_DECLINED" });
  await expect(failed).toContainText("Failed");
  await expect(failed).toContainText("SANDBOX_PROVIDER · SANDBOX");
  await failed.getByRole("button", { name: "Retry", exact: true }).click();

  await expect(center.getByRole("status").filter({ hasText: "The server confirmed the command succeeded." })).toBeVisible();
  await expect(center.locator(".subscription-payment-list article").filter({ hasText: "Checkout" })).toBeVisible();
  // Still on the subscription page: the simulated checkout opened nothing.
  await expect(page).toHaveURL(/#subscription$/u);
  expect(mocked.commands).toHaveLength(1);
  expect(mocked.commands[0].body).toEqual({ version: failedPayment.version });
  expect(mocked.commands[0].key).toBeTruthy();
});

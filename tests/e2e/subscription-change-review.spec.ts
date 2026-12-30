import { expect, test, type Page, type Route } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

// Task 163 (#393): the subscription change review details.
// subscription-lifecycle.spec.ts already covers opening the review,
// the acknowledgement gate, and submitting; this file covers only what
// it does not assert: the recorded fee/tax/add-on values shown in the
// review (including a not-configured fee), editing the selection from
// the review without submitting, and the existing-change warning.
// Mock shapes follow packages/contracts/openapi.yaml.
const company = { id: "1", name: "North Star Services", timezone: "Asia/Riyadh" };
const meta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };
const coreModule = { id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", active: true, selectionMode: "INCLUDED", additionalRecurringFee: null, dependencyIds: [] };
const currentPlan = {
  id: "21", planId: "11", planCode: "BASIC_REVIEW", versionNumber: 1,
  displayName: "Basic review", description: "A configured paid plan", billingCycle: "MONTHLY",
  currencyCode: "SAR", recurringFee: "100.0000",
  includedUsers: 5, pricePerAdditionalUser: "10.0000",
  includedEmployees: 10, pricePerAdditionalEmployee: null,
  includedPostedDocuments: 100, pricePerAdditionalPostedDocument: null,
  taxRate: "0.0000", paymentTermsDays: 0, trialDays: 0,
  effectiveFrom: "2026-08-01T00:00:00.000Z", selfServicePolicy: "REQUEST_ONLY",
  publicationStatus: "PUBLISHED", publishedAt: "2026-08-01T00:00:00.000Z", retiredAt: null,
  version: 2, modules: [coreModule],
} as const;
const targetPlan = {
  id: "22", planId: "12", planCode: "GROWTH_REVIEW", versionNumber: 3,
  displayName: "Growth review", description: "A larger paid plan", billingCycle: "ANNUAL",
  currencyCode: "SAR", recurringFee: "250.0000",
  includedUsers: 20, pricePerAdditionalUser: "15.0000",
  includedEmployees: 50, pricePerAdditionalEmployee: null,
  includedPostedDocuments: 1000, pricePerAdditionalPostedDocument: "0.5000",
  taxRate: "15.0000", paymentTermsDays: 14, trialDays: 0,
  effectiveFrom: "2026-08-01T00:00:00.000Z", selfServicePolicy: "REQUEST_ONLY",
  publicationStatus: "PUBLISHED", publishedAt: "2026-08-01T00:00:00.000Z", retiredAt: null,
  version: 1,
  modules: [
    coreModule,
    { id: "32", code: "REPORTING", displayName: "Reporting", active: true, selectionMode: "OPTIONAL", additionalRecurringFee: "20.0000", dependencyIds: ["31"] },
  ],
} as const;

const change = (plan: typeof currentPlan | typeof targetPlan, state: string) => ({
  id: "9c2cc170-6f32-4eca-9f51-5423428b0f0f", state, source: "MIGRATION",
  requestedAt: "2026-08-01T00:00:00.000Z", effectiveAt: "2026-08-01T00:00:00.000Z",
  decidedAt: "2026-08-01T00:00:00.000Z", decisionReason: null,
  quote: { currencyCode: "SAR", baseRecurringFee: plan.recurringFee, optionalRecurringFee: "0.0000", totalRecurringFee: plan.recurringFee },
  plan, modules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", selectionMode: "INCLUDED" }],
});

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function mockSubscriptionPage(page: Page, options: { pending?: boolean } = {}) {
  const submissions: unknown[] = [];
  const current = change(currentPlan, "APPROVED");
  const snapshot = {
    company,
    subscription: { status: "ACTIVE", version: 3, startsAt: "2026-08-01T00:00:00.000Z", trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
    current,
    effectiveModules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", source: "PLAN" }],
    scheduled: null,
    pending: options.pending ? change(targetPlan, "PENDING_APPROVAL") : null,
    history: [current], meta, generatedAt: "2026-08-30T00:00:00.000Z",
  };
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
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
      plan: { id: currentPlan.id, displayName: currentPlan.displayName, billingCycle: currentPlan.billingCycle },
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
    if (path === "/subscription/catalog") return json(route, { plans: [targetPlan], meta });
    if (path === "/subscription/billing/invoices" || path === "/subscription/billing/payments") {
      return json(route, {
        provider: { available: false, provider: "DISABLED", environment: "DEVELOPMENT", developmentOnly: false },
        items: [], meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
      });
    }
    if (path === "/subscription/change-requests" && request.method() === "POST") {
      submissions.push(request.postDataJSON());
      return json(route, { change: { state: "PENDING_APPROVAL" }, subscriptionVersion: 4, paymentCollected: false }, 201);
    }
    if (request.method() === "GET") return json(route, { data: [], meta: { ...meta, total: 0, totalPages: 0 } });
    return route.fulfill({ status: 204, body: "" });
  });
  return { submissions };
}

test("review lists the recorded fees, tax and add-on, and editing returns without submitting (task 163)", async ({ page }) => {
  const mocked = await mockSubscriptionPage(page);
  await page.goto("/#subscription?plan=22");

  await page.getByLabel("Reporting").check();
  await page.getByRole("button", { name: "Review change", exact: true }).click();

  const review = page.locator(".subscription-change-review");
  await expect(review.getByRole("heading", { name: "Review subscription change request" })).toBeVisible();
  await expect(review).toContainText("Growth review · GROWTH_REVIEW · Version 3");
  await expect(review).toContainText("Annual");
  await expect(review).toContainText("250.0000 SAR");
  await expect(review).toContainText("15.0000 SAR");
  // A null recorded price is shown as not configured, never as free.
  await expect(review).toContainText("Not configured; does not mean free");
  await expect(review).toContainText("0.5000 SAR");
  await expect(review).toContainText("15.0000%");
  await expect(review).toContainText("Calculated by the server at billing; not shown here");
  await expect(review.locator("li").filter({ hasText: "Reporting" })).toContainText("20.0000 SAR");
  await expect(review).toContainText("These separate catalogue values are not a total due or an invoice.");
  expect(mocked.submissions).toEqual([]);

  await page.getByRole("button", { name: "Edit selection", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByLabel("Reporting")).toBeChecked();
  expect(mocked.submissions).toEqual([]);

  // Re-reviewing after the edit still submits exactly the reviewed selection.
  await page.getByRole("button", { name: "Review change", exact: true }).click();
  await expect(review).toBeVisible();
  await page.getByLabel("I reviewed the plan, version, add-ons and displayed values and confirm submitting this request.").check();
  await page.getByRole("button", { name: "Confirm and send request", exact: true }).click();
  await expect(page.locator(".subscription-change-recovery"))
    .toContainText("The server confirmed a request awaiting approval, not an applied plan or a collected payment.");
  expect(mocked.submissions).toEqual([
    { expectedCompanyId: company.id, targetPlanVersionId: "22", optionalModuleIds: ["32"], subscriptionVersion: 3 },
  ]);
});

test("review without add-ons says so and warns when a change is already pending (task 163)", async ({ page }) => {
  const mocked = await mockSubscriptionPage(page, { pending: true });
  await page.goto("/#subscription?plan=22");

  await page.getByRole("button", { name: "Review change", exact: true }).click();
  const review = page.locator(".subscription-change-review");
  await expect(review).toBeVisible();
  await expect(review).toContainText("No optional add-ons selected.");
  await expect(page.getByText("A pending or scheduled change already exists. This display neither cancels it nor assumes it is applied; the server decides whether another request is allowed.")).toBeVisible();
  expect(mocked.submissions).toEqual([]);
});

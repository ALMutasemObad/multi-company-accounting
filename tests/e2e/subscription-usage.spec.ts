import { expect, test, type Page, type Route } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

// Task 162 (#392): the subscription usage panel. subscription-lifecycle
// .spec.ts already covers the within-limit rendering and the unknown
// document comparison; this file covers only what it does not: exceeded /
// at-allowance / not-configured metric states, the capped progress bar,
// refresh re-reading, and the error-then-retry path. Mock shapes follow
// CompanySubscriptionUsageResponse in packages/contracts/openapi.yaml.
const company = { id: "1", name: "North Star Services", timezone: "Asia/Riyadh" };
const meta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };
const plan = {
  id: "21", planId: "11", planCode: "BASIC_REVIEW", versionNumber: 1,
  displayName: "Basic review", description: "A configured paid plan", billingCycle: "MONTHLY",
  currencyCode: "SAR", recurringFee: "100.0000",
  includedUsers: 5, pricePerAdditionalUser: "10.0000",
  includedEmployees: 10, pricePerAdditionalEmployee: null,
  includedPostedDocuments: null, pricePerAdditionalPostedDocument: null,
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
  subscription: { status: "ACTIVE", version: 3, startsAt: "2026-08-01T00:00:00.000Z", trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
  current: currentChange,
  effectiveModules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", source: "PLAN" }],
  scheduled: null, pending: null, history: [currentChange], meta, generatedAt: "2026-08-30T00:00:00.000Z",
};

const usage = {
  companyId: company.id, measuredAt: "2026-08-30T00:00:00.000Z", consistency: "BEST_EFFORT",
  plan: { id: plan.id, displayName: plan.displayName, billingCycle: plan.billingCycle },
  period: { kind: "STATISTICAL_MONTH_TO_DATE", timezone: "UTC", startsAt: "2026-08-01T00:00:00.000Z",
    endsAtExclusive: "2026-08-30T00:00:00.000Z", billingPeriodStatus: "UNCONFIRMED" },
  metrics: {
    users: { used: 7, included: 5, remaining: 0, excess: 2, state: "EXCEEDED",
      comparisonBasis: "CURRENT_SNAPSHOT", definition: "ACTIVE_COMPANY_USERS" },
    employees: { used: 10, included: 10, remaining: 0, excess: 0, state: "AT_LIMIT",
      comparisonBasis: "CURRENT_SNAPSHOT", definition: "ACTIVE_OR_ON_LEAVE_EMPLOYEES" },
    postedDocuments: { used: 42, included: null, remaining: null, excess: null, state: "NOT_CONFIGURED",
      comparisonBasis: "UNCONFIRMED_PERIOD", definition: "DOCUMENTS_POSTED_IN_WINDOW" },
  },
};

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function mockSubscriptionPage(page: Page, options: { usageFailsOnce?: boolean } = {}) {
  let usageReads = 0;
  let failUsage = options.usageFailsOnce ?? false;
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
    if (path === "/auth/csrf") return json(route, authenticatedCsrfResponse());
    if (path === "/auth/companies") return json(route, { data: [company] });
    if (path === "/auth/me") return json(route, {
      user: { id: "1", displayName: "E2E Operator" }, selectedCompany: company,
      modules: [], permissions: ["subscriptions.view"],
    });
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/platform/capabilities") return json(route, { platformOperations: false });
    if (path === "/subscription") return json(route, snapshot);
    if (path === "/subscription/usage") {
      usageReads += 1;
      if (failUsage) {
        return json(route, { status: 500, code: "INTERNAL_ERROR", reason: "INTERNAL_ERROR" }, 500);
      }
      return json(route, usage);
    }
    if (path === "/subscription/catalog") return json(route, { plans: [plan], meta });
    if (path === "/subscription/billing/invoices" || path === "/subscription/billing/payments") {
      return json(route, {
        provider: { available: false, provider: "DISABLED", environment: "DEVELOPMENT", developmentOnly: false },
        items: [], meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
      });
    }
    if (request.method() === "GET") return json(route, { data: [], meta: { ...meta, total: 0, totalPages: 0 } });
    return route.fulfill({ status: 204, body: "" });
  });
  return { usageReads: () => usageReads, allowUsage: () => { failUsage = false; } };
}

test("shows exceeded, at-allowance and not-configured usage states without inventing a remainder (task 162)", async ({ page }) => {
  const mocked = await mockSubscriptionPage(page);
  await page.goto("/#subscription");

  const panel = page.getByRole("region", { name: "Subscription usage" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Period dates exist, but their connection to the document allowance is unconfirmed.");

  const users = panel.locator(".subscription-usage-card").filter({ hasText: "Allowance exceeded" });
  await expect(users.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  await expect(users).toContainText("Above allowance");
  await expect(users.locator("dd").nth(0)).toHaveText("7");
  await expect(users.locator("dd").nth(1)).toHaveText("5");
  await expect(users.locator("dd").nth(2)).toHaveText("0");
  await expect(users.locator("dd").nth(3)).toHaveText("2");
  // The progress bar is capped at the allowance even when usage exceeds it.
  const progress = users.locator("progress");
  await expect(progress).toHaveAttribute("max", "5");
  await expect(progress).toHaveAttribute("value", "5");

  const employees = panel.locator(".subscription-usage-card").filter({ hasText: "At allowance" });
  await expect(employees.getByRole("heading", { name: "Employees", exact: true })).toBeVisible();
  await expect(employees).not.toContainText("Above allowance");

  const documents = panel.locator(".subscription-usage-card").filter({ hasText: "Allowance not configured" });
  await expect(documents.getByRole("heading", { name: "Posted documents", exact: true })).toBeVisible();
  await expect(documents.locator("dd").nth(0)).toHaveText("42");
  await expect(documents.locator("dd").nth(1)).toHaveText("Not configured");
  await expect(documents).not.toContainText("Remaining");
  await expect(documents).not.toContainText("Above allowance");
  await expect(documents.locator("progress")).toHaveCount(0);
  await expect(panel).toContainText("An absent allowance means neither zero nor unlimited use.");

  const readsBeforeRefresh = mocked.usageReads();
  await panel.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => mocked.usageReads()).toBe(readsBeforeRefresh + 1);
  await expect(panel.locator(".subscription-usage-card").filter({ hasText: "Allowance exceeded" })).toBeVisible();
});

test("shows the translated usage error and recovers on retry (task 162)", async ({ page }) => {
  const mocked = await mockSubscriptionPage(page, { usageFailsOnce: true });
  await page.goto("/#subscription");

  const panel = page.getByRole("region", { name: "Subscription usage" });
  await expect(panel.getByRole("alert")).toContainText("Usage is unavailable");
  await expect(panel.getByRole("alert")).toContainText("unavailable usage does not mean zero usage");
  const readsBeforeRetry = mocked.usageReads();
  mocked.allowUsage();
  await panel.getByRole("button", { name: "Try again", exact: true }).click();

  await expect(panel.locator(".subscription-usage-card").filter({ hasText: "Allowance exceeded" })).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(mocked.usageReads()).toBe(readsBeforeRetry + 1);
});

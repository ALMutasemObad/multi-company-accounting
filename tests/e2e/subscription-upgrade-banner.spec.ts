import { expect, test, type Page, type Route } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

// Task 161 (#391): the home-page subscription upgrade banner. No e2e spec
// mentioned the banner before this file (grep for upgrade/banner in
// tests/e2e was empty); subscription-lifecycle.spec.ts covers the
// subscription page itself, not the home banner, its dismissal, or its
// permission gate. The API is mocked with the OpenAPI shapes from
// packages/contracts/openapi.yaml; the UI is the real one.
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

const snapshot = (status: string) => ({
  company,
  subscription: { status, version: 3, startsAt: "2026-08-01T00:00:00.000Z", trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
  current: currentChange,
  effectiveModules: [{ id: "31", code: "CORE_ACCOUNTING", displayName: "Core accounting", source: "PLAN" }],
  scheduled: null, pending: null, history: [currentChange], meta, generatedAt: "2026-08-30T00:00:00.000Z",
});

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function mockHome(page: Page, permissions: string[], status = "ACTIVE") {
  let subscriptionReads = 0;
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
    if (path === "/auth/csrf") return json(route, authenticatedCsrfResponse());
    if (path === "/auth/companies") return json(route, { data: [company] });
    if (path === "/auth/me") return json(route, {
      user: { id: "1", displayName: "E2E Operator" }, selectedCompany: company,
      modules: [], permissions,
    });
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/platform/capabilities") return json(route, { platformOperations: false });
    if (path === "/subscription" && request.method() === "GET") {
      subscriptionReads += 1;
      return json(route, snapshot(status));
    }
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
    if (path === "/subscription/billing/invoices" || path === "/subscription/billing/payments") {
      return json(route, {
        provider: { available: false, provider: "DISABLED", environment: "DEVELOPMENT", developmentOnly: false },
        items: [], meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
      });
    }
    if (request.method() === "GET") return json(route, { data: [], meta: { ...meta, total: 0, totalPages: 0 } });
    return route.fulfill({ status: 204, body: "" });
  });
  return { subscriptionReads: () => subscriptionReads };
}

const banner = (page: Page) => page.locator(".subscription-upgrade-banner");

test("shows the upgrade banner on home and its action opens the subscription page (task 161)", async ({ page }) => {
  await mockHome(page, ["subscriptions.view", "subscriptions.manage"]);
  await page.goto("/#home");

  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByRole("heading", { name: "Subscription and plans" })).toBeVisible();
  await expect(banner(page)).toContainText("Review the subscription status and options documented in the plan catalog.");
  await banner(page).getByRole("button", { name: "View plans", exact: true }).click();

  await expect(page).toHaveURL(/#subscription$/u);
  await expect(page.getByRole("heading", { name: "Subscription & plan" })).toBeVisible();
});

test("dismissing the banner keeps it hidden across in-app navigation without re-reading the subscription (task 161)", async ({ page }) => {
  const mocked = await mockHome(page, ["subscriptions.view", "subscriptions.manage"]);
  await page.goto("/#home");

  await expect(banner(page)).toBeVisible();
  const readsBeforeDismiss = mocked.subscriptionReads();
  expect(readsBeforeDismiss).toBeGreaterThan(0);
  await banner(page).getByRole("button", { name: "Hide", exact: true }).click();
  await expect(banner(page)).toHaveCount(0);

  await page.goto("/#subscription");
  await expect(page.getByRole("heading", { name: "Subscription & plan" })).toBeVisible();
  const readsOnSubscriptionPage = mocked.subscriptionReads();
  await page.goto("/#home");
  await expect(page.getByRole("heading", { name: "Every company workflow in one place" })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  // The dismissed banner does not trigger another commercial read on home.
  expect(mocked.subscriptionReads()).toBe(readsOnSubscriptionPage);
});

test("hides the banner and skips the subscription read without the manage permission (task 161)", async ({ page }) => {
  const mocked = await mockHome(page, ["subscriptions.view"]);
  await page.goto("/#home");

  await expect(page.getByRole("heading", { name: "Every company workflow in one place" })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  expect(mocked.subscriptionReads()).toBe(0);
});

test("offers review instead of an upsell when the subscription is past due (task 161)", async ({ page }) => {
  await mockHome(page, ["subscriptions.view", "subscriptions.manage"], "PAST_DUE");
  await page.goto("/#home");

  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByRole("button", { name: "Review subscription", exact: true })).toBeVisible();
  await expect(banner(page).getByRole("button", { name: "View plans", exact: true })).toHaveCount(0);
});

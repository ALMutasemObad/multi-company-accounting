import { expect, test } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

/**
 * Public plans and registration (issue #305): a visitor compares the
 * public catalog, chooses a plan, lands on registration with the choice
 * remembered as intent only, submits, and resends the verification link.
 * Every API call is mocked in the browser, so no real email is sent and no
 * subscription is bought or activated. Bodies follow
 * PublicSubscriptionPlanPage, RegistrationOptionsResponse,
 * RegistrationStartRequest, RegistrationResendRequest and
 * RegistrationPendingResponse. onboarding-and-first-document.spec.ts
 * already registers against the real API without a plan; the public
 * catalog and the plan-intent path were not covered in tests/e2e.
 */
const plan = (overrides: Record<string, unknown>) => ({
  id: "101",
  displayName: "E2E-REG Starter",
  description: "For a first business.",
  billingCycle: "MONTHLY",
  currencyCode: "SAR",
  recurringFee: "0.0000",
  includedUsers: 1,
  includedEmployees: 2,
  includedPostedDocuments: 50,
  pricePerAdditionalUser: null,
  pricePerAdditionalEmployee: null,
  pricePerAdditionalPostedDocument: null,
  trialDays: 14,
  taxRate: "0.0000",
  requiresApproval: false,
  modules: [
    { code: "CORE_ACCOUNTING", displayName: "E2E-REG Accounting", selectionMode: "INCLUDED", additionalRecurringFee: null },
  ],
  ...overrides,
});

test("compares public plans, chooses one, registers, and resends verification", async ({ page }) => {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    let body: Record<string, unknown> = {};
    try {
      body = (request.postDataJSON() as Record<string, unknown> | null) ?? {};
    } catch {
      body = {};
    }
    const json = (payload: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/social/providers") return json({ google: false, apple: false });
    if (path === "/public/subscription-plans" && method === "GET") {
      const plans = [
        plan({}),
        plan({
          id: "102", displayName: "E2E-REG Growth", description: "For a growing team.",
          recurringFee: "99.0000", includedUsers: 5, includedEmployees: 10,
          includedPostedDocuments: 500, pricePerAdditionalUser: "10.0000",
          trialDays: 0, taxRate: "15.0000", requiresApproval: true,
          modules: [
            { code: "CORE_ACCOUNTING", displayName: "E2E-REG Accounting", selectionMode: "INCLUDED", additionalRecurringFee: null },
            { code: "POS", displayName: "E2E-REG Point of sale", selectionMode: "OPTIONAL", additionalRecurringFee: "20.0000" },
          ],
        }),
      ];
      return json({ plans, meta: { page: 1, pageSize: 9, total: plans.length, totalPages: 1 } });
    }
    if (path === "/auth/register/options" && method === "GET") {
      return json({
        currencies: [{ code: "SAR", nameAr: "ريال سعودي", decimals: 2 }],
        locales: ["ar", "en"],
        timezones: ["Asia/Riyadh", "UTC"],
        chartTemplates: [{ code: "GENERAL", nameAr: "عام", nameEn: "General" }],
        countries: [{ code: "SA", nameAr: "السعودية", nameEn: "Saudi Arabia" }],
        businessActivities: [{ code: "PROFESSIONAL_SERVICES", nameAr: "خدمات مهنية", nameEn: "Professional services" }],
        passwordPolicy: { minLength: 12, maxLength: 1024 },
      });
    }
    if ((path === "/auth/register" || path === "/auth/register/resend") && method === "POST") {
      writes.push({ path, body });
      return json({ status: "PENDING_VERIFICATION" }, 202);
    }
    return json({ code: "NOT_FOUND", requestId: "e2e-registration-124" }, 404);
  });

  // 1. The public catalog shows both offers with their allowances; nothing
  //    here needs a session and nothing is charged.
  await page.goto("/#plans");
  await expect(page.getByRole("heading", { name: "Compare. Choose. Build your business." })).toBeVisible();
  const starter = page.locator(".plans-card").filter({ hasText: "E2E-REG Starter" });
  const growth = page.locator(".plans-card").filter({ hasText: "E2E-REG Growth" });
  await expect(starter).toContainText("Trial period: 14 days");
  await expect(starter).toContainText("Included users: 1");
  await expect(growth).toContainText("Included users: 5");
  await expect(growth).toContainText("Posted documents per cycle: 500");
  await expect(growth).toContainText("E2E-REG Accounting");
  await expect(growth).toContainText("Subscription requests require review and approval.");

  // 2. Choosing a plan carries it as intent into registration; the page
  //    says plainly that no automatic payment or activation occurs.
  await growth.getByRole("link", { name: "Choose this plan — E2E-REG Growth" }).click();
  await expect(page).toHaveURL(/#register\?plan=102$/u);
  await expect(page.getByRole("heading", { name: "Create your account and company" })).toBeVisible();
  await expect(page.getByText("No automatic payment or activation occurs.")).toBeVisible();

  // 3. Register. The submitted body is exactly the contract fields; the
  //    chosen plan is not smuggled into it.
  const form = page.locator(".registration-form");
  await form.locator('[name="displayName"]').fill("E2E Owner");
  await form.locator('[name="email"]').fill("e2e.owner@example.test");
  await form.locator('[name="password"]').fill("E2E-Registration-Passphrase-2026!");
  await form.locator('[name="passwordConfirmation"]').fill("E2E-Registration-Passphrase-2026!");
  await form.locator('[name="organizationName"]').fill("E2E Organization");
  await form.locator('[name="companyName"]').fill("E2E Company");
  await form.locator('[name="phone"]').fill("+966500000000");
  await form.locator('[name="countryCode"]').selectOption("SA");
  await form.locator('[name="primaryBusinessActivityCode"]').selectOption("PROFESSIONAL_SERVICES");
  await form.locator('[name="timezone"]').selectOption("Asia/Riyadh");
  await form.locator('[name="baseCurrencyCode"]').selectOption("SAR");
  await form.locator('[name="chartTemplateCode"]').selectOption("GENERAL");
  await form.getByRole("button", { name: "Send verification link" }).click();

  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toEqual({
    path: "/auth/register",
    body: {
      email: "e2e.owner@example.test",
      password: "E2E-Registration-Passphrase-2026!",
      displayName: "E2E Owner",
      organizationName: "E2E Organization",
      companyName: "E2E Company",
      phone: "+966500000000",
      countryCode: "SA",
      primaryBusinessActivityCode: "PROFESSIONAL_SERVICES",
      timezone: "Asia/Riyadh",
      baseCurrencyCode: "SAR",
      locale: "en",
      chartTemplateCode: "GENERAL",
    },
  });

  // 4. Resending asks again for the same address and nothing else.
  await page.getByRole("button", { name: "Resend verification link" }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toEqual({
    path: "/auth/register/resend",
    body: { email: "e2e.owner@example.test" },
  });
});

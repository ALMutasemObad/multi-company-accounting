import { expect, test, type Page } from "@playwright/test";
import { authenticatedCsrfResponse } from "./auth-me-mock.js";

/**
 * Password reset (issue #304), simulated only: every API call is mocked in
 * the browser, so no real email is ever sent and no account exists. Bodies
 * follow PasswordResetStartRequest / PasswordResetAcceptedResponse /
 * PasswordResetCompleteRequest, and the invalid-token error follows the
 * Problem envelope with code PASSWORD_RESET_TOKEN_INVALID.
 * onboarding-and-first-document.spec.ts already submits the forgot form for
 * an unknown address against the real API; completing the reset from the
 * token link, the mismatch guard, and the invalid-token message were not
 * covered in tests/e2e.
 */
const validToken = "e2e-reset-token-0123456789abcdef0123456789";
const invalidToken = "e2e-expired-token-0123456789abcdef01234567";

type Write = { path: string; body: Record<string, unknown> };

async function mockPasswordResetApi(page: Page, writes: Write[]) {
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/u, "");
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
    if (path === "/auth/password/forgot" && method === "POST") {
      writes.push({ path, body });
      // The contract answer is the same whether the address exists or not.
      return json({ status: "ACCEPTED" }, 202);
    }
    if (path === "/auth/password/reset" && method === "POST") {
      writes.push({ path, body });
      if (body.token !== validToken) {
        return json(
          { code: "PASSWORD_RESET_TOKEN_INVALID", requestId: "e2e-password-reset-123" },
          400,
        );
      }
      return route.fulfill({ status: 204, body: "" });
    }
    return json({ code: "NOT_FOUND", requestId: "e2e-password-reset-123" }, 404);
  });
}

test("requests a recovery link, then sets a new password from the token link", async ({ page }) => {
  const writes: Write[] = [];
  await mockPasswordResetApi(page, writes);

  // 1. Ask for the link. The answer never reveals whether the account
  //    exists, and the request carries exactly email + locale.
  await page.goto("/#reset-password");
  await expect(page.getByRole("heading", { name: "Forgot your password" })).toBeVisible();
  await page.getByLabel("Email").fill("e2e.owner@example.test");
  await page.getByRole("button", { name: "Send recovery link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByText("If the address belongs to an active account")).toBeVisible();
  expect(writes).toEqual([
    { path: "/auth/password/forgot", body: { email: "e2e.owner@example.test", locale: "en" } },
  ]);

  // 2. Open the (simulated) emailed link. A mismatched confirmation is
  //    refused locally and sends nothing.
  await page.goto(`/#reset-password?token=${validToken}`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("E2E-New-Passphrase-2026!");
  await page.getByLabel("Confirm new password").fill("E2E-Different-Passphrase-2026!");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("alert")).toContainText("The passwords do not match.");
  expect(writes).toHaveLength(1);

  // 3. Matching passwords complete the reset; the token leaves the URL and
  //    the screen says previous sessions were revoked.
  await page.getByLabel("Confirm new password").fill("E2E-New-Passphrase-2026!");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
  await expect(page.getByText("Previous sessions were revoked.")).toBeVisible();
  expect(page.url()).not.toContain(validToken);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({
    path: "/auth/password/reset",
    body: { token: validToken, password: "E2E-New-Passphrase-2026!" },
  });

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});

test("an invalid or expired token shows the recovery-link error and changes nothing", async ({ page }) => {
  const writes: Write[] = [];
  await mockPasswordResetApi(page, writes);

  await page.goto(`/#reset-password?token=${invalidToken}`);
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("E2E-New-Passphrase-2026!");
  await page.getByLabel("Confirm new password").fill("E2E-New-Passphrase-2026!");
  await page.getByRole("button", { name: "Save password" }).click();

  await expect(page.getByText("This recovery link is invalid, expired, or has already been used.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  expect(writes).toEqual([
    { path: "/auth/password/reset", body: { token: invalidToken, password: "E2E-New-Passphrase-2026!" } },
  ]);
});

import { expect, test, type Page } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * POS sale-outcome recovery panel (issue #390): a durable marker left in
 * this browser by an earlier checkout attempt locks the basket on the
 * cashier screen until the server confirms the original outcome. The API
 * is mocked with state only inside this test; bodies follow
 * PosCheckoutRecoveryRequest and PosCheckoutRecoveryHttpResult
 * (UNKNOWN / CONFIRMED with PosCheckoutResult / REJECTED with
 * PosCheckoutRejection, every response carrying posContext). Recovery
 * only ever reads the outcome: no test may send POST /pos/checkouts.
 * No tests/e2e spec covered the recovery panel before this file
 * (pos-return/pos-shift cover returns and shifts, not recovery).
 */
const permissions = ["pos.checkout"];
const posContext = { userId: "1", companyId: "1" };
const attemptKey = "123e4567-e89b-42d3-a456-426614174000";
// The marker key the panel reads for the mocked user/company (both "1").
const markerKey = `pos-recovery:v1:${JSON.stringify(["1", "1"])}`;

const confirmedResult = {
  id: "9001",
  completedAt: "2026-12-28T08:00:00.000Z",
  invoice: {
    id: "9002", documentNumber: "SI-E2E-160", status: "POSTED",
    customerName: "E2E-POS Walk-in", total: "115.0000", baseTotal: "115.0000",
    generatedJournalEntryIds: ["9004"],
  },
  receipt: {
    id: "9003", documentNumber: "RC-E2E-160", status: "POSTED",
    generatedJournalEntryIds: ["9005"],
  },
};

type Outcome =
  | { outcome: "UNKNOWN" }
  | { outcome: "CONFIRMED"; result: typeof confirmedResult }
  | { outcome: "REJECTED"; rejection: { code: "POS_CHECKOUT_REJECTED"; reason: string } };

async function setupRecovery(page: Page, initial: Outcome, marker: string) {
  const state = {
    outcome: initial,
    recoveryBodies: [] as Array<Record<string, unknown>>,
    checkoutPosts: [] as Array<Record<string, unknown>>,
  };
  await mockWave4Api(page, {
    permissions,
    modules: ["POS"],
    handler: async (request, respond) => {
      const { path, method, body, url } = request;
      const pos = async (payload: Record<string, unknown>, status = 200) => {
        await respond.json({ ...payload, posContext }, status);
        return true;
      };
      if (path === "/pos/context/identity") return pos({});
      if (path === "/pos/checkouts/recovery" && method === "POST") {
        state.recoveryBodies.push(body);
        return pos({ ...state.outcome });
      }
      if (path === "/pos/checkouts" && method === "POST") {
        // Recovery must never resend the sale; record it so tests fail.
        state.checkoutPosts.push(body);
        return pos({}, 500);
      }
      if (path === "/pos/context/period") {
        return pos({
          documentDate: url.searchParams.get("documentDate"),
          status: "RESOLVED",
          period: { id: "1001", name: "E2E-POS period", startDate: "2020-01-01", endDate: "2030-12-31", status: "OPEN", version: 0 },
        });
      }
      if (path.startsWith("/pos/")) {
        return pos({
          data: [],
          meta: { page: 1, pageSize: Number(url.searchParams.get("pageSize") ?? 20), total: 0, totalPages: 0 },
        });
      }
      return false;
    },
  });
  await page.addInitScript(
    ([key, raw]) => localStorage.setItem(key, raw),
    [markerKey, marker] as const,
  );
  return state;
}

const markerAt = (startedAt: number) => JSON.stringify({ version: 1, attemptKey, startedAt });
const storedMarker = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key), markerKey);

test("a confirmed original outcome shows the total, folds document details, and one New sale click clears the marker", async ({ page }) => {
  const state = await setupRecovery(
    page,
    { outcome: "CONFIRMED", result: confirmedResult },
    markerAt(Date.now() - 60_000),
  );

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  const panel = page.locator(".pos-recovery");
  await expect(panel.getByRole("heading", { name: "Recover sale outcome" })).toBeVisible();
  await expect(panel).toContainText("The server confirmed completion of the original sale attempt.");
  await expect(panel.locator(".pos-recovery-total")).toContainText("115.0000");
  // Document references stay folded until the cashier opens full details.
  await expect(panel.getByText("SI-E2E-160")).toBeHidden();
  await panel.locator(".pos-recovery-details summary").click();
  await expect(panel).toContainText("This is the original command outcome, not the current status of documents after any later reversal.");
  await expect(panel.getByText("SI-E2E-160")).toBeVisible();
  await expect(panel).toContainText("9002");
  await expect(panel).toContainText("RC-E2E-160");
  await expect(panel).toContainText("9003");
  // The panel checked the seeded attempt exactly once, by key only.
  expect(state.recoveryBodies).toEqual([{ attemptKey }]);
  expect(state.checkoutPosts).toEqual([]);

  await panel.getByRole("button", { name: "New sale", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect.poll(() => storedMarker(page)).toBeNull();
  expect(state.checkoutPosts).toEqual([]);
});

test("an expired unknown outcome stays locked until a manual check confirms it", async ({ page }) => {
  const state = await setupRecovery(
    page,
    { outcome: "UNKNOWN" },
    // Older than the 23-hour warning threshold: resending is over, but
    // checking still only reads and an absent result proves nothing.
    markerAt(Date.now() - 24 * 60 * 60 * 1000),
  );

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  const panel = page.locator(".pos-recovery");
  await expect(panel.getByRole("heading", { name: "Recover sale outcome" })).toBeVisible();
  await expect(panel).toContainText("The sale may already be complete. The basket stays locked until a confirmed result arrives, so do not create a replacement sale.");
  await expect(panel).toContainText("The time allowed to resend this sale has passed.");
  await expect(page.getByRole("button", { name: "Complete sale and receipt" })).toBeDisabled();
  expect(state.recoveryBodies).toEqual([{ attemptKey }]);
  await expect.poll(() => storedMarker(page)).toContain(attemptKey);

  state.outcome = { outcome: "CONFIRMED", result: confirmedResult };
  await panel.getByRole("button", { name: "Check sale outcome" }).click();
  await expect(panel).toContainText("The server confirmed completion of the original sale attempt.");
  await expect(panel).toContainText("SI-E2E-160");
  expect(state.recoveryBodies).toEqual([{ attemptKey }, { attemptKey }]);
  expect(state.checkoutPosts).toEqual([]);
});

test("a rejected outcome explains itself and Review and edit cart clears the marker without resending", async ({ page }) => {
  const state = await setupRecovery(
    page,
    { outcome: "REJECTED", rejection: { code: "POS_CHECKOUT_REJECTED", reason: "INSUFFICIENT_STOCK" } },
    markerAt(Date.now() - 60_000),
  );

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  const panel = page.locator(".pos-recovery");
  await expect(panel.getByRole("heading", { name: "Recover sale outcome" })).toBeVisible();
  await expect(panel).toContainText("The server confirmed this attempt was rejected without creating a financial effect. The sale will not be sent again automatically.");
  await expect(panel).toContainText("Review the details before confirming a new sale.");
  await expect(panel).toContainText("Insufficient quantity; negative stock is not allowed.");
  expect(state.recoveryBodies).toEqual([{ attemptKey }]);

  await panel.getByRole("button", { name: "Review and edit cart" }).click();
  await expect(panel).toBeHidden();
  await expect.poll(() => storedMarker(page)).toBeNull();
  expect(state.checkoutPosts).toEqual([]);
});

test("an unverifiable stored marker pauses selling and never asks the server", async ({ page }) => {
  const state = await setupRecovery(page, { outcome: "UNKNOWN" }, "not-a-marker{");

  await page.goto("/#pos");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();

  const panel = page.locator(".pos-recovery");
  await expect(panel.getByRole("heading", { name: "Recover sale outcome" })).toBeVisible();
  await expect(panel).toContainText("The sale recovery details in this browser could not be verified, so selling is paused. Do not clear site data to bypass the pause; ask an administrator.");
  await expect(page.getByRole("button", { name: "Complete sale and receipt" })).toBeDisabled();
  expect(state.recoveryBodies).toEqual([]);
  expect(state.checkoutPosts).toEqual([]);
});

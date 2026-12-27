import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api, type MockHandler, type MockRequest } from "./wave4-api-mock.js";

/**
 * ADR-072/073 wave-4 flows through the real UI with a mocked API. All data
 * carries the E2E-W4- prefix and lives only in each test's in-memory state,
 * so the run leaves nothing behind.
 */
test("notifies the approver of a new request and the requester of the decision (ADR-072)", async ({ page, browser, baseURL }) => {
  type Notice = {
    id: string;
    recipient: "approver" | "requester";
    kind: "APPROVAL_REQUESTED" | "APPROVAL_APPROVED";
    subjectType: string;
    approvalRequestId: string;
    readAt: string | null;
    createdAt: string;
  };
  // The mocked backend state both users share: deciding the request delivers
  // the decision notice to the requester, as the ADR-072 outbox handler does.
  const notices: Notice[] = [{
    id: "91", recipient: "approver", kind: "APPROVAL_REQUESTED", subjectType: "EMPLOYEE_EXPENSE_CLAIM",
    approvalRequestId: "81", readAt: null, createdAt: "2026-12-19T09:00:00.000Z",
  }];
  let approvalStatus: "PENDING" | "APPROVED" = "PENDING";
  const sent: MockRequest[] = [];
  const approval = () => ({
    id: "81",
    subjectType: "EMPLOYEE_EXPENSE_CLAIM",
    subjectId: "E2E-W4-CLAIM-1",
    subjectVersion: 1,
    subjectSnapshotHashSha256: "a".repeat(64),
    status: approvalStatus,
    makerCheckerRequired: true,
    requestedBy: { id: "3", displayName: "E2E-W4 Requester" },
    decision: approvalStatus === "APPROVED"
      ? { type: "APPROVE", actor: { id: "2", displayName: "E2E-W4 Approver" }, reason: null, decidedAt: "2026-12-19T09:10:00.000Z" }
      : null,
    version: approvalStatus === "APPROVED" ? 1 : 0,
    createdAt: "2026-12-19T09:00:00.000Z",
    updatedAt: "2026-12-19T09:00:00.000Z",
  });

  const handlerFor = (recipient: Notice["recipient"]): MockHandler => async (request, respond) => {
    const { path, method, url } = request;
    if (path === "/notifications" && method === "GET") {
      const mine = notices.filter((notice) => notice.recipient === recipient);
      await respond.json({ data: mine, unreadCount: mine.filter((notice) => !notice.readAt).length });
      return true;
    }
    const read = /^\/notifications\/(\d+)\/read$/u.exec(path);
    if (read && method === "POST") {
      sent.push(request);
      const notice = notices.find((item) => item.id === read[1] && item.recipient === recipient);
      if (notice && !notice.readAt) notice.readAt = "2026-12-19T09:05:00.000Z";
      await respond.empty();
      return true;
    }
    if (path === "/approval-requests/counts" && method === "GET") {
      await respond.json({
        counts: {
          PENDING: approvalStatus === "PENDING" ? 1 : 0,
          APPROVED: approvalStatus === "APPROVED" ? 1 : 0,
          REJECTED: 0,
          CANCELLED: 0,
        },
        total: 1,
      });
      return true;
    }
    if (path === "/approval-requests" && method === "GET") {
      const wanted = url.searchParams.get("status");
      const rows = !wanted || wanted === approvalStatus ? [approval()] : [];
      await respond.json({ data: rows, meta: listMeta(rows.length) });
      return true;
    }
    if (path === "/approval-requests/81/approve" && method === "POST") {
      sent.push(request);
      approvalStatus = "APPROVED";
      notices.push({
        id: "92", recipient: "requester", kind: "APPROVAL_APPROVED", subjectType: "EMPLOYEE_EXPENSE_CLAIM",
        approvalRequestId: "81", readAt: null, createdAt: "2026-12-19T09:10:00.000Z",
      });
      await respond.json(approval());
      return true;
    }
    return false;
  };

  // The approver is told a request is waiting, opens it from the bell, and decides.
  await mockWave4Api(page, {
    permissions: ["approvals.view", "approvals.decide"],
    modules: ["APPROVALS"],
    user: { id: "2", displayName: "E2E-W4 Approver" },
    handler: handlerFor("approver"),
  });
  await page.goto("/#approvals");
  await expect(page.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
  // ADR-134: the status tabs carry the counts the mock reports.
  await expect(page.getByRole("tab", { name: "Pending decision: 1 requests" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "All statuses: 1 requests" })).toBeVisible();
  await page.getByRole("button", { name: "1 unread notifications" }).click();
  const approverPanel = page.getByRole("region", { name: "Notifications" });
  await approverPanel
    .getByRole("button", { name: /Employee expense claim: a new request is waiting for your approval/u })
    .click();
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();

  const row = page.getByRole("row").filter({ hasText: "E2E-W4-CLAIM-1" });
  await expect(row).toContainText("E2E-W4 Requester");
  // ADR-131: approving is asked in the in-app dialog; a native dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await row.getByRole("button", { name: "Approve", exact: true }).click();
  const approveQuestion = page.getByRole("dialog", { name: "Approve this request" });
  await approveQuestion.getByRole("button", { name: "Approve", exact: true }).click();
  expect(nativeDialogs).toEqual([]);
  await expect(page.getByText("No requests in this status")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pending decision: 0 requests" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Approved: 1 requests" })).toBeVisible();
  const approveCall = sent.find((call) => call.path.endsWith("/approve"));
  expect(approveCall?.body).toMatchObject({ version: 0 });
  expect(approveCall?.headers["idempotency-key"]).toBeTruthy();

  // The requester, in a separate session, is told the decision and reads it.
  const requesterContext = await browser.newContext({ baseURL });
  try {
    const requesterPage = await requesterContext.newPage();
    await mockWave4Api(requesterPage, {
      permissions: ["approvals.view"],
      modules: ["APPROVALS"],
      user: { id: "3", displayName: "E2E-W4 Requester" },
      handler: handlerFor("requester"),
    });
    await requesterPage.goto("/#approvals");
    await expect(requesterPage.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
    await requesterPage.getByRole("button", { name: "1 unread notifications" }).click();
    const requesterPanel = requesterPage.getByRole("region", { name: "Notifications" });
    await requesterPanel
      .getByRole("button", { name: /Employee expense claim: your request was approved/u })
      .click();
    await expect(requesterPage.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await requesterPage.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(requesterPage.locator(".notification-item.unread")).toHaveCount(0);
    await expect(requesterPage.getByRole("button", { name: "Mark all as read" })).toHaveCount(0);
  } finally {
    await requesterContext.close();
  }
  expect(sent.filter((call) => call.path.endsWith("/read"))).toHaveLength(2);
});

test("turns on two-step verification, signs in with a code and a recovery code, then turns it off (ADR-073)", async ({ page }) => {
  // Mocked authenticator codes: setup confirmation, the next app code at
  // sign-in, and a later one to turn it off (a used code is never replayed).
  const confirmCode = "123456";
  const signInCode = "654321";
  const disableCode = "111222";
  let signedIn = true;
  let enabled = false;
  let pendingSetup = false;
  let recoveryCodes: string[] = [];
  const usedRecoveryCodes = new Set<string>();
  const sent: MockRequest[] = [];
  const user = { id: "4", displayName: "E2E-W4 Two-step user" };

  await mockWave4Api(page, {
    permissions: [],
    modules: ["CORE_ACCOUNTING"],
    user,
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/auth/me" && !signedIn) {
        await respond.json({ code: "UNAUTHORIZED" }, 401);
        return true;
      }
      if (path === "/auth/logout" && method === "POST") {
        signedIn = false;
        await respond.empty();
        return true;
      }
      if (path === "/auth/login" && method === "POST") {
        sent.push(request);
        if (enabled) {
          await respond.json({ code: "MFA_REQUIRED" }, 401);
        } else {
          signedIn = true;
          await respond.json({ user, csrfToken: "e2e-w4-login-csrf" });
        }
        return true;
      }
      if (path === "/auth/login/mfa" && method === "POST") {
        sent.push(request);
        const code = String(body.code ?? "");
        const recovery = recoveryCodes.includes(code) && !usedRecoveryCodes.has(code);
        if (code !== signInCode && !recovery) {
          await respond.json({ code: "INVALID_MFA_CODE" }, 401);
          return true;
        }
        if (recovery) usedRecoveryCodes.add(code);
        signedIn = true;
        await respond.json({ user, csrfToken: "e2e-w4-mfa-csrf" });
        return true;
      }
      if (path === "/auth/mfa" && method === "GET") {
        await respond.json({
          available: true,
          enabled,
          pendingSetup,
          recoveryCodesRemaining: recoveryCodes.length - usedRecoveryCodes.size,
        });
        return true;
      }
      if (path === "/auth/mfa/totp/setup" && method === "POST") {
        pendingSetup = true;
        await respond.json({
          secret: "E2EW4TOTPSECRET234567",
          otpauthUri: "otpauth://totp/E2E-W4?secret=E2EW4TOTPSECRET234567&issuer=E2E-W4",
        });
        return true;
      }
      if (path === "/auth/mfa/totp/confirm" && method === "POST") {
        sent.push(request);
        if (String(body.code) !== confirmCode) {
          await respond.json({ code: "INVALID_MFA_CODE" }, 401);
          return true;
        }
        enabled = true;
        pendingSetup = false;
        recoveryCodes = Array.from({ length: 10 }, (_, index) => `e2ew4-${String(index + 1).padStart(5, "0")}`);
        await respond.json({ recoveryCodes });
        return true;
      }
      if (path === "/auth/mfa/totp/disable" && method === "POST") {
        sent.push(request);
        if (String(body.code) !== disableCode) {
          await respond.json({ code: "INVALID_MFA_CODE" }, 401);
          return true;
        }
        enabled = false;
        recoveryCodes = [];
        usedRecoveryCodes.clear();
        await respond.empty();
        return true;
      }
      if (path === "/auth/social/accounts") {
        await respond.json({
          data: [
            { provider: "GOOGLE", status: "NOT_LINKED", linkedAt: null },
            { provider: "APPLE", status: "NOT_LINKED", linkedAt: null },
          ],
          recentAuthenticationRequired: false,
        });
        return true;
      }
      return false;
    },
  });

  const signOutToLogin = async (target: Page) => {
    await target.getByRole("button", { name: "Log out" }).click();
    await expect(target.getByLabel("Email address")).toBeVisible();
    // Return to account security after signing in, as a deep link would.
    await target.evaluate(() => { location.hash = "accountSecurity"; });
    await target.getByLabel("Email address").fill("e2e-w4@example.test");
    await target.getByLabel("Password", { exact: true }).fill("E2E-W4-password");
    await target.getByRole("button", { name: "Secure sign in" }).click();
  };

  // Turn it on: setup secret, confirm with an app code, save recovery codes.
  await page.goto("/#accountSecurity");
  await expect(page.getByRole("heading", { name: "Account security and sign-in methods" })).toBeVisible();
  await expect(page.getByText("Off: your password alone signs you in today.")).toBeVisible();
  await page.getByRole("button", { name: "Start setup" }).click();
  await expect(page.locator(".two-factor-secret code")).toHaveText("E2EW 4TOT PSEC RET2 3456 7");
  await page.getByLabel("Code from the app", { exact: true }).fill(confirmCode);
  await page.getByRole("button", { name: "Confirm and turn on" }).click();
  await expect(page.getByRole("heading", { name: "Save your recovery codes now" })).toBeVisible();
  const shownCodes = page.locator(".two-factor-codes li code");
  await expect(shownCodes).toHaveCount(10);
  const recoveryCode = (await shownCodes.first().textContent())!.trim();
  expect(recoveryCode).toMatch(/^e2ew4-\d{5}$/u);
  await page.getByRole("button", { name: "I saved them" }).click();
  await expect(page.getByText(/On: a code from the app is required/u)).toBeVisible();
  await expect(page.getByText("Recovery codes left: 10")).toBeVisible();

  // Sign in again: password first, then the authenticator code.
  await signOutToLogin(page);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  await page.getByLabel("Verification code").fill(signInCode);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page.getByRole("heading", { name: "Account security and sign-in methods" })).toBeVisible();
  await expect(page.getByText("Recovery codes left: 10")).toBeVisible();

  // Sign in with a recovery code instead; it is spent exactly once.
  await signOutToLogin(page);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  await page.getByLabel("Verification code").fill(recoveryCode);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(page.getByRole("heading", { name: "Account security and sign-in methods" })).toBeVisible();
  await expect(page.getByText("Recovery codes left: 9")).toBeVisible();

  // Turn it off with a fresh app code, then the password alone signs in.
  await page.getByLabel("Code from the app, or a recovery code to turn off").fill(disableCode);
  await page.getByRole("button", { name: "Turn off two-step verification" }).click();
  await expect(page.getByText("Off: your password alone signs you in today.")).toBeVisible();
  await signOutToLogin(page);
  await expect(page.getByRole("heading", { name: "Account security and sign-in methods" })).toBeVisible();
  await expect(page.getByLabel("Verification code")).toHaveCount(0);

  expect(sent.filter((call) => call.path === "/auth/login")).toHaveLength(3);
  expect(sent.filter((call) => call.path === "/auth/login/mfa").map((call) => call.body.code))
    .toEqual([signInCode, recoveryCode]);
});

test("keeps the approval inbox usable when the counts response is unusable (ADR-134)", async ({ page }) => {
  // Regression: a counts payload without the ADR-134 shape (the generic
  // list payload an unaware mock returns) used to crash the page render,
  // so the "Approval inbox" heading never appeared. The tabs and list
  // must render without count badges instead.
  await mockWave4Api(page, {
    permissions: ["approvals.view", "approvals.decide"],
    modules: ["APPROVALS"],
    user: { id: "2", displayName: "E2E-W4 Approver" },
    handler: async (request, respond) => {
      const { path, method } = request;
      if (path === "/approval-requests/counts" && method === "GET") {
        await respond.json({ data: [], meta: listMeta(0) });
        return true;
      }
      if (path === "/approval-requests" && method === "GET") {
        await respond.json({
          data: [{
            id: "81",
            subjectType: "EMPLOYEE_EXPENSE_CLAIM",
            subjectId: "E2E-W4-CLAIM-1",
            subjectVersion: 1,
            subjectSnapshotHashSha256: "a".repeat(64),
            status: "PENDING",
            makerCheckerRequired: true,
            requestedBy: { id: "3", displayName: "E2E-W4 Requester" },
            decision: null,
            version: 0,
            createdAt: "2026-12-19T09:00:00.000Z",
            updatedAt: "2026-12-19T09:00:00.000Z",
          }],
          meta: listMeta(1),
        });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#approvals");
  await expect(page.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pending decision", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /requests$/u })).toHaveCount(0);
  const row = page.getByRole("row").filter({ hasText: "E2E-W4-CLAIM-1" });
  await expect(row).toContainText("E2E-W4 Requester");
  await expect(row.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
});

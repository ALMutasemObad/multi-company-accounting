import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/** ADR-050 leave requests through the real UI with a mocked API whose state lives only in this test. */
const requestId = "22222222-2222-4222-8222-222222222222";
const employee = { id: "7", employeeNumber: "EMP-7", nameAr: "سارة", nameEn: "Sara" };
const leaveType = { id: "3", code: "ANNUAL", nameAr: "سنوية", nameEn: "Annual leave" };

test("requests leave, sends and withdraws it, and records an early return (ADR-050)", async ({ page }) => {
  let status: "NONE" | "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "CANCELLED" = "NONE";
  let version = 0;
  let actualEndDate: string | null = null;
  let loseNextAnswer = true;
  const posts: Array<{ path: string; body: Record<string, unknown>; key: string | undefined }> = [];
  const requests = () => status === "NONE" ? [] : [{
    id: requestId, employee, leaveType, status, startDate: "2020-01-05", endDate: "2020-01-09", startHalf: true, endHalf: false, days: 4.5, reason: "Family trip",
    decidedBy: null, decisionReason: null, cancelReason: null, actualEndDate, actualEndHalf: false, actualDays: actualEndDate ? 2.5 : null,
    returnReason: actualEndDate ? "Called back" : null, ownedByMe: true, version, createdAt: "2020-01-01T08:00:00.000Z",
  }];

  await mockWave4Api(page, {
    permissions: ["hr.leave.request", "hr.leave.view", "hr.leave.manage"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method, url, body, headers }, respond) => {
      if (method === "GET" && path === "/hr/leave/my") {
        await respond.json({
          employee, leaveTypes: [{ ...leaveType, allowHalfDay: true }], requests: requests(),
          balances: [{ id: "9", leaveType, leaveYear: 2020, entitlementDays: 30, currentBalanceDays: 30, pendingDays: status === "PENDING_APPROVAL" ? 4.5 : 0 }],
        });
        return true;
      }
      if (method === "GET" && path === "/hr/leave/requests") {
        const wanted = url.searchParams.get("status");
        const rows = requests().filter((row) => !wanted || row.status === wanted);
        await respond.json({ data: rows, meta: listMeta(rows.length) });
        return true;
      }
      if (method === "GET" || !(path.startsWith("/hr/leave/requests") || path.startsWith("/approval-requests"))) return false;
      posts.push({ path, body, key: headers["idempotency-key"] });
      if (path === "/hr/leave/requests" && loseNextAnswer) {
        loseNextAnswer = false;
        await respond.json({ status: 503, code: "CONCURRENCY_RETRY_EXHAUSTED" }, 503);
        return true;
      }
      if (path === "/hr/leave/requests") status = "DRAFT";
      else {
        version += 1;
        if (path === "/approval-requests") status = "PENDING_APPROVAL";
        else if (path === "/approval-requests/cancel") status = "CANCELLED";
        else actualEndDate = "2020-01-07";
      }
      await respond.json({ id: requestId, version }, path === "/hr/leave/requests" ? 201 : 200);
      return true;
    },
  });

  await page.goto("/#leaveRequests");
  await page.getByRole("button", { name: "Request leave", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Leave type", exact: true }).selectOption({ label: "Annual leave" });
  await dialog.getByLabel("First day of leave", { exact: true }).fill("2020-01-05");
  await dialog.getByLabel("Last day of leave", { exact: true }).fill("2020-01-09");
  await dialog.getByLabel("Starts at midday on the first day", { exact: true }).check();
  await dialog.getByLabel("Reason (optional)", { exact: true }).fill("Family trip");
  await dialog.getByRole("button", { name: "Request leave", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Request leave", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // A lost answer is retried with the same key, so the server cannot create two requests.
  expect(posts).toHaveLength(2);
  expect(posts[0]!.key).toBeTruthy();
  expect(posts[1]!.key).toBe(posts[0]!.key);
  expect(posts[1]!.body).toEqual({ leaveTypeId: "3", startDate: "2020-01-05", endDate: "2020-01-09", startHalf: true, endHalf: false, reason: "Family trip" });

  const mine = page.getByRole("region", { name: "My leave", exact: true });
  await expect(mine).toContainText("4.5");
  // Task 56: period in interface language, half day as its own badge,
  // balance with its unit, and the destructive draft button in danger style.
  await expect(mine).toContainText("Jan 5, 2020");
  await expect(mine).toContainText("Jan 9, 2020");
  await expect(mine.locator(".leave-half-badge").first()).toHaveText("from midday");
  await expect(page.getByRole("region", { name: "My balances", exact: true })).toContainText("30 days");
  await expect(mine.getByRole("button", { name: "Discard draft", exact: true })).toHaveClass(/danger/);
  await mine.getByRole("button", { name: "Send for approval", exact: true }).click();
  await mine.getByRole("button", { name: "Withdraw", exact: true }).click();
  // Withdrawing is final; a correction is a new request.
  await expect(mine).toContainText("Cancelled");
  await expect(mine.getByRole("button")).toHaveCount(0);
  expect(posts.slice(2).map((post) => [post.path, post.body])).toEqual([
    ["/approval-requests", { subjectType: "LEAVE_REQUEST", subjectId: requestId, subjectVersion: 0 }],
    ["/approval-requests/cancel", { subjectType: "LEAVE_REQUEST", subjectId: requestId, subjectVersion: 1 }],
  ]);

  status = "APPROVED";
  // Task 63: the company list lives behind its tab; my leave opens first.
  await page.getByRole("tab", { name: "All company requests", exact: true }).click();
  const all = page.getByRole("region", { name: "All company requests", exact: true });
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("APPROVED");
  await expect(all.getByRole("button", { name: "Cancel leave", exact: true })).toHaveClass(/danger/);
  await all.getByRole("button", { name: "Record early return", exact: true }).click();
  await dialog.getByLabel("Last day really taken", { exact: true }).fill("2020-01-07");
  await dialog.getByLabel("Reason", { exact: true }).fill("Called back");
  await dialog.getByRole("button", { name: "Record early return", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts.at(-1)).toMatchObject({ path: `/hr/leave/requests/${requestId}/return`, body: { version: 2, lastLeaveDate: "2020-01-07", lastHalf: false, reason: "Called back" } });
  await expect(all).toContainText("Returned early; planned end Jan 9, 2020");
  await expect(all.getByRole("button")).toHaveCount(0);
});

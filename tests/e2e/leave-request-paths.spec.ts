import { expect, test, type Page } from "@playwright/test";
import { listMeta, mockWave4Api, type MockRespond } from "./wave4-api-mock.js";

/**
 * ADR-050 leave-request paths that leave-requests.spec.ts does not reach
 * (task 103, issue #283). That file already covers a half day at the start
 * ("from midday") and a full-day early return; here are the other halves of
 * those paths, cancelling an approved leave before it starts, and the
 * overlap message. Every mock body follows packages/contracts/openapi.yaml:
 * HrLeaveType, MyHrLeaveBalance, HrLeaveRequest, HrLeaveRequestCommandResult
 * and Problem, with all required fields and no invented ones.
 */
const employeeId = "11111111-1111-4111-8111-111111111111";
const leaveTypeId = "33333333-3333-4333-8333-333333333333";
const balanceId = "99999999-9999-4999-8999-999999999999";
const draftId = "22222222-2222-4222-8222-222222222222";
const approvedId = "44444444-4444-4444-8444-444444444444";

const employee = { id: employeeId, employeeNumber: "EMP-7", nameAr: "سارة", nameEn: "Sara" };
const leaveTypeRef = { id: leaveTypeId, code: "ANNUAL", nameAr: "سنوية", nameEn: "Annual leave" };
const leaveType = {
  ...leaveTypeRef, description: null, isActive: true, countMode: "WORKING_DAYS",
  annualEntitlementDays: 30, longServiceEntitlementDays: 30, longServiceYears: 5,
  carryOverCapDays: null, effectiveCarryOverCapDays: 0, allowNegativeBalance: false,
  negativeBalanceLimitDays: 0, allowHalfDay: true, setsOnLeaveStatus: true,
  deductsBalance: true, statutoryWarnings: [], version: 0,
  createdAt: "2020-01-01T08:00:00.000Z", updatedAt: "2020-01-01T08:00:00.000Z",
};

type LeaveRow = ReturnType<typeof leaveRow>;
function leaveRow(overrides: Partial<{
  id: string; status: string; startDate: string; endDate: string;
  startHalf: boolean; endHalf: boolean; days: number; reason: string | null;
  decidedBy: string | null;
  cancelReason: string | null; actualEndDate: string | null; actualEndHalf: boolean;
  actualDays: number | null; returnReason: string | null; version: number;
}> = {}) {
  return {
    id: approvedId, employee, leaveType: leaveTypeRef, status: "APPROVED",
    startDate: "2020-01-05", endDate: "2020-01-09", startHalf: false, endHalf: false,
    days: 5, reason: null, decidedBy: "Manager", decisionReason: null, cancelReason: null,
    actualEndDate: null, actualEndHalf: false, actualDays: null, returnReason: null,
    ownedByMe: true, version: 2, createdAt: "2020-01-01T08:00:00.000Z", ...overrides,
  };
}

/** A date `offset` days from the test run, so "before the leave starts" stays true whenever CI runs. */
function dateFromToday(offset: number) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type Post = { path: string; body: Record<string, unknown> };

/**
 * The mocked API: state lives in `state`, which each test mutates from its
 * command handler exactly as the real commands would (status, version and
 * the balance the deduction returns to).
 */
async function mockLeave(
  page: Page,
  state: { rows: LeaveRow[]; balanceDays: number },
  command: (post: Post, respond: MockRespond) => Promise<void>,
) {
  const posts: Post[] = [];
  await mockWave4Api(page, {
    permissions: ["hr.leave.request", "hr.leave.view", "hr.leave.manage"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method, url, body }, respond) => {
      if (method === "GET" && path === "/hr/leave/my") {
        const year = Number(state.rows[0]?.startDate.slice(0, 4) ?? new Date().getFullYear());
        await respond.json({
          employee, leaveTypes: [leaveType], requests: state.rows,
          balances: [{
            id: balanceId, employee, leaveType: leaveTypeRef, leaveYear: year,
            periodStart: `${year}-01-01`, periodEndExclusive: `${year + 1}-01-01`,
            entitlementDays: 30, currentBalanceDays: state.balanceDays, pendingDays: 0,
            version: 1, createdAt: "2020-01-01T08:00:00.000Z", updatedAt: "2020-01-01T08:00:00.000Z",
          }],
        });
        return true;
      }
      if (method === "GET" && path === "/hr/leave/requests") {
        const wanted = url.searchParams.get("status");
        const rows = state.rows.filter((row) => !wanted || row.status === wanted);
        await respond.json({ data: rows, meta: listMeta(rows.length) });
        return true;
      }
      if (method === "GET") return false;
      const post = { path, body };
      posts.push(post);
      await command(post, respond);
      return true;
    },
  });
  return posts;
}

test("ends a leave request at midday on the last day (half day)", async ({ page }) => {
  const state = { rows: [] as LeaveRow[], balanceDays: 30 };
  const posts = await mockLeave(page, state, async (_post, respond) => {
    state.rows = [leaveRow({
      id: draftId, status: "DRAFT", startDate: "2027-01-04", endDate: "2027-01-06",
      endHalf: true, days: 2.5, reason: "Family trip", decidedBy: null, version: 0,
    })];
    await respond.json({ id: draftId, version: 0 }, 201);
  });

  await page.goto("/#leaveRequests");
  await page.getByRole("button", { name: "Request leave", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Leave type", exact: true }).selectOption({ label: "Annual leave" });
  await dialog.getByLabel("First day of leave", { exact: true }).fill("2027-01-04");
  await dialog.getByLabel("Last day of leave", { exact: true }).fill("2027-01-06");
  await expect(dialog.getByLabel("Starts at midday on the first day", { exact: true })).not.toBeChecked();
  await dialog.getByLabel("Ends at midday on the last day", { exact: true }).check();
  await dialog.getByLabel("Reason (optional)", { exact: true }).fill("Family trip");
  await dialog.getByRole("button", { name: "Request leave", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts).toEqual([{
    path: "/hr/leave/requests",
    body: { leaveTypeId, startDate: "2027-01-04", endDate: "2027-01-06", startHalf: false, endHalf: true, reason: "Family trip" },
  }]);

  const mine = page.getByRole("region", { name: "My leave", exact: true });
  await expect(mine).toContainText("Draft");
  await expect(mine).toContainText("2.5");
  // Only the closing half is badged; the first day is taken in full.
  await expect(mine.locator(".leave-half-badge")).toHaveCount(1);
  await expect(mine.locator(".leave-half-badge")).toHaveText("until midday");
});

test("records an early return that ends at midday and gives the rest back", async ({ page }) => {
  const row = leaveRow({ version: 3 });
  const state = { rows: [row], balanceDays: 25 };
  const posts = await mockLeave(page, state, async (_post, respond) => {
    Object.assign(row, {
      actualEndDate: "2020-01-07", actualEndHalf: true, actualDays: 2.5,
      returnReason: "Called back", version: 4,
    });
    state.balanceDays = 27.5;
    await respond.json({ id: approvedId, version: 4 });
  });

  await page.goto("/#leaveRequests");
  await page.getByRole("tab", { name: "All company requests", exact: true }).click();
  const all = page.getByRole("region", { name: "All company requests", exact: true });
  await all.getByRole("button", { name: "Record early return", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Last day really taken", { exact: true }).fill("2020-01-07");
  await dialog.getByLabel("Ends at midday on the last day", { exact: true }).check();
  await dialog.getByLabel("Reason", { exact: true }).fill("Called back");
  await dialog.getByRole("button", { name: "Record early return", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts).toEqual([{
    path: `/hr/leave/requests/${approvedId}/return`,
    body: { version: 3, lastLeaveDate: "2020-01-07", lastHalf: true, reason: "Called back" },
  }]);

  await expect(all).toContainText("Returned early; planned end Jan 9, 2020");
  await expect(all.locator(".leave-half-badge")).toHaveText("until midday");
  await expect(all).toContainText("2.5");
  await expect(all).toContainText("Called back");
  await expect(all.getByRole("button")).toHaveCount(0);
  await page.getByRole("tab", { name: "My leave", exact: true }).click();
  await expect(page.getByRole("region", { name: "My balances", exact: true })).toContainText("27.5 days");
});

test("cancels an approved leave before its first day and returns every day", async ({ page }) => {
  const row = leaveRow({ startDate: dateFromToday(14), endDate: dateFromToday(18) });
  const state = { rows: [row], balanceDays: 25 };
  const posts = await mockLeave(page, state, async (_post, respond) => {
    Object.assign(row, { status: "CANCELLED", cancelReason: "Plans changed", version: 3 });
    state.balanceDays = 30;
    await respond.json({ id: approvedId, version: 3 });
  });

  await page.goto("/#leaveRequests");
  await page.getByRole("tab", { name: "All company requests", exact: true }).click();
  const all = page.getByRole("region", { name: "All company requests", exact: true });
  // Before the leave starts there is nothing to return from: cancel is the only command.
  await expect(all.getByRole("button", { name: "Record early return", exact: true })).toHaveCount(0);
  await all.getByRole("button", { name: "Cancel leave", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Every deducted day returns to the balance.");
  await dialog.getByLabel("Reason", { exact: true }).fill("Plans changed");
  await dialog.getByRole("button", { name: "Cancel leave", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(posts).toEqual([{
    path: `/hr/leave/requests/${approvedId}/cancel`,
    body: { version: 2, reason: "Plans changed" },
  }]);

  await expect(all).toContainText("Cancelled");
  await expect(all).toContainText("Plans changed");
  await expect(all.getByRole("button")).toHaveCount(0);
  await page.getByRole("tab", { name: "My leave", exact: true }).click();
  await expect(page.getByRole("region", { name: "My balances", exact: true })).toContainText("30 days");
});

test("shows the overlap message when a draft is sent over an approved leave", async ({ page }) => {
  const state = {
    rows: [
      leaveRow({
        id: draftId, status: "DRAFT", startDate: "2027-02-08", endDate: "2027-02-10",
        days: 3, decidedBy: null, version: 0,
      }),
      leaveRow({ startDate: "2027-02-09", endDate: "2027-02-12", days: 4 }),
    ],
    balanceDays: 26,
  };
  const posts = await mockLeave(page, state, async (_post, respond) => {
    // Overlap is checked when the draft is sent for approval, not when saved.
    await respond.json({
      code: "LEAVE_OVERLAP",
      messageAr: "تتداخل الفترة مع إجازة أخرى معتمدة أو بانتظار الاعتماد.",
      requestId: "e2e-leave-overlap",
    }, 422);
  });

  await page.goto("/#leaveRequests");
  const mine = page.getByRole("region", { name: "My leave", exact: true });
  await mine.getByRole("button", { name: "Send for approval", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The dates overlap another approved or pending leave.");
  expect(posts).toEqual([{
    path: "/approval-requests",
    body: { subjectType: "LEAVE_REQUEST", subjectId: draftId, subjectVersion: 0 },
  }]);
  // The draft stays a draft, ready to be edited to other dates.
  await expect(mine).toContainText("Draft");
  await expect(mine.getByRole("button", { name: "Send for approval", exact: true })).toBeEnabled();
});

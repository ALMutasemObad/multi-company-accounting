import { expect, test } from "@playwright/test";
import { mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 104: employee self-service leave view (ADR-050). A user linked to an
 * employee record, holding only hr.leave.request, sees their own balances and
 * requests alone: no company list, no colleague rows, and the company-wide
 * requests endpoint is never called. An unlinked account gets the linking
 * notice and no request button. Mock payloads follow MyHrLeaveResponse in
 * packages/contracts/openapi.yaml with every required field.
 */
const employee = {
  id: "77777777-7777-4777-8777-777777777777",
  employeeNumber: "EMP-7",
  nameAr: "سارة",
  nameEn: "Sara",
};
const leaveTypeRef = {
  id: "33333333-3333-4333-8333-333333333333",
  code: "ANNUAL",
  nameAr: "سنوية",
  nameEn: "Annual leave",
};
const leaveType = {
  ...leaveTypeRef,
  description: null,
  isActive: true,
  countMode: "WORKING_DAYS",
  annualEntitlementDays: 21,
  longServiceEntitlementDays: 30,
  longServiceYears: 5,
  carryOverCapDays: null,
  effectiveCarryOverCapDays: 0,
  allowNegativeBalance: false,
  negativeBalanceLimitDays: 0,
  allowHalfDay: true,
  setsOnLeaveStatus: true,
  deductsBalance: true,
  statutoryWarnings: [],
  version: 0,
  createdAt: "2026-01-01T08:00:00.000Z",
  updatedAt: "2026-01-01T08:00:00.000Z",
};
const balance = {
  id: "99999999-9999-4999-8999-999999999999",
  employee,
  leaveType: leaveTypeRef,
  leaveYear: 2026,
  periodStart: "2026-01-01",
  periodEndExclusive: "2027-01-01",
  entitlementDays: 21,
  currentBalanceDays: 17.5,
  pendingDays: 2,
  version: 0,
  createdAt: "2026-01-01T08:00:00.000Z",
  updatedAt: "2026-01-01T08:00:00.000Z",
};
const ownRequest = {
  id: "22222222-2222-4222-8222-222222222222",
  employee,
  leaveType: leaveTypeRef,
  status: "DRAFT",
  startDate: "2026-02-01",
  endDate: "2026-02-03",
  startHalf: false,
  endHalf: false,
  days: 2,
  reason: "Family trip",
  decidedBy: null,
  decisionReason: null,
  cancelReason: null,
  actualEndDate: null,
  actualEndHalf: false,
  actualDays: null,
  returnReason: null,
  ownedByMe: true,
  version: 0,
  createdAt: "2026-01-15T08:00:00.000Z",
};

test("linked employee sees only their own balances and requests (task 104)", async ({ page }) => {
  const called: string[] = [];
  await mockWave4Api(page, {
    permissions: ["hr.leave.request"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method }, respond) => {
      called.push(`${method} ${path}`);
      if (method === "GET" && path === "/hr/leave/my") {
        await respond.json({ employee, leaveTypes: [leaveType], balances: [balance], requests: [ownRequest] });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#leaveRequests");
  await expect(page.getByRole("heading", { name: "My leave", exact: true })).toBeVisible();
  // Own balance only: entitlement, remaining and pending from the mock.
  const balances = page.getByRole("region", { name: "My balances", exact: true });
  await expect(balances).toContainText("Annual leave");
  await expect(balances).toContainText("21 days");
  await expect(balances).toContainText("17.5 days");
  await expect(balances).toContainText("2 days");
  // Own request with its draft actions, and no employee column naming anyone.
  const mine = page.getByRole("region", { name: "My leave", exact: true });
  await expect(mine).toContainText("Family trip");
  await expect(mine.getByRole("button", { name: "Send for approval", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Request leave", exact: true })).toBeVisible();
  // No company section, no tabs, and the company-wide list is never fetched:
  // colleagues' requests and balances cannot reach this screen.
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByText("All company requests")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Request for an employee", exact: true })).toHaveCount(0);
  expect(called).toContain("GET /hr/leave/my");
  expect(called.filter((entry) => entry.startsWith("GET /hr/leave/requests"))).toEqual([]);
});

test("unlinked account is told to ask HR to link it (task 104)", async ({ page }) => {
  const called: string[] = [];
  await mockWave4Api(page, {
    permissions: ["hr.leave.request"],
    modules: ["CORE_ACCOUNTING", "HUMAN_RESOURCES"],
    handler: async ({ path, method }, respond) => {
      called.push(`${method} ${path}`);
      if (method === "GET" && path === "/hr/leave/my") {
        await respond.json({ employee: null, leaveTypes: [leaveType], balances: [], requests: [] });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#leaveRequests");
  await expect(page.getByRole("note")).toHaveText(
    "Your account is not linked to an employee in this company. Ask HR to link it.",
  );
  await expect(page.getByRole("button", { name: "Request leave", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "My balances", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  expect(called.filter((entry) => entry.startsWith("GET /hr/leave/requests"))).toEqual([]);
});

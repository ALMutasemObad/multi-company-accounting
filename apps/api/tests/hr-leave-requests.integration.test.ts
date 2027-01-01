import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApprovalDecisionEligibility } from "../src/approvals/approval-decision-eligibility.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import { createDatabase } from "../src/database.js";
import { HrCompanyHolidayService } from "../src/hr/hr-company-holiday-service.js";
import { HrLeaveApprovalAdapter } from "../src/hr/hr-leave-approval-adapter.js";
import { HrLeaveRequestService } from "../src/hr/hr-leave-request-service.js";
import { HrLeaveService } from "../src/hr/hr-leave-service.js";
import { HrLeaveYearClosing } from "../src/hr/hr-leave-year-closing.js";
import { HrLeaveStatusSync } from "../src/hr/hr-leave-status.js";
import { HrService } from "../src/hr/hr-service.js";
import { CompanyCapabilityService } from "../src/platform-subscriptions/company-capability-service.js";
import { PrismaCompanyEntitlementQueryAdapter } from "../src/platform-subscriptions/prisma-company-entitlement-query-adapter.js";
import { HrIdentityAdapter } from "../src/users/hr-identity-adapter.js";
import { grantApprovalDecider, subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const run = `${Date.now()}`;
let sequence = 0;
const key = () => `it-leave-request-${run}-${++sequence}`;

// 2027-01-03 is a Sunday, the first working day of its week; the weekend is Friday and Saturday.
describe.runIf(enabled)("HR leave requests with MariaDB (ADR-050)", () => {
  const db = prisma!;
  let now = new Date("2027-01-01T09:00:00.000Z");
  let organizationId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let hrUserId: bigint;
  let staffUserId: bigint;
  let checkerUserId: bigint;
  let annualId: string;
  let unpaidId: string;
  let employeeId: string;
  let employeeRowId: bigint;
  const clock = () => now;
  let requests: HrLeaveRequestService;
  let approvals: ApprovalService;
  let leave: HrLeaveService;
  let hr: HrService;
  const as = (userId: bigint) => ({ companyId, userId });

  const user = async (name: string) => (await db.user.create({
    data: { emailNormalized: `it-leave-${name}-${run}@mcap.local`, displayName: `IT ${name}`, passwordHash: "unused" },
  })).id;

  async function draft(startDate: string, endDate: string, extra: Record<string, unknown> = {}, actor = staffUserId) {
    return requests.create(as(actor), { leaveTypeId: annualId, startDate, endDate, startHalf: false, endHalf: false, idempotencyKey: key(), ...extra });
  }
  const submit = (row: { id: string; version: number }, actor = staffUserId) => approvals.request(as(actor), {
    subjectType: "LEAVE_REQUEST", subjectId: row.id, subjectVersion: row.version, idempotencyKey: key(),
  });
  const approve = (request: { approvalRequest: { id: string; version: number } }, actor = checkerUserId) =>
    approvals.approve(as(actor), request.approvalRequest.id, { version: request.approvalRequest.version, idempotencyKey: key() });
  async function approved(startDate: string, endDate: string, extra: Record<string, unknown> = {}) {
    const row = await draft(startDate, endDate, extra);
    await approve(await submit(row));
    return (await requests.get(as(hrUserId), row.id)).request;
  }
  const balance = async (leaveYear: number) => (await db.hrLeaveBalance.findFirst({ where: { companyId, employeeId: employeeRowId, leaveYear } }))?.currentBalanceDays.toNumber();
  const employeeStatus = async () => (await db.employee.findFirstOrThrow({ where: { id: employeeRowId, companyId } })).status;
  const ledgerMatches = async () => {
    for (const row of await db.hrLeaveBalance.findMany({ where: { companyId }, include: { movements: true } })) {
      expect(row.movements.reduce((sum, item) => sum + item.amountDays.toNumber(), 0)).toBe(row.currentBalanceDays.toNumber());
    }
  };

  async function clearLeave() {
    await db.approvalDecision.deleteMany({ where: { companyId } });
    await db.approvalRequest.deleteMany({ where: { companyId } });
    await db.hrLeaveRequest.deleteMany({ where: { companyId } });
    await db.hrLeaveBalanceMovement.deleteMany({ where: { companyId } });
    await db.hrLeaveBalance.deleteMany({ where: { companyId } });
    await db.hrCompanyHoliday.deleteMany({ where: { companyId } });
  }

  beforeAll(async () => {
    const base = await db.company.findFirstOrThrow({ select: { baseCurrencyId: true } });
    organizationId = (await db.organization.create({ data: { name: `IT-LVR ${run}` } })).id;
    const company = (name: string) => db.company.create({
      data: { organizationId, baseCurrencyId: base.baseCurrencyId, name: `IT-LVR ${name} ${run}`, timezone: "Asia/Riyadh" },
    });
    companyId = (await company("A")).id;
    foreignCompanyId = (await company("B")).id;
    [hrUserId, staffUserId, checkerUserId] = [await user("hr"), await user("staff"), await user("checker")];
    await db.userCompany.createMany({ data: [hrUserId, staffUserId, checkerUserId].map((userId) => ({ userId, companyId })) });
    // ADR-052: the service itself checks who may decide.
    await grantApprovalDecider(db, { companyId, userId: checkerUserId, code: `IT-LVR-DECIDER-${run}` });
    // The employee may decide too, so that only the own-leave rules can refuse them.
    await grantApprovalDecider(db, { companyId, userId: staffUserId, code: `IT-LVR-STAFF-${run}` });
    leave = new HrLeaveService(db);
    hr = new HrService(db, new HrIdentityAdapter(db));
    requests = new HrLeaveRequestService(db, clock);
    approvals = new ApprovalService(db, { LEAVE_REQUEST: new HrLeaveApprovalAdapter(requests) } as never, subscribedApprovalEligibility());
    annualId = (await leave.createLeaveType(as(hrUserId), { nameAr: "سنوية", idempotencyKey: key() })).leaveType.id;
    unpaidId = (await leave.createLeaveType(as(hrUserId), { nameAr: "بدون راتب", deductsBalance: false, allowHalfDay: false, idempotencyKey: key() })).leaveType.id;
    const row = await db.employee.create({
      data: {
        companyId, userId: staffUserId, employeeNumber: "LVR-1", nameAr: "موظف الإجازة", employmentType: "FULL_TIME",
        hireDate: new Date("2025-01-01"), createdById: hrUserId, updatedById: hrUserId,
      },
    });
    employeeId = row.publicId;
    employeeRowId = row.id;
  });

  beforeEach(async () => {
    await clearLeave();
    await db.employee.updateMany({ where: { id: employeeRowId, companyId }, data: { status: "ACTIVE", manualLeaveStatus: false, terminationDate: null, terminationReason: null } });
    now = new Date("2027-01-01T09:00:00.000Z");
  });

  afterAll(async () => {
    if (!prisma) return;
    await clearLeave();
    await db.employee.deleteMany({ where: { companyId } });
    await db.hrLeaveType.deleteMany({ where: { companyId } });
    await db.masterDataCodeSequence.deleteMany({ where: { companyId } });
    await db.idempotencyRecord.deleteMany({ where: { companyId } });
    await db.auditLog.deleteMany({ where: { companyId } });
    await db.userCompanyRole.deleteMany({ where: { companyId } });
    await db.rolePermission.deleteMany({ where: { role: { companyId } } });
    await db.role.deleteMany({ where: { companyId } });
    await db.userCompany.deleteMany({ where: { companyId } });
    await db.company.deleteMany({ where: { id: { in: [companyId, foreignCompanyId] } } });
    await db.organization.deleteMany({ where: { id: organizationId } });
    await db.user.deleteMany({ where: { id: { in: [hrUserId, staffUserId, checkerUserId] } } });
    await db.$disconnect();
  });

  it("grants on first use, deducts only on approval and shows pending days until then", async () => {
    const row = await draft("2027-01-03", "2027-01-10", { endHalf: true });
    expect(await balance(2027)).toBeUndefined();
    const sent = await submit(row);
    expect(await balance(2027)).toBe(21);
    const mine = await requests.mine(as(staffUserId));
    expect(mine.balances).toMatchObject([{ leaveYear: 2027, currentBalanceDays: 21, pendingDays: 5.5 }]);
    expect(mine.requests).toMatchObject([{ id: row.id, status: "PENDING_APPROVAL", days: 5.5 }]);
    await approve(sent);
    expect(await balance(2027)).toBe(15.5);
    expect((await requests.get(as(hrUserId), row.id)).request).toMatchObject({ status: "APPROVED", decidedBy: "IT checker" });
    // It starts in two days, so the employee is still at work.
    expect(await employeeStatus()).toBe("ACTIVE");
    await ledgerMatches();
  });

  it("keeps the sender and the employee from deciding, and hides drafts of others", async () => {
    const own = await submit(await draft("2027-01-03", "2027-01-03"));
    await expect(approve(own, staffUserId)).rejects.toMatchObject({ reason: "MAKER_CHECKER_VIOLATION" });
    const byHr = await draft("2027-01-04", "2027-01-04", { employeeId }, hrUserId);
    const sent = await submit(byHr, hrUserId);
    await expect(approve(sent, staffUserId)).rejects.toMatchObject({ reason: "MAKER_CHECKER_VIOLATION" });
    const other = await draft("2027-01-05", "2027-01-05", { employeeId }, hrUserId);
    await expect(submit(other, checkerUserId)).rejects.toMatchObject({ reason: "SUBJECT_NOT_FOUND" });
    await expect(draft("2027-01-05", "2027-01-05", {}, checkerUserId)).rejects.toMatchObject({ reason: "LEAVE_EMPLOYEE_NOT_LINKED" });
    await expect(requests.get({ companyId: foreignCompanyId, userId: hrUserId }, other.id)).rejects.toMatchObject({ reason: "LEAVE_REQUEST_NOT_FOUND" });
    expect(await balance(2027)).toBe(21);
  });

  it("lets a member the leave subject vouches for decide, only inside a subscription with approvals (ADR-052)", async () => {
    // HR holds no approvals.decide. The leave adapter itself vouches for nobody until the company setting exists.
    const { approvalRequest: sent } = await submit(await draft("2027-01-03", "2027-01-03"));
    const input = () => ({ version: sent.version, idempotencyKey: key() });
    const refused = { reason: "DECISION_NOT_ALLOWED" };
    await expect(approvals.approve(as(hrUserId), sent.id, input())).rejects.toMatchObject(refused);

    const adapter = new HrLeaveApprovalAdapter(requests);
    const vouched: string[] = [];
    const port = Object.assign(Object.create(adapter) as HrLeaveApprovalAdapter, {
      canDecide: async (_tx: unknown, context: { userId: bigint }) => { vouched.push(context.userId.toString()); return context.userId === hrUserId; },
    });
    // The real subscription check: this company has no plan, so no plan with approvals either.
    const unsubscribed = new ApprovalDecisionEligibility(new CompanyCapabilityService(new PrismaCompanyEntitlementQueryAdapter(db)));
    const outside = new ApprovalService(db, { LEAVE_REQUEST: port } as never, unsubscribed);
    for (const userId of [hrUserId, checkerUserId]) {
      await expect(outside.approve(as(userId), sent.id, input())).rejects.toMatchObject(refused);
      await expect(outside.reject(as(userId), sent.id, { ...input(), reason: "الفريق ناقص في هذه الفترة" })).rejects.toMatchObject(refused);
    }
    expect(vouched).toEqual([]);

    const inside = new ApprovalService(db, { LEAVE_REQUEST: port } as never, subscribedApprovalEligibility());
    // The same user from another company, where they are no member, and an unknown request look alike.
    await expect(inside.approve({ companyId: foreignCompanyId, userId: hrUserId }, sent.id, input())).rejects.toMatchObject(refused);
    await expect(inside.approve(as(hrUserId), randomUUID(), input())).rejects.toMatchObject(refused);
    expect((await requests.get(as(hrUserId), sent.subjectId)).request.status).toBe("PENDING_APPROVAL");

    await inside.approve(as(hrUserId), sent.id, input());
    expect((await requests.get(as(hrUserId), sent.subjectId)).request).toMatchObject({ status: "APPROVED", decidedBy: "IT hr" });
    const audit = await db.auditLog.findFirstOrThrow({ where: { companyId, action: "APPROVAL_REQUEST_APPROVED", entityId: sent.id } });
    expect(audit.details).toMatchObject({ eligibilityBasis: "MANAGER" });
  });

  it("rejects overlap when sending and lets adjoining half days stand", async () => {
    await approved("2027-01-03", "2027-01-05", { endHalf: true });
    await expect(submit(await draft("2027-01-05", "2027-01-06"))).rejects.toMatchObject({ reason: "LEAVE_OVERLAP" });
    await expect(submit(await draft("2027-01-04", "2027-01-04", { leaveTypeId: unpaidId }))).rejects.toMatchObject({ reason: "LEAVE_OVERLAP" });
    await submit(await draft("2027-01-05", "2027-01-06", { startHalf: true }));
  });

  it("splits a leave over the year end and refuses it whole when the first year is short", async () => {
    now = new Date("2026-12-20T09:00:00.000Z");
    await approved("2026-12-30", "2027-01-04");
    expect([await balance(2026), await balance(2027)]).toEqual([19, 19]);
    const first = await db.hrLeaveBalance.findFirstOrThrow({ where: { companyId, leaveYear: 2026 } });
    await leave.adjustBalance(as(hrUserId), first.publicId, { amountDays: -18.5, reason: "تصحيح رصيد", version: first.version, idempotencyKey: key() });
    await expect(submit(await draft("2026-12-29", "2026-12-29"))).rejects.toMatchObject({ reason: "LEAVE_BALANCE_INSUFFICIENT" });
    await submit(await draft("2026-12-29", "2026-12-29", { endHalf: true }));
    await ledgerMatches();
  });

  it("checks the balance again at approval and leaves nothing behind when it falls short", async () => {
    const sent = await submit(await draft("2027-01-03", "2027-01-07"));
    const row = await db.hrLeaveBalance.findFirstOrThrow({ where: { companyId, leaveYear: 2027 } });
    await leave.adjustBalance(as(hrUserId), row.publicId, { amountDays: -17, reason: "تصحيح رصيد", version: row.version, idempotencyKey: key() });
    await expect(approve(sent)).rejects.toMatchObject({ reason: "LEAVE_BALANCE_INSUFFICIENT" });
    expect(await balance(2027)).toBe(4);
    expect((await approvals.get(as(checkerUserId), sent.approvalRequest.id)).approvalRequest.status).toBe("PENDING");
  });

  it("approves only one of two requests racing for the last days", async () => {
    const a = await submit(await draft("2027-01-03", "2027-01-07"));
    const b = await submit(await draft("2027-01-10", "2027-01-14"));
    const row = await db.hrLeaveBalance.findFirstOrThrow({ where: { companyId, leaveYear: 2027 } });
    await leave.adjustBalance(as(hrUserId), row.publicId, { amountDays: -14, reason: "تصحيح رصيد", version: row.version, idempotencyKey: key() });
    const results = await Promise.allSettled([approve(a), approve(b, hrUserId)]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(await balance(2027)).toBe(2);
    await ledgerMatches();
  });

  it("lets only the maker withdraw a pending request, without a decision row", async () => {
    const row = await draft("2027-01-03", "2027-01-04");
    const sent = await submit(row);
    const input = { subjectType: "LEAVE_REQUEST" as const, subjectId: row.id, subjectVersion: sent.approvalRequest.subjectVersion };
    await expect(approvals.cancel(as(hrUserId), { ...input, idempotencyKey: key() })).rejects.toMatchObject({ reason: "NOT_REQUESTER" });
    await expect(approvals.cancel(as(staffUserId), { ...input, subjectVersion: 0, idempotencyKey: key() })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    expect((await requests.get(as(staffUserId), row.id)).request.ownedByMe).toBe(true);
    expect((await requests.get(as(hrUserId), row.id)).request.ownedByMe).toBe(false);
    const cancelKey = key();
    const cancelled = await approvals.cancel(as(staffUserId), { ...input, idempotencyKey: cancelKey });
    expect(cancelled.approvalRequest).toMatchObject({ status: "CANCELLED", decision: null });
    expect(await approvals.cancel(as(staffUserId), { ...input, idempotencyKey: cancelKey })).toEqual(cancelled);
    expect((await requests.get(as(hrUserId), row.id)).request.status).toBe("CANCELLED");
    await expect(approve(sent)).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    // The days are free again.
    await submit(await draft("2027-01-03", "2027-01-04"));
  });

  it("returns every deducted day when an approved leave is cancelled before it is used", async () => {
    now = new Date("2026-12-20T09:00:00.000Z");
    const row = await approved("2026-12-30", "2027-01-04");
    now = new Date("2027-01-02T09:00:00.000Z");
    await expect(requests.cancelApproved(as(hrUserId), row.id, { version: row.version, reason: "تغير الخطة", idempotencyKey: key() })).rejects.toMatchObject({ reason: "LEAVE_ALREADY_STARTED" });
    now = new Date("2026-12-29T09:00:00.000Z");
    await requests.cancelApproved(as(hrUserId), row.id, { version: row.version, reason: "تغير الخطة", idempotencyKey: key() });
    expect([await balance(2026), await balance(2027)]).toEqual([21, 21]);
    await ledgerMatches();
  });

  it("records an early return with a partial reversal and frees the unused days", async () => {
    const row = await approved("2027-01-03", "2027-01-14");
    expect(row.days).toBe(10);
    now = new Date("2027-01-06T09:00:00.000Z");
    await new HrLeaveStatusSync(db, clock).run();
    expect(await employeeStatus()).toBe("ON_LEAVE");
    const back = (lastLeaveDate: string, lastHalf = false) => requests.recordReturn(as(hrUserId), row.id, {
      version: row.version, lastLeaveDate, lastHalf, reason: "عاد للعمل", idempotencyKey: key(),
    });
    await expect(back("2027-01-14")).rejects.toMatchObject({ reason: "LEAVE_RETURN_NOT_EARLIER" });
    await back("2027-01-05", true);
    expect(await balance(2027)).toBe(18.5);
    expect(await employeeStatus()).toBe("ACTIVE");
    const after = (await requests.get(as(hrUserId), row.id)).request;
    expect(after).toMatchObject({ status: "APPROVED", endDate: "2027-01-14", actualEndDate: "2027-01-05", actualDays: 2.5 });
    await expect(requests.recordReturn(as(hrUserId), row.id, { version: after.version, lastLeaveDate: "2027-01-04", lastHalf: false, reason: "مرة ثانية", idempotencyKey: key() }))
      .rejects.toMatchObject({ reason: "LEAVE_REQUEST_INVALID_STATE" });
    await submit(await draft("2027-01-10", "2027-01-11"));
    await ledgerMatches();
  });

  it("moves ON_LEAVE with the calendar, once, and keeps a hand-set status", async () => {
    await approved("2027-01-03", "2027-01-04");
    const sync = new HrLeaveStatusSync(db, clock);
    // 21:30 UTC on the 2nd is already the 3rd in Riyadh.
    now = new Date("2027-01-02T20:30:00.000Z");
    await sync.run();
    expect(await employeeStatus()).toBe("ACTIVE");
    now = new Date("2027-01-02T21:30:00.000Z");
    await Promise.all([sync.run(), new HrLeaveStatusSync(db, clock).run()]);
    expect(await employeeStatus()).toBe("ON_LEAVE");
    const version = (await db.employee.findFirstOrThrow({ where: { id: employeeRowId, companyId } })).version;
    await sync.run();
    expect((await db.employee.findFirstOrThrow({ where: { id: employeeRowId, companyId } })).version).toBe(version);
    now = new Date("2027-01-05T09:00:00.000Z");
    await sync.run();
    expect(await employeeStatus()).toBe("ACTIVE");
    const employee = await db.employee.findFirstOrThrow({ where: { id: employeeRowId, companyId } });
    await hr.transitionEmployee(as(hrUserId), employeeId, { version: employee.version, status: "ON_LEAVE", reason: "إجازة خارج النظام", idempotencyKey: key() });
    await sync.run();
    expect(await employeeStatus()).toBe("ON_LEAVE");
  });

  it("validates drafts and leaves unpaid types without a balance", async () => {
    await expect(draft("2027-01-08", "2027-01-09")).rejects.toMatchObject({ reason: "LEAVE_NO_COUNTED_DAYS" });
    await expect(draft("2027-01-05", "2027-01-04")).rejects.toMatchObject({ reason: "LEAVE_INVALID_DATES" });
    await expect(draft("2024-12-30", "2025-01-04")).rejects.toMatchObject({ reason: "LEAVE_INVALID_DATES" });
    await expect(draft("2027-01-04", "2027-01-04", { leaveTypeId: unpaidId, endHalf: true })).rejects.toMatchObject({ reason: "LEAVE_HALF_DAY_NOT_ALLOWED" });
    await approved("2027-01-03", "2027-02-28", { leaveTypeId: unpaidId });
    expect(await db.hrLeaveBalance.count({ where: { companyId } })).toBe(0);
    const row = await draft("2027-03-01", "2027-03-01");
    await requests.discard(as(staffUserId), row.id, { version: row.version, idempotencyKey: key() });
    await expect(submit({ ...row, version: row.version + 1 })).rejects.toMatchObject({ reason: "SUBJECT_INVALID_STATE" });
  });

  it("refuses to approve for an employee whose service ended", async () => {
    const sent = await submit(await draft("2027-01-03", "2027-01-04"));
    await db.employee.updateMany({ where: { id: employeeRowId, companyId }, data: { status: "TERMINATED", terminationDate: new Date("2027-01-01"), terminationReason: "اختبار" } });
    await expect(approve(sent)).rejects.toMatchObject({ reason: "SUBJECT_NOT_READY" });
    expect(await balance(2027)).toBe(21);
  });

  it("closes an ended year once, up to the cap, and repeats safely for days that come back", async () => {
    const years = new HrLeaveYearClosing(db, clock);
    const close = (idempotencyKey = key()) => years.close(as(hrUserId), { leaveYear: 2027, idempotencyKey });
    const preview = async () => years.preview(as(hrUserId), { leaveYear: 2027, page: 1, pageSize: 25 });
    const taken = await approved("2027-12-26", "2027-12-30");
    const waiting = await draft("2027-12-20", "2027-12-20");
    const sent = await submit(waiting);
    // Still 31 December in Riyadh.
    now = new Date("2027-12-31T20:30:00.000Z");
    expect(await preview()).toMatchObject({ ended: false, periodEnd: "2027-12-31", pendingRequests: 1 });
    await expect(close()).rejects.toMatchObject({ reason: "LEAVE_YEAR_NOT_ENDED" });
    now = new Date("2027-12-31T21:30:00.000Z");
    await expect(close()).rejects.toMatchObject({ reason: "LEAVE_YEAR_HAS_PENDING_REQUESTS" });
    await approvals.reject(as(checkerUserId), sent.approvalRequest.id, { version: sent.approvalRequest.version, reason: "انتهت السنة", idempotencyKey: key() });

    expect((await preview()).data).toMatchObject([{ remainingDays: 16, carryDays: 10.5, expiryDays: 5.5 }]);
    const sameKey = key();
    const [first, repeated] = [await close(sameKey), await close(sameKey)];
    expect(first).toEqual({ leaveYear: 2027, closedBalances: 1, carriedDays: 10.5, expiredDays: 5.5, remainingBalances: 0 });
    expect(repeated).toEqual(first);
    expect([await balance(2027), await balance(2028)]).toEqual([0, 31.5]);
    expect(await close()).toMatchObject({ closedBalances: 0, carriedDays: 0, expiredDays: 0 });

    // An early return entered late gives 3 days back; the cap was already used, so they expire.
    await requests.recordReturn(as(hrUserId), taken.id, { version: taken.version, lastLeaveDate: "2027-12-27", lastHalf: false, reason: "عاد مبكرًا", idempotencyKey: key() });
    expect(await balance(2027)).toBe(3);
    expect(await close()).toMatchObject({ closedBalances: 1, carriedDays: 0, expiredDays: 3 });
    expect([await balance(2027), await balance(2028)]).toEqual([0, 31.5]);

    // The next closing counts only what leaves its own year, not what came into it.
    now = new Date("2029-01-02T09:00:00.000Z");
    expect(await years.close(as(hrUserId), { leaveYear: 2028, idempotencyKey: key() })).toMatchObject({ carriedDays: 10.5, expiredDays: 21 });
    await ledgerMatches();
    expect((await years.preview({ companyId: foreignCompanyId, userId: hrUserId }, { leaveYear: 2027, page: 1, pageSize: 25 })).data).toEqual([]);
  });

  it("leaves the ledger of someone who left, and closes a balance only once under concurrency", async () => {
    const years = new HrLeaveYearClosing(db, clock);
    await approved("2027-01-03", "2027-01-03");
    now = new Date("2028-01-02T09:00:00.000Z");
    await db.employee.updateMany({ where: { id: employeeRowId, companyId }, data: { status: "TERMINATED", terminationDate: new Date("2027-06-30"), terminationReason: "اختبار" } });
    expect(await years.close(as(hrUserId), { leaveYear: 2027, idempotencyKey: key() })).toMatchObject({ closedBalances: 0, remainingBalances: 0 });
    expect(await balance(2027)).toBe(20);
    await db.employee.updateMany({ where: { id: employeeRowId, companyId }, data: { status: "ACTIVE", terminationDate: null, terminationReason: null } });
    const results = await Promise.all([1, 2].map(() => years.close(as(hrUserId), { leaveYear: 2027, idempotencyKey: key() })));
    expect(results.reduce((sum, item) => sum + item.closedBalances, 0)).toBe(1);
    expect([await balance(2027), await balance(2028)]).toEqual([0, 31.5]);
    await ledgerMatches();
  });

  it("leaves public holidays out and keeps the count a request was sent with", async () => {
    const holidays = new HrCompanyHolidayService(db);
    const add = (startDate: string, endDate: string) => holidays.create(as(hrUserId), { startDate, endDate, nameAr: "عطلة", idempotencyKey: key() });
    expect(await add("2027-01-04", "2027-01-05")).toMatchObject({ data: [{ date: "2027-01-04" }, { date: "2027-01-05" }], sentRequests: 0 });
    await expect(add("2027-01-05", "2027-01-06")).rejects.toMatchObject({ reason: "HOLIDAY_ALREADY_EXISTS" });
    await expect(add("2027-02-01", "2027-03-04")).rejects.toMatchObject({ reason: "HOLIDAY_INVALID_DATES" });
    await expect(draft("2027-01-04", "2027-01-05")).rejects.toMatchObject({ reason: "LEAVE_NO_COUNTED_DAYS" });

    const row = await approved("2027-01-03", "2027-01-07");
    expect(row.days).toBe(3);
    expect(await balance(2027)).toBe(18);
    // Announced after approval: the request keeps its count and the answer says who may be owed a day.
    expect(await add("2027-01-06", "2027-01-06")).toMatchObject({ sentRequests: 1 });
    const { data } = await holidays.list(as(hrUserId), 2027);
    await holidays.remove(as(hrUserId), data[0]!.id);
    await expect(holidays.remove({ companyId: foreignCompanyId, userId: hrUserId }, data[1]!.id)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    now = new Date("2027-01-07T09:00:00.000Z");
    // Sunday and Wednesday were taken; Monday and Tuesday are still holidays for this request.
    await requests.recordReturn(as(hrUserId), row.id, { version: row.version, lastLeaveDate: "2027-01-06", lastHalf: false, reason: "عاد مبكرًا", idempotencyKey: key() });
    expect(await balance(2027)).toBe(19);
    await ledgerMatches();
  });
});

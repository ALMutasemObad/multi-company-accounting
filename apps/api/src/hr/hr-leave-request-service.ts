import { createHash } from "node:crypto";
import { Prisma, type HrLeaveRequestStatus, type HrLeaveType, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { addDays, leaveDays, leaveDaysByYear, leavesOverlap, type LeaveCounting, type LeaveSpan } from "./hr-leave-days.js";
import { parseWeekendDays, todayInTimezone } from "./hr-leave-policy.js";
import { balanceInclude, balanceJson, ensureLeaveGrant, leaveTypeJson } from "./hr-leave-service.js";
import { syncEmployeeLeaveStatus } from "./hr-leave-status.js";
import { HrError } from "./hr-service.js";

const MAX_SPAN_DAYS = 366;
const SOURCE = "LEAVE_REQUEST";

export type LeaveRequestInput = {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  reason?: string | null | undefined;
};
type Command = { version: number; idempotencyKey: string };
type SubjectReference = { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array };

const requestInclude = {
  employee: true,
  leaveType: true,
  decidedBy: { select: { displayName: true } },
} satisfies Prisma.HrLeaveRequestInclude;
type RequestRow = Prisma.HrLeaveRequestGetPayload<{ include: typeof requestInclude }>;
type CompanyPolicy = { hrLeaveYearStartMonth: number; hrWeekendDays: string; timezone: string };

const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const dateString = (value: Date) => value.toISOString().slice(0, 10);
const countingOf = (row: Pick<RequestRow, "countMode" | "weekendDays" | "holidayDates">): LeaveCounting => ({
  countMode: row.countMode, weekendDays: parseWeekendDays(row.weekendDays), holidays: new Set(row.holidayDates.split(",").filter(Boolean)),
});
type SpanRow = Pick<RequestRow, "startDate" | "endDate" | "startHalf" | "endHalf" | "actualEndDate" | "actualEndHalf">;
const plannedSpan = (row: SpanRow): LeaveSpan => ({ start: row.startDate, end: row.endDate, startHalf: row.startHalf, endHalf: row.endHalf });
/** The leave as it was really taken once an early return is recorded. */
export const effectiveSpan = (row: SpanRow): LeaveSpan => row.actualEndDate
  ? { start: row.startDate, end: row.actualEndDate, startHalf: row.startHalf, endHalf: row.actualEndHalf }
  : plannedSpan(row);

const snapshot = (row: RequestRow) => createHash("sha256").update(JSON.stringify([
  row.publicId, row.employee.publicId, row.leaveType.publicId, dateString(row.startDate), dateString(row.endDate),
  row.startHalf, row.endHalf, row.days.toFixed(2), row.countMode, row.weekendDays, row.leaveType.deductsBalance,
  // Left out when empty, so requests sent before holidays existed keep their hash.
  ...(row.holidayDates ? [row.holidayDates] : []),
])).digest();

/** ownedByMe: this user may edit the draft, or withdraw what they sent. */
function requestJson(row: RequestRow, userId: bigint) {
  return {
    id: row.publicId,
    employee: {
      id: row.employee.publicId, employeeNumber: row.employee.employeeNumber,
      nameAr: row.employee.nameAr, nameEn: row.employee.nameEn,
    },
    leaveType: { id: row.leaveType.publicId, code: row.leaveType.code, nameAr: row.leaveType.nameAr, nameEn: row.leaveType.nameEn },
    status: row.status,
    startDate: dateString(row.startDate),
    endDate: dateString(row.endDate),
    startHalf: row.startHalf,
    endHalf: row.endHalf,
    days: row.days.toNumber(),
    reason: row.reason,
    decidedBy: row.decidedBy?.displayName ?? null,
    decisionReason: row.decisionReason,
    cancelReason: row.cancelReason,
    actualEndDate: row.actualEndDate ? dateString(row.actualEndDate) : null,
    actualEndHalf: row.actualEndHalf,
    actualDays: row.actualDays?.toNumber() ?? null,
    returnReason: row.returnReason,
    ownedByMe: row.status === "DRAFT" ? row.createdById === userId || row.employee.userId === userId : row.submittedById === userId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * ADR-050 request slice. Balance moves only when a request is approved, and
 * comes back through REVERSAL movements that name the request. Every command
 * locks the employee, then balances by ascending year, then the request.
 */
export class HrLeaveRequestService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly now: () => Date = () => new Date()) {
    this.commands = new IdempotentCommandExecutor(prisma, new TransactionExecutor(prisma));
  }

  async list(context: ActorContext, input: {
    page: number; pageSize: number; status?: HrLeaveRequestStatus | undefined; employeeId?: string | undefined;
  }) {
    const where: Prisma.HrLeaveRequestWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.employeeId ? { employee: { publicId: input.employeeId, companyId: context.companyId } } : {}),
    };
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.hrLeaveRequest.findMany({
        where, include: requestInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize, take: input.pageSize,
      });
      const total = await tx.hrLeaveRequest.count({ where });
      return {
        data: rows.map((row) => requestJson(row, context.userId)),
        meta: { page: input.page, pageSize: input.pageSize, total, totalPages: Math.ceil(total / input.pageSize) },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async get(context: ActorContext, publicId: string) {
    const row = await this.prisma.hrLeaveRequest.findFirst({ where: { publicId, companyId: context.companyId }, include: requestInclude });
    if (!row) throw new HrError("LEAVE_REQUEST_NOT_FOUND");
    return { request: requestJson(row, context.userId) };
  }

  /** What the signed-in employee needs to ask for leave: own balances, own requests and the active types. */
  async mine(context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const employee = await tx.employee.findFirst({ where: { companyId: context.companyId, userId: context.userId } });
      if (!employee) return { employee: null, leaveTypes: [], balances: [], requests: [] };
      const company = await this.company(tx, context);
      const own = { companyId: context.companyId, employeeId: employee.id };
      const types = await tx.hrLeaveType.findMany({ where: { companyId: context.companyId, isActive: true }, orderBy: [{ nameAr: "asc" }, { id: "asc" }] });
      const balances = await tx.hrLeaveBalance.findMany({
        where: { ...own, periodEndExclusive: { gt: todayInTimezone(company.timezone, this.now()) } },
        include: balanceInclude, orderBy: [{ leaveYear: "asc" }, { id: "asc" }],
      });
      const requests = await tx.hrLeaveRequest.findMany({ where: own, include: requestInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 });
      const pending = new Map<string, number>();
      for (const row of requests) {
        if (row.status !== "PENDING_APPROVAL") continue;
        for (const [year, amount] of leaveDaysByYear(plannedSpan(row), countingOf(row), company.hrLeaveYearStartMonth)) {
          const key = `${row.leaveTypeId}:${year}`;
          pending.set(key, (pending.get(key) ?? 0) + amount);
        }
      }
      return {
        employee: { id: employee.publicId, employeeNumber: employee.employeeNumber, nameAr: employee.nameAr, nameEn: employee.nameEn },
        leaveTypes: types.map(leaveTypeJson),
        balances: balances.map((row) => ({ ...balanceJson(row), pendingDays: pending.get(`${row.leaveTypeId}:${row.leaveYear}`) ?? 0 })),
        requests: requests.map((row) => requestJson(row, context.userId)),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /** Without employeeId the request is for the employee linked to the signed-in user. */
  create(context: ActorContext, input: LeaveRequestInput & { employeeId?: string | undefined; idempotencyKey: string }) {
    return this.execute(context, "CREATE_HR_LEAVE_REQUEST", input, 201, async (tx) => {
      const employee = await tx.employee.findFirst({
        where: { companyId: context.companyId, ...(input.employeeId ? { publicId: input.employeeId } : { userId: context.userId }) },
      });
      if (!employee) throw new HrError(input.employeeId ? "REFERENCE_NOT_FOUND" : "LEAVE_EMPLOYEE_NOT_LINKED");
      if (employee.status === "TERMINATED") throw new HrError("EMPLOYEE_TERMINATED");
      const type = await tx.hrLeaveType.findFirst({ where: { companyId: context.companyId, publicId: input.leaveTypeId } });
      const row = await tx.hrLeaveRequest.create({
        data: {
          companyId: context.companyId,
          employeeId: employee.id,
          ...await this.terms(tx, context, input, type, await this.company(tx, context), employee.hireDate),
          createdById: context.userId,
          updatedById: context.userId,
        },
      });
      await this.audit(tx, context, "HR_LEAVE_REQUEST_CREATED", row.publicId, { employeeId: employee.publicId, days: row.days.toFixed(2) });
      return { id: row.publicId, version: row.version };
    });
  }

  update(context: ActorContext, publicId: string, input: LeaveRequestInput & Command) {
    return this.execute(context, "UPDATE_HR_LEAVE_REQUEST", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      this.assertOwn(context, row);
      if (row.status !== "DRAFT") throw new HrError("LEAVE_REQUEST_INVALID_STATE");
      const type = await tx.hrLeaveType.findFirst({ where: { companyId: context.companyId, publicId: input.leaveTypeId } });
      return this.save(tx, context, row, "HR_LEAVE_REQUEST_UPDATED",
        await this.terms(tx, context, input, type, await this.company(tx, context), row.employee.hireDate));
    });
  }

  discard(context: ActorContext, publicId: string, input: Command) {
    return this.execute(context, "DISCARD_HR_LEAVE_REQUEST", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      this.assertOwn(context, row);
      if (row.status !== "DRAFT") throw new HrError("LEAVE_REQUEST_INVALID_STATE");
      return this.save(tx, context, row, "HR_LEAVE_REQUEST_DISCARDED", { status: "CANCELLED", cancelledAt: this.now() });
    });
  }

  /** Undoes an approved leave of which no counted day has passed; the whole deduction comes back. */
  cancelApproved(context: ActorContext, publicId: string, input: Command & { reason: string }) {
    return this.execute(context, "CANCEL_HR_LEAVE_REQUEST", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      if (row.status !== "APPROVED" || row.actualEndDate) throw new HrError("LEAVE_REQUEST_INVALID_STATE");
      const company = await this.company(tx, context);
      const today = todayInTimezone(company.timezone, this.now());
      const taken = { ...plannedSpan(row), endHalf: false, end: addDays(today, -1) };
      if (leaveDays(taken, countingOf(row)) > 0) throw new HrError("LEAVE_ALREADY_STARTED");
      const returnedDays = await this.returnDays(tx, context, row, new Map(), input.reason, today);
      const result = await this.save(tx, context, row, "HR_LEAVE_REQUEST_CANCELLED",
        { status: "CANCELLED", cancelledAt: this.now(), cancelReason: input.reason }, { reason: input.reason, returnedDays });
      await syncEmployeeLeaveStatus(tx, { companyId: context.companyId, employeeId: row.employeeId, today, actorUserId: context.userId });
      return result;
    });
  }

  /** Early return: the last day really taken replaces the planned end and the rest goes back to the balance. */
  recordReturn(context: ActorContext, publicId: string, input: Command & { lastLeaveDate: string; lastHalf: boolean; reason: string }) {
    return this.execute(context, "RETURN_FROM_HR_LEAVE", { publicId, ...input }, 200, async (tx) => {
      const row = await this.lock(tx, context, publicId, input.version);
      if (row.status !== "APPROVED" || row.actualEndDate) throw new HrError("LEAVE_REQUEST_INVALID_STATE");
      const company = await this.company(tx, context);
      const today = todayInTimezone(company.timezone, this.now());
      if (today < row.startDate) throw new HrError("LEAVE_NOT_STARTED");
      const last = asDate(input.lastLeaveDate);
      if (last < row.startDate || last > row.endDate) throw new HrError("LEAVE_RETURN_NOT_EARLIER");
      if (input.lastHalf && !row.leaveType.allowHalfDay) throw new HrError("LEAVE_HALF_DAY_NOT_ALLOWED");
      const taken: LeaveSpan = { start: row.startDate, end: last, startHalf: row.startHalf, endHalf: input.lastHalf };
      const byYear = leaveDaysByYear(taken, countingOf(row), company.hrLeaveYearStartMonth);
      const actualDays = [...byYear.values()].reduce((sum, value) => sum + value, 0);
      if (actualDays === 0) throw new HrError("LEAVE_NOTHING_CONSUMED");
      if (actualDays >= row.days.toNumber()) throw new HrError("LEAVE_RETURN_NOT_EARLIER");
      const returnedDays = await this.returnDays(tx, context, row, byYear, input.reason, today);
      const result = await this.save(tx, context, row, "HR_LEAVE_RETURN_RECORDED", {
        actualEndDate: last, actualEndHalf: input.lastHalf, actualDays,
        returnReason: input.reason, returnedAt: this.now(), returnedById: context.userId,
      }, { reason: input.reason, lastLeaveDate: input.lastLeaveDate, actualDays, returnedDays });
      await syncEmployeeLeaveStatus(tx, { companyId: context.companyId, employeeId: row.employeeId, today, actorUserId: context.userId });
      return result;
    });
  }

  // Approval subject operations; each runs inside the approval engine's transaction.

  async requestApprovalInTransaction(tx: Prisma.TransactionClient, context: ActorContext, publicId: string, expectedVersion: number) {
    const row = await this.lock(tx, context, publicId, expectedVersion);
    this.assertOwn(context, row);
    if (row.status !== "DRAFT") throw new HrError("LEAVE_REQUEST_INVALID_STATE");
    if (row.employee.status === "TERMINATED") throw new HrError("EMPLOYEE_TERMINATED");
    const company = await this.company(tx, context);
    // Company or type settings may have changed since the draft was saved; from here on they are frozen.
    const terms = await this.terms(tx, context, {
      leaveTypeId: row.leaveType.publicId, startDate: dateString(row.startDate), endDate: dateString(row.endDate),
      startHalf: row.startHalf, endHalf: row.endHalf, reason: row.reason,
    }, row.leaveType, company, row.employee.hireDate);
    const next: RequestRow = { ...row, ...terms, days: new Prisma.Decimal(terms.days) };
    await this.assertNoOverlap(tx, context, next);
    await this.availableBalances(tx, context, next, company);
    const hash = snapshot(next);
    const { version } = await this.save(tx, context, row, "HR_LEAVE_REQUEST_SUBMITTED", {
      ...terms, status: "PENDING_APPROVAL", activeSnapshotHashSha256: hash, submittedAt: this.now(), submittedById: context.userId,
    }, { days: terms.days });
    return { subjectId: publicId, subjectVersion: version, subjectSnapshotHashSha256: hash };
  }

  async approveInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: SubjectReference) {
    const row = await this.lockPending(tx, context, input);
    if (row.employee.status === "TERMINATED") throw new HrError("EMPLOYEE_TERMINATED");
    await this.assertNoOverlap(tx, context, row);
    const company = await this.company(tx, context);
    for (const { balance, amount } of await this.availableBalances(tx, context, row, company)) {
      await this.move(tx, context, balance, "DEDUCT", -amount, row, null, row.startDate > balance.periodStart ? row.startDate : balance.periodStart);
    }
    await this.save(tx, context, row, "HR_LEAVE_REQUEST_APPROVED",
      { status: "APPROVED", decidedAt: this.now(), decidedById: context.userId }, { days: row.days.toFixed(2) });
    await syncEmployeeLeaveStatus(tx, {
      companyId: context.companyId, employeeId: row.employeeId, today: todayInTimezone(company.timezone, this.now()), actorUserId: context.userId,
    });
  }

  async rejectInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: SubjectReference & { reason: string }) {
    const row = await this.lockPending(tx, context, input);
    await this.save(tx, context, row, "HR_LEAVE_REQUEST_REJECTED",
      { status: "REJECTED", decidedAt: this.now(), decidedById: context.userId, decisionReason: input.reason.slice(0, 500) });
  }

  async withdrawInTransaction(tx: Prisma.TransactionClient, context: ActorContext, input: SubjectReference) {
    const row = await this.lock(tx, context, input.subjectId, input.subjectVersion);
    if (row.status !== "PENDING_APPROVAL") throw new HrError("LEAVE_REQUEST_INVALID_STATE");
    await this.save(tx, context, row, "HR_LEAVE_REQUEST_WITHDRAWN", { status: "CANCELLED", cancelledAt: this.now() });
  }

  private async terms(tx: Prisma.TransactionClient, context: ActorContext, input: LeaveRequestInput, type: HrLeaveType | null, company: CompanyPolicy, hireDate: Date) {
    if (!type) throw new HrError("REFERENCE_NOT_FOUND");
    if (!type.isActive) throw new HrError("REFERENCE_INACTIVE");
    const span: LeaveSpan = { start: asDate(input.startDate), end: asDate(input.endDate), startHalf: input.startHalf, endHalf: input.endHalf };
    if (span.end < span.start || span.end >= addDays(span.start, MAX_SPAN_DAYS) || span.start < hireDate) throw new HrError("LEAVE_INVALID_DATES");
    if ((span.startHalf || span.endHalf) && !type.allowHalfDay) throw new HrError("LEAVE_HALF_DAY_NOT_ALLOWED");
    const holidays = await tx.hrCompanyHoliday.findMany({
      where: { companyId: context.companyId, holidayDate: { gte: span.start, lte: span.end } }, select: { holidayDate: true }, orderBy: { holidayDate: "asc" },
    });
    const counting = { countMode: type.countMode, weekendDays: company.hrWeekendDays, holidayDates: holidays.map((row) => dateString(row.holidayDate)).join(",") };
    const days = leaveDays(span, countingOf(counting));
    if (days === 0) throw new HrError("LEAVE_NO_COUNTED_DAYS");
    return {
      leaveTypeId: type.id, startDate: span.start, endDate: span.end, startHalf: span.startHalf, endHalf: span.endHalf,
      days, ...counting, reason: input.reason?.trim() || null,
    };
  }

  private company(tx: Prisma.TransactionClient, context: ActorContext): Promise<CompanyPolicy> {
    return tx.company.findFirstOrThrow({
      where: { id: context.companyId }, select: { hrLeaveYearStartMonth: true, hrWeekendDays: true, timezone: true },
    });
  }

  private assertOwn(context: ActorContext, row: RequestRow) {
    // Someone else's draft looks missing rather than forbidden.
    if (row.createdById !== context.userId && row.employee.userId !== context.userId) throw new HrError("LEAVE_REQUEST_NOT_FOUND");
  }

  private async assertNoOverlap(tx: Prisma.TransactionClient, context: ActorContext, row: RequestRow) {
    const others = await tx.hrLeaveRequest.findMany({
      where: {
        companyId: context.companyId, employeeId: row.employeeId, id: { not: row.id },
        status: { in: ["PENDING_APPROVAL", "APPROVED"] }, startDate: { lte: row.endDate }, endDate: { gte: row.startDate },
      },
    });
    if (others.some((other) => leavesOverlap(plannedSpan(row), countingOf(row), effectiveSpan(other), countingOf(other)))) {
      throw new HrError("LEAVE_OVERLAP");
    }
  }

  /** Grants what is due and checks each leave year alone: no borrowing from the next year (ADR-050, item 8). */
  private async availableBalances(tx: Prisma.TransactionClient, context: ActorContext, row: RequestRow, company: CompanyPolicy) {
    if (!row.leaveType.deductsBalance) return [];
    const result = [];
    for (const [leaveYear, amount] of leaveDaysByYear(plannedSpan(row), countingOf(row), company.hrLeaveYearStartMonth)) {
      const granted = await ensureLeaveGrant(tx, {
        companyId: context.companyId, userId: context.userId, employee: row.employee, type: row.leaveType, leaveYear,
        startMonth: company.hrLeaveYearStartMonth, timezone: company.timezone,
      });
      const balance = await tx.hrLeaveBalance.findFirstOrThrow({ where: { id: granted.balance.id, companyId: context.companyId } });
      const floor = row.leaveType.allowNegativeBalance ? row.leaveType.negativeBalanceLimitDays.negated() : 0;
      if (balance.currentBalanceDays.sub(amount).lt(floor)) throw new HrError("LEAVE_BALANCE_INSUFFICIENT");
      result.push({ balance, amount });
    }
    return result;
  }

  /** Gives back what the approval deducted beyond the days kept per leave year. */
  private async returnDays(tx: Prisma.TransactionClient, context: ActorContext, row: RequestRow, keptByYear: Map<number, number>, reason: string, today: Date) {
    const deducted = await tx.hrLeaveBalanceMovement.findMany({
      where: { companyId: context.companyId, sourceType: SOURCE, sourceId: row.publicId, movementType: "DEDUCT" },
      include: { balance: true },
    });
    deducted.sort((left, right) => left.balance.leaveYear - right.balance.leaveYear);
    let total = 0;
    for (const { balance, amountDays } of deducted) {
      const amount = -amountDays.toNumber() - (keptByYear.get(balance.leaveYear) ?? 0);
      if (amount <= 0) continue;
      await this.move(tx, context, balance, "REVERSAL", amount, row, reason, today);
      total += amount;
    }
    return total;
  }

  private async move(
    tx: Prisma.TransactionClient, context: ActorContext, balance: { id: bigint; version: number },
    movementType: "DEDUCT" | "REVERSAL", amountDays: number, row: RequestRow, reason: string | null, effectiveDate: Date,
  ) {
    await tx.hrLeaveBalanceMovement.create({
      data: {
        companyId: context.companyId, balanceId: balance.id, movementType, amountDays, effectiveDate, reason,
        sourceType: SOURCE, sourceId: row.publicId, createdById: context.userId,
      },
    });
    const changed = await tx.hrLeaveBalance.updateMany({
      where: { id: balance.id, companyId: context.companyId, version: balance.version },
      data: { currentBalanceDays: { increment: amountDays }, updatedById: context.userId, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
  }

  private async lockPending(tx: Prisma.TransactionClient, context: ActorContext, input: SubjectReference) {
    const row = await this.lock(tx, context, input.subjectId, input.subjectVersion);
    if (row.status !== "PENDING_APPROVAL") throw new HrError("LEAVE_REQUEST_INVALID_STATE");
    // HR may have sent it on the employee's behalf; the employee still cannot decide it.
    if (row.employee.userId === context.userId) throw new HrError("LEAVE_SELF_DECISION");
    if (!snapshot(row).equals(Buffer.from(input.subjectSnapshotHashSha256))) throw new HrError("LEAVE_REQUEST_CHANGED");
    return row;
  }

  private async lock(tx: Prisma.TransactionClient, context: ActorContext, publicId: string, version: number): Promise<RequestRow> {
    const located = await tx.$queryRaw<Array<{ employee_id: bigint; leave_type_id: bigint }>>`
      SELECT employee_id, leave_type_id FROM hr_leave_requests WHERE public_id = ${publicId} AND company_id = ${context.companyId}`;
    if (!located[0]) throw new HrError("LEAVE_REQUEST_NOT_FOUND");
    await tx.$queryRaw`SELECT id FROM employees WHERE id = ${located[0].employee_id} AND company_id = ${context.companyId} FOR UPDATE`;
    await tx.$queryRaw`
      SELECT id FROM hr_leave_balances
      WHERE company_id = ${context.companyId} AND employee_id = ${located[0].employee_id} AND leave_type_id = ${located[0].leave_type_id}
      ORDER BY leave_year ASC FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM hr_leave_requests WHERE public_id = ${publicId} AND company_id = ${context.companyId} FOR UPDATE`;
    const row = await tx.hrLeaveRequest.findFirstOrThrow({ where: { publicId, companyId: context.companyId }, include: requestInclude });
    if (row.version !== version) throw new HrError("VERSION_CONFLICT");
    return row;
  }

  private async save(
    tx: Prisma.TransactionClient, context: ActorContext, row: RequestRow, action: string,
    data: Prisma.HrLeaveRequestUncheckedUpdateManyInput, details: Prisma.InputJsonObject = {},
  ) {
    const changed = await tx.hrLeaveRequest.updateMany({
      where: { id: row.id, companyId: context.companyId, version: row.version },
      data: { ...data, updatedById: context.userId, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
    await this.audit(tx, context, action, row.publicId, { employeeId: row.employee.publicId, ...details });
    return { id: row.publicId, version: row.version + 1 };
  }

  private execute<T>(context: ActorContext, operation: string, input: { idempotencyKey: string; [field: string]: unknown }, responseStatus: number,
    work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.commands.execute({
      context, operation, key: input.idempotencyKey, fingerprint: JSON.stringify(input), responseStatus,
      errors: {
        mismatch: () => new HrError("IDEMPOTENCY_MISMATCH"),
        inProgress: () => new HrError("IDEMPOTENCY_IN_PROGRESS"),
      },
    }, work);
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, entityId: string, details: Prisma.InputJsonObject) {
    return appendAudit(tx, {
      data: { companyId: context.companyId, actorUserId: context.userId, action, entityType: "HR_LEAVE_REQUEST", entityId, details },
    });
  }
}

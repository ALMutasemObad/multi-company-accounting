import { Prisma, type AttendanceStatus, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { dateString, dateValue, dayType, isEmployedOn, monthTotals, workedMinutes, type AttendanceDay } from "./attendance-days.js";
import type { AttendanceEmployee, AttendanceWorkforcePort } from "./attendance-reference-ports.js";

export type AttendanceFailureReason =
  | "ATTENDANCE_EMPLOYEE_NOT_FOUND"
  | "ATTENDANCE_DUPLICATE_EMPLOYEE"
  | "ATTENDANCE_FUTURE_DATE"
  | "ATTENDANCE_NOT_EMPLOYED"
  | "ATTENDANCE_OWN_RECORD"
  | "ATTENDANCE_INVALID_TIMES"
  | "ATTENDANCE_ABSENT_ON_DAY_OFF"
  | "ATTENDANCE_ABSENT_ON_LEAVE"
  | "ATTENDANCE_REPORT_TOO_LARGE"
  | "ATTENDANCE_MONTH_CLOSED"
  | "ATTENDANCE_MONTH_NOT_CLOSED"
  | "ATTENDANCE_MONTH_NOT_ENDED"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class AttendanceError extends Error {
  constructor(public readonly reason: AttendanceFailureReason) {
    super(reason);
    this.name = "AttendanceError";
  }
}

export type AttendanceEntry = {
  employeeId: string;
  /** Null when the day had no record on screen, so a record someone else just added is not overwritten. */
  version: number | null;
  /** Null removes the record. */
  status: AttendanceStatus | null;
  checkIn?: string | null | undefined;
  checkOut?: string | null | undefined;
  note?: string | null | undefined;
};
const MAX_REPORT_ROWS = 2_000;
const CLOSE_BATCH = 500;
type Page = { page: number; pageSize: number; search?: string | undefined };

const employeeJson = (row: AttendanceEmployee) => ({ id: row.publicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr, nameEn: row.nameEn });
const metaJson = (page: Page, total: number) => ({ page: page.page, pageSize: page.pageSize, total, totalPages: Math.ceil(total / page.pageSize) });
const skipTake = (page: Page) => ({ skip: (page.page - 1) * page.pageSize, take: page.pageSize, search: page.search });
const monthOf = (month: string) => {
  const from = dateValue(`${month}-01`);
  return { from, monthEnd: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0)) };
};
const snapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

/**
 * ADR-051 daily attendance entered by HR. Days off and leave are read from
 * Human Resources and never copied here. Nothing in this context reaches
 * payroll or the ledger.
 */
export class AttendanceService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly workforce: AttendanceWorkforcePort) {
    this.commands = new IdempotentCommandExecutor(prisma, new TransactionExecutor(prisma));
  }

  /** Everyone employed on the day, with their record when there is one. */
  day(context: ActorContext, input: Page & { date?: string | undefined }) {
    return this.prisma.$transaction(async (tx) => {
      const today = await this.workforce.today(tx, context.companyId);
      const date = input.date ?? dateString(today);
      const day = dateValue(date);
      const calendar = await this.workforce.calendar(tx, context.companyId, day, day);
      const { rows, total } = await this.workforce.employedBetween(tx, context.companyId, day, day, skipTake(input));
      const ids = rows.map((row) => row.id);
      const leave = await this.workforce.approvedLeave(tx, context.companyId, ids, day, day);
      const records = new Map((await tx.attendanceRecord.findMany({
        where: { companyId: context.companyId, workDate: day, employeeId: { in: ids } },
      })).map((record) => [record.employeeId, record]));
      return {
        date,
        today: dateString(today),
        dayType: dayType(day, calendar),
        holidayName: calendar.holidays.get(date) ?? null,
        closed: await this.isClosed(tx, context.companyId, date.slice(0, 7)),
        data: rows.map((row) => {
          const record = records.get(row.id);
          return {
            employee: employeeJson(row),
            // The recorder may not write their own attendance.
            own: row.userId === context.userId,
            leaveShare: leave.get(row.id)?.get(date) ?? 0,
            record: record ? {
              status: record.status, checkIn: record.checkIn, checkOut: record.checkOut, note: record.note,
              workedMinutes: workedMinutes(record.checkIn, record.checkOut), version: record.version,
            } : null,
          };
        }),
        meta: metaJson(input, total),
      };
    }, snapshot);
  }

  /** Month totals per employee, up to today for the current month. A closed month answers with the totals it was closed with. */
  month(context: ActorContext, input: Page & { month?: string | undefined }) {
    return this.prisma.$transaction(async (tx) => {
      const today = await this.workforce.today(tx, context.companyId);
      const month = input.month ?? dateString(today).slice(0, 7);
      const { from, monthEnd } = monthOf(month);
      const closure = await tx.attendanceMonthClosure.findUnique({
        where: { companyId_month: { companyId: context.companyId, month } },
        select: { id: true, closedAt: true, closedBy: { select: { displayName: true } } },
      });
      if (closure) {
        const { data, total } = await this.closedRows(tx, context.companyId, closure.id, input);
        return {
          month, through: dateString(monthEnd), closable: false,
          closure: { closedAt: closure.closedAt.toISOString(), closedBy: closure.closedBy.displayName },
          data, meta: metaJson(input, total),
        };
      }
      const through = today < monthEnd ? today : monthEnd;
      const { rows, total } = await this.liveTotals(tx, context.companyId, { from, monthEnd, through }, skipTake(input));
      return {
        month,
        through: through >= from ? dateString(through) : null,
        closable: today > monthEnd,
        closure: null,
        data: rows.map(({ employee, totals }) => ({ employee: employeeJson(employee), ...totals })),
        meta: metaJson(input, total),
      };
    }, snapshot);
  }

  private async isClosed(tx: Prisma.TransactionClient, companyId: bigint, month: string) {
    return await tx.attendanceMonthClosure.findUnique({ where: { companyId_month: { companyId, month } }, select: { id: true } }) !== null;
  }

  private async liveTotals(tx: Prisma.TransactionClient, companyId: bigint, range: { from: Date; monthEnd: Date; through: Date }, page: { skip: number; take: number; search?: string | undefined }) {
    const { from, monthEnd, through } = range;
    const calendar = await this.workforce.calendar(tx, companyId, from, monthEnd);
    const { rows, total } = await this.workforce.employedBetween(tx, companyId, from, monthEnd, page);
    const ids = rows.map((row) => row.id);
    const leave = await this.workforce.approvedLeave(tx, companyId, ids, from, monthEnd);
    const records = new Map<bigint, Map<string, AttendanceDay>>(ids.map((id) => [id, new Map()]));
    for (const record of await tx.attendanceRecord.findMany({
      where: { companyId, workDate: { gte: from, lte: monthEnd }, employeeId: { in: ids } },
      select: { employeeId: true, workDate: true, status: true, checkIn: true, checkOut: true },
    })) records.get(record.employeeId)!.set(dateString(record.workDate), record);
    return {
      total,
      rows: rows.map((employee) => ({
        employee,
        totals: monthTotals({ employee, from, through, calendar, records: records.get(employee.id)!, leave: leave.get(employee.id) ?? new Map() }),
      })),
    };
  }

  private async closedRows(tx: Prisma.TransactionClient, companyId: bigint, closureId: bigint, page: Page) {
    const { skip, take, search } = skipTake(page);
    const where: Prisma.AttendanceMonthClosureRowWhereInput = {
      companyId, closureId,
      ...(search ? { OR: [{ nameAr: { contains: search } }, { nameEn: { contains: search } }, { employeeNumber: { contains: search } }] } : {}),
    };
    const rows = await tx.attendanceMonthClosureRow.findMany({ where, orderBy: [{ employeeNumber: "asc" }, { employeeId: "asc" }], skip, take });
    return {
      total: await tx.attendanceMonthClosureRow.count({ where }),
      data: rows.map((row) => ({
        employee: { id: row.employeePublicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr, nameEn: row.nameEn },
        workdays: row.workdays, presentDays: row.presentDays, lateDays: row.lateDays,
        absentDays: row.absentDays.toNumber(), leaveDays: row.leaveDays.toNumber(),
        unrecordedDays: row.unrecordedDays, workedMinutes: row.workedMinutes,
      })),
    };
  }

  /**
   * Freezes a month that has ended: its days can no longer be changed and its
   * totals stay as they are now, whatever happens later to leave or holidays.
   * The serializable reads hold back a day being saved at the same moment.
   */
  closeMonth(context: ActorContext, input: { month: string; idempotencyKey: string }) {
    return this.monthCommand(context, "CLOSE_ATTENDANCE_MONTH", input, async (tx) => {
      const { companyId, userId } = context;
      const { from, monthEnd } = monthOf(input.month);
      if (await this.isClosed(tx, companyId, input.month)) throw new AttendanceError("ATTENDANCE_MONTH_CLOSED");
      if (await this.workforce.today(tx, companyId) <= monthEnd) throw new AttendanceError("ATTENDANCE_MONTH_NOT_ENDED");
      const closure = await tx.attendanceMonthClosure.create({ data: { companyId, month: input.month, closedById: userId } });
      let employees = 0;
      let unrecordedDays = 0;
      for (let total = 1; employees < total;) {
        const batch = await this.liveTotals(tx, companyId, { from, monthEnd, through: monthEnd }, { skip: employees, take: CLOSE_BATCH });
        if (!batch.rows.length) break;
        await tx.attendanceMonthClosureRow.createMany({
          data: batch.rows.map(({ employee, totals }) => ({
            companyId, closureId: closure.id, employeeId: employee.id, employeePublicId: employee.publicId,
            employeeNumber: employee.employeeNumber, nameAr: employee.nameAr, nameEn: employee.nameEn, ...totals,
          })),
        });
        total = batch.total;
        employees += batch.rows.length;
        unrecordedDays += batch.rows.reduce((sum, row) => sum + row.totals.unrecordedDays, 0);
      }
      await appendAudit(tx, {
        data: { companyId, actorUserId: userId, action: "ATTENDANCE_MONTH_CLOSED", entityType: "ATTENDANCE_MONTH", entityId: input.month, details: { employees, unrecordedDays } },
      });
      return { month: input.month, closed: true };
    });
  }

  /** Discards the frozen totals, so the month is counted from its records again. */
  reopenMonth(context: ActorContext, input: { month: string; reason: string; idempotencyKey: string }) {
    return this.monthCommand(context, "REOPEN_ATTENDANCE_MONTH", input, async (tx) => {
      const { companyId, userId } = context;
      const closure = await tx.attendanceMonthClosure.findUnique({ where: { companyId_month: { companyId, month: input.month } } });
      if (!closure) throw new AttendanceError("ATTENDANCE_MONTH_NOT_CLOSED");
      await tx.attendanceMonthClosureRow.deleteMany({ where: { companyId, closureId: closure.id } });
      await tx.attendanceMonthClosure.delete({ where: { id_companyId: { id: closure.id, companyId } } });
      await appendAudit(tx, {
        data: { companyId, actorUserId: userId, action: "ATTENDANCE_MONTH_REOPENED", entityType: "ATTENDANCE_MONTH", entityId: input.month,
          details: { reason: input.reason, closedAt: closure.closedAt.toISOString() } },
      });
      return { month: input.month, closed: false };
    });
  }

  private monthCommand<I extends { idempotencyKey: string }>(context: ActorContext, operation: string, input: I, work: (tx: Prisma.TransactionClient) => Promise<{ month: string; closed: boolean }>) {
    const { idempotencyKey, ...body } = input;
    return this.commands.execute({
      context, operation, key: idempotencyKey, fingerprint: JSON.stringify(body), responseStatus: 200,
      errors: { mismatch: () => new AttendanceError("IDEMPOTENCY_MISMATCH"), inProgress: () => new AttendanceError("IDEMPOTENCY_IN_PROGRESS") },
    }, work);
  }

  /** The month for everyone at once; a company past the limit narrows it by search instead of getting a cut file. */
  async monthReport(context: ActorContext, input: { month?: string | undefined; search?: string | undefined }) {
    const month = await this.month(context, { ...input, page: 1, pageSize: MAX_REPORT_ROWS });
    if (month.meta.total > MAX_REPORT_ROWS) throw new AttendanceError("ATTENDANCE_REPORT_TOO_LARGE");
    return month;
  }

  /** Saves the changed rows of one day together, or none of them. */
  saveDay(context: ActorContext, input: { date: string; entries: AttendanceEntry[]; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = input;
    return this.commands.execute({
      context, operation: "SAVE_ATTENDANCE_DAY", key: idempotencyKey, fingerprint: JSON.stringify(body), responseStatus: 200,
      errors: { mismatch: () => new AttendanceError("IDEMPOTENCY_MISMATCH"), inProgress: () => new AttendanceError("IDEMPOTENCY_IN_PROGRESS") },
    }, async (tx) => {
      const day = dateValue(input.date);
      const { companyId, userId } = context;
      const publicIds = input.entries.map((entry) => entry.employeeId);
      if (new Set(publicIds).size !== publicIds.length) throw new AttendanceError("ATTENDANCE_DUPLICATE_EMPLOYEE");
      const employees = new Map((await this.workforce.lock(tx, companyId, publicIds)).map((row) => [row.publicId, row]));
      if (await this.isClosed(tx, companyId, input.date.slice(0, 7))) throw new AttendanceError("ATTENDANCE_MONTH_CLOSED");
      const calendar = await this.workforce.calendar(tx, companyId, day, day);
      if (day > await this.workforce.today(tx, companyId)) throw new AttendanceError("ATTENDANCE_FUTURE_DATE");
      const ids = [...employees.values()].map((row) => row.id);
      const leave = await this.workforce.approvedLeave(tx, companyId, ids, day, day);
      const records = new Map((await tx.attendanceRecord.findMany({ where: { companyId, workDate: day, employeeId: { in: ids } } }))
        .map((record) => [record.employeeId, record]));

      const created: Prisma.AttendanceRecordCreateManyInput[] = [];
      const removed: bigint[] = [];
      const changes: Prisma.InputJsonObject[] = [];
      for (const entry of input.entries) {
        const employee = employees.get(entry.employeeId);
        if (!employee) throw new AttendanceError("ATTENDANCE_EMPLOYEE_NOT_FOUND");
        if (employee.userId === userId) throw new AttendanceError("ATTENDANCE_OWN_RECORD");
        const before = records.get(employee.id);
        if ((before?.version ?? null) !== entry.version) throw new AttendanceError("VERSION_CONFLICT");
        const values = { checkIn: entry.checkIn ?? null, checkOut: entry.checkOut ?? null, note: entry.note || null };
        if (entry.status === null) {
          if (before) removed.push(before.id);
        } else {
          // Clearing stays possible after the service dates were corrected.
          if (!isEmployedOn(employee, day)) throw new AttendanceError("ATTENDANCE_NOT_EMPLOYED");
          this.assertEntry(entry.status, values, dayType(day, calendar), leave.get(employee.id)?.get(input.date) ?? 0);
          if (before) {
            const updated = await tx.attendanceRecord.updateMany({
              where: { id: before.id, companyId, version: before.version },
              data: { status: entry.status, ...values, updatedById: userId, version: { increment: 1 } },
            });
            if (updated.count !== 1) throw new AttendanceError("VERSION_CONFLICT");
          } else {
            created.push({ companyId, employeeId: employee.id, workDate: day, status: entry.status, ...values, createdById: userId, updatedById: userId });
          }
        }
        changes.push({
          employeeId: employee.publicId,
          before: before ? { status: before.status, checkIn: before.checkIn, checkOut: before.checkOut } : null,
          after: entry.status ? { status: entry.status, checkIn: values.checkIn, checkOut: values.checkOut } : null,
        });
      }
      if (created.length) await tx.attendanceRecord.createMany({ data: created });
      if (removed.length) await tx.attendanceRecord.deleteMany({ where: { companyId, id: { in: removed } } });
      await appendAudit(tx, {
        data: { companyId, actorUserId: userId, action: "ATTENDANCE_DAY_SAVED", entityType: "ATTENDANCE_DAY", entityId: input.date, details: { changes } },
      });
      return { date: input.date, saved: input.entries.length };
    });
  }

  private assertEntry(status: AttendanceStatus, times: { checkIn: string | null; checkOut: string | null }, type: string, leaveShare: number) {
    if (status === "ABSENT") {
      if (times.checkIn || times.checkOut) throw new AttendanceError("ATTENDANCE_INVALID_TIMES");
      if (type !== "WORKDAY") throw new AttendanceError("ATTENDANCE_ABSENT_ON_DAY_OFF");
      if (leaveShare >= 1) throw new AttendanceError("ATTENDANCE_ABSENT_ON_LEAVE");
    } else if ((times.checkOut && !times.checkIn) || (times.checkIn && times.checkIn === times.checkOut)) {
      throw new AttendanceError("ATTENDANCE_INVALID_TIMES");
    }
  }
}

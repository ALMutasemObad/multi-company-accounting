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
type Page = { page: number; pageSize: number; search?: string | undefined };

const employeeJson = (row: AttendanceEmployee) => ({ id: row.publicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr, nameEn: row.nameEn });
const metaJson = (page: Page, total: number) => ({ page: page.page, pageSize: page.pageSize, total, totalPages: Math.ceil(total / page.pageSize) });
const skipTake = (page: Page) => ({ skip: (page.page - 1) * page.pageSize, take: page.pageSize, search: page.search });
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

  /** Month totals per employee, up to today for the current month. */
  month(context: ActorContext, input: Page & { month?: string | undefined }) {
    return this.prisma.$transaction(async (tx) => {
      const today = await this.workforce.today(tx, context.companyId);
      const month = input.month ?? dateString(today).slice(0, 7);
      const from = dateValue(`${month}-01`);
      const monthEnd = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0));
      const calendar = await this.workforce.calendar(tx, context.companyId, from, monthEnd);
      const through = today < monthEnd ? today : monthEnd;
      const started = through >= from;
      const { rows, total } = await this.workforce.employedBetween(tx, context.companyId, from, monthEnd, skipTake(input));
      const ids = rows.map((row) => row.id);
      const leave = await this.workforce.approvedLeave(tx, context.companyId, ids, from, monthEnd);
      const records = new Map<bigint, Map<string, AttendanceDay>>(ids.map((id) => [id, new Map()]));
      for (const record of await tx.attendanceRecord.findMany({
        where: { companyId: context.companyId, workDate: { gte: from, lte: monthEnd }, employeeId: { in: ids } },
        select: { employeeId: true, workDate: true, status: true, checkIn: true, checkOut: true },
      })) records.get(record.employeeId)!.set(dateString(record.workDate), record);
      return {
        month,
        through: started ? dateString(through) : null,
        data: rows.map((row) => ({
          employee: employeeJson(row),
          ...monthTotals({ employee: row, from, through, calendar, records: records.get(row.id)!, leave: leave.get(row.id) ?? new Map() }),
        })),
        meta: metaJson(input, total),
      };
    }, snapshot);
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

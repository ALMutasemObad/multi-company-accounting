import { Prisma } from "@prisma/client";
import type { AttendanceWorkforcePort } from "../attendance/attendance-reference-ports.js";
import { addDays, leaveShareOn } from "./hr-leave-days.js";
import { parseWeekendDays, todayInTimezone } from "./hr-leave-policy.js";
import { effectiveSpan } from "./hr-leave-request-service.js";

const select = {
  id: true, publicId: true, userId: true, employeeNumber: true, nameAr: true, nameEn: true, hireDate: true, terminationDate: true,
} as const;
const dateString = (value: Date) => value.toISOString().slice(0, 10);

/** ADR-051: the workforce facts Attendance reads. Leave is reported as a share of the day without its type or reason. */
export class AttendanceWorkforceAdapter implements AttendanceWorkforcePort {
  constructor(private readonly now: () => Date = () => new Date()) {}

  async today(tx: Prisma.TransactionClient, companyId: bigint) {
    const company = await tx.company.findFirstOrThrow({ where: { id: companyId }, select: { timezone: true } });
    return todayInTimezone(company.timezone, this.now());
  }

  async calendar(tx: Prisma.TransactionClient, companyId: bigint, from: Date, to: Date) {
    const company = await tx.company.findFirstOrThrow({ where: { id: companyId }, select: { hrWeekendDays: true } });
    const holidays = await tx.hrCompanyHoliday.findMany({ where: { companyId, holidayDate: { gte: from, lte: to } }, select: { holidayDate: true, nameAr: true } });
    return {
      weekendDays: parseWeekendDays(company.hrWeekendDays),
      holidays: new Map(holidays.map((row) => [dateString(row.holidayDate), row.nameAr])),
    };
  }

  async employedBetween(tx: Prisma.TransactionClient, companyId: bigint, from: Date, to: Date, page: { skip: number; take: number; search?: string | undefined }) {
    const where: Prisma.EmployeeWhereInput = {
      companyId,
      hireDate: { lte: to },
      AND: [
        { OR: [{ terminationDate: null, status: { not: "TERMINATED" } }, { terminationDate: { gte: from } }] },
        ...(page.search ? [{ OR: [{ nameAr: { contains: page.search } }, { nameEn: { contains: page.search } }, { employeeNumber: { contains: page.search } }] }] : []),
      ],
    };
    const rows = await tx.employee.findMany({ where, select, orderBy: [{ employeeNumber: "asc" }, { id: "asc" }], skip: page.skip, take: page.take });
    return { rows, total: await tx.employee.count({ where }) };
  }

  async lock(tx: Prisma.TransactionClient, companyId: bigint, publicIds: string[]) {
    if (!publicIds.length) return [];
    const locked = await tx.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id FROM employees WHERE company_id = ${companyId} AND public_id IN (${Prisma.join(publicIds)}) ORDER BY id FOR UPDATE`);
    return tx.employee.findMany({ where: { companyId, id: { in: locked.map((row) => row.id) } }, select, orderBy: { id: "asc" } });
  }

  async approvedLeave(tx: Prisma.TransactionClient, companyId: bigint, employeeIds: bigint[], from: Date, to: Date) {
    const result = new Map<bigint, Map<string, number>>();
    const requests = await tx.hrLeaveRequest.findMany({
      where: {
        companyId, employeeId: { in: employeeIds }, status: "APPROVED", startDate: { lte: to },
        OR: [{ actualEndDate: null, endDate: { gte: from } }, { actualEndDate: { gte: from } }],
      },
      select: { employeeId: true, startDate: true, endDate: true, startHalf: true, endHalf: true, actualEndDate: true, actualEndHalf: true },
    });
    for (const request of requests) {
      const span = effectiveSpan(request);
      const days = result.get(request.employeeId) ?? new Map<string, number>();
      result.set(request.employeeId, days);
      for (let day = span.start > from ? span.start : from; day <= span.end && day <= to; day = addDays(day, 1)) {
        // A morning and an afternoon taken as two requests make one full day.
        days.set(dateString(day), Math.min(1, (days.get(dateString(day)) ?? 0) + leaveShareOn(day, span)));
      }
    }
    return result;
  }
}

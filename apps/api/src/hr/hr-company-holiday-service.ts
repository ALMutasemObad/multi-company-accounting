import type { HrCompanyHoliday, Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { addDays } from "./hr-leave-days.js";
import { HrError } from "./hr-service.js";

const MAX_DAYS = 31;
const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const holidayJson = (row: HrCompanyHoliday) => ({
  id: row.publicId, date: row.holidayDate.toISOString().slice(0, 10), nameAr: row.nameAr, nameEn: row.nameEn,
});

/**
 * ADR-050 public holidays of one company. They are read when a leave request
 * is counted and frozen on it, so a later change never moves a sent request.
 */
export class HrCompanyHolidayService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(context: ActorContext, year: number) {
    const rows = await this.prisma.hrCompanyHoliday.findMany({
      where: { companyId: context.companyId, holidayDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
      orderBy: { holidayDate: "asc" },
    });
    return { data: rows.map(holidayJson) };
  }

  /** Adds one row per day, so a single day of a longer holiday can be removed later. */
  create(context: ActorContext, input: { startDate: string; endDate: string; nameAr: string; nameEn?: string | null | undefined; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = input;
    return this.commands.execute({
      context, operation: "CREATE_HR_COMPANY_HOLIDAYS", key: idempotencyKey, fingerprint: JSON.stringify(body), responseStatus: 201,
      errors: { mismatch: () => new HrError("IDEMPOTENCY_MISMATCH"), inProgress: () => new HrError("IDEMPOTENCY_IN_PROGRESS") },
    }, async (tx) => {
      const start = asDate(input.startDate);
      const end = asDate(input.endDate);
      if (end < start || end >= addDays(start, MAX_DAYS)) throw new HrError("HOLIDAY_INVALID_DATES");
      const range = { gte: start, lte: end };
      await tx.$queryRaw`SELECT id FROM companies WHERE id = ${context.companyId} FOR UPDATE`;
      if (await tx.hrCompanyHoliday.count({ where: { companyId: context.companyId, holidayDate: range } }) > 0) throw new HrError("HOLIDAY_ALREADY_EXISTS");
      const days: Date[] = [];
      for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
      await tx.hrCompanyHoliday.createMany({
        data: days.map((holidayDate) => ({
          companyId: context.companyId, holidayDate, nameAr: input.nameAr, nameEn: input.nameEn ?? null, createdById: context.userId,
        })),
      });
      await this.audit(tx, context, "HR_COMPANY_HOLIDAYS_CREATED", input.startDate, { startDate: input.startDate, endDate: input.endDate, nameAr: input.nameAr });
      const rows = await tx.hrCompanyHoliday.findMany({ where: { companyId: context.companyId, holidayDate: range }, orderBy: { holidayDate: "asc" } });
      // Requests already sent keep the count they were sent with; HR may owe these employees an adjustment.
      const sentRequests = await tx.hrLeaveRequest.count({
        where: {
          companyId: context.companyId, status: { in: ["PENDING_APPROVAL", "APPROVED"] }, countMode: "WORKING_DAYS", startDate: { lte: end },
          OR: [{ actualEndDate: null, endDate: { gte: start } }, { actualEndDate: { gte: start } }],
        },
      });
      return { data: rows.map(holidayJson), sentRequests };
    });
  }

  remove(context: ActorContext, publicId: string) {
    return this.transactions.execute({ operation: "DELETE_HR_COMPANY_HOLIDAY", companyId: context.companyId }, async (tx) => {
      const row = await tx.hrCompanyHoliday.findFirst({ where: { publicId, companyId: context.companyId } });
      if (!row) throw new HrError("NOT_FOUND");
      const removed = await tx.hrCompanyHoliday.deleteMany({ where: { id: row.id, companyId: context.companyId } });
      if (removed.count !== 1) throw new HrError("NOT_FOUND");
      const holiday = holidayJson(row);
      await this.audit(tx, context, "HR_COMPANY_HOLIDAY_DELETED", holiday.date, { date: holiday.date, nameAr: holiday.nameAr });
    });
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, entityId: string, details: Prisma.InputJsonObject) {
    return appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action, entityType: "HR_COMPANY_HOLIDAY", entityId, details } });
  }
}

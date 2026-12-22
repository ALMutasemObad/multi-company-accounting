import type { Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { effectiveCarryOverCap, leaveYearPeriod, splitClosingBalance, todayInTimezone } from "./hr-leave-policy.js";
import { ensureLeaveGrant } from "./hr-leave-service.js";
import { HrError } from "./hr-service.js";

/** One command closes this many employees, so a large company never holds one long transaction. */
const EMPLOYEES_PER_COMMAND = 25;
const SOURCE = "LEAVE_YEAR_CLOSING";

/**
 * ADR-050 year closing: what is left in an ended leave year moves to the next
 * one up to the type's cap, and the rest expires. A closed balance is zero, so
 * the command can be repeated: it only touches days that came back later, and
 * the cap counts what was already carried.
 */
export class HrLeaveYearClosing {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly now: () => Date = () => new Date()) {
    this.commands = new IdempotentCommandExecutor(prisma, new TransactionExecutor(prisma));
  }

  async preview(context: ActorContext, input: { leaveYear: number; page: number; pageSize: number }) {
    const { period, ended } = await this.year(this.prisma, context, input.leaveYear);
    const where = this.openBalances(context, input.leaveYear, period.endExclusive);
    const [total, pendingRequests, rows] = await Promise.all([
      this.prisma.hrLeaveBalance.count({ where }),
      this.pendingRequests(this.prisma, context, period),
      this.prisma.hrLeaveBalance.findMany({
        where,
        include: {
          employee: { select: { publicId: true, employeeNumber: true, nameAr: true, nameEn: true } },
          leaveType: true,
        },
        orderBy: [{ employeeId: "asc" }, { id: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ]);
    const carried = await this.carriedDays(this.prisma, context, rows.map((row) => row.id));
    return {
      leaveYear: input.leaveYear,
      periodEnd: new Date(period.endExclusive.getTime() - 86_400_000).toISOString().slice(0, 10),
      ended,
      pendingRequests,
      data: rows.map((row) => ({
        balanceId: row.publicId,
        employee: { id: row.employee.publicId, employeeNumber: row.employee.employeeNumber, nameAr: row.employee.nameAr, nameEn: row.employee.nameEn },
        leaveType: { id: row.leaveType.publicId, code: row.leaveType.code, nameAr: row.leaveType.nameAr, nameEn: row.leaveType.nameEn },
        remainingDays: row.currentBalanceDays.toNumber(),
        ...splitClosingBalance(row.currentBalanceDays.toNumber(), capOf(row.leaveType), carried.get(row.id) ?? 0),
      })),
      meta: { page: input.page, pageSize: input.pageSize, total, totalPages: Math.ceil(total / input.pageSize) },
    };
  }

  async close(context: ActorContext, input: { leaveYear: number; idempotencyKey: string }) {
    return this.commands.execute({
      context, operation: "CLOSE_HR_LEAVE_YEAR", key: input.idempotencyKey, fingerprint: JSON.stringify({ leaveYear: input.leaveYear }), responseStatus: 200,
      errors: { mismatch: () => new HrError("IDEMPOTENCY_MISMATCH"), inProgress: () => new HrError("IDEMPOTENCY_IN_PROGRESS") },
    }, async (tx) => {
      const { company, period, ended } = await this.year(tx, context, input.leaveYear);
      if (!ended) throw new HrError("LEAVE_YEAR_NOT_ENDED");
      // A request still waiting would deduct from a year that is already closed.
      if (await this.pendingRequests(tx, context, period) > 0) throw new HrError("LEAVE_YEAR_HAS_PENDING_REQUESTS");
      const where = this.openBalances(context, input.leaveYear, period.endExclusive);
      const employees = await tx.hrLeaveBalance.findMany({
        where, select: { employeeId: true }, distinct: ["employeeId"], orderBy: { employeeId: "asc" }, take: EMPLOYEES_PER_COMMAND,
      });
      let closedBalances = 0;
      let carriedDays = 0;
      let expiredDays = 0;
      for (const { employeeId } of employees) {
        await tx.$queryRaw`SELECT id FROM employees WHERE id = ${employeeId} AND company_id = ${context.companyId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM hr_leave_balances WHERE company_id = ${context.companyId} AND employee_id = ${employeeId} AND leave_year IN (${input.leaveYear}, ${input.leaveYear + 1}) ORDER BY leave_year ASC, id ASC FOR UPDATE`;
        const balances = await tx.hrLeaveBalance.findMany({
          where: { ...where, employeeId }, include: { employee: true, leaveType: true }, orderBy: { id: "asc" },
        });
        const carried = await this.carriedDays(tx, context, balances.map((row) => row.id));
        for (const balance of balances) {
          const { carryDays, expiryDays } = splitClosingBalance(balance.currentBalanceDays.toNumber(), capOf(balance.leaveType), carried.get(balance.id) ?? 0);
          const granted = await ensureLeaveGrant(tx, {
            companyId: context.companyId, userId: context.userId, employee: balance.employee, type: balance.leaveType, leaveYear: input.leaveYear + 1,
            startMonth: company.hrLeaveYearStartMonth, timezone: company.timezone,
          });
          const next = await tx.hrLeaveBalance.findFirstOrThrow({ where: { id: granted.balance.id, companyId: context.companyId } });
          await this.move(tx, context, balance, [["CARRY_OVER", -carryDays], ["EXPIRY", -expiryDays]], next.publicId, period.endExclusive);
          await this.move(tx, context, next, [["CARRY_OVER", carryDays]], balance.publicId, period.endExclusive);
          closedBalances += 1;
          carriedDays += carryDays;
          expiredDays += expiryDays;
        }
      }
      const remainingBalances = await tx.hrLeaveBalance.count({ where });
      if (closedBalances > 0) await appendAudit(tx, {
        data: {
          companyId: context.companyId, actorUserId: context.userId, action: "HR_LEAVE_YEAR_CLOSED", entityType: "HR_LEAVE_YEAR", entityId: String(input.leaveYear),
          details: { leaveYear: input.leaveYear, closedBalances, carriedDays, expiredDays, remainingBalances },
        },
      });
      return { leaveYear: input.leaveYear, closedBalances, carriedDays, expiredDays, remainingBalances };
    });
  }

  private async year(client: Prisma.TransactionClient, context: ActorContext, leaveYear: number) {
    const company = await client.company.findFirstOrThrow({
      where: { id: context.companyId }, select: { hrLeaveYearStartMonth: true, timezone: true },
    });
    const period = leaveYearPeriod(leaveYear, company.hrLeaveYearStartMonth);
    return { company, period, ended: todayInTimezone(company.timezone, this.now()) >= period.endExclusive };
  }

  /** The ledger of someone who left stays as it is for the financial settlement (ADR-050). */
  private openBalances(context: ActorContext, leaveYear: number, nextYearStart: Date): Prisma.HrLeaveBalanceWhereInput {
    return {
      companyId: context.companyId, leaveYear, currentBalanceDays: { not: 0 },
      leaveType: { isActive: true, deductsBalance: true },
      employee: { status: { not: "TERMINATED" }, OR: [{ terminationDate: null }, { terminationDate: { gte: nextYearStart } }] },
    };
  }

  private pendingRequests(client: Prisma.TransactionClient, context: ActorContext, period: { start: Date; endExclusive: Date }) {
    return client.hrLeaveRequest.count({
      where: {
        companyId: context.companyId, status: "PENDING_APPROVAL", leaveType: { deductsBalance: true },
        startDate: { lt: period.endExclusive }, endDate: { gte: period.start },
      },
    });
  }

  private async carriedDays(client: Prisma.TransactionClient, context: ActorContext, balanceIds: bigint[]) {
    const rows = await client.hrLeaveBalanceMovement.findMany({
      where: { companyId: context.companyId, balanceId: { in: balanceIds }, movementType: "CARRY_OVER", sourceType: SOURCE, balance: { companyId: context.companyId } },
      select: { balanceId: true, amountDays: true, effectiveDate: true, balance: { select: { periodStart: true } } },
    });
    const totals = new Map<bigint, number>();
    for (const row of rows) {
      // Days carried INTO this year are dated at its own start; only what left it uses up the cap.
      if (row.effectiveDate <= row.balance.periodStart) continue;
      totals.set(row.balanceId, (totals.get(row.balanceId) ?? 0) - row.amountDays.toNumber());
    }
    return totals;
  }

  private async move(
    tx: Prisma.TransactionClient, context: ActorContext, balance: { id: bigint; version: number },
    movements: Array<["CARRY_OVER" | "EXPIRY", number]>, sourceId: string, effectiveDate: Date,
  ) {
    const real = movements.filter(([, amountDays]) => amountDays !== 0);
    if (real.length === 0) return;
    await tx.hrLeaveBalanceMovement.createMany({
      data: real.map(([movementType, amountDays]) => ({
        companyId: context.companyId, balanceId: balance.id, movementType, amountDays, effectiveDate, sourceType: SOURCE, sourceId, createdById: context.userId,
      })),
    });
    const changed = await tx.hrLeaveBalance.updateMany({
      where: { id: balance.id, companyId: context.companyId, version: balance.version },
      data: { currentBalanceDays: { increment: real.reduce((sum, [, amountDays]) => sum + amountDays, 0) }, updatedById: context.userId, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
  }
}

const capOf = (type: { carryOverCapDays: Prisma.Decimal | null; annualEntitlementDays: Prisma.Decimal }) =>
  effectiveCarryOverCap(type.carryOverCapDays?.toNumber() ?? null, type.annualEntitlementDays.toNumber());

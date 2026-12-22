import { leaveBalanceRows } from "./hr-leave-balance-report.js";
import {
  Prisma,
  type Employee,
  type HrLeaveBalance,
  type HrLeaveBalanceMovement,
  type HrLeaveType,
  type PrismaClient,
} from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { HrError } from "./hr-service.js";
import {
  effectiveCarryOverCap,
  formatWeekendDays,
  initialGrant,
  isHalfDayMultiple,
  leaveYearPeriod,
  longServiceGrant,
  parseWeekendDays,
  statutoryWarnings,
  todayInTimezone,
  type LeaveTypePolicy,
} from "./hr-leave-policy.js";

type CountMode = "WORKING_DAYS" | "CALENDAR_DAYS";

export type LeaveTypeInput = {
  nameAr: string;
  nameEn?: string | null;
  description?: string | null;
  countMode?: CountMode;
  annualEntitlementDays?: number;
  longServiceEntitlementDays?: number;
  longServiceYears?: number;
  carryOverCapDays?: number | null;
  allowNegativeBalance?: boolean;
  negativeBalanceLimitDays?: number;
  allowHalfDay?: boolean;
  setsOnLeaveStatus?: boolean;
  deductsBalance?: boolean;
};

const dateString = (value: Date) => value.toISOString().slice(0, 10);
const days = (value: Prisma.Decimal) => value.toNumber();
const policyOf = (type: HrLeaveType): LeaveTypePolicy => ({
  annualEntitlementDays: days(type.annualEntitlementDays),
  longServiceEntitlementDays: days(type.longServiceEntitlementDays),
  longServiceYears: type.longServiceYears,
});

export function leaveTypeJson(type: HrLeaveType) {
  return {
    id: type.publicId,
    code: type.code,
    nameAr: type.nameAr,
    nameEn: type.nameEn,
    description: type.description,
    isActive: type.isActive,
    countMode: type.countMode,
    annualEntitlementDays: days(type.annualEntitlementDays),
    longServiceEntitlementDays: days(type.longServiceEntitlementDays),
    longServiceYears: type.longServiceYears,
    carryOverCapDays: type.carryOverCapDays === null ? null : days(type.carryOverCapDays),
    effectiveCarryOverCapDays: effectiveCarryOverCap(
      type.carryOverCapDays === null ? null : days(type.carryOverCapDays), days(type.annualEntitlementDays),
    ),
    allowNegativeBalance: type.allowNegativeBalance,
    negativeBalanceLimitDays: days(type.negativeBalanceLimitDays),
    allowHalfDay: type.allowHalfDay,
    setsOnLeaveStatus: type.setsOnLeaveStatus,
    deductsBalance: type.deductsBalance,
    statutoryWarnings: statutoryWarnings(policyOf(type)),
    version: type.version,
    createdAt: type.createdAt.toISOString(),
    updatedAt: type.updatedAt.toISOString(),
  };
}

type BalanceWithRefs = HrLeaveBalance & {
  employee: { publicId: string; employeeNumber: string; nameAr: string; nameEn: string | null };
  leaveType: { publicId: string; code: string; nameAr: string; nameEn: string | null };
};

export function balanceJson(balance: BalanceWithRefs) {
  return {
    id: balance.publicId,
    employee: {
      id: balance.employee.publicId,
      employeeNumber: balance.employee.employeeNumber,
      nameAr: balance.employee.nameAr,
      nameEn: balance.employee.nameEn,
    },
    leaveType: {
      id: balance.leaveType.publicId,
      code: balance.leaveType.code,
      nameAr: balance.leaveType.nameAr,
      nameEn: balance.leaveType.nameEn,
    },
    leaveYear: balance.leaveYear,
    periodStart: dateString(balance.periodStart),
    periodEndExclusive: dateString(balance.periodEndExclusive),
    entitlementDays: days(balance.entitlementDays),
    currentBalanceDays: days(balance.currentBalanceDays),
    version: balance.version,
    createdAt: balance.createdAt.toISOString(),
    updatedAt: balance.updatedAt.toISOString(),
  };
}

function movementJson(movement: HrLeaveBalanceMovement) {
  return {
    id: movement.publicId,
    movementType: movement.movementType,
    grantKind: movement.grantKind,
    amountDays: days(movement.amountDays),
    effectiveDate: dateString(movement.effectiveDate),
    reason: movement.reason,
    sourceType: movement.sourceType,
    sourceId: movement.sourceId,
    createdAt: movement.createdAt.toISOString(),
  };
}

export const balanceInclude = {
  employee: { select: { publicId: true, employeeNumber: true, nameAr: true, nameEn: true } },
  leaveType: { select: { publicId: true, code: true, nameAr: true, nameEn: true } },
} satisfies Prisma.HrLeaveBalanceInclude;

function assertValidPolicy(input: {
  annualEntitlementDays: number;
  longServiceEntitlementDays: number;
  longServiceYears: number;
  carryOverCapDays: number | null;
  allowNegativeBalance: boolean;
  negativeBalanceLimitDays: number;
}) {
  const amounts = [
    input.annualEntitlementDays,
    input.longServiceEntitlementDays,
    input.negativeBalanceLimitDays,
    ...(input.carryOverCapDays === null ? [] : [input.carryOverCapDays]),
  ];
  if (amounts.some((amount) => amount < 0 || amount > 366 || !isHalfDayMultiple(amount))) {
    throw new HrError("INVALID_POLICY");
  }
  if (!Number.isInteger(input.longServiceYears) || input.longServiceYears < 1 || input.longServiceYears > 50) {
    throw new HrError("INVALID_POLICY");
  }
  if (input.allowNegativeBalance && input.negativeBalanceLimitDays <= 0) {
    throw new HrError("INVALID_POLICY");
  }
}

/**
 * Writes the grants an employee is due for one leave year, each at most once.
 * The caller holds the employee row lock; balance rows are locked here in
 * ascending leave-year order (ADR-050).
 */
export async function ensureLeaveGrant(tx: Prisma.TransactionClient, input: {
  companyId: bigint; userId: bigint; employee: Employee; type: HrLeaveType; leaveYear: number; startMonth: number; timezone: string;
}) {
  const { companyId, userId, employee, type, leaveYear, startMonth, timezone } = input;
  const period = leaveYearPeriod(leaveYear, startMonth);
  if (employee.hireDate >= period.endExclusive) throw new HrError("EMPLOYEE_NOT_IN_LEAVE_YEAR");
  if (employee.terminationDate && employee.terminationDate < period.start) throw new HrError("EMPLOYEE_TERMINATED");

  await tx.$queryRaw`SELECT id FROM hr_leave_balances WHERE company_id = ${companyId} AND employee_id = ${employee.id} AND leave_type_id = ${type.id} ORDER BY leave_year ASC FOR UPDATE`;
  let balance = await tx.hrLeaveBalance.findFirst({
    where: { companyId: companyId, employeeId: employee.id, leaveTypeId: type.id, leaveYear: leaveYear },
  });
  if (!balance) {
    balance = await tx.hrLeaveBalance.create({
      data: {
        companyId: companyId,
        employeeId: employee.id,
        leaveTypeId: type.id,
        leaveYear: leaveYear,
        periodStart: period.start,
        periodEndExclusive: period.endExclusive,
        createdById: userId,
        updatedById: userId,
      },
    });
  }
  const existing = await tx.hrLeaveBalanceMovement.findMany({
    where: { companyId: companyId, balanceId: balance.id, movementType: "GRANT" },
    select: { grantKind: true },
  });
  const grantedKinds = new Set(existing.map((row) => row.grantKind));
  const policy = policyOf(type);
  let entitlement = days(balance.entitlementDays);
  let current = days(balance.currentBalanceDays);
  let initialAmount: number | null = null;
  let longServiceAmount: number | null = null;

  if (!grantedKinds.has("INITIAL")) {
    const grant = initialGrant({
      hireDate: employee.hireDate,
      terminationDate: employee.terminationDate,
      policy,
      period,
    });
    initialAmount = grant.amountDays;
    await tx.hrLeaveBalanceMovement.create({
      data: {
        companyId: companyId,
        balanceId: balance.id,
        movementType: "GRANT",
        grantKind: "INITIAL",
        amountDays: grant.amountDays,
        effectiveDate: grant.effectiveDate,
        sourceType: grant.proRata ? "PRO_RATA_GRANT" : "ANNUAL_GRANT",
        createdById: userId,
      },
    });
    entitlement += grant.amountDays;
    current += grant.amountDays;
  }
  if (!grantedKinds.has("LONG_SERVICE")) {
    const supplementary = longServiceGrant({
      hireDate: employee.hireDate,
      terminationDate: employee.terminationDate,
      policy,
      period,
      today: todayInTimezone(timezone),
    });
    if (supplementary) {
      longServiceAmount = supplementary.amountDays;
      await tx.hrLeaveBalanceMovement.create({
        data: {
          companyId: companyId,
          balanceId: balance.id,
          movementType: "GRANT",
          grantKind: "LONG_SERVICE",
          amountDays: supplementary.amountDays,
          effectiveDate: supplementary.completionDate,
          sourceType: "LONG_SERVICE_GRANT",
          createdById: userId,
        },
      });
      entitlement += supplementary.amountDays;
      current += supplementary.amountDays;
    }
  }
  if (initialAmount !== null || longServiceAmount !== null) {
    const changed = await tx.hrLeaveBalance.updateMany({
      where: { id: balance.id, companyId: companyId, version: balance.version },
      data: {
        entitlementDays: entitlement,
        currentBalanceDays: current,
        updatedById: userId,
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
  }
  return { balance, initialAmount, longServiceAmount };
}

/**
 * ADR-050 foundation slice: leave types, per-company leave settings, annual /
 * pro-rata / long-service grants and manual adjustments over an immutable
 * movement ledger. Lock order in every balance command is fixed: employee
 * row first, then balance rows by ascending leave year.
 */
export class HrLeaveService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async listLeaveTypes(context: ActorContext, input: { active?: boolean | undefined; search?: string | undefined }) {
    const rows = await this.prisma.hrLeaveType.findMany({
      where: {
        companyId: context.companyId,
        ...(input.active === undefined ? {} : { isActive: input.active }),
        ...(input.search ? { OR: [{ code: { contains: input.search } }, { nameAr: { contains: input.search } }, { nameEn: { contains: input.search } }] } : {}),
      },
      orderBy: [{ isActive: "desc" }, { nameAr: "asc" }, { id: "asc" }],
    });
    return { data: rows.map(leaveTypeJson) };
  }

  async createLeaveType(context: ActorContext, input: LeaveTypeInput & { idempotencyKey: string }) {
    const policy = {
      annualEntitlementDays: input.annualEntitlementDays ?? 21,
      longServiceEntitlementDays: input.longServiceEntitlementDays ?? 30,
      longServiceYears: input.longServiceYears ?? 5,
      carryOverCapDays: input.carryOverCapDays ?? null,
      allowNegativeBalance: input.allowNegativeBalance ?? false,
      negativeBalanceLimitDays: input.negativeBalanceLimitDays ?? 0,
    };
    assertValidPolicy(policy);
    return this.executeCommand(context, "CREATE_HR_LEAVE_TYPE", input.idempotencyKey, input, 201, async (tx) => {
      const type = await tx.hrLeaveType.create({
        data: {
          companyId: context.companyId,
          code: await reserveMasterDataCode(tx, context.companyId, "HR_LEAVE_TYPE"),
          nameAr: input.nameAr,
          nameEn: input.nameEn ?? null,
          description: input.description ?? null,
          countMode: input.countMode ?? "WORKING_DAYS",
          annualEntitlementDays: policy.annualEntitlementDays,
          longServiceEntitlementDays: policy.longServiceEntitlementDays,
          longServiceYears: policy.longServiceYears,
          carryOverCapDays: policy.carryOverCapDays,
          allowNegativeBalance: policy.allowNegativeBalance,
          negativeBalanceLimitDays: policy.negativeBalanceLimitDays,
          allowHalfDay: input.allowHalfDay ?? true,
          setsOnLeaveStatus: input.setsOnLeaveStatus ?? true,
          deductsBalance: input.deductsBalance ?? true,
          createdById: context.userId,
          updatedById: context.userId,
        },
      });
      const warnings = statutoryWarnings(policyOf(type));
      await this.audit(tx, context, "HR_LEAVE_TYPE_CREATED", "HR_LEAVE_TYPE", type.publicId, {
        code: type.code,
        ...(warnings.length ? { statutoryWarnings: warnings } : {}),
      });
      return { leaveType: leaveTypeJson(type) };
    });
  }

  async updateLeaveType(
    context: ActorContext,
    publicId: string,
    input: Partial<LeaveTypeInput> & { version: number; isActive?: boolean; reason?: string },
  ) {
    return this.transactions.execute({ operation: "UPDATE_HR_LEAVE_TYPE", companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hr_leave_types WHERE public_id = ${publicId} AND company_id = ${context.companyId} FOR UPDATE`;
      const type = await tx.hrLeaveType.findFirst({ where: { publicId, companyId: context.companyId } });
      if (!type) throw new HrError("NOT_FOUND");
      if (type.version !== input.version) throw new HrError("VERSION_CONFLICT");
      if (input.isActive === false && type.isActive && (!input.reason || input.reason.trim().length < 3)) {
        throw new HrError("REASON_REQUIRED");
      }
      // ADR-050: countMode must not change retroactively once balances exist.
      if (input.countMode !== undefined && input.countMode !== type.countMode) {
        const balances = await tx.hrLeaveBalance.count({ where: { companyId: context.companyId, leaveTypeId: type.id } });
        if (balances > 0) throw new HrError("COUNT_MODE_LOCKED");
      }
      const policy = {
        annualEntitlementDays: input.annualEntitlementDays ?? days(type.annualEntitlementDays),
        longServiceEntitlementDays: input.longServiceEntitlementDays ?? days(type.longServiceEntitlementDays),
        longServiceYears: input.longServiceYears ?? type.longServiceYears,
        carryOverCapDays: input.carryOverCapDays === undefined
          ? (type.carryOverCapDays === null ? null : days(type.carryOverCapDays))
          : input.carryOverCapDays,
        allowNegativeBalance: input.allowNegativeBalance ?? type.allowNegativeBalance,
        negativeBalanceLimitDays: input.negativeBalanceLimitDays ?? days(type.negativeBalanceLimitDays),
      };
      assertValidPolicy(policy);
      const changed = await tx.hrLeaveType.updateMany({
        where: { id: type.id, companyId: context.companyId, version: input.version },
        data: {
          ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
          ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.countMode !== undefined ? { countMode: input.countMode } : {}),
          annualEntitlementDays: policy.annualEntitlementDays,
          longServiceEntitlementDays: policy.longServiceEntitlementDays,
          longServiceYears: policy.longServiceYears,
          carryOverCapDays: policy.carryOverCapDays,
          allowNegativeBalance: policy.allowNegativeBalance,
          negativeBalanceLimitDays: policy.negativeBalanceLimitDays,
          ...(input.allowHalfDay !== undefined ? { allowHalfDay: input.allowHalfDay } : {}),
          ...(input.setsOnLeaveStatus !== undefined ? { setsOnLeaveStatus: input.setsOnLeaveStatus } : {}),
          ...(input.deductsBalance !== undefined ? { deductsBalance: input.deductsBalance } : {}),
          updatedById: context.userId,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
      const updated = await tx.hrLeaveType.findFirstOrThrow({ where: { id: type.id, companyId: context.companyId } });
      const warnings = statutoryWarnings(policyOf(updated));
      await this.audit(tx, context, "HR_LEAVE_TYPE_UPDATED", "HR_LEAVE_TYPE", publicId, {
        ...(input.reason ? { reason: input.reason } : {}),
        ...(warnings.length ? { statutoryWarnings: warnings } : {}),
      });
      return { leaveType: leaveTypeJson(updated) };
    });
  }

  async getLeaveSettings(context: ActorContext) {
    const company = await this.prisma.company.findFirstOrThrow({
      where: { id: context.companyId },
      select: { hrLeaveYearStartMonth: true, hrWeekendDays: true, timezone: true },
    });
    return {
      settings: {
        leaveYearStartMonth: company.hrLeaveYearStartMonth,
        weekendDays: parseWeekendDays(company.hrWeekendDays),
        timezone: company.timezone,
      },
    };
  }

  async updateLeaveSettings(context: ActorContext, input: { leaveYearStartMonth?: number; weekendDays?: number[] }) {
    return this.transactions.execute({ operation: "UPDATE_HR_LEAVE_SETTINGS", companyId: context.companyId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM companies WHERE id = ${context.companyId} FOR UPDATE`;
      const company = await tx.company.findFirstOrThrow({
        where: { id: context.companyId },
        select: { code: true, hrLeaveYearStartMonth: true, hrWeekendDays: true, timezone: true },
      });
      const startMonth = input.leaveYearStartMonth ?? company.hrLeaveYearStartMonth;
      if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) throw new HrError("INVALID_POLICY");
      const weekendDays = input.weekendDays ?? parseWeekendDays(company.hrWeekendDays);
      if (
        weekendDays.length > 6
        || weekendDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
        || new Set(weekendDays).size !== weekendDays.length
      ) throw new HrError("INVALID_POLICY");
      // ADR-050: the leave-year start month must not move retroactively once
      // balances exist for the company.
      if (startMonth !== company.hrLeaveYearStartMonth) {
        const balances = await tx.hrLeaveBalance.count({ where: { companyId: context.companyId } });
        if (balances > 0) throw new HrError("LEAVE_YEAR_START_LOCKED");
      }
      await tx.company.updateMany({
        where: { id: context.companyId },
        data: { hrLeaveYearStartMonth: startMonth, hrWeekendDays: formatWeekendDays(weekendDays) },
      });
      await this.audit(tx, context, "HR_LEAVE_SETTINGS_UPDATED", "COMPANY", company.code, {
        leaveYearStartMonth: startMonth,
        weekendDays,
      });
      return { settings: { leaveYearStartMonth: startMonth, weekendDays, timezone: company.timezone } };
    });
  }

  async listBalances(
    context: ActorContext,
    input: { employeeId?: string | undefined; leaveTypeId?: string | undefined; leaveYear?: number | undefined },
  ) {
    const rows = await this.prisma.hrLeaveBalance.findMany({
      where: {
        companyId: context.companyId,
        ...(input.leaveYear === undefined ? {} : { leaveYear: input.leaveYear }),
        ...(input.employeeId ? { employee: { publicId: input.employeeId, companyId: context.companyId } } : {}),
        ...(input.leaveTypeId ? { leaveType: { publicId: input.leaveTypeId, companyId: context.companyId } } : {}),
      },
      include: balanceInclude,
      orderBy: [{ leaveYear: "desc" }, { id: "asc" }],
    });
    return { data: rows.map(balanceJson) };
  }

  balanceReport(context: ActorContext, leaveYear: number) {
    return leaveBalanceRows(this.prisma, context, leaveYear);
  }

  async listMovements(context: ActorContext, balancePublicId: string) {
    const balance = await this.prisma.hrLeaveBalance.findFirst({
      where: { publicId: balancePublicId, companyId: context.companyId },
      include: balanceInclude,
    });
    if (!balance) throw new HrError("NOT_FOUND");
    const rows = await this.prisma.hrLeaveBalanceMovement.findMany({
      where: { companyId: context.companyId, balanceId: balance.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return { balance: balanceJson(balance), data: rows.map(movementJson) };
  }

  /**
   * Administrative grant command, safe to re-run: the initial grant (full or
   * pro-rata) and the long-service supplementary grant are each written at
   * most once per balance (unique grantKind), so a repeat run only adds a
   * supplementary grant that has since become due.
   */
  async grantLeave(
    context: ActorContext,
    input: { employeeId: string; leaveTypeId: string; leaveYear: number; idempotencyKey: string },
  ) {
    return this.executeCommand(context, "GRANT_HR_LEAVE", input.idempotencyKey, input, 200, async (tx) => {
      await tx.$queryRaw`SELECT id FROM employees WHERE public_id = ${input.employeeId} AND company_id = ${context.companyId} FOR UPDATE`;
      const employee = await tx.employee.findFirst({ where: { publicId: input.employeeId, companyId: context.companyId } });
      if (!employee) throw new HrError("REFERENCE_NOT_FOUND");
      await tx.$queryRaw`SELECT id FROM hr_leave_types WHERE public_id = ${input.leaveTypeId} AND company_id = ${context.companyId} FOR UPDATE`;
      const type = await tx.hrLeaveType.findFirst({ where: { publicId: input.leaveTypeId, companyId: context.companyId } });
      if (!type) throw new HrError("REFERENCE_NOT_FOUND");
      if (!type.isActive) throw new HrError("REFERENCE_INACTIVE");
      if (!type.deductsBalance) throw new HrError("LEAVE_TYPE_NOT_DEDUCTING");
      const company = await tx.company.findFirstOrThrow({
        where: { id: context.companyId },
        select: { hrLeaveYearStartMonth: true, timezone: true },
      });
      const { balance, initialAmount, longServiceAmount } = await ensureLeaveGrant(tx, {
        companyId: context.companyId, userId: context.userId, employee, type, leaveYear: input.leaveYear,
        startMonth: company.hrLeaveYearStartMonth, timezone: company.timezone,
      });
      const warnings = statutoryWarnings(policyOf(type));
      await this.audit(tx, context, "HR_LEAVE_GRANTED", "HR_LEAVE_BALANCE", balance.publicId, {
        employeeId: employee.publicId,
        leaveTypeId: type.publicId,
        leaveYear: input.leaveYear,
        initialAmountDays: initialAmount,
        longServiceAmountDays: longServiceAmount,
        ...(warnings.length ? { statutoryWarnings: warnings } : {}),
      });
      const complete = await tx.hrLeaveBalance.findFirstOrThrow({
        where: { id: balance.id, companyId: context.companyId },
        include: balanceInclude,
      });
      return {
        balance: balanceJson(complete),
        granted: { initialAmountDays: initialAmount, longServiceAmountDays: longServiceAmount },
        statutoryWarnings: warnings,
      };
    });
  }

  async adjustBalance(
    context: ActorContext,
    balancePublicId: string,
    input: { amountDays: number; reason: string; version: number; idempotencyKey: string },
  ) {
    if (!input.reason || input.reason.trim().length < 3) throw new HrError("REASON_REQUIRED");
    if (input.amountDays === 0 || Math.abs(input.amountDays) > 366 || !isHalfDayMultiple(input.amountDays)) {
      throw new HrError("INVALID_AMOUNT");
    }
    return this.executeCommand(
      context,
      "ADJUST_HR_LEAVE_BALANCE",
      input.idempotencyKey,
      { balancePublicId, ...input },
      200,
      async (tx) => {
        const located = await tx.hrLeaveBalance.findFirst({
          where: { publicId: balancePublicId, companyId: context.companyId },
          select: { employeeId: true },
        });
        if (!located) throw new HrError("NOT_FOUND");
        await tx.$queryRaw`SELECT id FROM employees WHERE id = ${located.employeeId} AND company_id = ${context.companyId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM hr_leave_balances WHERE public_id = ${balancePublicId} AND company_id = ${context.companyId} ORDER BY leave_year ASC FOR UPDATE`;
        const balance = await tx.hrLeaveBalance.findFirst({
          where: { publicId: balancePublicId, companyId: context.companyId },
          include: { leaveType: true },
        });
        if (!balance) throw new HrError("NOT_FOUND");
        if (balance.version !== input.version) throw new HrError("VERSION_CONFLICT");
        const next = days(balance.currentBalanceDays) + input.amountDays;
        const floor = balance.leaveType.allowNegativeBalance
          ? -days(balance.leaveType.negativeBalanceLimitDays)
          : 0;
        if (next < floor) throw new HrError("NEGATIVE_BALANCE_LIMIT_EXCEEDED");
        const movement = await tx.hrLeaveBalanceMovement.create({
          data: {
            companyId: context.companyId,
            balanceId: balance.id,
            movementType: "ADJUSTMENT",
            amountDays: input.amountDays,
            effectiveDate: todayInTimezone(
              (await tx.company.findFirstOrThrow({ where: { id: context.companyId }, select: { timezone: true } })).timezone,
            ),
            reason: input.reason.trim(),
            sourceType: "MANUAL_ADJUSTMENT",
            createdById: context.userId,
          },
        });
        const changed = await tx.hrLeaveBalance.updateMany({
          where: { id: balance.id, companyId: context.companyId, version: input.version },
          data: { currentBalanceDays: next, updatedById: context.userId, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
        await this.audit(tx, context, "HR_LEAVE_BALANCE_ADJUSTED", "HR_LEAVE_BALANCE", balancePublicId, {
          amountDays: input.amountDays,
          reason: input.reason.trim(),
          movementId: movement.publicId,
        });
        const complete = await tx.hrLeaveBalance.findFirstOrThrow({
          where: { id: balance.id, companyId: context.companyId },
          include: balanceInclude,
        });
        return { balance: balanceJson(complete), movement: movementJson(movement) };
      },
    );
  }

  private executeCommand<T>(
    context: ActorContext,
    operation: string,
    key: string,
    fingerprint: Record<string, unknown>,
    responseStatus: number,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.commands.execute({
      context,
      operation,
      key,
      fingerprint: JSON.stringify(fingerprint, (_name, value) => typeof value === "bigint" ? value.toString() : value),
      responseStatus,
      errors: {
        mismatch: () => new HrError("IDEMPOTENCY_MISMATCH"),
        inProgress: () => new HrError("IDEMPOTENCY_IN_PROGRESS"),
      },
    }, work);
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    entityType: string,
    entityId: string,
    details?: Prisma.InputJsonObject,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType,
        entityId,
        ...(details ? { details } : {}),
      },
    });
  }
}

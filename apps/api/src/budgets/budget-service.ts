import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { branchesBelongToCompany, userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";

/**
 * ADR-074: an annual operating budget for the income statement. A budget is a
 * header (fiscal year, optional branch) and one amount per (account, period).
 * It has no accounting effect: nothing here creates a document or a journal
 * entry. The variance report compares it with posted journal lines.
 */
export type BudgetErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "DUPLICATE_NAME"
  | "DUPLICATE_LINE"
  | "INVALID_ACCOUNT"
  | "INVALID_PERIOD"
  | "INVALID_AMOUNT"
  | "INVALID_BRANCH"
  | "BRANCH_ACCESS_DENIED"
  | "TOO_MANY_LINES"
  | "EMPTY_BUDGET"
  | "BUDGET_PERIODS_MISMATCH"
  | "BUDGET_SAME_FISCAL_YEAR"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class BudgetError extends Error {
  constructor(public readonly reason: BudgetErrorReason) {
    super(reason);
  }
}

export const MAX_BUDGET_LINES = 6000;
const MAX_AMOUNT = new Prisma.Decimal("999999999999999.9999");
const ZERO = new Prisma.Decimal(0);
const AMOUNT_PATTERN = /^\d{1,15}(\.\d{1,4})?$/;

export type BudgetHeaderInput = {
  fiscalYearId: bigint;
  branchId?: bigint | null | undefined;
  name: string;
  notes?: string | null | undefined;
};
export type BudgetHeaderUpdate = {
  version: number;
  name?: string | undefined;
  notes?: string | null | undefined;
  branchId?: bigint | null | undefined;
};
export type BudgetLineInput = { accountId: bigint; fiscalPeriodId: bigint; amount: string };
export type BudgetCopyInput = {
  targetFiscalYearId: bigint;
  name?: string | undefined;
  adjustmentPercent?: string | undefined;
};

const PERCENT_PATTERN = /^-?\d{1,4}(\.\d{1,4})?$/;

/**
 * ADR-085: one copied amount. The adjustment percent is a decimal string from
 * -100 to 1000; the result is rounded half-up to four decimals. Returns null
 * when the percent is out of range or the result exceeds the amount ceiling.
 */
export function adjustBudgetAmount(amount: Prisma.Decimal.Value, adjustmentPercent: string) {
  if (!PERCENT_PATTERN.test(adjustmentPercent)) return null;
  const percent = new Prisma.Decimal(adjustmentPercent);
  if (percent.lessThan(-100) || percent.greaterThan(1000)) return null;
  const adjusted = new Prisma.Decimal(amount)
    .times(new Prisma.Decimal(1).plus(percent.dividedBy(100)))
    .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
  return adjusted.greaterThan(MAX_AMOUNT) ? null : adjusted;
}

const budgetInclude = {
  fiscalYear: { select: { id: true, name: true } },
  branch: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  _count: { select: { lines: true } },
} as const;
type BudgetRecord = Prisma.BudgetGetPayload<{ include: typeof budgetInclude }>;

type BudgetLineRecord = Prisma.BudgetLineGetPayload<{
  include: {
    account: { select: { code: true; nameAr: true; nameEn: true } };
    fiscalPeriod: { select: { periodNumber: true } };
  };
}>;

type ActualRow = { accountId: bigint; periodNumber: number; debit: Prisma.Decimal; credit: Prisma.Decimal };

const money = (value: Prisma.Decimal) => value.toFixed(4);
const unique = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class BudgetService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  static json(value: BudgetRecord) {
    return {
      id: value.id.toString(),
      fiscalYearId: value.fiscalYearId.toString(),
      fiscalYearName: value.fiscalYear.name,
      branchId: value.branchId?.toString() ?? null,
      branch: value.branch
        ? {
            id: value.branch.id.toString(),
            code: value.branch.code,
            nameAr: value.branch.nameAr,
            nameEn: value.branch.nameEn,
          }
        : null,
      name: value.name,
      status: value.status,
      notes: value.notes,
      lineCount: value._count.lines,
      version: value.version,
      createdBy: value.createdBy.toString(),
      createdAt: value.createdAt.toISOString(),
      approvedBy: value.approvedBy?.toString() ?? null,
      approvedAt: value.approvedAt?.toISOString() ?? null,
    };
  }

  static detailJson(value: { budget: BudgetRecord; lines: BudgetLineRecord[] }) {
    return {
      ...BudgetService.json(value.budget),
      lines: value.lines.map((line) => ({
        accountId: line.accountId.toString(),
        accountCode: line.account.code,
        accountNameAr: line.account.nameAr,
        accountNameEn: line.account.nameEn,
        fiscalPeriodId: line.fiscalPeriodId.toString(),
        periodNumber: line.fiscalPeriod.periodNumber,
        amount: money(line.amount),
      })),
    };
  }

  async list(
    context: ActorContext,
    input: { fiscalYearId?: bigint | undefined; status?: "DRAFT" | "APPROVED" | undefined },
  ) {
    const scope = await userBranchScope(this.prisma, context.companyId, context.userId);
    return this.prisma.budget.findMany({
      where: {
        companyId: context.companyId,
        ...(input.fiscalYearId ? { fiscalYearId: input.fiscalYearId } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(scope === null ? {} : { branchId: { in: scope } }),
      },
      include: budgetInclude,
      orderBy: [{ fiscalYearId: "desc" }, { name: "asc" }, { id: "asc" }],
      take: 500,
    });
  }

  async get(context: ActorContext, id: bigint) {
    const budget = await this.visible(this.prisma, context, id);
    const lines = await this.prisma.budgetLine.findMany({
      where: { budgetId: id, companyId: context.companyId },
      include: {
        account: { select: { code: true, nameAr: true, nameEn: true } },
        fiscalPeriod: { select: { periodNumber: true } },
      },
      orderBy: [{ account: { code: "asc" } }, { fiscalPeriod: { periodNumber: "asc" } }],
    });
    return { budget, lines };
  }

  async create(context: ActorContext, input: BudgetHeaderInput) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const year = await tx.fiscalYear.findFirst({
          where: { id: input.fiscalYearId, companyId: context.companyId },
          select: { id: true },
        });
        if (!year) throw new BudgetError("NOT_FOUND");
        await this.checkBranch(tx, context, input.branchId ?? null);
        const budget = await tx.budget.create({
          data: {
            companyId: context.companyId,
            fiscalYearId: input.fiscalYearId,
            branchId: input.branchId ?? null,
            name: input.name.trim(),
            notes: input.notes?.trim() || null,
            createdBy: context.userId,
          },
          include: budgetInclude,
        });
        await this.audit(tx, context, "BUDGET_CREATED", budget.id, {
          fiscalYearId: input.fiscalYearId.toString(),
          branchId: input.branchId?.toString() ?? null,
          name: budget.name,
        });
        return budget;
      });
    } catch (error) {
      if (unique(error)) throw new BudgetError("DUPLICATE_NAME");
      throw error;
    }
  }

  async update(context: ActorContext, id: bigint, input: BudgetHeaderUpdate) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await this.visible(tx, context, id);
        if (current.status !== "DRAFT") throw new BudgetError("INVALID_STATE");
        if (input.branchId !== undefined) await this.checkBranch(tx, context, input.branchId);
        const changed = await tx.budget.updateMany({
          where: { id, companyId: context.companyId, status: "DRAFT", version: input.version },
          data: {
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
            ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new BudgetError("VERSION_CONFLICT");
        await this.audit(tx, context, "BUDGET_UPDATED", id, {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.branchId !== undefined ? { branchId: input.branchId?.toString() ?? null } : {}),
          notesChanged: input.notes !== undefined,
        });
        return tx.budget.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: budgetInclude });
      });
    } catch (error) {
      if (unique(error)) throw new BudgetError("DUPLICATE_NAME");
      throw error;
    }
  }

  /** Replaces every line of a draft budget. Zero amounts are not stored. */
  async replaceLines(context: ActorContext, id: bigint, version: number, lines: BudgetLineInput[]) {
    if (lines.length > MAX_BUDGET_LINES) throw new BudgetError("TOO_MANY_LINES");
    const seen = new Set<string>();
    const parsed = lines.map((line) => {
      if (!AMOUNT_PATTERN.test(line.amount)) throw new BudgetError("INVALID_AMOUNT");
      const amount = new Prisma.Decimal(line.amount);
      if (amount.isNegative() || amount.greaterThan(MAX_AMOUNT)) throw new BudgetError("INVALID_AMOUNT");
      const key = `${line.accountId}:${line.fiscalPeriodId}`;
      if (seen.has(key)) throw new BudgetError("DUPLICATE_LINE");
      seen.add(key);
      return { ...line, amount };
    });
    const kept = parsed.filter((line) => !line.amount.isZero());
    return this.prisma.$transaction(
      async (tx) => {
        const budget = await this.visible(tx, context, id);
        if (budget.status !== "DRAFT") throw new BudgetError("INVALID_STATE");
        const accountIds = [...new Set(kept.map((line) => line.accountId))];
        const periodIds = [...new Set(kept.map((line) => line.fiscalPeriodId))];
        const accounts = await tx.account.count({
          where: {
            id: { in: accountIds },
            companyId: context.companyId,
            allowsPosting: true,
            accountType: { class: { in: ["REVENUE", "EXPENSE"] } },
          },
        });
        if (accounts !== accountIds.length) throw new BudgetError("INVALID_ACCOUNT");
        const periods = await tx.fiscalPeriod.count({
          where: { id: { in: periodIds }, companyId: context.companyId, fiscalYearId: budget.fiscalYearId },
        });
        if (periods !== periodIds.length) throw new BudgetError("INVALID_PERIOD");
        const changed = await tx.budget.updateMany({
          where: { id, companyId: context.companyId, status: "DRAFT", version },
          data: { version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new BudgetError("VERSION_CONFLICT");
        await tx.budgetLine.deleteMany({ where: { budgetId: id, companyId: context.companyId } });
        if (kept.length > 0) {
          await tx.budgetLine.createMany({
            data: kept.map((line) => ({
              companyId: context.companyId,
              budgetId: id,
              accountId: line.accountId,
              fiscalPeriodId: line.fiscalPeriodId,
              amount: line.amount,
            })),
          });
        }
        const total = kept.reduce((sum, line) => sum.plus(line.amount), ZERO);
        await this.audit(tx, context, "BUDGET_LINES_REPLACED", id, {
          lineCount: kept.length,
          total: money(total),
        });
        return tx.budget.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: budgetInclude });
      },
      { timeout: 30_000 },
    );
  }

  async approve(context: ActorContext, id: bigint, version: number) {
    return this.prisma.$transaction(async (tx) => {
      const budget = await this.visible(tx, context, id);
      if (budget.status !== "DRAFT") throw new BudgetError("INVALID_STATE");
      if (budget._count.lines === 0) throw new BudgetError("EMPTY_BUDGET");
      const changed = await tx.budget.updateMany({
        where: { id, companyId: context.companyId, status: "DRAFT", version },
        data: {
          status: "APPROVED",
          approvedBy: context.userId,
          approvedAt: new Date(),
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new BudgetError("VERSION_CONFLICT");
      await this.audit(tx, context, "BUDGET_APPROVED", id);
      return tx.budget.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: budgetInclude });
    });
  }

  async reopen(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const budget = await this.visible(tx, context, id);
      if (budget.status !== "APPROVED") throw new BudgetError("INVALID_STATE");
      const changed = await tx.budget.updateMany({
        where: { id, companyId: context.companyId, status: "APPROVED", version },
        data: { status: "DRAFT", approvedBy: null, approvedAt: null, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new BudgetError("VERSION_CONFLICT");
      await this.audit(tx, context, "BUDGET_REOPENED", id, { reason: reason.trim() });
      return tx.budget.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: budgetInclude });
    });
  }

  /**
   * ADR-085: copies an approved budget into another fiscal year of the same
   * company as a new draft, lines mapped by period number and scaled by an
   * optional adjustment percent. Idempotent on the caller's key.
   */
  async copy(context: ActorContext, id: bigint, input: BudgetCopyInput, idempotencyKey: string) {
    const name = input.name?.trim() || undefined;
    const adjustmentPercent = input.adjustmentPercent ?? "0";
    if (adjustBudgetAmount(ZERO, adjustmentPercent) === null) throw new BudgetError("INVALID_AMOUNT");
    const deadlineAt = Date.now() + 30_000;
    return this.commands.execute(
      {
        context,
        operation: "COPY_BUDGET",
        key: idempotencyKey,
        fingerprint: JSON.stringify({
          id: id.toString(),
          targetFiscalYearId: input.targetFiscalYearId.toString(),
          name: name ?? null,
          adjustmentPercent,
        }),
        errors: {
          mismatch: () => new BudgetError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new BudgetError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 25_000 },
      },
      async (tx) => {
        const source = await this.visible(tx, context, id);
        if (source.status !== "APPROVED") throw new BudgetError("INVALID_STATE");
        if (input.targetFiscalYearId === source.fiscalYearId) throw new BudgetError("BUDGET_SAME_FISCAL_YEAR");
        const targetYear = await tx.fiscalYear.findFirst({
          where: { id: input.targetFiscalYearId, companyId: context.companyId },
          select: { id: true },
        });
        if (!targetYear) throw new BudgetError("NOT_FOUND");
        const [sourcePeriods, targetPeriods] = await Promise.all([
          tx.fiscalPeriod.findMany({
            where: { companyId: context.companyId, fiscalYearId: source.fiscalYearId },
            select: { id: true, periodNumber: true },
            orderBy: { periodNumber: "asc" },
          }),
          tx.fiscalPeriod.findMany({
            where: { companyId: context.companyId, fiscalYearId: input.targetFiscalYearId },
            select: { id: true, periodNumber: true },
            orderBy: { periodNumber: "asc" },
          }),
        ]);
        if (sourcePeriods.length !== targetPeriods.length) throw new BudgetError("BUDGET_PERIODS_MISMATCH");
        const targetPeriodByNumber = new Map(targetPeriods.map((period) => [period.periodNumber, period.id]));
        const sourcePeriodNumber = new Map(sourcePeriods.map((period) => [period.id, period.periodNumber]));
        const copyName = name ?? source.name;
        const duplicate = await tx.budget.findFirst({
          where: {
            companyId: context.companyId,
            fiscalYearId: input.targetFiscalYearId,
            name: copyName,
            branchId: source.branchId,
          },
          select: { id: true },
        });
        if (duplicate) throw new BudgetError("DUPLICATE_NAME");
        const lines = await tx.budgetLine.findMany({
          where: { budgetId: id, companyId: context.companyId },
          select: { accountId: true, fiscalPeriodId: true, amount: true },
        });
        const copiedLines = lines.flatMap((line) => {
          const adjusted = adjustBudgetAmount(line.amount, adjustmentPercent);
          if (adjusted === null) throw new BudgetError("INVALID_AMOUNT");
          if (adjusted.isZero()) return [];
          const periodNumber = sourcePeriodNumber.get(line.fiscalPeriodId);
          const fiscalPeriodId = periodNumber === undefined ? undefined : targetPeriodByNumber.get(periodNumber);
          if (fiscalPeriodId === undefined) throw new BudgetError("BUDGET_PERIODS_MISMATCH");
          return [{ companyId: context.companyId, accountId: line.accountId, fiscalPeriodId, amount: adjusted }];
        });
        let budget;
        try {
          budget = await tx.budget.create({
            data: {
              companyId: context.companyId,
              fiscalYearId: input.targetFiscalYearId,
              branchId: source.branchId,
              name: copyName,
              notes: source.notes,
              createdBy: context.userId,
            },
            include: budgetInclude,
          });
        } catch (error) {
          if (unique(error)) throw new BudgetError("DUPLICATE_NAME");
          throw error;
        }
        if (copiedLines.length > 0) {
          await tx.budgetLine.createMany({ data: copiedLines.map((line) => ({ ...line, budgetId: budget.id })) });
        }
        await this.audit(tx, context, "BUDGET_COPIED", budget.id, {
          sourceBudgetId: id.toString(),
          sourceFiscalYearId: source.fiscalYearId.toString(),
          targetFiscalYearId: input.targetFiscalYearId.toString(),
          adjustmentPercent,
          lineCount: copiedLines.length,
        });
        const created = await tx.budget.findUniqueOrThrow({
          where: { id: budget.id, companyId: context.companyId },
          include: budgetInclude,
        });
        // The idempotent result is stored as JSON, so return the wire shape.
        return BudgetService.json(created);
      },
    );
  }

  async remove(context: ActorContext, id: bigint, version: number) {
    await this.prisma.$transaction(async (tx) => {
      const budget = await this.visible(tx, context, id);
      if (budget.status !== "DRAFT") throw new BudgetError("INVALID_STATE");
      if (budget.version !== version) throw new BudgetError("VERSION_CONFLICT");
      await tx.budgetLine.deleteMany({ where: { budgetId: id, companyId: context.companyId } });
      const removed = await tx.budget.deleteMany({
        where: { id, companyId: context.companyId, status: "DRAFT", version },
      });
      if (removed.count !== 1) throw new BudgetError("VERSION_CONFLICT");
      await this.audit(tx, context, "BUDGET_DELETED", id, { name: budget.name });
    });
  }

  /**
   * Budget versus posted actuals from period 1 to `throughPeriod` (default:
   * the year's last period). Amounts are in the base currency and in each
   * account's natural direction: credit for revenue, debit for expense.
   */
  async variance(context: ActorContext, id: bigint, throughPeriod: number | undefined) {
    const { budget, lines } = await this.get(context, id);
    const periods = await this.prisma.fiscalPeriod.findMany({
      where: { companyId: context.companyId, fiscalYearId: budget.fiscalYearId },
      select: { id: true, periodNumber: true, name: true, startDate: true, endDate: true },
      orderBy: { periodNumber: "asc" },
    });
    const last = periods.at(-1)?.periodNumber ?? 0;
    const through = throughPeriod ?? last;
    if (through < 1 || through > last) throw new BudgetError("INVALID_PERIOD");
    const included = periods.filter((period) => period.periodNumber <= through);

    const actualRows = await this.actuals(context.companyId, budget.fiscalYearId, through, budget.branchId);
    const budgetedAccountIds = lines.map((line) => line.accountId);
    const actualAccountIds = actualRows.map((row) => row.accountId);
    const accountIds = [...new Set([...budgetedAccountIds, ...actualAccountIds].map(String))].map(BigInt);
    const accounts = await this.prisma.account.findMany({
      where: { id: { in: accountIds }, companyId: context.companyId },
      select: {
        id: true,
        code: true,
        nameAr: true,
        nameEn: true,
        accountType: { select: { class: true } },
      },
      orderBy: { code: "asc" },
    });

    const cell = () => ({ budget: ZERO, actual: ZERO });
    const rows = accounts.map((account) => {
      const revenue = account.accountType.class === "REVENUE";
      const byPeriod = new Map(included.map((period) => [period.periodNumber, cell()]));
      for (const line of lines) {
        if (line.accountId !== account.id) continue;
        const target = byPeriod.get(line.fiscalPeriod.periodNumber);
        if (target) target.budget = target.budget.plus(line.amount);
      }
      for (const row of actualRows) {
        if (row.accountId !== account.id) continue;
        const target = byPeriod.get(row.periodNumber);
        if (!target) continue;
        const natural = revenue ? row.credit.minus(row.debit) : row.debit.minus(row.credit);
        target.actual = target.actual.plus(natural);
      }
      const totals = [...byPeriod.values()].reduce(
        (sum, value) => ({ budget: sum.budget.plus(value.budget), actual: sum.actual.plus(value.actual) }),
        cell(),
      );
      return {
        account,
        revenue,
        byPeriod,
        totals,
      };
    });

    const describe = (revenue: boolean, budgetAmount: Prisma.Decimal, actual: Prisma.Decimal) => {
      const variance = actual.minus(budgetAmount);
      return {
        budget: money(budgetAmount),
        actual: money(actual),
        variance: money(variance),
        variancePercent: budgetAmount.isZero()
          ? null
          : variance.dividedBy(budgetAmount).times(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2),
        favourable: variance.isZero() ? null : revenue ? variance.isPositive() : variance.isNegative(),
      };
    };
    const sum = (revenue: boolean) =>
      rows
        .filter((row) => row.revenue === revenue)
        .reduce(
          (total, row) => ({
            budget: total.budget.plus(row.totals.budget),
            actual: total.actual.plus(row.totals.actual),
          }),
          cell(),
        );
    const revenue = sum(true);
    const expense = sum(false);

    return {
      budget: BudgetService.json(budget),
      throughPeriod: through,
      periods: included.map((period) => ({
        fiscalPeriodId: period.id.toString(),
        periodNumber: period.periodNumber,
        name: period.name,
        startDate: period.startDate.toISOString().slice(0, 10),
        endDate: period.endDate.toISOString().slice(0, 10),
      })),
      accounts: rows.map((row) => ({
        accountId: row.account.id.toString(),
        accountCode: row.account.code,
        accountNameAr: row.account.nameAr,
        accountNameEn: row.account.nameEn,
        accountClass: row.account.accountType.class,
        ...describe(row.revenue, row.totals.budget, row.totals.actual),
        periods: [...row.byPeriod.entries()].map(([periodNumber, value]) => ({
          periodNumber,
          budget: money(value.budget),
          actual: money(value.actual),
        })),
      })),
      totals: {
        revenue: describe(true, revenue.budget, revenue.actual),
        expense: describe(false, expense.budget, expense.actual),
        netIncome: describe(
          true,
          revenue.budget.minus(expense.budget),
          revenue.actual.minus(expense.actual),
        ),
      },
    };
  }

  /**
   * The variance report as a downloadable file, on the same pattern as the
   * report exports (for example tax summary): same parameters and figures
   * as `variance`, rendered with the shared table exporters, and audited.
   */
  async exportVariance(
    context: ActorContext,
    id: bigint,
    throughPeriod: number | undefined,
    format: "csv" | "xlsx" | "pdf",
  ) {
    const report = await this.variance(context, id, throughPeriod);
    const company = await this.prisma.company.findUnique({
      where: { id: context.companyId },
      select: { name: true },
    });
    if (!company) throw new BudgetError("NOT_FOUND");
    const title = `الفعلي مقابل الموازنة — ${report.budget.name} حتى الفترة ${report.throughPeriod}`;
    const figures = (value: { budget: string; actual: string; variance: string; variancePercent: string | null; favourable: boolean | null }, style: number) => [
      { value: value.budget, numeric: true, style },
      { value: value.actual, numeric: true, style },
      { value: value.variance, numeric: true, style },
      { value: value.variancePercent ?? "", numeric: value.variancePercent !== null, style },
      { value: value.favourable === null ? "" : value.favourable ? "نعم" : "لا", style },
    ];
    // The first three rows are the banner the shared PDF exporter reserves.
    const table = [
      [{ value: company.name, style: 1 }],
      [{ value: "الفعلي مقابل الموازنة", style: 1 }],
      [{ value: `${report.budget.name} — ${report.budget.fiscalYearName}` }, { value: `حتى الفترة ${report.throughPeriod}` }],
      ["الحساب", "الفئة", "الموازنة", "الفعلي", "الفرق", "نسبة الفرق %", "لصالح الشركة"].map((value) => ({ value, style: 2 })),
      ...report.accounts.map((row) => [
        { value: `${row.accountCode} - ${row.accountNameAr}` },
        { value: row.accountClass === "REVENUE" ? "إيراد" : "مصروف" },
        ...figures(row, 4),
      ]),
      [{ value: "إجمالي الإيرادات", style: 3 }, { value: "", style: 3 }, ...figures(report.totals.revenue, 5)],
      [{ value: "إجمالي المصروفات", style: 3 }, { value: "", style: 3 }, ...figures(report.totals.expense, 5)],
      [{ value: "صافي الدخل", style: 3 }, { value: "", style: 3 }, ...figures(report.totals.netIncome, 5)],
    ];
    const content =
      format === "csv"
        ? tableToCsv(table)
        : format === "xlsx"
          ? tableToXlsx(table, "الفعلي مقابل الموازنة")
          : await tableToPdf(table, title, company.name);
    await appendAudit(this.prisma, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action: "BUDGET_VARIANCE_EXPORTED",
        entityType: "BUDGET",
        entityId: id.toString(),
        details: { format: format.toUpperCase(), throughPeriod: report.throughPeriod },
      },
    });
    return { content, filename: `budget-variance-${id.toString()}-through-${report.throughPeriod}.${format}` };
  }

  /** Posted revenue and expense movement per account and period of the year. */
  private async actuals(companyId: bigint, fiscalYearId: bigint, through: number, branchId: bigint | null) {
    const rows = await this.prisma.$queryRaw<
      { accountId: bigint; periodNumber: number | bigint; debit: Prisma.Decimal | null; credit: Prisma.Decimal | null }[]
    >(Prisma.sql`
      SELECT line.account_id AS accountId,
             period.period_number AS periodNumber,
             SUM(line.base_debit_amount) AS debit,
             SUM(line.base_credit_amount) AS credit
      FROM journal_lines AS line
      INNER JOIN journal_entries AS entry
        ON entry.id = line.journal_entry_id AND entry.company_id = line.company_id
      INNER JOIN accounting_documents AS document
        ON document.id = entry.accounting_document_id AND document.company_id = entry.company_id
      INNER JOIN fiscal_periods AS period
        ON period.company_id = line.company_id
       AND period.fiscal_year_id = ${fiscalYearId}
       AND entry.entry_date BETWEEN period.start_date AND period.end_date
      INNER JOIN accounts AS account
        ON account.id = line.account_id AND account.company_id = line.company_id
      INNER JOIN account_types AS type
        ON type.id = account.account_type_id
      WHERE line.company_id = ${companyId}
        AND document.status IN ('POSTED', 'REVERSED')
        AND period.period_number <= ${through}
        AND type.class IN ('REVENUE', 'EXPENSE')
        ${branchId === null ? Prisma.empty : Prisma.sql`AND line.branch_id = ${branchId}`}
      GROUP BY line.account_id, period.period_number
    `);
    return rows.map(
      (row): ActualRow => ({
        accountId: BigInt(row.accountId),
        periodNumber: Number(row.periodNumber),
        debit: new Prisma.Decimal(row.debit ?? 0),
        credit: new Prisma.Decimal(row.credit ?? 0),
      }),
    );
  }

  /**
   * A budget the user may see: one of the company's, and for a user limited
   * to some branches, one filed under one of those branches.
   */
  private async visible(tx: Prisma.TransactionClient, context: ActorContext, id: bigint) {
    const budget = await tx.budget.findFirst({
      where: { id, companyId: context.companyId },
      include: budgetInclude,
    });
    if (!budget) throw new BudgetError("NOT_FOUND");
    const scope = await userBranchScope(tx, context.companyId, context.userId);
    if (scope !== null && (budget.branchId === null || !scope.includes(budget.branchId)))
      throw new BudgetError("NOT_FOUND");
    return budget;
  }

  private async checkBranch(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint | null) {
    const scope = await userBranchScope(tx, context.companyId, context.userId);
    if (branchId === null) {
      if (scope !== null) throw new BudgetError("BRANCH_ACCESS_DENIED");
      return;
    }
    if (!(await branchesBelongToCompany(tx, context.companyId, [branchId], true)))
      throw new BudgetError("INVALID_BRANCH");
    if (scope !== null && !scope.includes(branchId)) throw new BudgetError("BRANCH_ACCESS_DENIED");
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    id: bigint,
    details?: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "BUDGET",
        entityId: id.toString(),
        ...(details !== undefined ? { details } : {}),
      },
    });
  }
}

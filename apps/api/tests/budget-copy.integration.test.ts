import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BudgetService } from "../src/budgets/budget-service.js";
import { createDatabase } from "../src/database.js";

// ADR-085: copying an approved budget to another fiscal year.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL ?? "") : null;
const PREFIX = "BUDGET-COPY-IT-";

describe.runIf(enabled)("budget copy (ADR-085) with MariaDB", () => {
  let service: BudgetService;
  let adminId: bigint;
  let scopedUserId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let foreignYearId: bigint;
  let sourceYearId: bigint;
  let targetYearId: bigint;
  let mismatchYearId: bigint;
  let revenueId: bigint;
  let expenseId: bigint;
  let northId: bigint;
  let sourceId: bigint;

  async function cleanupCompany(target: bigint) {
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId: target } });
    await prisma!.budgetLine.deleteMany({ where: { companyId: target } });
    await prisma!.budget.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId: target } });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId: target } });
    await prisma!.userCompany.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.company.delete({ where: { id: target } });
  }

  async function createCompany(name: string) {
    const assignment = await prisma!.userCompany.findFirstOrThrow({
      where: { userId: adminId, isActive: true },
      include: { company: true },
    });
    const company = await prisma!.company.create({
      data: {
        organizationId: assignment.company.organizationId,
        baseCurrencyId: assignment.company.baseCurrencyId,
        name,
        timezone: "Asia/Riyadh",
      },
    });
    await prisma!.companyCurrency.create({
      data: { companyId: company.id, currencyId: company.baseCurrencyId, isActive: true },
    });
    return company;
  }

  async function createYear(owner: bigint, name: string, periodCount: number) {
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId: owner,
        name,
        startDate: new Date(`${name}-01-01`),
        endDate: new Date(`${name}-12-31`),
        periods: {
          create: Array.from({ length: periodCount }, (_, index) => ({
            periodNumber: index + 1,
            name: `P${index + 1}`,
            startDate: new Date(`${name}-${String(index + 1).padStart(2, "0")}-01`),
            endDate: new Date(`${name}-${String(index + 1).padStart(2, "0")}-28`),
          })),
        },
      },
      include: { periods: { orderBy: { periodNumber: "asc" } } },
    });
    return year;
  }

  const context = () => ({ companyId, userId: adminId });

  beforeAll(async () => {
    adminId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    await prisma!.user.deleteMany({ where: { emailNormalized: "budget-copy-scoped@mcap.local" } });

    const company = await createCompany(`${PREFIX}${Date.now()}`);
    companyId = company.id;
    const types = Object.fromEntries(
      (await prisma!.accountType.findMany({ where: { code: { in: ["REVENUE", "EXPENSE"] } } })).map((t) => [t.code, t.id]),
    );
    revenueId = (await prisma!.account.create({
      data: { companyId, accountTypeId: types.REVENUE!, code: "4100", nameAr: "إيراد", level: 1, allowsPosting: true },
    })).id;
    expenseId = (await prisma!.account.create({
      data: { companyId, accountTypeId: types.EXPENSE!, code: "5100", nameAr: "مصروف", level: 1, allowsPosting: true },
    })).id;
    northId = (await prisma!.branch.create({ data: { companyId, code: "N", nameAr: "الشمال" } })).id;
    const sourceYear = await createYear(companyId, "2070", 3);
    sourceYearId = sourceYear.id;
    targetYearId = (await createYear(companyId, "2071", 3)).id;
    mismatchYearId = (await createYear(companyId, "2072", 2)).id;

    service = new BudgetService(prisma!);
    const source = await service.create(context(), {
      fiscalYearId: sourceYearId, branchId: northId, name: "موازنة التشغيل", notes: "أساس النسخ",
    });
    sourceId = source.id;
    const [p1, p2] = sourceYear.periods;
    const withLines = await service.replaceLines(context(), sourceId, source.version, [
      { accountId: revenueId, fiscalPeriodId: p1!.id, amount: "100.0000" },
      { accountId: expenseId, fiscalPeriodId: p1!.id, amount: "33.3333" },
      { accountId: expenseId, fiscalPeriodId: p2!.id, amount: "10.0001" },
    ]);
    await service.approve(context(), sourceId, withLines.version);

    const foreign = await createCompany(`${PREFIX}FOREIGN-${Date.now()}`);
    foreignCompanyId = foreign.id;
    foreignYearId = (await createYear(foreignCompanyId, "2071", 3)).id;

    const scoped = await prisma!.user.create({
      data: { emailNormalized: "budget-copy-scoped@mcap.local", displayName: "Budget copy scoped" },
    });
    scopedUserId = scoped.id;
    await prisma!.userCompany.create({ data: { userId: scopedUserId, companyId } });
    await prisma!.userBranchAccess.create({ data: { companyId, userId: scopedUserId, branchId: northId } });
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.user.deleteMany({ where: { emailNormalized: "budget-copy-scoped@mcap.local" } });
    await prisma.$disconnect();
  });

  it("copies with rounding, refuses duplicates and mismatches, and replays the same key", async () => {
    const copied = await service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId, adjustmentPercent: "10" }, "budget-copy-key-0001");
    expect(copied).toMatchObject({
      fiscalYearId: targetYearId.toString(), branchId: northId.toString(),
      name: "موازنة التشغيل", status: "DRAFT", notes: "أساس النسخ", lineCount: 3,
    });
    const detail = await service.get(context(), BigInt(copied.id));
    expect(detail.lines.map((line) => [line.accountId, line.fiscalPeriod.periodNumber, line.amount.toFixed(4)])).toEqual([
      [revenueId, 1, "110.0000"],
      [expenseId, 1, "36.6666"],
      [expenseId, 2, "11.0001"],
    ]);
    const audit = await prisma!.auditLog.findMany({
      where: { companyId, action: "BUDGET_COPIED", entityId: copied.id }, select: { details: true },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.details).toMatchObject({ sourceBudgetId: sourceId.toString(), adjustmentPercent: "10", lineCount: 3 });

    // The same key and request replay the same copy; nothing new is created.
    const replay = await service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId, adjustmentPercent: "10" }, "budget-copy-key-0001");
    expect(replay.id).toBe(copied.id);
    expect(await prisma!.budget.count({ where: { companyId, fiscalYearId: targetYearId } })).toBe(1);
    // The same key for a different request is refused.
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId, adjustmentPercent: "20" }, "budget-copy-key-0001"))
      .rejects.toMatchObject({ reason: "IDEMPOTENCY_MISMATCH" });

    // Same name and scope in the target year, a period-count mismatch, the
    // same year, and an out-of-range percent are all refused.
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId }, "budget-copy-key-0002"))
      .rejects.toMatchObject({ reason: "DUPLICATE_NAME" });
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: mismatchYearId, name: "نسخة أخرى" }, "budget-copy-key-0003"))
      .rejects.toMatchObject({ reason: "BUDGET_PERIODS_MISMATCH" });
    expect(await prisma!.budget.count({ where: { companyId, fiscalYearId: mismatchYearId } })).toBe(0);
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: sourceYearId, name: "نسخة أخرى" }, "budget-copy-key-0004"))
      .rejects.toMatchObject({ reason: "BUDGET_SAME_FISCAL_YEAR" });
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId, name: "نسخة أخرى", adjustmentPercent: "1000.0001" }, "budget-copy-key-0005"))
      .rejects.toMatchObject({ reason: "INVALID_AMOUNT" });

    // -100% leaves a draft with no stored lines; a draft source cannot copy.
    const zeroed = await service.copy(context(), sourceId,
      { targetFiscalYearId: targetYearId, name: "موازنة صفرية", adjustmentPercent: "-100" }, "budget-copy-key-0006");
    expect(zeroed).toMatchObject({ status: "DRAFT", lineCount: 0 });
    await expect(service.copy(context(), BigInt(zeroed.id),
      { targetFiscalYearId: targetYearId, name: "نسخة من مسودة" }, "budget-copy-key-0007"))
      .rejects.toMatchObject({ reason: "INVALID_STATE" });
  }, 60_000);

  it("keeps companies and branch scope isolated", async () => {
    // A foreign company cannot see the source, and its year is not a target.
    await expect(service.copy({ companyId: foreignCompanyId, userId: adminId }, sourceId,
      { targetFiscalYearId: foreignYearId }, "budget-copy-key-1001"))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(service.copy(context(), sourceId,
      { targetFiscalYearId: foreignYearId, name: "نسخة أجنبية" }, "budget-copy-key-1002"))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });

    // The north-scoped user copies the north budget, but a whole-company
    // budget is invisible to them.
    const scopedCopy = await service.copy({ companyId, userId: scopedUserId }, sourceId,
      { targetFiscalYearId: targetYearId, name: "نسخة الشمال" }, "budget-copy-key-1003");
    expect(scopedCopy.branchId).toBe(northId.toString());
    const wholeCompany = await service.create(context(), { fiscalYearId: sourceYearId, name: "موازنة الشركة" });
    const periods = await prisma!.fiscalPeriod.findMany({ where: { companyId, fiscalYearId: sourceYearId } });
    const filled = await service.replaceLines(context(), wholeCompany.id, wholeCompany.version, [
      { accountId: revenueId, fiscalPeriodId: periods[0]!.id, amount: "50.0000" },
    ]);
    await service.approve(context(), wholeCompany.id, filled.version);
    await expect(service.copy({ companyId, userId: scopedUserId }, wholeCompany.id,
      { targetFiscalYearId: targetYearId, name: "نسخة الشركة" }, "budget-copy-key-1004"))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
  }, 60_000);
});

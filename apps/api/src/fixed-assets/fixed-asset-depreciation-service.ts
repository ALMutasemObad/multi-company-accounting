import { randomUUID } from "node:crypto";
import { Prisma, type AccountingDocument, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { branchDocumentSequence, ensureHeadOfficeBranch, userBranchScope } from "../branches/branch-reference.js";
import {
  PostingEngine,
  type PostingEntryPlan,
  type PostingFailureReason,
} from "../core-accounting/posting-engine.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import {
  calculateMonthlyDepreciation,
  depreciableAmount,
  isDepreciationMonth,
  monthEnd,
  monthOf,
  type DepreciationSkipReason,
} from "./fixed-asset-depreciation-calculator.js";
import { branchAccess, FixedAssetError } from "./fixed-asset-service.js";

/**
 * ADR-046: the monthly depreciation run. Creating a run computes one line per
 * eligible asset and keeps it as a snapshot on a draft accounting document;
 * posting writes one entry through the PostingEngine, debiting each category's
 * depreciation expense and crediting its accumulated depreciation, grouped by
 * the asset's branch. Only one run per month is live, months are posted in
 * order and only the latest posted run can be reversed.
 */

const DOCUMENT_TYPE = "FIXED_ASSET_DEPRECIATION" as const;
const isoDate = (v: Date) => v.toISOString().slice(0, 10);
const zero = () => new Prisma.Decimal(0);

const documentJson = (v: AccountingDocument) => ({
  branchId: v.branchId?.toString() ?? null,
  id: v.id.toString(),
  documentType: v.documentType,
  documentNumber: v.documentNumber,
  documentDate: isoDate(v.documentDate),
  description: v.description,
  status: v.status,
  fiscalPeriodId: v.fiscalPeriodId.toString(),
  version: v.version,
  createdBy: v.createdBy.toString(),
  createdAt: v.createdAt.toISOString(),
  postedBy: v.postedBy?.toString() ?? null,
  postedAt: v.postedAt?.toISOString() ?? null,
  reversedByDocumentId: v.reversedByDocumentId?.toString() ?? null,
});

const reference = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const runInclude = { accountingDocument: true } satisfies Prisma.FixedAssetDepreciationRunInclude;
const runDetailInclude = {
  accountingDocument: true,
  lines: {
    include: {
      fixedAsset: reference,
      branch: reference,
      expenseAccount: reference,
      accumulatedAccount: reference,
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.FixedAssetDepreciationRunInclude;

type RunRow = Prisma.FixedAssetDepreciationRunGetPayload<{ include: typeof runInclude }>;
type RunDetailRow = Prisma.FixedAssetDepreciationRunGetPayload<{ include: typeof runDetailInclude }>;
type Reference = { id: bigint; code: string; nameAr: string; nameEn: string | null };

export type DepreciationPlanLine = {
  fixedAssetId: bigint;
  branchId: bigint;
  expenseAccountId: bigint;
  accumulatedAccountId: bigint;
  amount: Prisma.Decimal;
  accumulatedBefore: Prisma.Decimal;
  remainingMonthsBefore: number;
  asset: Reference;
};

export type DepreciationPlanSkip = {
  asset: Reference;
  reason: DepreciationSkipReason;
};

export type DepreciationPlan = {
  month: string;
  documentDate: Date;
  lines: DepreciationPlanLine[];
  skipped: DepreciationPlanSkip[];
  total: Prisma.Decimal;
};

const refJson = (v: Reference) => ({ id: v.id.toString(), code: v.code, nameAr: v.nameAr, nameEn: v.nameEn });

export class FixedAssetDepreciationService {
  private readonly posting = new PostingEngine();
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(
    context: ActorContext,
    input: { page: number; pageSize: number; status?: AccountingDocument["status"] | undefined },
  ) {
    const where: Prisma.FixedAssetDepreciationRunWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { accountingDocument: { status: input.status } } : {}),
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.fixedAssetDepreciationRun.findMany({
        where,
        include: runInclude,
        orderBy: [{ depreciationMonth: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.fixedAssetDepreciationRun.count({ where }),
    }));
  }

  async get(context: ActorContext, id: bigint) {
    const value = await this.prisma.fixedAssetDepreciationRun.findFirst({
      where: { id, companyId: context.companyId },
      include: runDetailInclude,
    });
    if (!value) throw new FixedAssetError("NOT_FOUND");
    return value;
  }

  /** What a run for this month would hold, without saving anything. */
  async preview(context: ActorContext, month: string) {
    if (!isDepreciationMonth(month)) throw new FixedAssetError("INVALID_DEPRECIATION_VALUES");
    return this.prisma.$transaction(async (tx) => {
      await this.requireCompanyWide(tx, context);
      return this.plan(tx, context.companyId, month);
    });
  }

  async create(context: ActorContext, input: { month: string; description?: string | null | undefined }) {
    if (!isDepreciationMonth(input.month)) throw new FixedAssetError("INVALID_DEPRECIATION_VALUES");
    try {
      return await this.transactions.execute(
        { operation: "CREATE_FIXED_ASSET_DEPRECIATION", companyId: context.companyId },
        async (tx) => {
          await this.requireCompanyWide(tx, context);
          await this.lockCompanyRuns(tx, context.companyId);
          const active = await tx.fixedAssetDepreciationRun.count({
            where: { companyId: context.companyId, activeMonth: input.month },
          });
          if (active > 0) throw new FixedAssetError("DEPRECIATION_MONTH_ACTIVE");
          const latest = await this.latestPostedMonth(tx, context.companyId);
          if (latest !== null && input.month <= latest) throw new FixedAssetError("DEPRECIATION_MONTH_ORDER");
          const plan = await this.plan(tx, context.companyId, input.month);
          if (plan.lines.length === 0) throw new FixedAssetError("NOTHING_TO_DEPRECIATE");
          const period = await tx.fiscalPeriod.findFirst({
            where: { companyId: context.companyId, startDate: { lte: plan.documentDate }, endDate: { gte: plan.documentDate } },
            orderBy: { startDate: "desc" },
          });
          if (!period || period.status === "CLOSED") throw new FixedAssetError("PERIOD_CLOSED");
          const document = await tx.accountingDocument.create({
            data: {
              branchId: await ensureHeadOfficeBranch(tx, context.companyId),
              companyId: context.companyId,
              fiscalPeriodId: period.id,
              documentType: DOCUMENT_TYPE,
              documentNumber: await this.reserveInTransaction(tx, context.companyId, period.fiscalYearId, null),
              documentDate: plan.documentDate,
              description: input.description?.trim() || `إهلاك الأصول الثابتة لشهر ${input.month}`,
              createdBy: context.userId,
            },
          });
          const run = await tx.fixedAssetDepreciationRun.create({
            data: {
              companyId: context.companyId,
              accountingDocumentId: document.id,
              depreciationMonth: input.month,
              activeMonth: input.month,
              assetCount: plan.lines.length,
              totalAmount: plan.total,
            },
          });
          await tx.fixedAssetDepreciationLine.createMany({
            data: plan.lines.map((line) => ({
              companyId: context.companyId,
              runId: run.id,
              fixedAssetId: line.fixedAssetId,
              branchId: line.branchId,
              expenseAccountId: line.expenseAccountId,
              accumulatedAccountId: line.accumulatedAccountId,
              amount: line.amount,
              accumulatedBefore: line.accumulatedBefore,
              remainingMonthsBefore: line.remainingMonthsBefore,
            })),
          });
          await this.audit(tx, context, "FIXED_ASSET_DEPRECIATION_CREATED", run.id, {
            month: input.month,
            assetCount: plan.lines.length,
            totalAmount: plan.total.toFixed(4),
          });
          return tx.fixedAssetDepreciationRun.findUniqueOrThrow({
            where: { id: run.id, companyId: context.companyId },
            include: runDetailInclude,
          });
        },
      );
    } catch (error) {
      // Two runs for one month at once: the unique active month wins.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new FixedAssetError("DEPRECIATION_MONTH_ACTIVE");
      }
      throw error;
    }
  }

  post(context: ActorContext, id: bigint, version: number, key: string) {
    return this.command(context, id, "POST_FIXED_ASSET_DEPRECIATION", key, { version }, async (tx, run) => {
      await this.requireCompanyWide(tx, context);
      await this.lockCompanyRuns(tx, context.companyId);
      if (run.accountingDocument.status !== "DRAFT") throw new FixedAssetError("INVALID_STATE");
      const latest = await this.latestPostedMonth(tx, context.companyId);
      if (latest !== null && run.depreciationMonth <= latest) throw new FixedAssetError("DEPRECIATION_MONTH_ORDER");
      const lines = await tx.fixedAssetDepreciationLine.findMany({
        where: { companyId: context.companyId, runId: run.id },
        orderBy: { id: "asc" },
      });
      const company = await tx.company.findUniqueOrThrow({
        where: { id: context.companyId },
        select: { baseCurrencyId: true },
      });
      const result = await this.posting.postPlan(tx, {
        companyId: context.companyId,
        documentId: run.accountingDocumentId,
        expectedVersion: version,
        actorUserId: context.userId,
        error: (reason) => this.postingError(reason),
        entries: [FixedAssetDepreciationService.postingEntry(run.accountingDocument, lines, company.baseCurrencyId)],
      });
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  async cancel(context: ActorContext, id: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "CANCEL_FIXED_ASSET_DEPRECIATION", companyId: context.companyId },
      async (tx) => {
        await this.requireCompanyWide(tx, context);
        const run = await this.lockedRun(tx, context.companyId, id);
        if (run.accountingDocument.status !== "DRAFT") throw new FixedAssetError("INVALID_STATE");
        const changed = await tx.accountingDocument.updateMany({
          where: { id: run.accountingDocumentId, companyId: context.companyId, status: "DRAFT", version: input.version },
          data: { status: "CANCELLED", version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        await tx.fixedAssetDepreciationRun.updateMany({
          where: { id: run.id, companyId: context.companyId },
          data: { activeMonth: null },
        });
        await this.audit(tx, context, "FIXED_ASSET_DEPRECIATION_CANCELLED", run.id, { reason: input.reason.trim() });
        return {
          document: documentJson(await tx.accountingDocument.findUniqueOrThrow({
            where: { id: run.accountingDocumentId, companyId: context.companyId },
          })),
          generatedJournalEntryIds: [] as string[],
          requestId: randomUUID(),
        };
      },
    );
  }

  reverse(
    context: ActorContext,
    id: bigint,
    input: { version: number; reversalDate: string; reason: string },
    key: string,
  ) {
    return this.command(context, id, "REVERSE_FIXED_ASSET_DEPRECIATION", key, input, async (tx, run) => {
      await this.requireCompanyWide(tx, context);
      await this.lockCompanyRuns(tx, context.companyId);
      if (run.accountingDocument.status !== "POSTED") throw new FixedAssetError("INVALID_STATE");
      const latest = await this.latestPostedMonth(tx, context.companyId);
      if (latest !== run.depreciationMonth) throw new FixedAssetError("DEPRECIATION_NOT_LATEST");
      const result = await this.posting.reverse(tx, {
        companyId: context.companyId,
        documentId: run.accountingDocumentId,
        expectedVersion: input.version,
        actorUserId: context.userId,
        reversalDate: new Date(`${input.reversalDate}T00:00:00.000Z`),
        description: (original) => `عكس ${original.documentNumber}: ${input.reason.trim()}`,
        reserveDocumentNumber: (sequenceTx, period, _type, branchId) =>
          this.reserveInTransaction(sequenceTx, context.companyId, period.fiscalYearId, branchId),
        error: (reason) => this.postingError(reason),
      });
      // The month is free to run again.
      await tx.fixedAssetDepreciationRun.updateMany({
        where: { id: run.id, companyId: context.companyId },
        data: { activeMonth: null },
      });
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  /** One asset's depreciation so far, for its card. */
  async assetSummary(context: ActorContext, assetId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const asset = await tx.fixedAsset.findFirst({
        where: { id: assetId, companyId: context.companyId },
        include: { category: { select: { usefulLifeMonths: true } } },
      });
      if (!asset) throw new FixedAssetError("NOT_FOUND");
      await branchAccess(tx, context, asset.branchId);
      const lines = await tx.fixedAssetDepreciationLine.findMany({
        where: { companyId: context.companyId, fixedAssetId: assetId },
        include: { run: { include: runInclude } },
        orderBy: { id: "desc" },
        take: 120,
      });
      const posted = await this.postedByAsset(tx, context.companyId, [assetId]);
      const postedDepreciation = posted.get(assetId) ?? zero();
      const accumulated = asset.openingAccumulatedDepreciation.plus(postedDepreciation);
      return {
        fixedAssetId: asset.id.toString(),
        depreciationStartDate: isoDate(asset.depreciationStartDate ?? asset.acquisitionDate),
        usefulLifeMonths: asset.usefulLifeMonths ?? asset.category.usefulLifeMonths,
        acquisitionCost: asset.acquisitionCost.toFixed(4),
        residualValue: asset.residualValue.toFixed(4),
        depreciableAmount: depreciableAmount(asset).toFixed(4),
        openingAccumulatedDepreciation: asset.openingAccumulatedDepreciation.toFixed(4),
        postedDepreciation: postedDepreciation.toFixed(4),
        accumulatedDepreciation: accumulated.toFixed(4),
        netBookValue: asset.acquisitionCost.minus(accumulated).toFixed(4),
        lines: lines.map((line) => ({
          runId: line.runId.toString(),
          month: line.run.depreciationMonth,
          documentNumber: line.run.accountingDocument.documentNumber,
          status: line.run.accountingDocument.status,
          amount: line.amount.toFixed(4),
        })),
      };
    });
  }

  static json(value: RunRow) {
    return {
      id: value.id.toString(),
      month: value.depreciationMonth,
      assetCount: value.assetCount,
      totalAmount: value.totalAmount.toFixed(4),
      document: documentJson(value.accountingDocument),
    };
  }

  static detailJson(value: RunDetailRow) {
    return {
      ...FixedAssetDepreciationService.json(value),
      lines: value.lines.map((line) => ({
        fixedAsset: refJson(line.fixedAsset),
        branch: refJson(line.branch),
        expenseAccount: refJson(line.expenseAccount),
        accumulatedAccount: refJson(line.accumulatedAccount),
        amount: line.amount.toFixed(4),
        accumulatedBefore: line.accumulatedBefore.toFixed(4),
        remainingMonthsBefore: line.remainingMonthsBefore,
      })),
    };
  }

  static previewJson(plan: DepreciationPlan) {
    return {
      month: plan.month,
      documentDate: isoDate(plan.documentDate),
      assetCount: plan.lines.length,
      totalAmount: plan.total.toFixed(4),
      lines: plan.lines.map((line) => ({
        fixedAsset: refJson(line.asset),
        amount: line.amount.toFixed(4),
        accumulatedBefore: line.accumulatedBefore.toFixed(4),
        remainingMonthsBefore: line.remainingMonthsBefore,
      })),
      skipped: plan.skipped.map((skip) => ({ fixedAsset: refJson(skip.asset), reason: skip.reason })),
    };
  }

  static commandJson(v: {
    document: AccountingDocument | ReturnType<typeof documentJson>;
    generatedJournalEntryIds?: string[];
    requestId: string;
  }) {
    return {
      document: "companyId" in v.document ? documentJson(v.document) : v.document,
      generatedJournalEntryIds: v.generatedJournalEntryIds ?? [],
      requestId: v.requestId,
    };
  }

  /**
   * One balanced entry in the base currency. Lines with the same expense
   * account, accumulated account and branch are added together, so each
   * branch's statements carry their own depreciation.
   */
  static postingEntry(
    document: Pick<AccountingDocument, "description" | "documentDate">,
    lines: Array<{ branchId: bigint; expenseAccountId: bigint; accumulatedAccountId: bigint; amount: Prisma.Decimal }>,
    currencyId: bigint,
  ): PostingEntryPlan {
    const groups = new Map<string, { branchId: bigint; expenseAccountId: bigint; accumulatedAccountId: bigint; amount: Prisma.Decimal }>();
    for (const line of lines) {
      const key = `${line.expenseAccountId}:${line.accumulatedAccountId}:${line.branchId}`;
      const group = groups.get(key);
      if (group) group.amount = group.amount.plus(line.amount);
      else groups.set(key, { ...line, amount: new Prisma.Decimal(line.amount) });
    }
    const description = document.description;
    let lineNumber = 0;
    const planLines = [...groups.values()].flatMap((group) => [
      {
        lineNumber: ++lineNumber,
        accountId: group.expenseAccountId,
        branchId: group.branchId,
        description,
        currencyId,
        exchangeRate: 1,
        debitAmount: group.amount,
        creditAmount: zero(),
        baseDebitAmount: group.amount,
        baseCreditAmount: zero(),
      },
      {
        lineNumber: ++lineNumber,
        accountId: group.accumulatedAccountId,
        branchId: group.branchId,
        description,
        currencyId,
        exchangeRate: 1,
        debitAmount: zero(),
        creditAmount: group.amount,
        baseDebitAmount: zero(),
        baseCreditAmount: group.amount,
      },
    ]);
    return { entryNumber: 1, entryDate: document.documentDate, description, lines: planLines };
  }

  // ------------------------------------------------------------------- helpers

  private async plan(tx: Prisma.TransactionClient, companyId: bigint, month: string): Promise<DepreciationPlan> {
    const documentDate = monthEnd(month);
    const assets = await tx.fixedAsset.findMany({
      where: { companyId, status: { notIn: ["VOIDED", "DISPOSED"] } },
      include: {
        category: {
          select: {
            usefulLifeMonths: true,
            accumulatedDepreciationAccountId: true,
            depreciationExpenseAccountId: true,
          },
        },
      },
      orderBy: { code: "asc" },
    });
    const posted = await this.postedByAsset(tx, companyId, assets.map((asset) => asset.id));
    const lines: DepreciationPlanLine[] = [];
    const skipped: DepreciationPlanSkip[] = [];
    let total = zero();
    for (const asset of assets) {
      const ref = { id: asset.id, code: asset.code, nameAr: asset.nameAr, nameEn: asset.nameEn };
      const expenseAccountId = asset.category.depreciationExpenseAccountId;
      const accumulatedAccountId = asset.category.accumulatedDepreciationAccountId;
      const startDate = asset.depreciationStartDate ?? asset.acquisitionDate;
      // An asset that starts after this month is simply not in the run.
      if (monthOf(startDate) > month) continue;
      const result = calculateMonthlyDepreciation({
        acquisitionCost: asset.acquisitionCost,
        residualValue: asset.residualValue,
        openingAccumulatedDepreciation: asset.openingAccumulatedDepreciation,
        postedDepreciation: posted.get(asset.id) ?? zero(),
        usefulLifeMonths: asset.usefulLifeMonths ?? asset.category.usefulLifeMonths,
        depreciationStartDate: startDate,
        hasDepreciationAccounts: expenseAccountId !== null && accumulatedAccountId !== null,
        month,
      });
      if (!result.eligible || expenseAccountId === null || accumulatedAccountId === null) {
        if (!result.eligible) skipped.push({ asset: ref, reason: result.reason });
        continue;
      }
      lines.push({
        fixedAssetId: asset.id,
        branchId: asset.branchId,
        expenseAccountId,
        accumulatedAccountId,
        amount: result.amount,
        accumulatedBefore: result.accumulatedBefore,
        remainingMonthsBefore: result.remainingMonthsBefore,
        asset: ref,
      });
      total = total.plus(result.amount);
    }
    return { month, documentDate, lines, skipped, total };
  }

  private async postedByAsset(tx: Prisma.TransactionClient, companyId: bigint, assetIds: bigint[]) {
    const result = new Map<bigint, Prisma.Decimal>();
    if (assetIds.length === 0) return result;
    const rows = await tx.fixedAssetDepreciationLine.groupBy({
      by: ["fixedAssetId"],
      where: {
        companyId,
        fixedAssetId: { in: assetIds },
        run: { companyId, accountingDocument: { status: "POSTED" } },
      },
      _sum: { amount: true },
    });
    for (const row of rows) result.set(row.fixedAssetId, row._sum.amount ?? zero());
    return result;
  }

  private async latestPostedMonth(tx: Prisma.TransactionClient, companyId: bigint) {
    const latest = await tx.fixedAssetDepreciationRun.findFirst({
      where: { companyId, accountingDocument: { status: "POSTED" } },
      orderBy: { depreciationMonth: "desc" },
      select: { depreciationMonth: true },
    });
    return latest?.depreciationMonth ?? null;
  }

  /** Serialises run changes within a company, so order checks hold. */
  private async lockCompanyRuns(tx: Prisma.TransactionClient, companyId: bigint) {
    await tx.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR UPDATE`;
  }

  private async lockedRun(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    await tx.$queryRaw`SELECT id FROM fixed_asset_depreciation_runs WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
    const run = await tx.fixedAssetDepreciationRun.findFirst({ where: { id, companyId }, include: runInclude });
    if (!run) throw new FixedAssetError("NOT_FOUND");
    return run;
  }

  /** A run covers every branch, so it needs a user who is not limited to some of them. */
  private async requireCompanyWide(tx: Prisma.TransactionClient, context: ActorContext) {
    if ((await userBranchScope(tx, context.companyId, context.userId)) !== null) {
      throw new FixedAssetError("BRANCH_ACCESS_DENIED");
    }
  }

  private async reserveInTransaction(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    fiscalYearId: bigint,
    branchId: bigint | null,
  ) {
    const year = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, companyId } });
    if (!year) throw new FixedAssetError("NOT_FOUND");
    const { documentType, prefix } = await branchDocumentSequence(
      tx,
      companyId,
      branchId,
      DOCUMENT_TYPE,
      `${isoDate(year.startDate).replaceAll("-", "")}-${isoDate(year.endDate).replaceAll("-", "")}-`,
    );
    const sequence = await tx.documentSequence.upsert({
      where: { fiscalYearId_documentType: { fiscalYearId, documentType }, companyId },
      update: {},
      create: { companyId, fiscalYearId, documentType, prefix },
    });
    await tx.$executeRaw`UPDATE document_sequences SET next_number=LAST_INSERT_ID(next_number + 1), updated_at=CURRENT_TIMESTAMP(3) WHERE id=${sequence.id}`;
    const rows = await tx.$queryRaw<Array<{ value: bigint }>>`SELECT LAST_INSERT_ID() AS value`;
    return `${prefix}${(rows[0]!.value - 1n).toString().padStart(sequence.padding, "0")}`;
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
        entityType: "FIXED_ASSET_DEPRECIATION_RUN",
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }

  private command(
    context: ActorContext,
    id: bigint,
    operation: string,
    key: string,
    input: Record<string, unknown>,
    execute: (
      tx: Prisma.TransactionClient,
      run: RunRow,
    ) => Promise<{ document: AccountingDocument; ids: string[] }>,
  ) {
    return this.commands.execute(
      {
        context,
        operation,
        key,
        fingerprint: JSON.stringify({ id: id.toString(), ...input }),
        errors: {
          mismatch: () => new FixedAssetError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new FixedAssetError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const run = await this.lockedRun(tx, context.companyId, id);
        const result = await execute(tx, run);
        await this.audit(tx, context, operation, id);
        return {
          document: documentJson(result.document),
          generatedJournalEntryIds: result.ids,
          requestId: randomUUID(),
        };
      },
    );
  }

  private postingError(reason: PostingFailureReason) {
    if (reason === "INVALID_LINE" || reason === "UNBALANCED" || reason === "INVALID_COST_CENTER" || reason === "INVALID_CURRENCY") {
      return new FixedAssetError("INVALID_ACCOUNT");
    }
    if (reason === "INVALID_BRANCH") return new FixedAssetError("BRANCH_INACTIVE");
    if (reason === "ALREADY_REVERSED") return new FixedAssetError("INVALID_STATE");
    if (reason === "DATE_OUTSIDE_PERIOD") return new FixedAssetError("PERIOD_CLOSED");
    return new FixedAssetError(reason);
  }
}

import { createHash, randomUUID } from "node:crypto";
import { Prisma, type AccountingDocument, type PrismaClient } from "@prisma/client";
import type { AccountingAccountQueryPort } from "../accounts/account-query-port.js";
import type { AccountReferenceLockPort } from "../accounts/account-reference-lock-port.js";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { PostingEngine, type PostingFailureReason } from "../core-accounting/posting-engine.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { monthOf } from "./fixed-asset-depreciation-calculator.js";
import { DisposalPlanError, disposalEntry, disposalFigures, type DisposalFigures } from "./fixed-asset-disposal-plan.js";
import { branchDocumentSequence } from "../branches/branch-reference.js";
import { assertNoOpenMaintenance, branchAccess, FixedAssetError } from "./fixed-asset-service.js";

/**
 * ADR-047: disposal or sale of one fixed asset. A draft pins the asset's cost,
 * accumulated depreciation and the gain or loss; it is approved through the
 * ADR-005 engine by someone other than its author, then posted as one entry
 * through the PostingEngine, which marks the asset DISPOSED. Reversing it puts
 * the asset back in its previous status.
 */

const DOCUMENT_TYPE = "FIXED_ASSET_DISPOSAL" as const;
const isoDate = (v: Date) => v.toISOString().slice(0, 10);
const toDate = (v: string) => new Date(`${v}T00:00:00.000Z`);

export type FixedAssetDisposalInput = {
  fixedAssetId: bigint;
  disposalKind: "SALE" | "WRITE_OFF";
  disposalDate: string;
  proceeds?: string | undefined;
  proceedsAccountId?: bigint | null | undefined;
  gainLossAccountId: bigint;
  description?: string | null | undefined;
  notes?: string | null | undefined;
};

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
const disposalInclude = {
  accountingDocument: true,
  fixedAsset: { select: { id: true, code: true, nameAr: true, nameEn: true, branchId: true } },
  proceedsAccount: reference,
  gainLossAccount: reference,
} satisfies Prisma.FixedAssetDisposalInclude;

type DisposalRow = Prisma.FixedAssetDisposalGetPayload<{ include: typeof disposalInclude }>;
type Reference = { id: bigint; code: string; nameAr: string; nameEn: string | null };
const refJson = (v: Reference) => ({ id: v.id.toString(), code: v.code, nameAr: v.nameAr, nameEn: v.nameEn });

type Snapshot = {
  assetId: bigint;
  assetVersion: number;
  branchId: bigint;
  assetAccountId: bigint;
  accumulatedAccountId: bigint | null;
  figures: DisposalFigures;
};

export class FixedAssetDisposalService {
  private readonly posting = new PostingEngine();
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly accountLocks: AccountReferenceLockPort,
    private readonly accounts: AccountingAccountQueryPort,
  ) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(
    context: ActorContext,
    input: { page: number; pageSize: number; fixedAssetId?: bigint | undefined; status?: AccountingDocument["status"] | undefined },
  ) {
    const where: Prisma.FixedAssetDisposalWhereInput = {
      companyId: context.companyId,
      ...(input.fixedAssetId ? { fixedAssetId: input.fixedAssetId } : {}),
      ...(input.status ? { accountingDocument: { status: input.status } } : {}),
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.fixedAssetDisposal.findMany({
        where,
        include: disposalInclude,
        orderBy: { id: "desc" },
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.fixedAssetDisposal.count({ where }),
    }));
  }

  async get(context: ActorContext, id: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const value = await tx.fixedAssetDisposal.findFirst({ where: { id, companyId: context.companyId }, include: disposalInclude });
      if (!value) throw new FixedAssetError("NOT_FOUND");
      await branchAccess(tx, context, value.fixedAsset.branchId);
      return value;
    });
  }

  async create(context: ActorContext, input: FixedAssetDisposalInput) {
    const proceeds = new Prisma.Decimal(input.disposalKind === "SALE" ? input.proceeds ?? "0" : "0");
    const proceedsAccountId = input.disposalKind === "SALE" ? input.proceedsAccountId ?? null : null;
    if (input.disposalKind === "SALE" && (proceeds.lte(0) || proceedsAccountId === null)) throw new FixedAssetError("INVALID_DISPOSAL");
    if (input.disposalKind === "WRITE_OFF" && (input.proceeds !== undefined && !new Prisma.Decimal(input.proceeds).isZero())) {
      throw new FixedAssetError("INVALID_DISPOSAL");
    }
    try {
      return await this.transactions.execute(
        { operation: "CREATE_FIXED_ASSET_DISPOSAL", companyId: context.companyId },
        async (tx) => {
          await this.lockAsset(tx, context.companyId, input.fixedAssetId);
          const asset = await tx.fixedAsset.findFirst({ where: { id: input.fixedAssetId, companyId: context.companyId } });
          if (!asset) throw new FixedAssetError("NOT_FOUND");
          await branchAccess(tx, context, asset.branchId);
          if (asset.status === "VOIDED") throw new FixedAssetError("ASSET_VOIDED");
          if (asset.status === "DISPOSED") throw new FixedAssetError("ASSET_DISPOSED");
          // ADR-065: a card out for maintenance is returned first.
          await assertNoOpenMaintenance(tx, context.companyId, asset.id);
          await this.assertDisposalTiming(tx, context.companyId, asset.id, input.disposalDate);
          await this.lockAccount(tx, context.companyId, input.gainLossAccountId, ["REVENUE", "EXPENSE"]);
          if (proceedsAccountId !== null) await this.lockAccount(tx, context.companyId, proceedsAccountId, ["ASSET"]);
          const snapshot = await this.snapshot(tx, context.companyId, asset.id, proceeds);
          // The plan must hold before anything is saved.
          this.entry(snapshot, { proceedsAccountId, gainLossAccountId: input.gainLossAccountId }, 1n, toDate(input.disposalDate), "");
          const date = toDate(input.disposalDate);
          const period = await tx.fiscalPeriod.findFirst({
            where: { companyId: context.companyId, startDate: { lte: date }, endDate: { gte: date } },
            orderBy: { startDate: "desc" },
          });
          if (!period || period.status === "CLOSED") throw new FixedAssetError("PERIOD_CLOSED");
          const document = await tx.accountingDocument.create({
            data: {
              branchId: asset.branchId,
              companyId: context.companyId,
              fiscalPeriodId: period.id,
              documentType: DOCUMENT_TYPE,
              documentNumber: await this.reserveInTransaction(tx, context.companyId, period.fiscalYearId, asset.branchId),
              documentDate: date,
              description: input.description?.trim()
                || `${input.disposalKind === "SALE" ? "بيع" : "شطب"} الأصل ${asset.code}`,
              createdBy: context.userId,
            },
          });
          const disposal = await tx.fixedAssetDisposal.create({
            data: {
              companyId: context.companyId,
              accountingDocumentId: document.id,
              fixedAssetId: asset.id,
              activeAssetId: asset.id,
              disposalKind: input.disposalKind,
              proceeds,
              proceedsAccountId,
              gainLossAccountId: input.gainLossAccountId,
              cost: snapshot.figures.cost,
              accumulatedDepreciation: snapshot.figures.accumulatedDepreciation,
              netBookValue: snapshot.figures.netBookValue,
              gainLoss: snapshot.figures.gainLoss,
              previousStatus: asset.status,
              notes: input.notes?.trim() || null,
            },
          });
          await this.audit(tx, context, "FIXED_ASSET_DISPOSAL_CREATED", disposal.id, {
            fixedAssetId: asset.id.toString(),
            kind: input.disposalKind,
            proceeds: proceeds.toFixed(4),
            netBookValue: snapshot.figures.netBookValue.toFixed(4),
            gainLoss: snapshot.figures.gainLoss.toFixed(4),
          });
          return tx.fixedAssetDisposal.findUniqueOrThrow({ where: { id: disposal.id, companyId: context.companyId }, include: disposalInclude });
        },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new FixedAssetError("DISPOSAL_ACTIVE");
      }
      throw error;
    }
  }

  // ------------------------------------------------------- ADR-005 approval port

  async requestApprovalInTransaction(tx: Prisma.TransactionClient, context: ActorContext, id: bigint, expectedVersion: number) {
    const disposal = await this.lockedDisposal(tx, context.companyId, id);
    await branchAccess(tx, context, disposal.fixedAsset.branchId);
    if (disposal.accountingDocument.version !== expectedVersion) throw new FixedAssetError("VERSION_CONFLICT");
    if (disposal.accountingDocument.status !== "DRAFT" || !["NOT_REQUESTED", "REJECTED"].includes(disposal.approvalStatus)) {
      throw new FixedAssetError("INVALID_STATE");
    }
    const hash = await this.currentHash(tx, context.companyId, disposal);
    await this.bumpDocument(tx, context.companyId, disposal.accountingDocumentId, expectedVersion);
    await tx.fixedAssetDisposal.updateMany({
      where: { id, companyId: context.companyId },
      data: { approvalStatus: "PENDING", approvalSnapshotHashSha256: Uint8Array.from(hash), rejectionReason: null },
    });
    await this.audit(tx, context, "FIXED_ASSET_DISPOSAL_APPROVAL_REQUESTED", id, { snapshotHashSha256: hash.toString("hex") });
    return { subjectId: id.toString(), subjectVersion: expectedVersion + 1, subjectSnapshotHashSha256: hash };
  }

  async approveInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array },
  ) {
    const id = BigInt(input.subjectId);
    const disposal = await this.pendingDisposal(tx, context.companyId, id, input);
    await this.bumpDocument(tx, context.companyId, disposal.accountingDocumentId, input.subjectVersion);
    await tx.fixedAssetDisposal.updateMany({ where: { id, companyId: context.companyId }, data: { approvalStatus: "APPROVED" } });
    await this.audit(tx, context, "FIXED_ASSET_DISPOSAL_APPROVED", id);
  }

  async rejectInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: { subjectId: string; subjectVersion: number; subjectSnapshotHashSha256: Uint8Array; reason: string },
  ) {
    const id = BigInt(input.subjectId);
    const disposal = await this.pendingDisposal(tx, context.companyId, id, input, false);
    await this.bumpDocument(tx, context.companyId, disposal.accountingDocumentId, input.subjectVersion);
    await tx.fixedAssetDisposal.updateMany({
      where: { id, companyId: context.companyId },
      data: { approvalStatus: "REJECTED", approvalSnapshotHashSha256: null, rejectionReason: input.reason.trim().slice(0, 500) },
    });
    await this.audit(tx, context, "FIXED_ASSET_DISPOSAL_REJECTED", id);
  }

  // ------------------------------------------------------------------ commands

  post(context: ActorContext, id: bigint, version: number, key: string) {
    return this.command(context, id, "POST_FIXED_ASSET_DISPOSAL", key, { version }, async (tx, disposal) => {
      if (disposal.accountingDocument.status !== "DRAFT") throw new FixedAssetError("INVALID_STATE");
      if (disposal.approvalStatus !== "APPROVED") throw new FixedAssetError("DISPOSAL_NOT_APPROVED");
      await this.lockAsset(tx, context.companyId, disposal.fixedAssetId);
      const asset = await tx.fixedAsset.findFirstOrThrow({ where: { id: disposal.fixedAssetId, companyId: context.companyId } });
      if (asset.status === "VOIDED" || asset.status === "DISPOSED") throw new FixedAssetError("INVALID_STATE");
      // ADR-065: maintenance opened after the draft was approved still
      // blocks the posting, before the snapshot hash is compared.
      await assertNoOpenMaintenance(tx, context.companyId, asset.id);
      await this.assertDisposalTiming(tx, context.companyId, asset.id, isoDate(disposal.accountingDocument.documentDate));
      const hash = await this.currentHash(tx, context.companyId, disposal);
      if (!disposal.approvalSnapshotHashSha256 || !hash.equals(Buffer.from(disposal.approvalSnapshotHashSha256))) {
        throw new FixedAssetError("DISPOSAL_CHANGED");
      }
      const snapshot = await this.snapshot(tx, context.companyId, asset.id, disposal.proceeds);
      const company = await tx.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } });
      const result = await this.posting.postPlan(tx, {
        companyId: context.companyId,
        documentId: disposal.accountingDocumentId,
        expectedVersion: version,
        actorUserId: context.userId,
        error: (reason) => this.postingError(reason),
        entries: [this.entry(
          snapshot,
          { proceedsAccountId: disposal.proceedsAccountId, gainLossAccountId: disposal.gainLossAccountId },
          company.baseCurrencyId,
          disposal.accountingDocument.documentDate,
          disposal.accountingDocument.description,
        )],
      });
      const changed = await tx.fixedAsset.updateMany({
        where: { id: asset.id, companyId: context.companyId, version: asset.version },
        data: { status: "DISPOSED", version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
      await appendAudit(tx, { data: {
        companyId: context.companyId, actorUserId: context.userId, action: "FIXED_ASSET_DISPOSED",
        entityType: "FIXED_ASSET", entityId: asset.id.toString(),
        details: { disposalId: id.toString(), fromStatus: asset.status },
      } });
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  async cancel(context: ActorContext, id: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "CANCEL_FIXED_ASSET_DISPOSAL", companyId: context.companyId },
      async (tx) => {
        const disposal = await this.lockedDisposal(tx, context.companyId, id);
        await branchAccess(tx, context, disposal.fixedAsset.branchId);
        // A pending request is decided first, so the approval inbox never points at a cancelled draft.
        if (disposal.accountingDocument.status !== "DRAFT" || disposal.approvalStatus === "PENDING") {
          throw new FixedAssetError("INVALID_STATE");
        }
        const changed = await tx.accountingDocument.updateMany({
          where: { id: disposal.accountingDocumentId, companyId: context.companyId, status: "DRAFT", version: input.version },
          data: { status: "CANCELLED", version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        await tx.fixedAssetDisposal.updateMany({ where: { id, companyId: context.companyId }, data: { activeAssetId: null } });
        await this.audit(tx, context, "FIXED_ASSET_DISPOSAL_CANCELLED", id, { reason: input.reason.trim() });
        return {
          document: documentJson(await tx.accountingDocument.findUniqueOrThrow({
            where: { id: disposal.accountingDocumentId, companyId: context.companyId },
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
    return this.command(context, id, "REVERSE_FIXED_ASSET_DISPOSAL", key, input, async (tx, disposal) => {
      if (disposal.accountingDocument.status !== "POSTED") throw new FixedAssetError("INVALID_STATE");
      await this.lockAsset(tx, context.companyId, disposal.fixedAssetId);
      const result = await this.posting.reverse(tx, {
        companyId: context.companyId,
        documentId: disposal.accountingDocumentId,
        expectedVersion: input.version,
        actorUserId: context.userId,
        reversalDate: toDate(input.reversalDate),
        description: (original) => `عكس ${original.documentNumber}: ${input.reason.trim()}`,
        reserveDocumentNumber: (sequenceTx, period, _type, branchId) =>
          this.reserveInTransaction(sequenceTx, context.companyId, period.fiscalYearId, branchId),
        error: (reason) => this.postingError(reason),
      });
      await tx.fixedAsset.updateMany({
        where: { id: disposal.fixedAssetId, companyId: context.companyId, status: "DISPOSED" },
        data: { status: disposal.previousStatus, version: { increment: 1 } },
      });
      await tx.fixedAssetDisposal.updateMany({ where: { id, companyId: context.companyId }, data: { activeAssetId: null } });
      await appendAudit(tx, { data: {
        companyId: context.companyId, actorUserId: context.userId, action: "FIXED_ASSET_DISPOSAL_REVERSED",
        entityType: "FIXED_ASSET", entityId: disposal.fixedAssetId.toString(),
        details: { disposalId: id.toString(), toStatus: disposal.previousStatus },
      } });
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  static json(value: DisposalRow) {
    return {
      id: value.id.toString(),
      fixedAsset: refJson(value.fixedAsset),
      disposalKind: value.disposalKind,
      proceeds: value.proceeds.toFixed(4),
      proceedsAccount: value.proceedsAccount ? refJson(value.proceedsAccount) : null,
      gainLossAccount: refJson(value.gainLossAccount),
      cost: value.cost.toFixed(4),
      accumulatedDepreciation: value.accumulatedDepreciation.toFixed(4),
      netBookValue: value.netBookValue.toFixed(4),
      gainLoss: value.gainLoss.toFixed(4),
      approvalStatus: value.approvalStatus,
      rejectionReason: value.rejectionReason,
      notes: value.notes,
      document: documentJson(value.accountingDocument),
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

  // ------------------------------------------------------------------- helpers

  /** The asset's figures now, from its card, the opening figure and posted depreciation. */
  private async snapshot(tx: Prisma.TransactionClient, companyId: bigint, assetId: bigint, proceeds: Prisma.Decimal.Value): Promise<Snapshot> {
    const asset = await tx.fixedAsset.findFirstOrThrow({
      where: { id: assetId, companyId },
      include: { category: { select: { assetAccountId: true, accumulatedDepreciationAccountId: true } } },
    });
    const posted = await tx.fixedAssetDepreciationLine.aggregate({
      where: { companyId, fixedAssetId: assetId, run: { companyId, accountingDocument: { status: "POSTED" } } },
      _sum: { amount: true },
    });
    return {
      assetId,
      assetVersion: asset.version,
      branchId: asset.branchId,
      assetAccountId: asset.category.assetAccountId,
      accumulatedAccountId: asset.category.accumulatedDepreciationAccountId,
      figures: disposalFigures({
        cost: asset.acquisitionCost,
        accumulatedDepreciation: asset.openingAccumulatedDepreciation.plus(posted._sum.amount ?? 0),
        proceeds,
      }),
    };
  }

  private entry(
    snapshot: Snapshot,
    accounts: { proceedsAccountId: bigint | null; gainLossAccountId: bigint },
    currencyId: bigint,
    entryDate: Date,
    description: string,
  ) {
    try {
      return disposalEntry({
        figures: snapshot.figures,
        accounts: {
          assetAccountId: snapshot.assetAccountId,
          accumulatedAccountId: snapshot.accumulatedAccountId,
          proceedsAccountId: accounts.proceedsAccountId,
          gainLossAccountId: accounts.gainLossAccountId,
        },
        branchId: snapshot.branchId,
        currencyId,
        entryDate,
        description,
      });
    } catch (error) {
      if (error instanceof DisposalPlanError) {
        throw new FixedAssetError(error.reason === "NO_ACCUMULATED_ACCOUNT" ? "INVALID_ACCOUNT" : "INVALID_DISPOSAL");
      }
      throw error;
    }
  }

  /** What the approver approves: the asset as it stands and the disposal's terms. */
  private async currentHash(tx: Prisma.TransactionClient, companyId: bigint, disposal: DisposalRow) {
    const snapshot = await this.snapshot(tx, companyId, disposal.fixedAssetId, disposal.proceeds);
    if (!snapshot.figures.accumulatedDepreciation.equals(disposal.accumulatedDepreciation)
      || !snapshot.figures.cost.equals(disposal.cost)) {
      throw new FixedAssetError("DISPOSAL_CHANGED");
    }
    return createHash("sha256").update(JSON.stringify({
      disposalId: disposal.id.toString(),
      fixedAssetId: disposal.fixedAssetId.toString(),
      assetVersion: snapshot.assetVersion,
      branchId: snapshot.branchId.toString(),
      kind: disposal.disposalKind,
      date: isoDate(disposal.accountingDocument.documentDate),
      cost: snapshot.figures.cost.toFixed(4),
      accumulatedDepreciation: snapshot.figures.accumulatedDepreciation.toFixed(4),
      proceeds: disposal.proceeds.toFixed(4),
      proceedsAccountId: disposal.proceedsAccountId?.toString() ?? null,
      gainLossAccountId: disposal.gainLossAccountId.toString(),
    })).digest();
  }

  private async pendingDisposal(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    id: bigint,
    input: { subjectVersion: number; subjectSnapshotHashSha256: Uint8Array },
    checkHash = true,
  ) {
    const disposal = await this.lockedDisposal(tx, companyId, id);
    if (disposal.approvalStatus !== "PENDING" || disposal.accountingDocument.status !== "DRAFT") throw new FixedAssetError("INVALID_STATE");
    if (disposal.accountingDocument.version !== input.subjectVersion) throw new FixedAssetError("VERSION_CONFLICT");
    const pinned = disposal.approvalSnapshotHashSha256 ? Buffer.from(disposal.approvalSnapshotHashSha256) : null;
    if (!pinned || !pinned.equals(Buffer.from(input.subjectSnapshotHashSha256))) throw new FixedAssetError("DISPOSAL_CHANGED");
    if (checkHash && !(await this.currentHash(tx, companyId, disposal)).equals(pinned)) throw new FixedAssetError("DISPOSAL_CHANGED");
    return disposal;
  }

  private async bumpDocument(tx: Prisma.TransactionClient, companyId: bigint, documentId: bigint, version: number) {
    const changed = await tx.accountingDocument.updateMany({
      where: { id: documentId, companyId, status: "DRAFT", version },
      data: { version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
  }

  /**
   * No depreciation may fall after the disposal: its month is not before the
   * last posted depreciation month, and no live draft run still holds the asset.
   */
  private async assertDisposalTiming(tx: Prisma.TransactionClient, companyId: bigint, assetId: bigint, date: string) {
    const latest = await tx.fixedAssetDepreciationRun.findFirst({
      where: { companyId, accountingDocument: { status: "POSTED" } },
      orderBy: { depreciationMonth: "desc" },
      select: { depreciationMonth: true },
    });
    if (latest && monthOf(toDate(date)) < latest.depreciationMonth) throw new FixedAssetError("DEPRECIATION_MONTH_ORDER");
    const drafted = await tx.fixedAssetDepreciationLine.count({
      where: { companyId, fixedAssetId: assetId, run: { companyId, accountingDocument: { status: "DRAFT" } } },
    });
    if (drafted > 0) throw new FixedAssetError("DISPOSAL_IN_DEPRECIATION_DRAFT");
  }

  private async lockAccount(tx: Prisma.TransactionClient, companyId: bigint, accountId: bigint, classes: string[]) {
    const locked = await this.accountLocks.lockPostingAccount(tx, companyId, accountId);
    if (!locked.eligible) throw new FixedAssetError("INVALID_ACCOUNT");
    const account = await this.accounts.findById(tx, companyId, accountId);
    if (!account || !classes.includes(account.accountClass)) throw new FixedAssetError("INVALID_ACCOUNT");
  }

  private async lockAsset(tx: Prisma.TransactionClient, companyId: bigint, assetId: bigint) {
    await tx.$queryRaw`SELECT id FROM fixed_assets WHERE id = ${assetId} AND company_id = ${companyId} FOR UPDATE`;
  }

  private async lockedDisposal(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    await tx.$queryRaw`SELECT id FROM fixed_asset_disposals WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE`;
    const disposal = await tx.fixedAssetDisposal.findFirst({ where: { id, companyId }, include: disposalInclude });
    if (!disposal) throw new FixedAssetError("NOT_FOUND");
    return disposal;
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

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonValue) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "FIXED_ASSET_DISPOSAL",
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
    execute: (tx: Prisma.TransactionClient, disposal: DisposalRow) => Promise<{ document: AccountingDocument; ids: string[] }>,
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
        const disposal = await this.lockedDisposal(tx, context.companyId, id);
        await branchAccess(tx, context, disposal.fixedAsset.branchId);
        const result = await execute(tx, disposal);
        await this.audit(tx, context, operation, id);
        return { document: documentJson(result.document), generatedJournalEntryIds: result.ids, requestId: randomUUID() };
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

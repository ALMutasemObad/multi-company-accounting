import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import {
  AcquisitionPlanError,
  lineBaseCost,
  missingUnits,
  unitCost,
  unitCount,
  type AcquisitionSplit,
} from "./fixed-asset-acquisition-plan.js";
import {
  acquisitionDateIsAllowed,
  assertDepreciationValues,
  assetInclude,
  assetBranch,
  depreciationData,
  FixedAssetError,
  nullableTrimmed,
  toDate,
  type ActiveFixedAssetStatus,
  type FixedAssetDepreciationFields,
} from "./fixed-asset-service.js";

// ADR-048: a fixed-asset card created from a posted purchase invoice line. The
// invoice already debited the category's asset account, so this writes no
// journal: it records the card, its cost in base currency and where it came
// from. Reversing the invoice is refused while a live card points at its line.

export type PurchaseLineAcquisitionInput = {
  purchaseInvoiceLineId: bigint;
  categoryId: bigint;
  split: AcquisitionSplit;
  nameAr?: string | null | undefined;
  nameEn?: string | null | undefined;
  serialNumbers?: string[] | undefined;
  location?: string | null | undefined;
  custodianName?: string | null | undefined;
  status?: ActiveFixedAssetStatus | undefined;
} & FixedAssetDepreciationFields;

const lineInclude = {
  debitAccount: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  purchaseInvoice: {
    select: {
      id: true,
      exchangeRate: true,
      supplierNameSnapshot: true,
      accountingDocument: {
        select: { id: true, documentType: true, documentNumber: true, documentDate: true, status: true, branchId: true },
      },
    },
  },
  fixedAssets: {
    where: { activePurchaseInvoiceLineId: { not: null } },
    select: { id: true, code: true, acquisitionUnitNumber: true, acquisitionUnitCount: true },
    orderBy: { acquisitionUnitNumber: "asc" },
  },
} satisfies Prisma.PurchaseInvoiceLineInclude;

type LineRow = Prisma.PurchaseInvoiceLineGetPayload<{ include: typeof lineInclude }>;

const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

export class FixedAssetAcquisitionService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  /**
   * Posted purchase invoice lines that debit the asset account of an active
   * category and carry no inventory item. `open` keeps lines with no live card.
   */
  listPurchaseLines(
    context: ActorContext,
    input: { page: number; pageSize: number; search?: string | undefined; open?: boolean | undefined },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const categories = await tx.fixedAssetCategory.findMany({
        where: { companyId: context.companyId, isActive: true },
        select: { id: true, code: true, nameAr: true, nameEn: true, assetAccountId: true },
        orderBy: { code: "asc" },
      });
      const accountIds = [...new Set(categories.map((category) => category.assetAccountId))];
      if (accountIds.length === 0) return { data: [], total: 0 };
      const scope = await userBranchScope(tx, context.companyId, context.userId);
      const where: Prisma.PurchaseInvoiceLineWhereInput = {
        companyId: context.companyId,
        inventoryItemId: null,
        debitAccountId: { in: accountIds },
        purchaseInvoice: {
          accountingDocument: {
            documentType: "PURCHASE_INVOICE",
            status: "POSTED",
            ...(scope === null ? {} : { branchId: { in: scope } }),
          },
        },
        ...(input.open === false ? {} : { fixedAssets: { none: { activePurchaseInvoiceLineId: { not: null } } } }),
        ...(input.search
          ? {
              OR: [
                { description: { contains: input.search } },
                { purchaseInvoice: { supplierNameSnapshot: { contains: input.search } } },
                { purchaseInvoice: { accountingDocument: { documentNumber: { contains: input.search } } } },
              ],
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.purchaseInvoiceLine.findMany({
          where,
          include: lineInclude,
          orderBy: [{ purchaseInvoice: { accountingDocument: { documentDate: "desc" } } }, { id: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        tx.purchaseInvoiceLine.count({ where }),
      ]);
      return {
        data: rows.map((row) => FixedAssetAcquisitionService.lineJson(
          row,
          categories.filter((category) => category.assetAccountId === row.debitAccountId),
        )),
        total,
      };
    });
  }

  /**
   * Creates the line's cards: one card, or one per whole unit. Units that
   * already have a live card are skipped, so a voided unit can be made again
   * with the same cost; a line with every unit carded is refused.
   */
  async createFromPurchaseLine(context: ActorContext, input: PurchaseLineAcquisitionInput) {
    const depreciation = depreciationData(input);
    const serials = (input.serialNumbers ?? []).map((value) => value.trim()).filter(Boolean);
    if (new Set(serials).size !== serials.length) throw new FixedAssetError("DUPLICATE_SERIAL");
    try {
      return await this.transactions.execute(
        { operation: "CREATE_FIXED_ASSET_FROM_PURCHASE_LINE", companyId: context.companyId },
        async (tx) => {
          const line = await this.lockedLine(tx, context, input.purchaseInvoiceLineId);
          const document = line.purchaseInvoice.accountingDocument;
          const category = await tx.fixedAssetCategory.findFirst({
            where: { id: input.categoryId, companyId: context.companyId },
            select: { id: true, isActive: true, assetAccountId: true },
          });
          if (!category) throw new FixedAssetError("CATEGORY_NOT_FOUND");
          if (!category.isActive) throw new FixedAssetError("CATEGORY_INACTIVE");
          if (category.assetAccountId !== line.debitAccountId) throw new FixedAssetError("CATEGORY_ACCOUNT_MISMATCH");
          const branchId = await assetBranch(tx, context, document.branchId);
          const acquisitionDate = dateOnly(document.documentDate);
          if (!acquisitionDateIsAllowed(acquisitionDate)) throw new FixedAssetError("INVALID_ACQUISITION_DATE");

          const count = unitCount(input.split, line.quantity);
          const live = line.fixedAssets;
          if (live.some((asset) => asset.acquisitionUnitCount !== count)) {
            throw new FixedAssetError("LINE_ALREADY_CAPITALIZED");
          }
          const units = missingUnits(count, live.map((asset) => asset.acquisitionUnitNumber ?? 0));
          if (units.length === 0) throw new FixedAssetError("LINE_ALREADY_CAPITALIZED");
          if (serials.length > units.length) throw new FixedAssetError("INVALID_SPLIT");
          for (const serialNumber of serials) {
            const taken = await tx.fixedAsset.findFirst({
              where: { companyId: context.companyId, serialNumber },
              select: { id: true },
            });
            if (taken) throw new FixedAssetError("DUPLICATE_SERIAL");
          }

          const baseCost = lineBaseCost(line.netAmount, line.purchaseInvoice.exchangeRate);
          if (baseCost.lte(0)) throw new FixedAssetError("INVALID_SPLIT");
          const nameAr = nullableTrimmed(input.nameAr) ?? line.description.trim().slice(0, 200);
          const created: bigint[] = [];
          for (const [index, unit] of units.entries()) {
            const cost = unitCost(baseCost, count, unit);
            assertDepreciationValues({
              acquisitionCost: cost,
              residualValue: depreciation.residualValue ?? new Prisma.Decimal(0),
              openingAccumulatedDepreciation: depreciation.openingAccumulatedDepreciation ?? new Prisma.Decimal(0),
            });
            const code = await reserveMasterDataCode(tx, context.companyId, "FIXED_ASSET");
            const asset = await tx.fixedAsset.create({
              data: {
                companyId: context.companyId,
                branchId,
                categoryId: category.id,
                code,
                nameAr,
                nameEn: nullableTrimmed(input.nameEn) ?? null,
                description: line.description.trim().slice(0, 500) || null,
                serialNumber: serials[index] ?? null,
                acquisitionDate: toDate(acquisitionDate),
                acquisitionCost: cost,
                ...depreciation,
                location: nullableTrimmed(input.location) ?? null,
                custodianName: nullableTrimmed(input.custodianName) ?? null,
                status: input.status ?? "IN_USE",
                purchaseInvoiceLineId: line.id,
                activePurchaseInvoiceLineId: line.id,
                acquisitionUnitNumber: unit,
                acquisitionUnitCount: count,
              },
              select: { id: true, acquisitionCost: true },
            });
            created.push(asset.id);
            await appendAudit(tx, {
              data: {
                companyId: context.companyId,
                actorUserId: context.userId,
                action: "FIXED_ASSET_CREATED_FROM_PURCHASE_LINE",
                entityType: "FIXED_ASSET",
                entityId: asset.id.toString(),
                details: {
                  purchaseInvoiceLineId: line.id.toString(),
                  documentNumber: document.documentNumber,
                  unit,
                  unitCount: count,
                  branchId: branchId.toString(),
                  categoryId: category.id.toString(),
                  acquisitionCost: asset.acquisitionCost.toFixed(4),
                },
              },
            });
          }
          return tx.fixedAsset.findMany({
            where: { id: { in: created }, companyId: context.companyId },
            include: assetInclude,
            orderBy: { acquisitionUnitNumber: "asc" },
          });
        },
      );
    } catch (error) {
      if (error instanceof AcquisitionPlanError) throw new FixedAssetError(error.reason);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new FixedAssetError(JSON.stringify(error.meta ?? {}).includes("serial") ? "DUPLICATE_SERIAL" : "LINE_ALREADY_CAPITALIZED");
      }
      throw error;
    }
  }

  /**
   * Locks the invoice's accounting document, which its reversal also locks,
   * so a card and a reversal of the same invoice cannot pass each other.
   */
  private async lockedLine(tx: Prisma.TransactionClient, context: ActorContext, lineId: bigint): Promise<LineRow> {
    const head = await tx.purchaseInvoiceLine.findFirst({
      where: { id: lineId, companyId: context.companyId },
      select: { purchaseInvoice: { select: { accountingDocumentId: true } } },
    });
    if (!head) throw new FixedAssetError("PURCHASE_LINE_NOT_FOUND");
    await tx.$queryRaw`
      SELECT id FROM accounting_documents
      WHERE id = ${head.purchaseInvoice.accountingDocumentId} AND company_id = ${context.companyId}
      FOR UPDATE
    `;
    const line = await tx.purchaseInvoiceLine.findFirstOrThrow({
      where: { id: lineId, companyId: context.companyId },
      include: lineInclude,
    });
    const document = line.purchaseInvoice.accountingDocument;
    if (document.documentType !== "PURCHASE_INVOICE" || document.status !== "POSTED") {
      throw new FixedAssetError("PURCHASE_LINE_NOT_POSTED");
    }
    if (line.inventoryItemId !== null) throw new FixedAssetError("PURCHASE_LINE_IS_STOCK");
    return line;
  }

  static lineJson(
    row: LineRow,
    categories: Array<{ id: bigint; code: string; nameAr: string; nameEn: string | null }>,
  ) {
    const document = row.purchaseInvoice.accountingDocument;
    return {
      id: row.id.toString(),
      purchaseInvoiceId: row.purchaseInvoice.id.toString(),
      documentNumber: document.documentNumber,
      documentDate: dateOnly(document.documentDate),
      supplierName: row.purchaseInvoice.supplierNameSnapshot,
      lineNumber: row.lineNumber,
      description: row.description,
      quantity: row.quantity.toFixed(6),
      baseCost: lineBaseCost(row.netAmount, row.purchaseInvoice.exchangeRate).toFixed(4),
      account: {
        id: row.debitAccount.id.toString(),
        code: row.debitAccount.code,
        nameAr: row.debitAccount.nameAr,
        nameEn: row.debitAccount.nameEn,
      },
      categories: categories.map((category) => ({
        id: category.id.toString(),
        code: category.code,
        nameAr: category.nameAr,
        nameEn: category.nameEn,
      })),
      liveCards: row.fixedAssets.map((asset) => ({
        id: asset.id.toString(),
        code: asset.code,
        unitNumber: asset.acquisitionUnitNumber ?? 1,
        unitCount: asset.acquisitionUnitCount ?? 1,
      })),
    };
  }
}

/** ADR-048: the purchases side asks this before it reverses an invoice. */
export class PrismaFixedAssetPurchaseLinkAdapter {
  async liveCardsForInvoice(tx: Prisma.TransactionClient, companyId: bigint, purchaseInvoiceId: bigint) {
    return tx.fixedAsset.count({
      where: {
        companyId,
        activePurchaseInvoiceLineId: { not: null },
        purchaseInvoiceLine: { purchaseInvoiceId },
      },
    });
  }
}

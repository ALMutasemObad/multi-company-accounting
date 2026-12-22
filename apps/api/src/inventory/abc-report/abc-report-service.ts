import { Prisma, type PrismaClient } from "@prisma/client";
import type { ActorContext } from "../../platform/actor-context.js";
import { classifyAbc, MAX_ABC_REPORT_ITEMS, type AbcClassification } from "./abc-calculator.js";

/**
 * ADR-104: the ABC classification report. Read-only; nothing is stored on
 * the item. Outbound value is the cost value (`totalCostBase`) of POSTED
 * issue and adjustment-out movement lines in the range — sales post as
 * issues, transfers between warehouses never count as consumption, and a
 * reversed movement counts zero because its status is no longer POSTED.
 * Branch scope (ADR-035) applies through the issuing warehouse, as the
 * reorder report applies it. Active items with no outbound value in the
 * range are listed separately as no movement.
 */

export type InventoryAbcReportFilters = {
  from: string;
  to: string;
  warehouseId?: bigint | undefined;
  aPercent: number;
  bPercent: number;
};

export class InventoryAbcReportTooLargeError extends Error {
  constructor() {
    super("INVENTORY_ABC_REPORT_TOO_LARGE");
  }
}

const itemInclude = {
  unitOfMeasure: { select: { id: true, code: true, nameAr: true, nameEn: true, decimalPlaces: true } },
  barcodes: { where: { isPrimary: true, isActive: true }, select: { value: true }, take: 1 },
} satisfies Prisma.InventoryItemInclude;

type ItemRow = Prisma.InventoryItemGetPayload<{ include: typeof itemInclude }>;

function itemJson(item: ItemRow) {
  return {
    id: item.id.toString(),
    code: item.code,
    primaryBarcode: item.barcodes[0]?.value ?? null,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    unitOfMeasure: {
      id: item.unitOfMeasure.id.toString(),
      code: item.unitOfMeasure.code,
      nameAr: item.unitOfMeasure.nameAr,
      nameEn: item.unitOfMeasure.nameEn,
      decimalPlaces: item.unitOfMeasure.decimalPlaces,
    },
  };
}

/** The user's branch scope (null = every branch), wired in the composition root. */
export type UserBranchScope = (
  tx: Prisma.TransactionClient,
  companyId: bigint,
  userId: bigint,
) => Promise<bigint[] | null>;

export class InventoryAbcReportService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userBranchScope: UserBranchScope,
  ) {}

  async report(context: ActorContext, filters: InventoryAbcReportFilters) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.userBranchScope(tx, context.companyId, context.userId);
      const sums = await tx.inventoryMovementLine.groupBy({
        by: ["inventoryItemId"],
        where: {
          companyId: context.companyId,
          ...(filters.warehouseId ? { fromWarehouseId: filters.warehouseId } : {}),
          ...(scope === null ? {} : { fromWarehouse: { branchId: { in: scope } } }),
          movement: {
            companyId: context.companyId,
            status: "POSTED",
            movementType: { in: ["ISSUE", "ADJUSTMENT_OUT"] },
            movementDate: {
              gte: new Date(`${filters.from}T00:00:00.000Z`),
              lte: new Date(`${filters.to}T00:00:00.000Z`),
            },
          },
        },
        _sum: { quantity: true, totalCostBase: true },
      });

      const items = await tx.inventoryItem.findMany({
        where: { companyId: context.companyId, isActive: true },
        include: itemInclude,
        orderBy: { code: "asc" },
        take: MAX_ABC_REPORT_ITEMS + 1,
      });
      if (items.length > MAX_ABC_REPORT_ITEMS) throw new InventoryAbcReportTooLargeError();
      const itemById = new Map(items.map((item) => [item.id, item]));

      const outbound = sums.flatMap((sum) => {
        const item = itemById.get(sum.inventoryItemId);
        // An inactive item with outbound value still ranks; it is fetched
        // below only when it is missing from the active catalog.
        return item
          ? [{
              item,
              code: item.code,
              outboundQuantity: sum._sum.quantity ?? new Prisma.Decimal(0),
              outboundValue: sum._sum.totalCostBase ?? new Prisma.Decimal(0),
            }]
          : [];
      });
      const missingIds = sums
        .map((sum) => sum.inventoryItemId)
        .filter((id) => !itemById.has(id));
      if (missingIds.length > 0) {
        const inactive = await tx.inventoryItem.findMany({
          where: { companyId: context.companyId, id: { in: missingIds } },
          include: itemInclude,
        });
        const sumById = new Map(sums.map((sum) => [sum.inventoryItemId, sum]));
        for (const item of inactive) {
          const sum = sumById.get(item.id)!;
          outbound.push({
            item,
            code: item.code,
            outboundQuantity: sum._sum.quantity ?? new Prisma.Decimal(0),
            outboundValue: sum._sum.totalCostBase ?? new Prisma.Decimal(0),
          });
        }
      }

      const { rows, totalOutboundValue } = classifyAbc(outbound, filters.aPercent, filters.bPercent);
      const rankedIds = new Set(rows.map((row) => row.item.id));
      const byClassification = (["A", "B", "C"] as AbcClassification[]).map((classification) => {
        const inClass = rows.filter((row) => row.classification === classification);
        return {
          classification,
          itemCount: inClass.length,
          outboundValue: inClass
            .reduce((sum, row) => sum.plus(row.outboundValue), new Prisma.Decimal(0))
            .toFixed(4),
        };
      });

      return {
        from: filters.from,
        to: filters.to,
        aPercent: filters.aPercent,
        bPercent: filters.bPercent,
        generatedAt: new Date().toISOString(),
        rows: rows.map((row) => ({
          rank: row.rank,
          inventoryItem: itemJson(row.item),
          outboundQuantity: new Prisma.Decimal(row.outboundQuantity).toFixed(6),
          outboundValue: new Prisma.Decimal(row.outboundValue).toFixed(4),
          sharePercent: row.sharePercent.toFixed(4),
          cumulativePercent: row.cumulativePercent.toFixed(4),
          classification: row.classification,
        })),
        noMovement: items.filter((item) => !rankedIds.has(item.id)).map(itemJson),
        totals: {
          totalOutboundValue: totalOutboundValue.toFixed(4),
          byClassification,
        },
      };
    });
  }
}

export type InventoryAbcReport = Awaited<ReturnType<InventoryAbcReportService["report"]>>;

import { Prisma, type PrismaClient } from "@prisma/client";
import {
  assertBranchAccess,
  BranchReferenceError,
  userBranchScope,
} from "../../branches/branch-reference.js";
import type { ActorContext } from "../../platform/actor-context.js";
import {
  buildStockCard,
  MAX_STOCK_CARD_ROWS,
  type StockCardLine,
  type StockCardWarehouseRef,
} from "./stock-card-calculator.js";

// ADR-100: a read-only stock card for one item, derived entirely from
// inventory_movement_lines of posted movements. A reversed movement and its
// reversal both appear, so the running balance stays true. Nothing here
// writes a journal, a movement, or a balance.

export type StockCardErrorReason =
  | "NOT_FOUND"
  | "BRANCH_ACCESS_DENIED"
  | "INVALID_DATE_RANGE"
  | "REPORT_TOO_LARGE";

export class StockCardError extends Error {
  constructor(public readonly reason: StockCardErrorReason) {
    super(reason);
  }
}

const warehouseRef = (warehouse: {
  id: bigint;
  code: string;
  nameAr: string;
  nameEn: string | null;
}): StockCardWarehouseRef => ({
  id: warehouse.id.toString(),
  code: warehouse.code,
  nameAr: warehouse.nameAr,
  nameEn: warehouse.nameEn,
});

const dateDay = (value: Date) => value.toISOString().slice(0, 10);

export class InventoryStockCardService {
  constructor(private readonly prisma: PrismaClient) {}

  async stockCard(
    context: ActorContext,
    input: {
      inventoryItemId: bigint;
      warehouseId?: bigint | undefined;
      from: Date;
      to: Date;
    },
  ) {
    if (Number.isNaN(input.from.getTime()) || Number.isNaN(input.to.getTime())
      || input.from > input.to) {
      throw new StockCardError("INVALID_DATE_RANGE");
    }
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.findFirst({
        where: { id: input.inventoryItemId, companyId: context.companyId },
        select: {
          id: true,
          code: true,
          nameAr: true,
          nameEn: true,
          unitOfMeasure: {
            select: { id: true, code: true, nameAr: true, nameEn: true, decimalPlaces: true },
          },
          barcodes: {
            where: { isPrimary: true, isActive: true },
            select: { value: true },
            take: 1,
          },
        },
      });
      if (!item) throw new StockCardError("NOT_FOUND");

      // ADR-035: the same warehouse branch scope the reorder levels and bin
      // locations apply. An explicit warehouse outside the scope is refused;
      // without one, only in-scope warehouses contribute faces.
      let warehouse: StockCardWarehouseRef | null = null;
      let scopeIds: bigint[];
      if (input.warehouseId) {
        const found = await tx.warehouse.findFirst({
          where: { id: input.warehouseId, companyId: context.companyId },
          select: { id: true, code: true, nameAr: true, nameEn: true, branchId: true },
        });
        if (!found) throw new StockCardError("NOT_FOUND");
        try {
          await assertBranchAccess(tx, context.companyId, context.userId, found.branchId);
        } catch (error) {
          if (error instanceof BranchReferenceError) {
            throw new StockCardError("BRANCH_ACCESS_DENIED");
          }
          throw error;
        }
        warehouse = warehouseRef(found);
        scopeIds = [found.id];
      } else {
        const scope = await userBranchScope(tx, context.companyId, context.userId);
        const warehouses = await tx.warehouse.findMany({
          where: {
            companyId: context.companyId,
            ...(scope === null ? {} : { branchId: { in: scope } }),
          },
          select: { id: true },
        });
        scopeIds = warehouses.map((row) => row.id);
      }
      const inScope = new Set(scopeIds.map((id) => id.toString()));

      const lineWhere = (
        movementDate: Prisma.DateTimeFilter,
      ): Prisma.InventoryMovementLineWhereInput => ({
        companyId: context.companyId,
        inventoryItemId: item.id,
        OR: [
          { fromWarehouseId: { in: scopeIds } },
          { toWarehouseId: { in: scopeIds } },
        ],
        movement: {
          companyId: context.companyId,
          status: { in: ["POSTED", "REVERSED"] },
          movementDate,
        },
      });

      // Opening balance at `from`: every in-scope face before the range,
      // aggregated per direction so history length costs two sums.
      const [inBefore, outBefore] = await Promise.all([
        tx.inventoryMovementLine.aggregate({
          where: {
            ...lineWhere({ lt: input.from }),
            toWarehouseId: { in: scopeIds },
          },
          _sum: { quantity: true, totalCostBase: true },
        }),
        tx.inventoryMovementLine.aggregate({
          where: {
            ...lineWhere({ lt: input.from }),
            fromWarehouseId: { in: scopeIds },
          },
          _sum: { quantity: true, totalCostBase: true },
        }),
      ]);
      const openingQuantity = (inBefore._sum.quantity ?? new Prisma.Decimal(0))
        .minus(outBefore._sum.quantity ?? new Prisma.Decimal(0));
      const openingValueBase = (inBefore._sum.totalCostBase ?? new Prisma.Decimal(0))
        .minus(outBefore._sum.totalCostBase ?? new Prisma.Decimal(0));

      const rangeWhere = lineWhere({ gte: input.from, lte: input.to });
      const lineCount = await tx.inventoryMovementLine.count({ where: rangeWhere });
      if (lineCount > MAX_STOCK_CARD_ROWS) throw new StockCardError("REPORT_TOO_LARGE");
      const lines = await tx.inventoryMovementLine.findMany({
        where: rangeWhere,
        select: {
          quantity: true,
          unitCostBase: true,
          totalCostBase: true,
          isCostInitialized: true,
          fromWarehouse: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          toWarehouse: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          movement: {
            select: {
              id: true,
              movementNumber: true,
              movementType: true,
              status: true,
              sourceType: true,
              sourceDocumentNumberSnapshot: true,
              movementDate: true,
            },
          },
        },
        orderBy: [
          { movement: { movementDate: "asc" } },
          { movementId: "asc" },
          { lineNumber: "asc" },
          { id: "asc" },
        ],
      });
      const cardLines: StockCardLine[] = lines.map((line) => ({
        movementId: line.movement.id.toString(),
        movementNumber: line.movement.movementNumber,
        movementType: line.movement.movementType,
        status: line.movement.status,
        sourceType: line.movement.sourceType,
        sourceDocumentNumber: line.movement.sourceDocumentNumberSnapshot,
        date: dateDay(line.movement.movementDate),
        fromWarehouse: line.fromWarehouse ? warehouseRef(line.fromWarehouse) : null,
        toWarehouse: line.toWarehouse ? warehouseRef(line.toWarehouse) : null,
        quantity: line.quantity,
        unitCostBase: line.unitCostBase,
        totalCostBase: line.totalCostBase,
        isCostInitialized: line.isCostInitialized,
      }));
      const card = buildStockCard({
        openingQuantity,
        openingValueBase,
        lines: cardLines,
        inScopeWarehouseIds: inScope,
      });
      if (card.rows.length > MAX_STOCK_CARD_ROWS) {
        throw new StockCardError("REPORT_TOO_LARGE");
      }
      return {
        inventoryItem: {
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
        },
        warehouse,
        from: dateDay(input.from),
        to: dateDay(input.to),
        ...card,
      };
    });
  }
}

export type InventoryStockCard = Awaited<
  ReturnType<InventoryStockCardService["stockCard"]>
>;

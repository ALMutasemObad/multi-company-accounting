import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import {
  assertBranchAccess,
  BranchReferenceError,
  userBranchScope,
} from "../../branches/branch-reference.js";
import { TransactionExecutor } from "../../platform/transaction-executor.js";
import type { ActorContext } from "../../platform/actor-context.js";
import {
  evaluateReorderLevel,
  MAX_REORDER_REPORT_ROWS,
} from "./reorder-level-calculator.js";

// ADR-062: minimum and optional reorder quantity per item per warehouse,
// plus the below-minimum report. Planning data only: nothing here creates a
// purchase order, a notification, a stock movement, or a journal entry.

export type ReorderLevelErrorReason =
  | "NOT_FOUND"
  | "WAREHOUSE_INACTIVE"
  | "ITEM_INACTIVE"
  | "BRANCH_ACCESS_DENIED"
  | "REPORT_TOO_LARGE";

export class ReorderLevelError extends Error {
  constructor(public readonly reason: ReorderLevelErrorReason) {
    super(reason);
  }
}

const levelInclude = {
  warehouse: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  inventoryItem: {
    select: {
      id: true,
      code: true,
      nameAr: true,
      nameEn: true,
      unitOfMeasure: { select: { id: true, code: true, nameAr: true, nameEn: true, decimalPlaces: true } },
      barcodes: {
        where: { isPrimary: true, isActive: true },
        select: { value: true },
        take: 1,
      },
    },
  },
} satisfies Prisma.InventoryReorderLevelInclude;

type LevelRow = Prisma.InventoryReorderLevelGetPayload<{ include: typeof levelInclude }>;

const quantity = (value: Prisma.Decimal) => value.toFixed(6);

function warehouseJson(warehouse: LevelRow["warehouse"]) {
  return {
    id: warehouse.id.toString(),
    code: warehouse.code,
    nameAr: warehouse.nameAr,
    nameEn: warehouse.nameEn,
  };
}

function itemJson(item: LevelRow["inventoryItem"]) {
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

export type ReorderReportRow = ReturnType<typeof reportRowJson>;

function reportRowJson(level: LevelRow, onHand: Prisma.Decimal) {
  const evaluation = evaluateReorderLevel({
    onHand,
    minimumQuantity: level.minimumQuantity,
    reorderQuantity: level.reorderQuantity,
  });
  return {
    warehouse: warehouseJson(level.warehouse),
    inventoryItem: itemJson(level.inventoryItem),
    onHand: quantity(onHand),
    minimumQuantity: quantity(level.minimumQuantity),
    reorderQuantity: level.reorderQuantity === null ? null : quantity(level.reorderQuantity),
    shortageQuantity: quantity(evaluation.shortageQuantity),
    suggestedQuantity: quantity(evaluation.suggestedQuantity),
  };
}

export class InventoryReorderLevelService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  static levelJson(level: LevelRow) {
    return {
      id: level.id.toString(),
      warehouse: warehouseJson(level.warehouse),
      inventoryItem: itemJson(level.inventoryItem),
      minimumQuantity: quantity(level.minimumQuantity),
      reorderQuantity: level.reorderQuantity === null ? null : quantity(level.reorderQuantity),
      version: level.version,
      createdAt: level.createdAt.toISOString(),
      updatedAt: level.updatedAt.toISOString(),
    };
  }

  // ADR-035: a branch-limited user sees only their branches' warehouses,
  // the same scope the balances list applies through company and warehouse,
  // narrowed by the warehouse's branch.
  private async scopedWhere(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: { warehouseId?: bigint | undefined; inventoryItemId?: bigint | undefined; search?: string | undefined },
  ): Promise<Prisma.InventoryReorderLevelWhereInput> {
    const scope = await userBranchScope(tx, context.companyId, context.userId);
    return {
      companyId: context.companyId,
      ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
      ...(input.inventoryItemId ? { inventoryItemId: input.inventoryItemId } : {}),
      ...(scope === null ? {} : { warehouse: { branchId: { in: scope } } }),
      ...(input.search
        ? {
            OR: [
              { warehouse: { code: { contains: input.search } } },
              { warehouse: { nameAr: { contains: input.search } } },
              { warehouse: { nameEn: { contains: input.search } } },
              { inventoryItem: { code: { contains: input.search } } },
              { inventoryItem: { barcodes: { some: { value: { contains: input.search }, isActive: true } } } },
              { inventoryItem: { nameAr: { contains: input.search } } },
              { inventoryItem: { nameEn: { contains: input.search } } },
            ],
          }
        : {}),
    };
  }

  listLevels(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      search?: string | undefined;
      warehouseId?: bigint | undefined;
      inventoryItemId?: bigint | undefined;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const where = await this.scopedWhere(tx, context, input);
      return {
        data: await tx.inventoryReorderLevel.findMany({
          where,
          include: levelInclude,
          orderBy: [{ warehouse: { code: "asc" } }, { inventoryItem: { code: "asc" } }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        total: await tx.inventoryReorderLevel.count({ where }),
      };
    });
  }

  private async requireWarehouseAndItem(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    warehouseId: bigint,
    inventoryItemId: bigint,
  ) {
    const warehouse = await tx.warehouse.findFirst({
      where: { id: warehouseId, companyId: context.companyId },
      select: { id: true, isActive: true, branchId: true },
    });
    if (!warehouse) throw new ReorderLevelError("NOT_FOUND");
    try {
      await assertBranchAccess(tx, context.companyId, context.userId, warehouse.branchId);
    } catch (error) {
      if (error instanceof BranchReferenceError) throw new ReorderLevelError("BRANCH_ACCESS_DENIED");
      throw error;
    }
    if (!warehouse.isActive) throw new ReorderLevelError("WAREHOUSE_INACTIVE");
    const item = await tx.inventoryItem.findFirst({
      where: { id: inventoryItemId, companyId: context.companyId },
      select: { id: true, isActive: true },
    });
    if (!item) throw new ReorderLevelError("NOT_FOUND");
    if (!item.isActive) throw new ReorderLevelError("ITEM_INACTIVE");
  }

  setLevel(
    context: ActorContext,
    warehouseId: bigint,
    inventoryItemId: bigint,
    input: { minimumQuantity: string; reorderQuantity?: string | null | undefined },
  ) {
    const minimumQuantity = new Prisma.Decimal(input.minimumQuantity);
    const reorderQuantity = input.reorderQuantity == null
      ? null
      : new Prisma.Decimal(input.reorderQuantity);
    return this.transactions.execute(
      { operation: "SET_INVENTORY_REORDER_LEVEL", companyId: context.companyId },
      async (tx) => {
        await this.requireWarehouseAndItem(tx, context, warehouseId, inventoryItemId);
        const key = {
          companyId_warehouseId_inventoryItemId: {
            companyId: context.companyId,
            warehouseId,
            inventoryItemId,
          },
        };
        const existing = await tx.inventoryReorderLevel.findUnique({
          where: key,
          select: { id: true, version: true },
        });
        const level = existing
          ? await tx.inventoryReorderLevel.update({
              where: key,
              data: { minimumQuantity, reorderQuantity, version: { increment: 1 } },
              include: levelInclude,
            })
          : await tx.inventoryReorderLevel.create({
              data: {
                companyId: context.companyId,
                warehouseId,
                inventoryItemId,
                minimumQuantity,
                reorderQuantity,
              },
              include: levelInclude,
            });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "SET_INVENTORY_REORDER_LEVEL",
            entityType: "INVENTORY_REORDER_LEVEL",
            entityId: level.id.toString(),
            details: {
              warehouseId: warehouseId.toString(),
              inventoryItemId: inventoryItemId.toString(),
              minimumQuantity: quantity(minimumQuantity),
              reorderQuantity: reorderQuantity === null ? null : quantity(reorderQuantity),
              created: existing === null,
            },
          },
        });
        return level;
      },
    );
  }

  clearLevel(context: ActorContext, warehouseId: bigint, inventoryItemId: bigint) {
    return this.transactions.execute(
      { operation: "CLEAR_INVENTORY_REORDER_LEVEL", companyId: context.companyId },
      async (tx) => {
        const warehouse = await tx.warehouse.findFirst({
          where: { id: warehouseId, companyId: context.companyId },
          select: { branchId: true },
        });
        if (!warehouse) throw new ReorderLevelError("NOT_FOUND");
        try {
          await assertBranchAccess(tx, context.companyId, context.userId, warehouse.branchId);
        } catch (error) {
          if (error instanceof BranchReferenceError) throw new ReorderLevelError("BRANCH_ACCESS_DENIED");
          throw error;
        }
        const level = await tx.inventoryReorderLevel.findUnique({
          where: {
            companyId_warehouseId_inventoryItemId: {
              companyId: context.companyId,
              warehouseId,
              inventoryItemId,
            },
          },
          select: { id: true, minimumQuantity: true, reorderQuantity: true },
        });
        if (!level) throw new ReorderLevelError("NOT_FOUND");
        await tx.inventoryReorderLevel.deleteMany({
          where: { id: level.id, companyId: context.companyId },
        });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "CLEAR_INVENTORY_REORDER_LEVEL",
            entityType: "INVENTORY_REORDER_LEVEL",
            entityId: level.id.toString(),
            details: {
              warehouseId: warehouseId.toString(),
              inventoryItemId: inventoryItemId.toString(),
              minimumQuantity: quantity(level.minimumQuantity),
              reorderQuantity: level.reorderQuantity === null ? null : quantity(level.reorderQuantity),
            },
          },
        });
      },
    );
  }

  async belowMinimumReport(
    context: ActorContext,
    input: { warehouseId?: bigint | undefined; search?: string | undefined },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const where = await this.scopedWhere(tx, context, input);
      const reportWhere: Prisma.InventoryReorderLevelWhereInput = {
        ...where,
        warehouse: {
          ...(where.warehouse as Prisma.WarehouseWhereInput | undefined),
          isActive: true,
        },
        inventoryItem: { isActive: true },
      };
      // Scan levels in pages so the 5,000-row cap applies to report rows,
      // not to how many levels the company has configured.
      const rows: ReorderReportRow[] = [];
      const pageSize = 1_000;
      for (let skip = 0; ; skip += pageSize) {
        const levels = await tx.inventoryReorderLevel.findMany({
          where: reportWhere,
          include: levelInclude,
          orderBy: [{ warehouse: { code: "asc" } }, { inventoryItem: { code: "asc" } }, { id: "asc" }],
          skip,
          take: pageSize,
        });
        if (levels.length === 0) break;
        const balances = await tx.inventoryBalance.findMany({
          where: {
            companyId: context.companyId,
            OR: levels.map((level) => ({
              warehouseId: level.warehouseId,
              inventoryItemId: level.inventoryItemId,
            })),
          },
          select: { warehouseId: true, inventoryItemId: true, onHand: true },
        });
        const onHandByPair = new Map(
          balances.map((balance) => [`${balance.warehouseId}:${balance.inventoryItemId}`, balance.onHand]),
        );
        for (const level of levels) {
          const onHand = onHandByPair.get(`${level.warehouseId}:${level.inventoryItemId}`)
            ?? new Prisma.Decimal(0);
          if (!evaluateReorderLevel({
            onHand,
            minimumQuantity: level.minimumQuantity,
            reorderQuantity: level.reorderQuantity,
          }).belowMinimum) continue;
          rows.push(reportRowJson(level, onHand));
          if (rows.length > MAX_REORDER_REPORT_ROWS) throw new ReorderLevelError("REPORT_TOO_LARGE");
        }
        if (levels.length < pageSize) break;
      }
      return {
        generatedAt: new Date().toISOString(),
        basis: "CURRENT_BALANCE" as const,
        rows,
        totals: {
          rowCount: rows.length,
          warehouseCount: new Set(rows.map((row) => row.warehouse.id)).size,
        },
      };
    });
  }
}

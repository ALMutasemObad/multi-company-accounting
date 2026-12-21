import type { Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import {
  assertBranchAccess,
  BranchReferenceError,
  userBranchScope,
} from "../../branches/branch-reference.js";
import { TransactionExecutor } from "../../platform/transaction-executor.js";
import type { ActorContext } from "../../platform/actor-context.js";
import {
  normalizeBinLocation,
  type BinLocationInput,
} from "./bin-location-rules.js";

// ADR-063: an item's default bin location and shelf per warehouse. Master
// data only: nothing here creates a stock movement, a balance change, or a
// journal entry. New stock-count lines snapshot it; existing lines keep
// the snapshot they already took.

export type BinLocationErrorReason =
  | "NOT_FOUND"
  | "WAREHOUSE_INACTIVE"
  | "ITEM_INACTIVE"
  | "BRANCH_ACCESS_DENIED"
  | "INVALID_BIN_LOCATION";

export class BinLocationError extends Error {
  constructor(public readonly reason: BinLocationErrorReason) {
    super(reason);
  }
}

const binLocationInclude = {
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
} satisfies Prisma.InventoryBinLocationInclude;

type BinLocationRow = Prisma.InventoryBinLocationGetPayload<{ include: typeof binLocationInclude }>;

export type BulkBinLocationRow = BinLocationInput & {
  warehouseId: bigint;
  inventoryItemId: bigint;
};

export class InventoryBinLocationService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  static binLocationJson(row: BinLocationRow) {
    return {
      id: row.id.toString(),
      warehouse: {
        id: row.warehouse.id.toString(),
        code: row.warehouse.code,
        nameAr: row.warehouse.nameAr,
        nameEn: row.warehouse.nameEn,
      },
      inventoryItem: {
        id: row.inventoryItem.id.toString(),
        code: row.inventoryItem.code,
        primaryBarcode: row.inventoryItem.barcodes[0]?.value ?? null,
        nameAr: row.inventoryItem.nameAr,
        nameEn: row.inventoryItem.nameEn,
        unitOfMeasure: {
          id: row.inventoryItem.unitOfMeasure.id.toString(),
          code: row.inventoryItem.unitOfMeasure.code,
          nameAr: row.inventoryItem.unitOfMeasure.nameAr,
          nameEn: row.inventoryItem.unitOfMeasure.nameEn,
          decimalPlaces: row.inventoryItem.unitOfMeasure.decimalPlaces,
        },
      },
      location: row.location,
      shelf: row.shelf,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ADR-035: a branch-limited user sees only their branches' warehouses.
  private async scopedWhere(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: { warehouseId?: bigint | undefined; inventoryItemId?: bigint | undefined; search?: string | undefined },
  ): Promise<Prisma.InventoryBinLocationWhereInput> {
    const scope = await userBranchScope(tx, context.companyId, context.userId);
    return {
      companyId: context.companyId,
      ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
      ...(input.inventoryItemId ? { inventoryItemId: input.inventoryItemId } : {}),
      ...(scope === null ? {} : { warehouse: { branchId: { in: scope } } }),
      ...(input.search
        ? {
            OR: [
              { location: { contains: input.search } },
              { shelf: { contains: input.search } },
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

  listBinLocations(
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
        data: await tx.inventoryBinLocation.findMany({
          where,
          include: binLocationInclude,
          orderBy: [
            { warehouse: { code: "asc" } },
            { location: { sort: "asc", nulls: "last" } },
            { shelf: { sort: "asc", nulls: "last" } },
            { inventoryItem: { code: "asc" } },
            { id: "asc" },
          ],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        total: await tx.inventoryBinLocation.count({ where }),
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
    if (!warehouse) throw new BinLocationError("NOT_FOUND");
    try {
      await assertBranchAccess(tx, context.companyId, context.userId, warehouse.branchId);
    } catch (error) {
      if (error instanceof BranchReferenceError) throw new BinLocationError("BRANCH_ACCESS_DENIED");
      throw error;
    }
    if (!warehouse.isActive) throw new BinLocationError("WAREHOUSE_INACTIVE");
    const item = await tx.inventoryItem.findFirst({
      where: { id: inventoryItemId, companyId: context.companyId },
      select: { id: true, isActive: true },
    });
    if (!item) throw new BinLocationError("NOT_FOUND");
    if (!item.isActive) throw new BinLocationError("ITEM_INACTIVE");
  }

  async setBinLocation(
    context: ActorContext,
    warehouseId: bigint,
    inventoryItemId: bigint,
    input: BinLocationInput,
  ) {
    const normalized = normalizeBinLocation(input);
    if (!normalized) throw new BinLocationError("INVALID_BIN_LOCATION");
    return this.transactions.execute(
      { operation: "SET_INVENTORY_BIN_LOCATION", companyId: context.companyId },
      async (tx) => {
        await this.requireWarehouseAndItem(tx, context, warehouseId, inventoryItemId);
        const key = {
          companyId_warehouseId_inventoryItemId: {
            companyId: context.companyId,
            warehouseId,
            inventoryItemId,
          },
        };
        const existing = await tx.inventoryBinLocation.findUnique({
          where: key,
          select: { id: true },
        });
        const row = existing
          ? await tx.inventoryBinLocation.update({
              where: key,
              data: { ...normalized, version: { increment: 1 } },
              include: binLocationInclude,
            })
          : await tx.inventoryBinLocation.create({
              data: {
                companyId: context.companyId,
                warehouseId,
                inventoryItemId,
                ...normalized,
              },
              include: binLocationInclude,
            });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "SET_INVENTORY_BIN_LOCATION",
            entityType: "INVENTORY_BIN_LOCATION",
            entityId: row.id.toString(),
            details: {
              warehouseId: warehouseId.toString(),
              inventoryItemId: inventoryItemId.toString(),
              location: normalized.location,
              shelf: normalized.shelf,
              created: existing === null,
            },
          },
        });
        return row;
      },
    );
  }

  /**
   * ADR-063: each row is set in its own transaction and reported on its
   * own, so one bad row never rolls back the rows that succeeded. Rows
   * apply in request order; a repeated warehouse/item pair keeps the last
   * value. Unexpected failures still abort the request.
   */
  async bulkSetBinLocations(context: ActorContext, rows: BulkBinLocationRow[]) {
    const results = [];
    for (const [index, row] of rows.entries()) {
      try {
        const saved = await this.setBinLocation(context, row.warehouseId, row.inventoryItemId, row);
        results.push({
          index,
          warehouseId: row.warehouseId.toString(),
          inventoryItemId: row.inventoryItemId.toString(),
          status: "SET" as const,
          binLocation: InventoryBinLocationService.binLocationJson(saved),
          reason: null,
        });
      } catch (error) {
        if (!(error instanceof BinLocationError)) throw error;
        results.push({
          index,
          warehouseId: row.warehouseId.toString(),
          inventoryItemId: row.inventoryItemId.toString(),
          status: "ERROR" as const,
          binLocation: null,
          reason: error.reason,
        });
      }
    }
    const succeeded = results.filter((result) => result.status === "SET").length;
    return {
      results,
      totals: { total: results.length, succeeded, failed: results.length - succeeded },
    };
  }

  clearBinLocation(context: ActorContext, warehouseId: bigint, inventoryItemId: bigint) {
    return this.transactions.execute(
      { operation: "CLEAR_INVENTORY_BIN_LOCATION", companyId: context.companyId },
      async (tx) => {
        const warehouse = await tx.warehouse.findFirst({
          where: { id: warehouseId, companyId: context.companyId },
          select: { branchId: true },
        });
        if (!warehouse) throw new BinLocationError("NOT_FOUND");
        try {
          await assertBranchAccess(tx, context.companyId, context.userId, warehouse.branchId);
        } catch (error) {
          if (error instanceof BranchReferenceError) throw new BinLocationError("BRANCH_ACCESS_DENIED");
          throw error;
        }
        const row = await tx.inventoryBinLocation.findUnique({
          where: {
            companyId_warehouseId_inventoryItemId: {
              companyId: context.companyId,
              warehouseId,
              inventoryItemId,
            },
          },
          select: { id: true, location: true, shelf: true },
        });
        if (!row) throw new BinLocationError("NOT_FOUND");
        await tx.inventoryBinLocation.deleteMany({
          where: { id: row.id, companyId: context.companyId },
        });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "CLEAR_INVENTORY_BIN_LOCATION",
            entityType: "INVENTORY_BIN_LOCATION",
            entityId: row.id.toString(),
            details: {
              warehouseId: warehouseId.toString(),
              inventoryItemId: inventoryItemId.toString(),
              location: row.location,
              shelf: row.shelf,
            },
          },
        });
      },
    );
  }
}

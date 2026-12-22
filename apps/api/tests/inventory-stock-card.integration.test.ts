import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import {
  InventoryStockCardService,
  StockCardError,
} from "../src/inventory/stock-card/stock-card-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("inventory stock card (ADR-100) with MariaDB", () => {
  let companyId: bigint, userId: bigint, unitId: bigint, itemId: bigint;
  let warehouseId: bigint, branchWarehouseId: bigint, branchId: bigint;
  let service: InventoryStockCardService;
  const context = () => ({ companyId, userId });
  const range = {
    from: new Date("2026-02-01T00:00:00.000Z"),
    to: new Date("2026-02-28T00:00:00.000Z"),
  };

  async function clean() {
    const items = await prisma!.inventoryItem.findMany({
      where: { companyId, code: { startsWith: "IT-ISC-" } },
      select: { id: true },
    });
    const itemIds = items.map((item) => item.id);
    const movements = await prisma!.inventoryMovement.findMany({
      where: { companyId, movementNumber: { startsWith: "IT-ISC-" } },
      select: { id: true },
    });
    const movementIds = movements.map((movement) => movement.id);
    await prisma!.inventoryMovementLine.deleteMany({
      where: { companyId, OR: [{ inventoryItemId: { in: itemIds } }, { movementId: { in: movementIds } }] },
    });
    await prisma!.inventoryMovement.deleteMany({ where: { companyId, id: { in: movementIds } } });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, id: { in: itemIds } } });
    await prisma!.warehouse.deleteMany({
      where: { companyId, code: { startsWith: "IT-ISC-" } },
    });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-ISC-" } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-ISC-U" } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({
      where: { emailNormalized: "admin@mcap.local" },
    })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({
      where: { userId, isActive: true },
    })).companyId;
    await clean();
    unitId = (await prisma!.unitOfMeasure.create({
      data: { companyId, code: "IT-ISC-U", nameAr: "حبة بطاقة الصنف" },
    })).id;
    branchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-ISC-B1", nameAr: "فرع بطاقة الصنف" },
    })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-ISC-W1", nameAr: "مستودع بطاقة الصنف" },
    })).id;
    branchWarehouseId = (await prisma!.warehouse.create({
      data: { companyId, branchId, code: "IT-ISC-W2", nameAr: "مستودع فرع بطاقة الصنف" },
    })).id;
    itemId = (await prisma!.inventoryItem.create({
      data: { companyId, unitOfMeasureId: unitId, code: "IT-ISC-ITEM", nameAr: "صنف بطاقة الصنف" },
    })).id;

    const movement = async (input: {
      number: string;
      type: "RECEIPT" | "ISSUE" | "TRANSFER";
      date: string;
      status?: "POSTED" | "REVERSED";
      fromWarehouseId?: bigint;
      toWarehouseId?: bigint;
      quantity: string;
      unitCostBase: string;
      totalCostBase: string;
      sourceType?: "PURCHASE_INVOICE";
      sourceDocumentNumber?: string;
    }) => {
      const created = await prisma!.inventoryMovement.create({
        data: {
          companyId,
          movementNumber: input.number,
          movementType: input.type,
          movementDate: new Date(`${input.date}T00:00:00.000Z`),
          description: "حركة بطاقة صنف للاختبار",
          status: input.status ?? "POSTED",
          // The source columns are all set or all null (CHECK constraint).
          sourceType: input.sourceType ?? null,
          sourceId: input.sourceType ? 990_001n : null,
          sourceEvent: input.sourceType ? "POST" : null,
          sourceDocumentNumberSnapshot: input.sourceDocumentNumber ?? null,
          createdById: userId,
        },
      });
      await prisma!.inventoryMovementLine.create({
        data: {
          companyId,
          movementId: created.id,
          lineNumber: 1,
          inventoryItemId: itemId,
          fromWarehouseId: input.fromWarehouseId ?? null,
          toWarehouseId: input.toWarehouseId ?? null,
          quantity: input.quantity,
          unitCostBase: input.unitCostBase,
          totalCostBase: input.totalCostBase,
          isCostInitialized: true,
          inventoryItemCodeSnapshot: "IT-ISC-ITEM",
          inventoryItemNameSnapshot: "صنف بطاقة الصنف",
          unitOfMeasureCodeSnapshot: "IT-ISC-U",
        },
      });
    };
    await movement({
      number: "IT-ISC-M1", type: "RECEIPT", date: "2026-01-05",
      toWarehouseId: warehouseId, quantity: "10", unitCostBase: "2", totalCostBase: "20",
      sourceType: "PURCHASE_INVOICE", sourceDocumentNumber: "PI-IT-ISC",
    });
    await movement({
      number: "IT-ISC-M2", type: "ISSUE", date: "2026-02-01",
      fromWarehouseId: warehouseId, quantity: "3", unitCostBase: "2", totalCostBase: "6",
    });
    await movement({
      number: "IT-ISC-M3", type: "TRANSFER", date: "2026-02-10",
      fromWarehouseId: warehouseId, toWarehouseId: branchWarehouseId,
      quantity: "2", unitCostBase: "2", totalCostBase: "4",
    });
    await movement({
      number: "IT-ISC-M4", type: "RECEIPT", date: "2026-02-15", status: "REVERSED",
      toWarehouseId: warehouseId, quantity: "5", unitCostBase: "3", totalCostBase: "15",
    });
    await movement({
      number: "IT-ISC-M5", type: "ISSUE", date: "2026-02-16",
      fromWarehouseId: warehouseId, quantity: "5", unitCostBase: "3", totalCostBase: "15",
    });
    service = new InventoryStockCardService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("builds opening, rows and closing across all warehouses, transfer as two rows", async () => {
    const card = await service.stockCard(context(), { inventoryItemId: itemId, ...range });
    expect(card.warehouse).toBeNull();
    expect(card.inventoryItem.code).toBe("IT-ISC-ITEM");
    expect(card.opening).toEqual({ quantity: "10.000000", valueBase: "20.0000" });
    expect(card.rows.map((row) => [
      row.movementNumber, row.direction, row.warehouse.code, row.runningQuantity, row.runningValueBase,
    ])).toEqual([
      ["IT-ISC-M2", "OUT", "IT-ISC-W1", "7.000000", "14.0000"],
      ["IT-ISC-M3", "OUT", "IT-ISC-W1", "5.000000", "10.0000"],
      ["IT-ISC-M3", "IN", "IT-ISC-W2", "7.000000", "14.0000"],
      ["IT-ISC-M4", "IN", "IT-ISC-W1", "12.000000", "29.0000"],
      ["IT-ISC-M5", "OUT", "IT-ISC-W1", "7.000000", "14.0000"],
    ]);
    expect(card.rows[3]).toMatchObject({ status: "REVERSED", quantityIn: "5.000000", valueBase: "15.0000" });
    expect(card.closing).toEqual({ quantity: "7.000000", valueBase: "14.0000" });
    expect(card.totals).toEqual({
      rowCount: 5,
      quantityIn: "7.000000",
      quantityOut: "10.000000",
      valueInBase: "19.0000",
      valueOutBase: "25.0000",
    });
  });

  it("shows one warehouse face only when a warehouse is chosen", async () => {
    const card = await service.stockCard(context(), {
      inventoryItemId: itemId,
      warehouseId,
      ...range,
    });
    expect(card.warehouse?.code).toBe("IT-ISC-W1");
    expect(card.opening).toEqual({ quantity: "10.000000", valueBase: "20.0000" });
    expect(card.rows.map((row) => row.movementNumber))
      .toEqual(["IT-ISC-M2", "IT-ISC-M3", "IT-ISC-M4", "IT-ISC-M5"]);
    expect(card.closing).toEqual({ quantity: "5.000000", valueBase: "10.0000" });
  });

  it("applies the user's branch scope to warehouses", async () => {
    await prisma!.userBranchAccess.create({ data: { companyId, userId, branchId } });
    try {
      const card = await service.stockCard(context(), { inventoryItemId: itemId, ...range });
      expect(card.opening).toEqual({ quantity: "0.000000", valueBase: "0.0000" });
      expect(card.rows).toHaveLength(1);
      expect(card.rows[0]).toMatchObject({
        movementNumber: "IT-ISC-M3",
        direction: "IN",
        runningQuantity: "2.000000",
      });
      await expect(service.stockCard(context(), {
        inventoryItemId: itemId,
        warehouseId,
        ...range,
      })).rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
      const branchCard = await service.stockCard(context(), {
        inventoryItemId: itemId,
        warehouseId: branchWarehouseId,
        ...range,
      });
      expect(branchCard.closing).toEqual({ quantity: "2.000000", valueBase: "4.0000" });
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    }
  });

  it("refuses a foreign item or warehouse and an inverted range", async () => {
    await expect(service.stockCard(context(), { inventoryItemId: 999_999_999n, ...range }))
      .rejects.toBeInstanceOf(StockCardError);
    await expect(service.stockCard(context(), { inventoryItemId: 999_999_999n, ...range }))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(service.stockCard(context(), {
      inventoryItemId: itemId,
      warehouseId: 999_999_999n,
      ...range,
    })).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(service.stockCard(context(), {
      inventoryItemId: itemId,
      from: range.to,
      to: range.from,
    })).rejects.toMatchObject({ reason: "INVALID_DATE_RANGE" });
  });
});

import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import {
  InventoryMovementError,
  InventoryMovementService,
} from "../src/inventory/inventory-movement-service.js";
import { inventoryMovementsExportXlsx } from "../src/inventory/inventory-movements-export-xlsx.js";

// The movements list export with MariaDB, prefix IT-IME. Three movements:
// an issue with two lines, a receipt, and a later issue. The export takes
// exactly the list's filters, one row per line, audits itself, and refuses
// past 20,000 rows.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("inventory movements export (IT-IME) with MariaDB", () => {
  let companyId: bigint;
  let userId: bigint;
  let unitId: bigint;
  let warehouseId: bigint;
  let otherWarehouseId: bigint;
  const itemIds = new Map<string, bigint>();
  let service: InventoryMovementService;
  const context = () => ({ companyId, userId });
  const auditIds: bigint[] = [];

  async function clean() {
    const movements = await prisma!.inventoryMovement.findMany({
      where: { companyId, movementNumber: { startsWith: "IT-IME-" } },
      select: { id: true },
    });
    await prisma!.inventoryMovementLine.deleteMany({
      where: { companyId, movementId: { in: movements.map((movement) => movement.id) } },
    });
    await prisma!.inventoryMovement.deleteMany({
      where: { companyId, id: { in: movements.map((movement) => movement.id) } },
    });
    if (auditIds.length) {
      await prisma!.auditLog.deleteMany({ where: { companyId, id: { in: auditIds } } });
    }
    await prisma!.inventoryItem.deleteMany({ where: { companyId, code: { startsWith: "IT-IME-" } } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: { startsWith: "IT-IME-" } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-IME-U" } });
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
      data: { companyId, code: "IT-IME-U", nameAr: "حبة تصدير الحركات" },
    })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-IME-W1", nameAr: "مستودع التصدير الأول" },
    })).id;
    otherWarehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-IME-W2", nameAr: "مستودع التصدير الثاني" },
    })).id;
    for (const code of ["A1", "A2"]) {
      const item = await prisma!.inventoryItem.create({
        data: { companyId, unitOfMeasureId: unitId, code: `IT-IME-${code}`, nameAr: `صنف ${code}` },
      });
      itemIds.set(code, item.id);
    }

    const movement = async (input: {
      number: string;
      type: "ISSUE" | "RECEIPT";
      date: string;
      lines: Array<{ item: string; from?: bigint; to?: bigint; quantity: string; totalCostBase: string }>;
    }) => {
      const created = await prisma!.inventoryMovement.create({
        data: {
          companyId,
          movementNumber: input.number,
          movementType: input.type,
          movementDate: new Date(`${input.date}T00:00:00.000Z`),
          description: "حركة اختبار تصدير",
          status: "POSTED",
          createdById: userId,
        },
      });
      await prisma!.inventoryMovementLine.createMany({
        data: input.lines.map((line, index) => ({
          companyId,
          movementId: created.id,
          lineNumber: index + 1,
          inventoryItemId: itemIds.get(line.item)!,
          fromWarehouseId: line.from ?? null,
          toWarehouseId: line.to ?? null,
          quantity: line.quantity,
          unitCostBase: "100",
          totalCostBase: line.totalCostBase,
          isCostInitialized: true,
          inventoryItemCodeSnapshot: `IT-IME-${line.item}`,
          inventoryItemNameSnapshot: `صنف ${line.item}`,
          unitOfMeasureCodeSnapshot: "IT-IME-U",
          fromWarehouseCodeSnapshot: line.from === warehouseId ? "IT-IME-W1" : null,
          fromWarehouseNameSnapshot: line.from === warehouseId ? "مستودع التصدير الأول" : null,
          toWarehouseCodeSnapshot: line.to === otherWarehouseId ? "IT-IME-W2" : null,
          toWarehouseNameSnapshot: line.to === otherWarehouseId ? "مستودع التصدير الثاني" : null,
        })),
      });
      return created.id;
    };

    await movement({
      number: "IT-IME-1", type: "ISSUE", date: "2072-01-10",
      lines: [
        { item: "A1", from: warehouseId, quantity: "8", totalCostBase: "800" },
        { item: "A2", from: warehouseId, quantity: "3", totalCostBase: "150" },
      ],
    });
    await movement({
      number: "IT-IME-2", type: "RECEIPT", date: "2072-01-11",
      lines: [{ item: "A1", to: otherWarehouseId, quantity: "5", totalCostBase: "500" }],
    });
    await movement({
      number: "IT-IME-3", type: "ISSUE", date: "2072-02-01",
      lines: [{ item: "A1", from: warehouseId, quantity: "1", totalCostBase: "100" }],
    });

    service = new InventoryMovementService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  const audits = async () => {
    const rows = await prisma!.auditLog.findMany({
      where: { companyId, action: "INVENTORY_MOVEMENTS_EXPORTED", actorUserId: userId },
      orderBy: { id: "asc" },
    });
    for (const row of rows) if (!auditIds.includes(row.id)) auditIds.push(row.id);
    return rows;
  };

  it("exports one row per line with exactly the list's filters, and audits it", async () => {
    const before = (await audits()).length;
    const rows = await service.exportMovements(context(), { search: "IT-IME-" });
    // The list's order: newest movement first, lines in line order.
    expect(rows.map((row) => [row.movementNumber, row.lineNumber, row.inventoryItemCode])).toEqual([
      ["IT-IME-3", 1, "IT-IME-A1"],
      ["IT-IME-2", 1, "IT-IME-A1"],
      ["IT-IME-1", 1, "IT-IME-A1"],
      ["IT-IME-1", 2, "IT-IME-A2"],
    ]);
    expect(rows[2]).toMatchObject({
      movementDate: "2072-01-10",
      movementType: "ISSUE",
      status: "POSTED",
      fromWarehouseCode: "IT-IME-W1",
      quantity: "8.000000",
      totalCostBase: "800.0000",
    });
    expect(inventoryMovementsExportXlsx(rows).subarray(0, 2).toString()).toBe("PK");

    const issues = await service.exportMovements(context(), { search: "IT-IME-", movementType: "ISSUE" });
    expect(issues.map((row) => row.movementNumber)).toEqual(["IT-IME-3", "IT-IME-1", "IT-IME-1"]);

    const january = await service.exportMovements(context(), {
      search: "IT-IME-", dateFrom: "2072-01-01", dateTo: "2072-01-31",
    });
    expect(january.map((row) => row.movementNumber)).toEqual(["IT-IME-2", "IT-IME-1", "IT-IME-1"]);

    const byWarehouse = await service.exportMovements(context(), { search: "IT-IME-", warehouseId: otherWarehouseId });
    expect(byWarehouse.map((row) => row.movementNumber)).toEqual(["IT-IME-2"]);

    const byItem = await service.exportMovements(context(), {
      search: "IT-IME-", inventoryItemId: itemIds.get("A2"),
    });
    // The movement matches through its A2 line; both of its lines export.
    expect(byItem.map((row) => [row.movementNumber, row.inventoryItemCode])).toEqual([
      ["IT-IME-1", "IT-IME-A1"],
      ["IT-IME-1", "IT-IME-A2"],
    ]);

    const after = await audits();
    expect(after.length).toBe(before + 5);
    expect(after[after.length - 1]!.details).toMatchObject({
      format: "XLSX",
      rowCount: 2,
      filters: { search: "IT-IME-", inventoryItemId: itemIds.get("A2")!.toString() },
    });
  });

  it("refuses an export past 20,000 rows", async () => {
    const created = await prisma!.inventoryMovement.create({
      data: {
        companyId,
        movementNumber: "IT-IME-CAP",
        movementType: "ISSUE",
        movementDate: new Date("2072-03-01T00:00:00.000Z"),
        description: "حركة حد التصدير",
        status: "POSTED",
        createdById: userId,
      },
    });
    await prisma!.inventoryMovementLine.createMany({
      data: Array.from({ length: 20_001 }, (_, index) => ({
        companyId,
        movementId: created.id,
        lineNumber: index + 1,
        inventoryItemId: itemIds.get("A1")!,
        fromWarehouseId: warehouseId,
        quantity: "1",
        unitCostBase: "1",
        totalCostBase: "1",
        isCostInitialized: true,
        inventoryItemCodeSnapshot: "IT-IME-A1",
        inventoryItemNameSnapshot: "صنف A1",
        unitOfMeasureCodeSnapshot: "IT-IME-U",
      })),
    });
    await expect(service.exportMovements(context(), { search: "IT-IME-CAP" }))
      .rejects.toBeInstanceOf(InventoryMovementError);
    await expect(service.exportMovements(context(), { search: "IT-IME-CAP" }))
      .rejects.toMatchObject({ reason: "INVENTORY_MOVEMENTS_EXPORT_TOO_LARGE" });
  }, 60_000);
});

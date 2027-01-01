import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import {
  InventoryReorderLevelService,
  ReorderLevelError,
} from "../src/inventory/reorder-levels/reorder-level-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("inventory reorder levels and below-minimum report (ADR-062) with MariaDB", () => {
  let companyId: bigint, userId: bigint, unitId: bigint;
  let warehouseId: bigint, branchWarehouseId: bigint, branchId: bigint, otherBranchId: bigint;
  let lowItemId: bigint, stockedItemId: bigint, noBalanceItemId: bigint, inactiveItemId: bigint;
  let service: InventoryReorderLevelService;
  const context = () => ({ companyId, userId });

  async function clean() {
    const items = await prisma!.inventoryItem.findMany({
      where: { companyId, code: { startsWith: "IT-IRL-" } },
      select: { id: true },
    });
    const itemIds = items.map((item) => item.id);
    const warehouses = await prisma!.warehouse.findMany({
      where: { companyId, code: { startsWith: "IT-IRL-" } },
      select: { id: true },
    });
    const warehouseIds = warehouses.map((warehouse) => warehouse.id);
    await prisma!.inventoryReorderLevel.deleteMany({
      where: { companyId, OR: [{ inventoryItemId: { in: itemIds } }, { warehouseId: { in: warehouseIds } }] },
    });
    await prisma!.inventoryBalance.deleteMany({
      where: { companyId, OR: [{ inventoryItemId: { in: itemIds } }, { warehouseId: { in: warehouseIds } }] },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId, entityType: "INVENTORY_REORDER_LEVEL" },
    });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, id: { in: itemIds } } });
    await prisma!.warehouse.deleteMany({ where: { companyId, id: { in: warehouseIds } } });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-IRL-" } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-IRL-U" } });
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
      data: { companyId, code: "IT-IRL-U", nameAr: "حبة إعادة الطلب" },
    })).id;
    branchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-IRL-B1", nameAr: "فرع إعادة الطلب" },
    })).id;
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-IRL-B2", nameAr: "فرع آخر لإعادة الطلب" },
    })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-IRL-W1", nameAr: "مستودع إعادة الطلب" },
    })).id;
    branchWarehouseId = (await prisma!.warehouse.create({
      data: { companyId, branchId, code: "IT-IRL-W2", nameAr: "مستودع فرع إعادة الطلب" },
    })).id;
    const item = async (code: string, nameAr: string, isActive = true) =>
      (await prisma!.inventoryItem.create({
        data: { companyId, unitOfMeasureId: unitId, code, nameAr, isActive },
      })).id;
    lowItemId = await item("IT-IRL-LOW", "صنف دون الحد");
    stockedItemId = await item("IT-IRL-OK", "صنف فوق الحد");
    noBalanceItemId = await item("IT-IRL-NONE", "صنف بلا رصيد");
    inactiveItemId = await item("IT-IRL-OFF", "صنف موقوف", false);
    await prisma!.inventoryBalance.createMany({
      data: [
        { companyId, warehouseId, inventoryItemId: lowItemId, onHand: "2.5" },
        { companyId, warehouseId, inventoryItemId: stockedItemId, onHand: "40" },
        { companyId, warehouseId: branchWarehouseId, inventoryItemId: lowItemId, onHand: "1" },
      ],
    });
    service = new InventoryReorderLevelService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("sets, updates and clears a level, auditing each change", async () => {
    const created = await service.setLevel(context(), warehouseId, lowItemId, {
      minimumQuantity: "10",
    });
    expect(created.minimumQuantity.toFixed(6)).toBe("10.000000");
    expect(created.reorderQuantity).toBeNull();
    expect(created.version).toBe(0);

    const updated = await service.setLevel(context(), warehouseId, lowItemId, {
      minimumQuantity: "12",
      reorderQuantity: "50",
    });
    expect(updated.id).toBe(created.id);
    expect(updated.minimumQuantity.toFixed(6)).toBe("12.000000");
    expect(updated.reorderQuantity?.toFixed(6)).toBe("50.000000");
    expect(updated.version).toBe(1);

    const listed = await service.listLevels(context(), {
      page: 1,
      pageSize: 25,
      warehouseId,
      inventoryItemId: lowItemId,
    });
    expect(listed.total).toBe(1);
    expect(InventoryReorderLevelService.levelJson(listed.data[0]!)).toMatchObject({
      minimumQuantity: "12.000000",
      reorderQuantity: "50.000000",
      warehouse: { code: "IT-IRL-W1" },
      inventoryItem: { code: "IT-IRL-LOW" },
    });

    await service.clearLevel(context(), warehouseId, lowItemId);
    await expect(service.clearLevel(context(), warehouseId, lowItemId))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    const audits = await prisma!.auditLog.count({
      where: { companyId, entityType: "INVENTORY_REORDER_LEVEL", entityId: created.id.toString() },
    });
    expect(audits).toBe(3);
  });

  it("rejects inactive or foreign warehouse and item references", async () => {
    await expect(service.setLevel(context(), warehouseId, inactiveItemId, { minimumQuantity: "1" }))
      .rejects.toBeInstanceOf(ReorderLevelError);
    await expect(service.setLevel(context(), warehouseId, inactiveItemId, { minimumQuantity: "1" }))
      .rejects.toMatchObject({ reason: "ITEM_INACTIVE" });
    await expect(service.setLevel(context(), 999_999_999n, lowItemId, { minimumQuantity: "1" }))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("reports items at or below the minimum, including items with no balance row", async () => {
    await service.setLevel(context(), warehouseId, lowItemId, {
      minimumQuantity: "10",
      reorderQuantity: "50",
    });
    await service.setLevel(context(), warehouseId, stockedItemId, { minimumQuantity: "10" });
    await service.setLevel(context(), warehouseId, noBalanceItemId, { minimumQuantity: "3" });
    await service.setLevel(context(), branchWarehouseId, lowItemId, { minimumQuantity: "10" });

    const report = await service.belowMinimumReport(context(), { warehouseId });
    expect(report.basis).toBe("CURRENT_BALANCE");
    expect(report.totals).toEqual({ rowCount: 2, warehouseCount: 1 });
    const byCode = new Map(report.rows.map((row) => [row.inventoryItem.code, row]));
    expect(byCode.get("IT-IRL-LOW")).toMatchObject({
      onHand: "2.500000",
      minimumQuantity: "10.000000",
      reorderQuantity: "50.000000",
      shortageQuantity: "7.500000",
      suggestedQuantity: "50.000000",
    });
    expect(byCode.get("IT-IRL-NONE")).toMatchObject({
      onHand: "0.000000",
      shortageQuantity: "3.000000",
      suggestedQuantity: "3.000000",
    });
    expect(byCode.has("IT-IRL-OK")).toBe(false);

    const branchReport = await service.belowMinimumReport(context(), {
      warehouseId: branchWarehouseId,
    });
    expect(branchReport.rows).toHaveLength(1);
    expect(branchReport.rows[0]).toMatchObject({ onHand: "1.000000", suggestedQuantity: "9.000000" });
  });

  it("lists every configured level page by page, including items stocked above their level", async () => {
    await service.setLevel(context(), warehouseId, lowItemId, { minimumQuantity: "10", reorderQuantity: "50" });
    await service.setLevel(context(), warehouseId, stockedItemId, { minimumQuantity: "10" });
    await service.setLevel(context(), warehouseId, noBalanceItemId, { minimumQuantity: "3" });

    const read = async (page: number) => {
      const result = await service.listLevels(context(), { page, pageSize: 2, warehouseId });
      return { total: result.total, rows: result.data.map(InventoryReorderLevelService.levelJson) };
    };
    const first = await read(1);
    const second = await read(2);
    expect([first.total, second.total]).toEqual([3, 3]);
    expect([...first.rows, ...second.rows].map((row) => row.inventoryItem.code))
      .toEqual(["IT-IRL-LOW", "IT-IRL-NONE", "IT-IRL-OK"]);
    expect(second.rows[0]).toMatchObject({ minimumQuantity: "10.000000", reorderQuantity: null });
    // The stocked item has 40 on hand against 10, so only this list shows its level.
    const report = await service.belowMinimumReport(context(), { warehouseId });
    expect(report.rows.map((row) => row.inventoryItem.code)).not.toContain("IT-IRL-OK");

    await service.clearLevel(context(), warehouseId, stockedItemId);
    expect((await read(1)).rows.map((row) => row.inventoryItem.code)).toEqual(["IT-IRL-LOW", "IT-IRL-NONE"]);
    expect((await read(1)).total).toBe(2);
  });

  it("does not list or clear another company's levels", async () => {
    await service.setLevel(context(), warehouseId, lowItemId, { minimumQuantity: "10" });
    const foreign = { ...context(), companyId: 999_999_999n };
    expect(await service.listLevels(foreign, { page: 1, pageSize: 25, warehouseId })).toEqual({ data: [], total: 0 });
    await expect(service.clearLevel(foreign, warehouseId, lowItemId)).rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("hides warehouses outside the user's branch scope", async () => {
    await prisma!.userBranchAccess.create({
      data: { companyId, userId, branchId: otherBranchId },
    });
    try {
      const listed = await service.listLevels(context(), { page: 1, pageSize: 25, search: "IT-IRL" });
      expect(listed.total).toBe(0);
      const report = await service.belowMinimumReport(context(), { search: "IT-IRL" });
      expect(report.rows).toHaveLength(0);
      await expect(service.setLevel(context(), branchWarehouseId, lowItemId, { minimumQuantity: "5" }))
        .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    }
  });
});

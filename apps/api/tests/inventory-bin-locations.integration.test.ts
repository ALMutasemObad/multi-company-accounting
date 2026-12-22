import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import {
  BinLocationError,
  InventoryBinLocationService,
} from "../src/inventory/bin-locations/bin-location-service.js";
import { InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("inventory bin locations (ADR-063) with MariaDB", () => {
  let companyId: bigint, userId: bigint, unitId: bigint;
  let warehouseId: bigint, branchWarehouseId: bigint, branchId: bigint, otherBranchId: bigint;
  let itemAId: bigint, itemBId: bigint, itemCId: bigint, inactiveItemId: bigint;
  let service: InventoryBinLocationService;
  let countService: InventoryCountService;
  const context = () => ({ companyId, userId });

  async function clean() {
    const items = await prisma!.inventoryItem.findMany({
      where: { companyId, code: { startsWith: "IT-IBL-" } },
      select: { id: true },
    });
    const itemIds = items.map((item) => item.id);
    const warehouses = await prisma!.warehouse.findMany({
      where: { companyId, code: { startsWith: "IT-IBL-" } },
      select: { id: true },
    });
    const warehouseIds = warehouses.map((warehouse) => warehouse.id);
    await prisma!.stockCountSession.deleteMany({
      where: { companyId, warehouseId: { in: warehouseIds } },
    });
    await prisma!.inventoryBinLocation.deleteMany({
      where: { companyId, OR: [{ inventoryItemId: { in: itemIds } }, { warehouseId: { in: warehouseIds } }] },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId, entityType: "INVENTORY_BIN_LOCATION" },
    });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, id: { in: itemIds } } });
    await prisma!.warehouse.deleteMany({ where: { companyId, id: { in: warehouseIds } } });
    await prisma!.branch.deleteMany({ where: { companyId, code: { startsWith: "IT-IBL-" } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-IBL-U" } });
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
      data: { companyId, code: "IT-IBL-U", nameAr: "حبة موقع التخزين" },
    })).id;
    branchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-IBL-B1", nameAr: "فرع موقع التخزين" },
    })).id;
    otherBranchId = (await prisma!.branch.create({
      data: { companyId, code: "IT-IBL-B2", nameAr: "فرع آخر لموقع التخزين" },
    })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-IBL-W1", nameAr: "مستودع موقع التخزين", address: "IT-IBL-ADDRESS" },
    })).id;
    branchWarehouseId = (await prisma!.warehouse.create({
      data: { companyId, branchId, code: "IT-IBL-W2", nameAr: "مستودع فرع موقع التخزين" },
    })).id;
    const item = async (code: string, nameAr: string, isActive = true) =>
      (await prisma!.inventoryItem.create({
        data: { companyId, unitOfMeasureId: unitId, code, nameAr, isActive },
      })).id;
    itemAId = await item("IT-IBL-A", "صنف موقع أ");
    itemBId = await item("IT-IBL-B", "صنف موقع ب");
    itemCId = await item("IT-IBL-C", "صنف موقع ج");
    inactiveItemId = await item("IT-IBL-OFF", "صنف موقع موقوف", false);
    service = new InventoryBinLocationService(prisma!);
    countService = new InventoryCountService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("sets, updates and clears a bin location, auditing each change", async () => {
    const created = await service.setBinLocation(context(), warehouseId, itemAId, {
      location: "  IT-IBL-HALL-A ",
      shelf: "A-01",
    });
    expect(created.location).toBe("IT-IBL-HALL-A");
    expect(created.shelf).toBe("A-01");
    expect(created.version).toBe(0);

    const updated = await service.setBinLocation(context(), warehouseId, itemAId, {
      location: "IT-IBL-HALL-A",
      shelf: "A-02",
    });
    expect(updated.id).toBe(created.id);
    expect(updated.shelf).toBe("A-02");
    expect(updated.version).toBe(1);

    const listed = await service.listBinLocations(context(), {
      page: 1,
      pageSize: 25,
      warehouseId,
      inventoryItemId: itemAId,
    });
    expect(listed.total).toBe(1);
    expect(InventoryBinLocationService.binLocationJson(listed.data[0]!)).toMatchObject({
      location: "IT-IBL-HALL-A",
      shelf: "A-02",
      warehouse: { code: "IT-IBL-W1" },
      inventoryItem: { code: "IT-IBL-A" },
    });

    await service.clearBinLocation(context(), warehouseId, itemAId);
    await expect(service.clearBinLocation(context(), warehouseId, itemAId))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    const audits = await prisma!.auditLog.count({
      where: { companyId, entityType: "INVENTORY_BIN_LOCATION", entityId: created.id.toString() },
    });
    expect(audits).toBe(3);
  });

  it("rejects empty, inactive and foreign references", async () => {
    await expect(service.setBinLocation(context(), warehouseId, itemAId, { location: " ", shelf: null }))
      .rejects.toBeInstanceOf(BinLocationError);
    await expect(service.setBinLocation(context(), warehouseId, itemAId, {}))
      .rejects.toMatchObject({ reason: "INVALID_BIN_LOCATION" });
    await expect(service.setBinLocation(context(), warehouseId, inactiveItemId, { shelf: "A-01" }))
      .rejects.toMatchObject({ reason: "ITEM_INACTIVE" });
    await expect(service.setBinLocation(context(), 999_999_999n, itemAId, { shelf: "A-01" }))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
  });

  it("bulk-sets many rows and reports each row's result", async () => {
    const result = await service.bulkSetBinLocations(context(), [
      { warehouseId, inventoryItemId: itemAId, location: "IT-IBL-HALL-B", shelf: "B-01" },
      { warehouseId, inventoryItemId: itemBId, location: "IT-IBL-HALL-A", shelf: "A-09" },
      { warehouseId, inventoryItemId: inactiveItemId, location: "IT-IBL-HALL-A", shelf: "A-10" },
      { warehouseId: 999_999_999n, inventoryItemId: itemCId, location: "IT-IBL-HALL-A" },
      { warehouseId, inventoryItemId: itemCId, location: "IT-IBL-HALL-A", shelf: "A-01" },
    ]);
    expect(result.totals).toEqual({ total: 5, succeeded: 3, failed: 2 });
    expect(result.results.map((row) => [row.index, row.status, row.reason])).toEqual([
      [0, "SET", null],
      [1, "SET", null],
      [2, "ERROR", "ITEM_INACTIVE"],
      [3, "ERROR", "NOT_FOUND"],
      [4, "SET", null],
    ]);
    expect(result.results[0]?.binLocation).toMatchObject({ location: "IT-IBL-HALL-B", shelf: "B-01" });
    expect(result.results[2]?.binLocation).toBeNull();

    // The list sorts by location, then shelf, then item code.
    const listed = await service.listBinLocations(context(), {
      page: 1,
      pageSize: 25,
      warehouseId,
      search: "IT-IBL-HALL",
    });
    expect(listed.data.map((row) => row.inventoryItem.code)).toEqual(["IT-IBL-C", "IT-IBL-B", "IT-IBL-A"]);
  });

  it("fills new count lines from bin locations and sorts sheets by location", async () => {
    const session = await countService.createSession(context(), {
      warehouseId,
      countDate: new Date("2026-12-21"),
      // A location sent in the request still wins over the bin location.
      locations: [{ inventoryItemId: itemBId, location: "IT-IBL-REQUEST", shelf: "R-01" }],
    }, `IT-IBL-${Date.now()}`);
    const sessionId = BigInt(session.id);

    const lines = await countService.listLines(context(), sessionId, {
      page: 1,
      pageSize: 100,
      search: "IT-IBL-",
    });
    const byCode = new Map(lines.data.map((line) => [line.code, line]));
    expect(byCode.get("IT-IBL-A")).toMatchObject({ location: "IT-IBL-HALL-B", shelf: "B-01" });
    expect(byCode.get("IT-IBL-B")).toMatchObject({ location: "IT-IBL-REQUEST", shelf: "R-01" });
    expect(byCode.get("IT-IBL-C")).toMatchObject({ location: "IT-IBL-HALL-A", shelf: "A-01" });
    // Location, then shelf, then item code: HALL-A before HALL-B before REQUEST.
    expect(lines.data.map((line) => line.code).filter((code) => code.startsWith("IT-IBL-"))).toEqual(["IT-IBL-C", "IT-IBL-A", "IT-IBL-B"]);

    const sheet = await countService.report(context(), sessionId, "uncounted");
    const sheetCodes = sheet.rows
      .map((row) => row.code)
      .filter((code) => code.startsWith("IT-IBL-"));
    expect(sheetCodes).toEqual(["IT-IBL-C", "IT-IBL-A", "IT-IBL-B"]);
  });

  it("hides warehouses outside the user's branch scope", async () => {
    await service.setBinLocation(context(), branchWarehouseId, itemAId, { shelf: "W2-01" });
    await prisma!.userBranchAccess.create({
      data: { companyId, userId, branchId: otherBranchId },
    });
    try {
      const listed = await service.listBinLocations(context(), { page: 1, pageSize: 25, search: "IT-IBL" });
      expect(listed.total).toBe(0);
      await expect(service.setBinLocation(context(), branchWarehouseId, itemAId, { shelf: "W2-02" }))
        .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
      const bulk = await service.bulkSetBinLocations(context(), [
        { warehouseId: branchWarehouseId, inventoryItemId: itemBId, shelf: "W2-03" },
      ]);
      expect(bulk.results[0]).toMatchObject({ status: "ERROR", reason: "BRANCH_ACCESS_DENIED" });
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
    }
  });
});

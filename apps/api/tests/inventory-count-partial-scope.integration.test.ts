import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { InventoryCountService } from "../src/inventory/inventory-count/inventory-count-service.js";
import { countScopeText } from "../src/inventory/inventory-count/inventory-count-report.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("partial-scope stock counts (ADR-160) with MariaDB", () => {
  let companyId: bigint, userId: bigint, unitId: bigint, warehouseId: bigint;
  let itemAId: bigint, itemBId: bigint, itemCId: bigint, itemDId: bigint;
  let service: InventoryCountService;
  const context = () => ({ companyId, userId });
  let keySeq = 0;
  const key = () => `IT-PCS-${Date.now()}-${keySeq++}`;

  async function clean() {
    const items = await prisma!.inventoryItem.findMany({ where: { companyId, code: { startsWith: "IT-PCS-" } }, select: { id: true } });
    const itemIds = items.map((item) => item.id);
    const warehouses = await prisma!.warehouse.findMany({ where: { companyId, code: { startsWith: "IT-PCS-" } }, select: { id: true } });
    const warehouseIds = warehouses.map((warehouse) => warehouse.id);
    await prisma!.stockCountSession.deleteMany({ where: { companyId, warehouseId: { in: warehouseIds } } });
    await prisma!.inventoryBinLocation.deleteMany({ where: { companyId, OR: [{ inventoryItemId: { in: itemIds } }, { warehouseId: { in: warehouseIds } }] } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, id: { in: itemIds } } });
    await prisma!.warehouse.deleteMany({ where: { companyId, id: { in: warehouseIds } } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-PCS-U" } });
  }

  const codesOf = async (sessionId: string) => {
    const lines = await service.listLines(context(), BigInt(sessionId), { page: 1, pageSize: 1_000 });
    return { total: lines.summary.total, codes: lines.data.map((line) => line.code).sort() };
  };

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await clean();
    unitId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "IT-PCS-U", nameAr: "حبة الجرد الجزئي" } })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-PCS-W1", nameAr: "مستودع الجرد الجزئي", address: "IT-PCS-ADDRESS" },
    })).id;
    const item = async (code: string) => (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId: unitId, code, nameAr: code } })).id;
    itemAId = await item("IT-PCS-A");
    itemBId = await item("IT-PCS-B");
    itemCId = await item("IT-PCS-C");
    itemDId = await item("IT-PCS-D"); // no bin location: its line falls back to the warehouse address
    await prisma!.inventoryBinLocation.createMany({ data: [
      { companyId, warehouseId, inventoryItemId: itemAId, location: "IT-PCS-HALL-A", shelf: "IT-PCS-A-01" },
      { companyId, warehouseId, inventoryItemId: itemBId, location: "IT-PCS-HALL-B", shelf: "IT-PCS-A-01" },
      { companyId, warehouseId, inventoryItemId: itemCId, location: "IT-PCS-HALL-A", shelf: "IT-PCS-A-02" },
    ] });
    service = new InventoryCountService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("a location scope takes only the items placed there and is kept on the session", async () => {
    const session = await service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "  IT-PCS-HALL-A  " },
    }, key());
    expect(session.scope).toEqual({ location: "IT-PCS-HALL-A", shelf: null });
    expect(await codesOf(session.id)).toEqual({ total: 2, codes: ["IT-PCS-A", "IT-PCS-C"] });
    const read = await service.getSession(context(), BigInt(session.id));
    expect(read.scope).toEqual({ location: "IT-PCS-HALL-A", shelf: null });
    const report = await service.report(context(), BigInt(session.id), "uncounted");
    expect(report.session.scope).toEqual({ location: "IT-PCS-HALL-A", shelf: null });
    expect(countScopeText(report.session.scope)).toBe("الموقع: IT-PCS-HALL-A");
  });

  it("location and shelf together narrow to both, and a shelf alone matches across locations", async () => {
    const both = await service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "IT-PCS-HALL-A", shelf: "IT-PCS-A-01" },
    }, key());
    expect(await codesOf(both.id)).toEqual({ total: 1, codes: ["IT-PCS-A"] });
    const shelf = await service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { shelf: "IT-PCS-A-01" },
    }, key());
    expect(shelf.scope).toEqual({ location: null, shelf: "IT-PCS-A-01" });
    expect(await codesOf(shelf.id)).toEqual({ total: 2, codes: ["IT-PCS-A", "IT-PCS-B"] });
  });

  it("a location sent with the request wins over the bin location for the scope too", async () => {
    const session = await service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "IT-PCS-HALL-A" },
      locations: [{ inventoryItemId: itemBId, location: "IT-PCS-HALL-A" }, { inventoryItemId: itemCId, location: "IT-PCS-HALL-C" }],
    }, key());
    expect(await codesOf(session.id)).toEqual({ total: 2, codes: ["IT-PCS-A", "IT-PCS-B"] });
  });

  it("the warehouse-address fallback never matches, and an empty scope is refused", async () => {
    await expect(service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "IT-PCS-ADDRESS" },
    }, key())).rejects.toMatchObject({ reason: "EMPTY_COUNT_SCOPE" });
    expect(await prisma!.stockCountSession.count({ where: { companyId, warehouseId, scopeLocation: "IT-PCS-ADDRESS" } })).toBe(0);
  });

  it("a blank scope is a whole-warehouse count", async () => {
    const session = await service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "  ", shelf: null },
    }, key());
    expect(session.scope).toBeNull();
    expect((await service.report(context(), BigInt(session.id), "uncounted")).session.scope).toBeNull();
    expect(countScopeText(null)).toBe("المستودع كله");
    expect(countScopeText({ location: "IT-PCS-HALL-A", shelf: "IT-PCS-A-01" })).toBe("الموقع: IT-PCS-HALL-A · الرف: IT-PCS-A-01");
    const { codes } = await codesOf(session.id);
    expect(codes.filter((code) => code.startsWith("IT-PCS-"))).toEqual(["IT-PCS-A", "IT-PCS-B", "IT-PCS-C", "IT-PCS-D"]);
    const dLine = (await service.listLines(context(), BigInt(session.id), { page: 1, pageSize: 10, search: "IT-PCS-D" })).data[0];
    expect(dLine).toMatchObject({ inventoryItemId: itemDId.toString(), location: "IT-PCS-ADDRESS" });
  });

  it("the same idempotency key with another scope is a mismatch", async () => {
    const sameKey = key();
    await service.createSession(context(), { warehouseId, countDate: new Date("2026-12-28"), scope: { location: "IT-PCS-HALL-A" } }, sameKey);
    await expect(service.createSession(context(), {
      warehouseId, countDate: new Date("2026-12-28"), scope: { location: "IT-PCS-HALL-B" },
    }, sameKey)).rejects.toMatchObject({ reason: "IDEMPOTENCY_MISMATCH" });
  });
});

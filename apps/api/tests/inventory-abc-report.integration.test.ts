import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { userBranchScope } from "../src/branches/branch-reference.js";
import { InventoryAbcReportService } from "../src/inventory/abc-report/abc-report-service.js";
import { inventoryAbcReportXlsx } from "../src/inventory/abc-report/abc-report-xlsx.js";

// ADR-104 with MariaDB, prefix IT-ABC. In warehouse W1 during 2071-01:
// A1 issues 800, A2 adjusts out 150, B1 issues 40. A transfer of A1, a
// reversed issue of B1, a receipt and an out-of-range issue must not count.
// C1 issues 10 from W2, and D1 never moves.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("inventory ABC classification report (IT-ABC) with MariaDB", () => {
  let companyId: bigint;
  let userId: bigint;
  let unitId: bigint;
  let warehouseId: bigint;
  let otherWarehouseId: bigint;
  const itemIds = new Map<string, bigint>();
  let service: InventoryAbcReportService;
  const context = () => ({ companyId, userId });

  async function clean() {
    const movements = await prisma!.inventoryMovement.findMany({
      where: { companyId, movementNumber: { startsWith: "IT-ABC-" } },
      select: { id: true },
    });
    await prisma!.inventoryMovementLine.deleteMany({
      where: { companyId, movementId: { in: movements.map((movement) => movement.id) } },
    });
    await prisma!.inventoryMovement.deleteMany({
      where: { companyId, id: { in: movements.map((movement) => movement.id) } },
    });
    await prisma!.inventoryItem.deleteMany({
      where: { companyId, code: { startsWith: "IT-ABC-" } },
    });
    await prisma!.warehouse.deleteMany({
      where: { companyId, code: { startsWith: "IT-ABC-" } },
    });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-ABC-U" } });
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
      data: { companyId, code: "IT-ABC-U", nameAr: "حبة ABC" },
    })).id;
    warehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-ABC-W1", nameAr: "مستودع ABC الأول" },
    })).id;
    otherWarehouseId = (await prisma!.warehouse.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId), companyId, code: "IT-ABC-W2", nameAr: "مستودع ABC الثاني" },
    })).id;
    for (const code of ["A1", "A2", "B1", "C1", "D1"]) {
      const item = await prisma!.inventoryItem.create({
        data: { companyId, unitOfMeasureId: unitId, code: `IT-ABC-${code}`, nameAr: `صنف ${code}` },
      });
      itemIds.set(code, item.id);
    }

    let sequence = 0;
    const movement = async (input: {
      type: "ISSUE" | "RECEIPT" | "TRANSFER" | "ADJUSTMENT_OUT";
      date: string;
      status?: "POSTED" | "REVERSED";
      item: string;
      fromWarehouseId?: bigint;
      toWarehouseId?: bigint;
      quantity: string;
      totalCostBase: string;
    }) => {
      sequence += 1;
      const created = await prisma!.inventoryMovement.create({
        data: {
          companyId,
          movementNumber: `IT-ABC-${sequence}`,
          movementType: input.type,
          movementDate: new Date(`${input.date}T00:00:00.000Z`),
          description: "حركة اختبار ABC",
          status: input.status ?? "POSTED",
          createdById: userId,
        },
      });
      await prisma!.inventoryMovementLine.create({
        data: {
          companyId,
          movementId: created.id,
          lineNumber: 1,
          inventoryItemId: itemIds.get(input.item)!,
          fromWarehouseId: input.fromWarehouseId ?? null,
          toWarehouseId: input.toWarehouseId ?? null,
          quantity: input.quantity,
          unitCostBase: "100",
          totalCostBase: input.totalCostBase,
          isCostInitialized: true,
          inventoryItemCodeSnapshot: `IT-ABC-${input.item}`,
          inventoryItemNameSnapshot: `صنف ${input.item}`,
          unitOfMeasureCodeSnapshot: "IT-ABC-U",
        },
      });
    };

    await movement({ type: "ISSUE", date: "2071-01-10", item: "A1", fromWarehouseId: warehouseId, quantity: "8", totalCostBase: "800" });
    await movement({ type: "ADJUSTMENT_OUT", date: "2071-01-11", item: "A2", fromWarehouseId: warehouseId, quantity: "3", totalCostBase: "150" });
    await movement({ type: "ISSUE", date: "2071-01-12", item: "B1", fromWarehouseId: warehouseId, quantity: "4", totalCostBase: "40" });
    await movement({ type: "ISSUE", date: "2071-01-13", item: "C1", fromWarehouseId: otherWarehouseId, quantity: "1", totalCostBase: "10" });
    // None of these count as consumption in W1 during January.
    await movement({ type: "TRANSFER", date: "2071-01-14", item: "A1", fromWarehouseId: warehouseId, toWarehouseId: otherWarehouseId, quantity: "50", totalCostBase: "5000" });
    await movement({ type: "ISSUE", date: "2071-01-15", status: "REVERSED", item: "B1", fromWarehouseId: warehouseId, quantity: "50", totalCostBase: "5000" });
    await movement({ type: "RECEIPT", date: "2071-01-16", item: "A2", toWarehouseId: warehouseId, quantity: "50", totalCostBase: "5000" });
    await movement({ type: "ISSUE", date: "2071-02-01", item: "A1", fromWarehouseId: warehouseId, quantity: "50", totalCostBase: "5000" });

    service = new InventoryAbcReportService(prisma!, userBranchScope);
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("ranks outbound value in one warehouse and lists the rest as no movement", async () => {
    const report = await service.report(context(), {
      from: "2071-01-01",
      to: "2071-01-31",
      warehouseId,
      aPercent: 80,
      bPercent: 95,
    });
    expect(report.totals.totalOutboundValue).toBe("990.0000");
    expect(report.rows.map((row) => [
      row.inventoryItem.code,
      row.outboundQuantity,
      row.outboundValue,
      row.sharePercent,
      row.cumulativePercent,
      row.classification,
    ])).toEqual([
      ["IT-ABC-A1", "8.000000", "800.0000", "80.8081", "80.8081", "A"],
      ["IT-ABC-A2", "3.000000", "150.0000", "15.1515", "95.9596", "B"],
      ["IT-ABC-B1", "4.000000", "40.0000", "4.0404", "100.0000", "C"],
    ]);
    expect(report.totals.byClassification).toEqual([
      { classification: "A", itemCount: 1, outboundValue: "800.0000" },
      { classification: "B", itemCount: 1, outboundValue: "150.0000" },
      { classification: "C", itemCount: 1, outboundValue: "40.0000" },
    ]);
    const noMovementCodes = report.noMovement.map((item) => item.code);
    expect(noMovementCodes).toContain("IT-ABC-C1");
    expect(noMovementCodes).toContain("IT-ABC-D1");
    expect(noMovementCodes).not.toContain("IT-ABC-A1");

    const workbook = inventoryAbcReportXlsx(report);
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
  });

  it("honours custom thresholds and counts every warehouse without a filter", async () => {
    const report = await service.report(context(), {
      from: "2071-01-01",
      to: "2071-01-31",
      aPercent: 85,
      bPercent: 99,
    });
    const byCode = new Map(report.rows.map((row) => [row.inventoryItem.code, row]));
    expect(byCode.get("IT-ABC-A1")).toMatchObject({ outboundValue: "800.0000", classification: "A" });
    expect(byCode.get("IT-ABC-A2")).toMatchObject({ outboundValue: "150.0000", classification: "A" });
    expect(byCode.get("IT-ABC-B1")).toMatchObject({ outboundValue: "40.0000", classification: "B" });
    expect(byCode.get("IT-ABC-C1")).toMatchObject({ outboundValue: "10.0000", classification: "C" });
    expect(report.noMovement.map((item) => item.code)).toContain("IT-ABC-D1");
  });
});

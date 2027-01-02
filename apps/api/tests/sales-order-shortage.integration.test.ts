import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { createDatabase } from "../src/database.js";
import { SalesOrderStockInventoryAdapter } from "../src/inventory/sales-order-stock-adapter.js";
import type { ActorContext } from "../src/platform/actor-context.js";
import { SalesOrderService } from "../src/sales/sales-order-service.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const prisma = enabled ? createDatabase(process.env.DATABASE_URL ?? "") : null;
const reason = "التوريد يصل غدًا من المورد";

type Fixture = { context: ActorContext; customerId: bigint; warehouseId: bigint; itemId: bigint; revenueId: bigint; currencyId: bigint };

// ADR-181: a company may refuse to confirm a sales order that is short of stock.
describe.runIf(enabled)("sales order shortage block (ADR-181) with MariaDB", () => {
  let service: SalesOrderService;
  let first: Fixture, second: Fixture;

  async function company(name: string): Promise<Fixture> {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    const seed = await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true }, include: { company: true } });
    const currencyId = seed.company.baseCurrencyId;
    const companyId = (await prisma!.company.create({ data: { organizationId: seed.company.organizationId, baseCurrencyId: currencyId, name: `${name}-${Date.now()}`, timezone: "Asia/Riyadh" } })).id;
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const account = async (type: string, code: string) => (await prisma!.account.create({ data: { companyId, accountTypeId: types[type]!, code, nameAr: code, level: 1, allowsPosting: true } })).id;
    const receivableAccountId = await account("ASSET", "AR");
    const revenueId = await account("REVENUE", "REV");
    const branchId = await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId));
    const unitOfMeasureId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "PCS", nameAr: "حبة", decimalPlaces: 3 } })).id;
    const itemId = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId, code: "ITM-1", nameAr: "صنف" } })).id;
    const warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId, code: "WH-1", nameAr: "مستودع" } })).id;
    await prisma!.inventoryBalance.create({ data: { companyId, warehouseId, inventoryItemId: itemId, onHand: "10" } });
    const customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId, code: "CUS-1", nameAr: "عميل" } })).id;
    return { context: { companyId, userId: admin.id, sessionId: 1n }, customerId, warehouseId, itemId, revenueId, currencyId };
  }

  async function quote(at: Fixture, quantity: string) {
    const created = await service.create(at.context, {
      customerId: at.customerId, warehouseId: at.warehouseId, currencyId: at.currencyId, quotationDate: "2049-03-05",
      lines: [
        { inventoryItemId: at.itemId, description: "صنف", quantity, unitPrice: "8", discountAmount: "0", revenueAccountId: at.revenueId },
        { description: "خدمة", quantity: "500", unitPrice: "1", discountAmount: "0", revenueAccountId: at.revenueId },
      ],
    });
    return BigInt(created.id);
  }

  async function block(at: Fixture, on: boolean) {
    const { version } = await service.settings(at.context);
    await service.updateSettings(at.context, { blockConfirmOnShortage: on, version });
  }

  const overrides = (at: Fixture) => prisma!.auditLog.findMany({ where: { companyId: at.context.companyId, action: "SALES_ORDER_SHORTAGE_OVERRIDDEN" } });

  async function empty(at: Fixture) {
    const where = { companyId: at.context.companyId };
    await prisma!.salesOrderLine.deleteMany({ where });
    await prisma!.salesOrder.deleteMany({ where });
    await prisma!.salesOrderSettings.deleteMany({ where });
    await prisma!.auditLog.deleteMany({ where });
  }

  beforeAll(async () => {
    service = new SalesOrderService(prisma!, {} as never, () => new Date("2049-03-05T09:00:00.000Z"), new SalesOrderStockInventoryAdapter());
    first = await company("IT-SOS-A");
    second = await company("IT-SOS-B");
  });

  beforeEach(async () => { await empty(first); await empty(second); });

  afterAll(async () => {
    if (!prisma) return;
    for (const at of [first, second]) {
      if (!at) continue;
      await empty(at);
      const where = { companyId: at.context.companyId };
      await prisma.inventoryBalance.deleteMany({ where });
      await prisma.customer.deleteMany({ where });
      await prisma.inventoryItem.deleteMany({ where });
      await prisma.unitOfMeasure.deleteMany({ where });
      await prisma.warehouse.deleteMany({ where });
      await prisma.account.deleteMany({ where });
      await prisma.masterDataCodeSequence.deleteMany({ where });
      await prisma.branch.deleteMany({ where });
      await prisma.company.delete({ where: { id: at.context.companyId } });
    }
    await prisma.$disconnect();
  });

  it("is off without a row, so a short order still confirms and records no override", async () => {
    expect(await service.settings(first.context)).toEqual({ blockConfirmOnShortage: false, version: 0, updatedAt: null, updatedBy: null });
    const id = await quote(first, "11");
    expect(await service.confirm(first.context, id, 1, reason)).toMatchObject({ status: "CONFIRMED" });
    expect(await overrides(first)).toHaveLength(0);
  });

  it("versions and audits a change, and ignores one that changes nothing", async () => {
    expect(await service.updateSettings(first.context, { blockConfirmOnShortage: false, version: 0 })).toMatchObject({ version: 0 });
    expect(await service.updateSettings(first.context, { blockConfirmOnShortage: true, version: 0 })).toMatchObject({ blockConfirmOnShortage: true, version: 1 });
    await expect(service.updateSettings(first.context, { blockConfirmOnShortage: false, version: 0 })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    const audits = await prisma!.auditLog.findMany({ where: { companyId: first.context.companyId, action: "SALES_ORDER_SETTINGS_UPDATED" } });
    expect(audits.map((entry) => entry.details)).toEqual([{ previousBlockConfirmOnShortage: false, blockConfirmOnShortage: true }]);
  });

  it("refuses a short order, changes nothing and uses no order number", async () => {
    await block(first, true);
    const short = await quote(first, "10.000001");
    await expect(service.confirm(first.context, short, 1)).rejects.toMatchObject({ reason: "STOCK_SHORTAGE" });
    expect(await service.get(first.context, short)).toMatchObject({ status: "DRAFT", version: 1, orderCode: null });
    const before = await prisma!.masterDataCodeSequence.findFirstOrThrow({ where: { companyId: first.context.companyId, entityType: "SALES_ORDER" } });
    await expect(service.confirm(first.context, short, 1)).rejects.toMatchObject({ reason: "STOCK_SHORTAGE" });
    const after = await prisma!.masterDataCodeSequence.findFirstOrThrow({ where: { companyId: first.context.companyId, entityType: "SALES_ORDER" } });
    expect(after.nextNumber).toEqual(before.nextNumber);
    // Exactly what is there confirms; the service line of 500 is not checked.
    expect(await service.confirm(first.context, await quote(first, "10"), 1)).toMatchObject({ status: "CONFIRMED" });
  });

  it("lets only one of two simultaneous confirmations take the same stock", async () => {
    await block(first, true);
    for (let round = 0; round < 5; round += 1) {
      const ids = [await quote(first, "6"), await quote(first, "6")];
      const results = await Promise.allSettled(ids.map((id) => service.confirm(first.context, id, 1)));
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { reason: "STOCK_SHORTAGE" } });
      await prisma!.salesOrderLine.deleteMany({ where: { companyId: first.context.companyId } });
      await prisma!.salesOrder.deleteMany({ where: { companyId: first.context.companyId } });
    }
  });

  it("confirms a short order with a reason, records the short lines only, and reserves for it", async () => {
    await block(first, true);
    const id = await quote(first, "12");
    expect(await service.confirm(first.context, id, 1, reason)).toMatchObject({ status: "CONFIRMED" });
    const recorded = await overrides(first);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ actorUserId: first.context.userId, entityId: id.toString(), details: {
      reason, warehouseId: first.warehouseId.toString(),
      lines: [{ lineNumber: 1, inventoryItemId: first.itemId.toString(), requiredQuantity: "12.000000", availableQuantity: "10.000000", shortageQuantity: "2.000000" }],
    } });
    expect(await prisma!.auditLog.count({ where: { companyId: first.context.companyId, action: "SALES_ORDER_CONFIRMED" } })).toBe(1);
    await expect(service.confirm(first.context, await quote(first, "1"), 1)).rejects.toMatchObject({ reason: "STOCK_SHORTAGE" });
  });

  it("records no override when the order turns out not to be short", async () => {
    await block(first, true);
    expect(await service.confirm(first.context, await quote(first, "3"), 1, reason)).toMatchObject({ status: "CONFIRMED" });
    expect(await overrides(first)).toHaveLength(0);
  });

  it("refuses a stocked line without a warehouse, which cannot be checked", async () => {
    await block(first, true);
    const id = await quote(first, "1");
    // The form always asks for one; older or imported orders may lack it.
    await prisma!.salesOrder.update({ where: { id_companyId: { id, companyId: first.context.companyId } }, data: { warehouseId: null } });
    await expect(service.confirm(first.context, id, 1)).rejects.toMatchObject({ reason: "WAREHOUSE_REQUIRED" });
    expect(await service.confirm(first.context, id, 1, reason)).toMatchObject({ status: "CONFIRMED" });
    expect((await overrides(first))[0]!.details).toMatchObject({ warehouseId: null, lines: [{ lineNumber: 1, availableQuantity: null, shortageQuantity: null }] });
  });

  it("keeps each company's setting, orders and stock to itself", async () => {
    await block(first, true);
    expect(await service.settings(second.context)).toMatchObject({ blockConfirmOnShortage: false });
    expect(await service.confirm(second.context, await quote(second, "50"), 1)).toMatchObject({ status: "CONFIRMED" });
    // The other company's confirmed 50 reserves nothing here.
    expect(await service.confirm(first.context, await quote(first, "10"), 1)).toMatchObject({ status: "CONFIRMED" });
    await expect(service.confirm(first.context, await quote(second, "1"), 1)).rejects.toMatchObject({ reason: "NOT_FOUND" });
  });
});

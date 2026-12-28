import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { InventoryPurchaseReplenishmentAdapter } from "../src/inventory/reorder-levels/purchase-replenishment-adapter.js";
import type { PurchaseOrderService } from "../src/purchases/purchase-order-service.js";
import { PurchaseRequestService } from "../src/purchases/purchase-request-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("draft purchase requests from the below-minimum report (ADR-106) with MariaDB", () => {
  let companyId: bigint, userId: bigint, currencyId: bigint, accountId: bigint, supplierId: bigint, unitId: bigint;
  let warehouseId: bigint, branchWarehouseId: bigint, branchId: bigint, otherBranchId: bigint;
  let lowItemId: bigint, neverStockedItemId: bigint, stockedItemId: bigint;
  let service: PurchaseRequestService;
  const operation = "CREATE_REPLENISHMENT_PURCHASE_REQUEST";
  const context = () => ({ companyId, userId });
  const input = () => ({ warehouseId, requestDate: "2046-06-01", purpose: "IT-RPL: تجهيز المستودع" });

  async function cleanDocuments() {
    const ownOrders = { companyId, purchaseOrder: { supplier: { code: "IT-RPL-SUP" } } };
    await prisma!.purchaseOrderInvoiceLine.deleteMany({ where: { companyId, orderInvoice: ownOrders } });
    await prisma!.purchaseOrderInvoice.deleteMany({ where: ownOrders });
    await prisma!.purchaseInvoice.deleteMany({ where: { companyId, supplier: { code: "IT-RPL-SUP" } } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, documentNumber: { startsWith: "IT-RPL-" } } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId, name: "IT-RPL" } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId, name: "IT-RPL سنة" } });
    await prisma!.purchaseOrderLine.deleteMany({ where: ownOrders });
    await prisma!.purchaseOrder.deleteMany({ where: { companyId, supplier: { code: "IT-RPL-SUP" } } });
    const requests = await prisma!.purchaseRequest.findMany({ where: { companyId, purpose: { startsWith: "IT-RPL" } }, select: { id: true } });
    const ids = requests.map((row) => row.id);
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "PURCHASE_REQUEST", entityId: { in: ids.map(String) } } });
    await prisma!.purchaseRequestLine.deleteMany({ where: { companyId, purchaseRequestId: { in: ids } } });
    await prisma!.purchaseRequest.deleteMany({ where: { companyId, id: { in: ids } } });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation } });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId } });
  }

  async function clean() {
    await cleanDocuments();
    const own = { companyId, code: { startsWith: "IT-RPL-" } };
    await prisma!.inventoryReorderLevel.deleteMany({ where: { companyId, warehouse: own } });
    await prisma!.inventoryBalance.deleteMany({ where: { companyId, warehouse: own } });
    await prisma!.inventoryItem.deleteMany({ where: own });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "IT-RPL-U" } });
    await prisma!.warehouse.deleteMany({ where: own });
    await prisma!.branch.deleteMany({ where: own });
    await prisma!.supplier.deleteMany({ where: own });
    await prisma!.account.deleteMany({ where: own });
  }

  /** An approved order for the low item, with one invoice for part of it in the given state. */
  async function order(quantity: string, invoice?: { quantity: string; status: "DRAFT" | "POSTED" }) {
    const created = await prisma!.purchaseOrder.create({
      data: {
        companyId, code: `IT-RPL-PO-${quantity}`, supplierId, warehouseId, currencyId, orderDate: new Date("2046-05-01"),
        status: "APPROVED", supplierNameSnapshot: "مورد", total: "1", createdById: userId,
      },
    });
    const line = await prisma!.purchaseOrderLine.create({
      data: {
        companyId, purchaseOrderId: created.id, lineNumber: 1, inventoryItemId: lowItemId, description: "صنف", quantity,
        unitPrice: "1", discountAmount: "0", netAmount: "1", debitAccountId: accountId,
      },
    });
    if (!invoice) return;
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId, name: "IT-RPL سنة", startDate: new Date("2091-01-01"), endDate: new Date("2091-12-31"),
        periods: { create: { periodNumber: 1, name: "IT-RPL", startDate: new Date("2091-01-01"), endDate: new Date("2091-12-31") } },
      },
      include: { periods: true },
    });
    const period = year.periods[0]!;
    const document = await prisma!.accountingDocument.create({
      data: {
        companyId, branchId, fiscalPeriodId: period.id, documentType: "PURCHASE_INVOICE", documentNumber: `IT-RPL-PI-${quantity}`,
        documentDate: period.startDate, description: "فاتورة اختبار إعادة الطلب", status: invoice.status, createdBy: userId,
        ...(invoice.status === "POSTED" ? { postedBy: userId, postedAt: new Date() } : {}),
      },
    });
    const purchaseInvoice = await prisma!.purchaseInvoice.create({
      data: {
        companyId, accountingDocumentId: document.id, supplierId, currencyId, exchangeRate: "1", dueDate: period.startDate,
        subtotal: "1", discountTotal: "0", taxableTotal: "1", taxTotal: "0", total: "1", baseTotal: "1", supplierNameSnapshot: "مورد",
      },
    });
    const link = await prisma!.purchaseOrderInvoice.create({
      data: { companyId, purchaseOrderId: created.id, purchaseInvoiceId: purchaseInvoice.id, createdById: userId },
    });
    await prisma!.purchaseOrderInvoiceLine.create({
      data: { companyId, purchaseOrderInvoiceId: link.id, purchaseOrderLineId: line.id, quantity: invoice.quantity },
    });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await clean();
    const liability = await prisma!.accountType.findFirstOrThrow({ where: { code: "LIABILITY" } });
    accountId = (await prisma!.account.create({ data: { companyId, accountTypeId: liability.id, code: "IT-RPL-AP", nameAr: "ذمم اختبار", level: 1, allowsPosting: true } })).id;
    supplierId = (await prisma!.supplier.create({ data: { companyId, payableAccountId: accountId, code: "IT-RPL-SUP", nameAr: "مورد إعادة الطلب" } })).id;
    unitId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "IT-RPL-U", nameAr: "حبة", decimalPlaces: 0 } })).id;
    const branch = async (code: string) => (await prisma!.branch.create({ data: { companyId, code, nameAr: code } })).id;
    branchId = await branch("IT-RPL-B1");
    otherBranchId = await branch("IT-RPL-B2");
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId, code: "IT-RPL-W1", nameAr: "مستودع إعادة الطلب" } })).id;
    branchWarehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: otherBranchId, code: "IT-RPL-W2", nameAr: "مستودع آخر" } })).id;
    const item = async (code: string, nameAr: string) => (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId: unitId, code, nameAr } })).id;
    lowItemId = await item("IT-RPL-A", "صنف ناقص");
    neverStockedItemId = await item("IT-RPL-B", "صنف لم يُخزن");
    stockedItemId = await item("IT-RPL-C", "صنف متوفر");
    await prisma!.inventoryBalance.createMany({
      data: [
        { companyId, warehouseId, inventoryItemId: lowItemId, onHand: "2.5" },
        { companyId, warehouseId, inventoryItemId: stockedItemId, onHand: "40" },
      ],
    });
    await prisma!.inventoryReorderLevel.createMany({
      data: [
        { companyId, warehouseId, inventoryItemId: lowItemId, minimumQuantity: "10" },
        { companyId, warehouseId, inventoryItemId: neverStockedItemId, minimumQuantity: "3", reorderQuantity: "12" },
        { companyId, warehouseId, inventoryItemId: stockedItemId, minimumQuantity: "5" },
        // The same item in another warehouse never leaks into this one's request.
        { companyId, warehouseId: branchWarehouseId, inventoryItemId: stockedItemId, minimumQuantity: "5" },
      ],
    });
    service = new PurchaseRequestService(prisma!, {} as PurchaseOrderService, new InventoryPurchaseReplenishmentAdapter());
  });

  beforeEach(cleanDocuments);

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("creates one draft through the API, replays the same key, and never asks twice for the same items", async () => {
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl }, { auth, purchaseRequests: service });
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const send = (key: string, body: object = {}) => agent.post("/api/v1/purchase-requests/from-reorder-report")
      .set("X-CSRF-Token", login.body.csrfToken).set("Idempotency-Key", key)
      .send({ ...input(), warehouseId: warehouseId.toString(), ...body });

    const created = await send("it-rpl-first").expect(201);
    expect(created.body).toMatchObject({ coveredItemCount: 0, remainingItemCount: 0, request: { status: "DRAFT", source: "REORDER_REPORT", estimatedTotal: "0.0000", warehouse: { code: "IT-RPL-W1" } } });
    // 7.5 short of a unit sold whole becomes 8; the configured reorder quantity wins for the other item.
    expect(created.body.request.lines.map((line: { inventoryItemId: string; description: string; quantity: string }) => [line.inventoryItemId, line.description, line.quantity])).toEqual([
      [lowItemId.toString(), "صنف ناقص", "8.000000"],
      [neverStockedItemId.toString(), "صنف لم يُخزن", "12.000000"],
    ]);
    const replay = await send("it-rpl-first").expect(201);
    expect(replay.body).toEqual(created.body);
    await send("it-rpl-first", { purpose: "IT-RPL: غرض آخر" }).expect(409);
    await send("it-rpl-second").expect(422).expect(({ body }) => expect(body.reason).toBe("NOTHING_TO_REORDER"));
    expect(await prisma!.purchaseRequest.count({ where: { companyId, purpose: { startsWith: "IT-RPL" } } })).toBe(1);

    // A cancelled request is no longer on its way.
    await service.cancel(context(), BigInt(created.body.request.id), 1, "لم يعد مطلوبًا");
    await send("it-rpl-third").expect(201);
  });

  it("creates only one request when two people press the button together", async () => {
    const results = await Promise.allSettled(["it-rpl-race-1", "it-rpl-race-2"].map((key) => service.createFromReorderReport(context(), input(), key)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { reason: "NOTHING_TO_REORDER" } });
  });

  it("counts what open orders still bring, and stops counting what a posted invoice already stocked", async () => {
    const quantities = async (key: string) => {
      const result = await service.createFromReorderReport(context(), input(), key) as unknown as { coveredItemCount: number; request: { lines: Array<{ inventoryItemId: string; quantity: string }> } };
      return { covered: result.coveredItemCount, low: result.request.lines.find((line) => line.inventoryItemId === lowItemId.toString())?.quantity ?? null };
    };
    await order("20", { quantity: "18", status: "DRAFT" });
    expect(await quantities("it-rpl-order-1")).toEqual({ covered: 1, low: null });
    await cleanDocuments();
    // 18 of 20 are in stock already, so only 2 are coming: 2.5 + 2 is still 5.5 short, rounded up to 6.
    await order("20", { quantity: "18", status: "POSTED" });
    expect(await quantities("it-rpl-order-2")).toEqual({ covered: 0, low: "6.000000" });
  });

  it("refuses a warehouse outside the user's branches or company", async () => {
    await prisma!.userBranchAccess.create({ data: { companyId, userId, branchId: otherBranchId } });
    await expect(service.createFromReorderReport(context(), input(), "it-rpl-branch")).rejects.toMatchObject({ reason: "INVALID_WAREHOUSE" });
    await expect(service.createFromReorderReport(context(), { ...input(), warehouseId: 999_999_999n }, "it-rpl-missing")).rejects.toMatchObject({ reason: "INVALID_WAREHOUSE" });
  });
});

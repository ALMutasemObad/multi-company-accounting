import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createSalesInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { SalesOrderStockInventoryAdapter } from "../src/inventory/sales-order-stock-adapter.js";
import { SalesOrderService } from "../src/sales/sales-order-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-180: stock availability of a sales order against other confirmed orders.
describe.runIf(enabled)("sales order stock availability (ADR-180) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, currencyId: bigint, yearId: bigint, periodId: bigint;
  let arId: bigint, revenueId: bigint, customerId: bigint, warehouseId: bigint, unitOfMeasureId: bigint, itemId: bigint;

  async function removeOrders() {
    const where = { companyId, salesOrder: { customer: { code: "IT-SOA-CUST" } } };
    await prisma!.salesOrderInvoiceLine.deleteMany({ where: { companyId, salesOrderInvoice: where } });
    await prisma!.salesOrderInvoice.deleteMany({ where });
    await prisma!.salesOrderLine.deleteMany({ where });
    await prisma!.salesOrder.deleteMany({ where: { companyId, customer: { code: "IT-SOA-CUST" } } });
  }

  async function removeYear(id: bigint) {
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    await prisma!.salesInvoiceLine.deleteMany({ where: { companyId, salesInvoice: inYear } });
    await prisma!.salesInvoice.deleteMany({ where: inYear });
    await prisma!.documentPrintArchive.deleteMany({ where: inYear });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: id } } });
    await prisma!.documentSequence.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalYear.deleteMany({ where: { id, companyId } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await removeOrders();
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-SOA-2049" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: "CREATE_SALES_ORDER_INVOICE" } });
    await prisma!.inventoryBalance.deleteMany({ where: { companyId, inventoryItem: { code: "IT-SOA-ITEM" } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: "IT-SOA-CUST" } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, code: "IT-SOA-ITEM" } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "ITSOA" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-SOA-WH" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-SOA-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-SOA-AR", nameAr: "ذمم توفر المخزون", level: 1, allowsPosting: true } })).id;
    revenueId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.REVENUE!, code: "IT-SOA-REV", nameAr: "إيراد توفر المخزون", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-SOA-CUST", nameAr: "عميل توفر المخزون" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId)), code: "IT-SOA-WH", nameAr: "مستودع توفر المخزون" } })).id;
    unitOfMeasureId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "ITSOA", nameAr: "وحدة توفر المخزون", decimalPlaces: 3 } })).id;
    itemId = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId, code: "IT-SOA-ITEM", nameAr: "صنف توفر المخزون" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-SOA-2049", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة توفر المخزون", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    await prisma!.inventoryBalance.create({ data: { companyId, warehouseId, inventoryItemId: itemId, onHand: "10" } });
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const salesInvoices = createSalesInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    const clock = () => new Date("2049-03-05T09:00:00.000Z");
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, salesInvoices, salesOrders: new SalesOrderService(prisma!, salesInvoices, clock, new SalesOrderStockInventoryAdapter()) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: "SALES_ORDER" } });
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: "CREATE_SALES_ORDER_INVOICE" } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: "SALES_INVOICE" } });
    await removeOrders();
    if (yearId) await removeYear(yearId);
    if (itemId) await prisma.inventoryBalance.deleteMany({ where: { companyId, inventoryItemId: itemId } });
    if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
    if (itemId) await prisma.inventoryItem.deleteMany({ where: { id: itemId, companyId } });
    if (unitOfMeasureId) await prisma.unitOfMeasure.deleteMany({ where: { id: unitOfMeasureId, companyId } });
    if (warehouseId) await prisma.warehouse.deleteMany({ where: { id: warehouseId, companyId } });
    await prisma.account.deleteMany({ where: { companyId, id: { in: [arId, revenueId].filter(Boolean) } } });
    await prisma.$disconnect();
  });

  async function signIn() {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    return { agent, headers: { "X-CSRF-Token": login.body.csrfToken } };
  }

  const order = (quantities: string[], withWarehouse = true) => ({
    customerId: customerId.toString(),
    warehouseId: withWarehouse ? warehouseId.toString() : null,
    currencyId: currencyId.toString(),
    quotationDate: "2049-03-05",
    validUntil: "2049-03-31",
    notes: null,
    lines: quantities.map((quantity) => ({ ...(withWarehouse ? { inventoryItemId: itemId.toString() } : {}), description: "صنف مخزني", quantity, unitPrice: "8", discountAmount: "0", revenueAccountId: revenueId.toString() })),
  });

  it("subtracts what other confirmed orders reserve and flags the shortage line by line", async () => {
    const { agent, headers } = await signIn();
    const confirmed = await agent.post("/api/v1/sales-orders").set(headers).send(order(["6"])).expect(201);
    await agent.post(`/api/v1/sales-orders/${confirmed.body.id}/confirm`).set(headers).send({ version: 1 }).expect(200);
    // A draft order does not reserve.
    await agent.post("/api/v1/sales-orders").set(headers).send(order(["9"])).expect(201);

    const candidate = await agent.post("/api/v1/sales-orders").set(headers).send(order(["3", "4"])).expect(201);
    const result = await agent.get(`/api/v1/sales-orders/${candidate.body.id}/availability`).expect(200);
    expect(result.body).toMatchObject({ orderStatus: "DRAFT", warehouseId: warehouseId.toString(), hasShortage: true });
    expect(result.body.lines.map((line: { availableQuantity: string; shortageQuantity: string; status: string }) =>
      [line.availableQuantity, line.shortageQuantity, line.status])).toEqual([
      ["4.000000", "0.000000", "AVAILABLE"],
      ["1.000000", "3.000000", "SHORT"],
    ]);
    expect(result.body.lines[0]).toMatchObject({ onHandQuantity: "10.000000", reservedByOtherOrders: "6.000000" });

    // The confirmed order itself does not count against its own availability.
    const own = await agent.get(`/api/v1/sales-orders/${confirmed.body.id}/availability`).expect(200);
    expect(own.body).toMatchObject({ hasShortage: false, lines: [{ reservedByOtherOrders: "0.000000", availableQuantity: "10.000000", status: "AVAILABLE" }] });
  });

  it("reports no stock pool for a service-only order without a warehouse, and 404 for an unknown order", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/sales-orders").set(headers).send(order(["2"], false)).expect(201);
    const result = await agent.get(`/api/v1/sales-orders/${created.body.id}/availability`).expect(200);
    expect(result.body).toMatchObject({ warehouseId: null, hasShortage: false, lines: [{ status: "NOT_STOCKED" }] });
    await agent.get("/api/v1/sales-orders/999999999999/availability").expect(404);
  });

  it("keeps reserving what a closed order's live draft invoice will still take", async () => {
    const { agent, headers } = await signIn();
    const closing = await agent.post("/api/v1/sales-orders").set(headers).send(order(["8"])).expect(201);
    await agent.post(`/api/v1/sales-orders/${closing.body.id}/confirm`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/sales-orders/${closing.body.id}/invoices`).set(headers).set("Idempotency-Key", "it-soa-closed-draft")
      .send({ fiscalPeriodId: periodId.toString(), documentDate: "2049-03-10", dueDate: "2049-04-10", exchangeRate: "1.00000000", lines: [{ lineNumber: 1, quantity: "2" }] })
      .expect(201);
    const current = await agent.get(`/api/v1/sales-orders/${closing.body.id}`).expect(200);
    await agent.post(`/api/v1/sales-orders/${closing.body.id}/close`).set(headers).send({ version: current.body.version }).expect(200);

    const candidate = await agent.post("/api/v1/sales-orders").set(headers).send(order(["1"])).expect(201);
    const result = await agent.get(`/api/v1/sales-orders/${candidate.body.id}/availability`).expect(200);
    // 10 on hand, 6 for the confirmed order from the first test, 2 for the closed order's draft.
    expect(result.body.lines[0]).toMatchObject({ reservedByOtherOrders: "8.000000", availableQuantity: "2.000000", status: "AVAILABLE" });
  });

  it("blocks a short confirmation over HTTP once the company turns it on, without figures (ADR-181)", async () => {
    const { agent, headers } = await signIn();
    try {
      await agent.get("/api/v1/sales-order-settings").expect(200).expect(({ body }) => expect(body).toMatchObject({ blockConfirmOnShortage: false, version: 0 }));
      await agent.put("/api/v1/sales-order-settings").set(headers).send({ blockConfirmOnShortage: true, version: 0 }).expect(200)
        .expect(({ body }) => expect(body).toMatchObject({ blockConfirmOnShortage: true, version: 1 }));
      await agent.put("/api/v1/sales-order-settings").set(headers).send({ blockConfirmOnShortage: false, version: 0 }).expect(409);
      const short = await agent.post("/api/v1/sales-orders").set(headers).send(order(["99"])).expect(201);
      const refused = await agent.post(`/api/v1/sales-orders/${short.body.id}/confirm`).set(headers).send({ version: 1 }).expect(422);
      expect(refused.body).toEqual({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "STOCK_SHORTAGE" });
      await agent.post(`/api/v1/sales-orders/${short.body.id}/confirm`).set(headers).send({ version: 1, shortageOverrideReason: "التوريد يصل غدًا من المورد" })
        .expect(200).expect(({ body }) => expect(body.status).toBe("CONFIRMED"));
    } finally {
      await prisma!.salesOrderSettings.deleteMany({ where: { companyId } });
      await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "SALES_ORDER_SETTINGS" } });
    }
  });
});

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
import { companyLocalDate, SalesOrderService } from "../src/sales/sales-order-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe("companyLocalDate", () => {
  it("reads the calendar day in the company's own zone", () => {
    const now = new Date("2046-03-01T22:30:00.000Z");
    expect(companyLocalDate(now, "UTC")).toBe("2046-03-01");
    expect(companyLocalDate(now, "Asia/Riyadh")).toBe("2046-03-02");
  });
});

describe.runIf(enabled)("sales quotations and orders drafting sales invoices (ADR-075) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, yearId: bigint, periodId: bigint, currencyId: bigint;
  let arId: bigint, revenueId: bigint, customerId: bigint, warehouseId: bigint, unitOfMeasureId: bigint, itemId: bigint;
  const operations = ["CREATE_SALES_ORDER_INVOICE", "CREATE_SALES_DELIVERY"];

  async function removeOrders() {
    const where = { companyId, salesOrder: { customer: { code: "IT-SO-CUST" } } };
    await prisma!.salesOrderInvoiceLine.deleteMany({ where: { companyId, salesOrderInvoice: where } });
    await prisma!.salesOrderInvoice.deleteMany({ where });
    await prisma!.salesDeliveryLine.deleteMany({ where: { companyId, delivery: where } });
    await prisma!.salesDelivery.deleteMany({ where });
    await prisma!.salesOrderLine.deleteMany({ where });
    await prisma!.salesOrder.deleteMany({ where: { companyId, customer: { code: "IT-SO-CUST" } } });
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
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-SO-2047" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: "IT-SO-CUST" } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, code: "IT-SO-ITEM" } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "ITSO" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-SO-WH" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-SO-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-SO-AR", nameAr: "ذمم عملاء أوامر البيع", level: 1, allowsPosting: true } })).id;
    revenueId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.REVENUE!, code: "IT-SO-REV", nameAr: "إيراد أوامر البيع", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-SO-CUST", nameAr: "عميل أوامر البيع" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId)), code: "IT-SO-WH", nameAr: "مستودع أوامر البيع" } })).id;
    unitOfMeasureId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "ITSO", nameAr: "وحدة أوامر البيع", decimalPlaces: 3 } })).id;
    itemId = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId, code: "IT-SO-ITEM", nameAr: "صنف أوامر البيع" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-SO-2047", startDate: new Date("2047-01-01T00:00:00.000Z"), endDate: new Date("2047-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة أوامر البيع", startDate: new Date("2047-01-01T00:00:00.000Z"), endDate: new Date("2047-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const salesInvoices = createSalesInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    // The clock sits in 2047 so validity dates in that year are "today or later".
    const clock = () => new Date("2047-03-05T09:00:00.000Z");
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, salesInvoices, salesOrders: new SalesOrderService(prisma!, salesInvoices, clock) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["SALES_ORDER", "SALES_INVOICE"] } } });
    await removeOrders();
    if (yearId) await removeYear(yearId);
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

  const quotation = () => ({
    customerId: customerId.toString(),
    warehouseId: null,
    currencyId: currencyId.toString(),
    quotationDate: "2047-03-01",
    validUntil: "2047-03-31",
    notes: null,
    lines: [
      { description: "تصميم غلاف", quantity: "10", unitPrice: "50", discountAmount: "0", revenueAccountId: revenueId.toString() },
      { description: "تدقيق لغوي", quantity: "4", unitPrice: "25", discountAmount: "10", revenueAccountId: revenueId.toString() },
    ],
  });

  it("sends and confirms a quotation, drafts invoices within open quantities, and releases a cancelled draft", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/sales-orders").set(headers).send(quotation()).expect(201);
    expect(created.body).toMatchObject({ status: "DRAFT", total: "590.0000", version: 1, customerName: "عميل أوامر البيع", orderCode: null });
    expect(created.body.quotationCode).toMatch(/^QT-\d{6}$/);
    const id = created.body.id as string;
    await agent.post("/api/v1/sales-orders").set(headers).send({ ...quotation(), lines: [{ ...quotation().lines[0], discountAmount: "600" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_DISCOUNT"));
    await agent.post("/api/v1/sales-orders").set(headers).send({ ...quotation(), validUntil: "2047-02-01" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_DATE"));

    await agent.post(`/api/v1/sales-orders/${id}/send`).set(headers).send({ version: 1 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "SENT", version: 2 }));
    const revised = await agent.patch(`/api/v1/sales-orders/${id}`).set(headers).send({ ...quotation(), version: 2, notes: "سعر خاص" }).expect(200);
    expect(revised.body).toMatchObject({ status: "SENT", version: 3, notes: "سعر خاص" });
    await agent.patch(`/api/v1/sales-orders/${id}`).set(headers).send({ ...quotation(), version: 2 }).expect(409);

    const invoiceBody = { fiscalPeriodId: periodId.toString(), documentDate: "2047-03-10", dueDate: "2047-04-10", exchangeRate: "1.00000000",
      lines: [{ lineNumber: 1, quantity: "4" }, { lineNumber: 2, quantity: "2" }] };
    const draftInvoice = (key: string, body: object = invoiceBody) => agent.post(`/api/v1/sales-orders/${id}/invoices`).set(headers).set("Idempotency-Key", key).send(body);
    await draftInvoice("it-so-invoice-before-confirm").expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const confirmed = await agent.post(`/api/v1/sales-orders/${id}/confirm`).set(headers).send({ version: 3 }).expect(200);
    expect(confirmed.body).toMatchObject({ status: "CONFIRMED", version: 4, quotationCode: created.body.quotationCode });
    expect(confirmed.body.orderCode).toMatch(/^SO-\d{6}$/);
    await agent.patch(`/api/v1/sales-orders/${id}`).set(headers).send({ ...quotation(), version: 4 })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));

    const [first, retry] = await Promise.all([draftInvoice("it-so-invoice-first"), draftInvoice("it-so-invoice-first")]);
    expect([first.status, retry.status], JSON.stringify([first.body, retry.body])).toEqual([201, 201]);
    expect(retry.body).toEqual(first.body);
    expect(first.body.order.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["4.000000", "2.000000"]);
    const invoice = await agent.get(`/api/v1/sales-invoices/${first.body.salesInvoiceId}`).expect(200);
    // 4 × 50 + (2 × 25 − half of the 10 discount).
    expect(invoice.body).toMatchObject({ total: "245.0000", customerId: customerId.toString() });
    expect(invoice.body.document.description).toBe(`${confirmed.body.orderCode} — عميل أوامر البيع`);

    await draftInvoice("it-so-invoice-too-much", { ...invoiceBody, lines: [{ lineNumber: 1, quantity: "7" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVOICE_EXCEEDS_ORDER"));
    await draftInvoice("it-so-invoice-bad-line", { ...invoiceBody, lines: [{ lineNumber: 3, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_LINE"));
    await draftInvoice("it-so-invoice-first", { ...invoiceBody, documentDate: "2047-03-11" }).expect(409);
    const second = await draftInvoice("it-so-invoice-second", { ...invoiceBody, lines: [{ lineNumber: 1, quantity: "6" }, { lineNumber: 2, quantity: "2" }] }).expect(201);
    expect(second.body.order.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["10.000000", "4.000000"]);
    await agent.post(`/api/v1/sales-orders/${id}/cancel`).set(headers).send({ version: 4, reason: "تراجع العميل" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));

    const secondInvoice = await agent.get(`/api/v1/sales-invoices/${second.body.salesInvoiceId}`).expect(200);
    await agent.post(`/api/v1/sales-invoices/${second.body.salesInvoiceId}/cancel`).set(headers).send({ version: secondInvoice.body.document.version, reason: "فاتورة مكررة" }).expect(200);
    const released = await agent.get(`/api/v1/sales-orders/${id}`).expect(200);
    expect(released.body.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["4.000000", "2.000000"]);
    expect(released.body.invoices.map((row: { status: string }) => row.status)).toEqual(["DRAFT", "CANCELLED"]);

    await agent.post(`/api/v1/sales-orders/${id}/close`).set(headers).send({ version: 4 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "CLOSED", version: 5 }));
    await draftInvoice("it-so-invoice-closed", { ...invoiceBody, lines: [{ lineNumber: 1, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const listed = await agent.get("/api/v1/sales-orders").query({ status: "CLOSED", customerId: customerId.toString() }).expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([id]);
  }, 30_000);

  it("rejects an expired quotation, needs a warehouse for stocked lines, and cancels an unused order", async () => {
    const { agent, headers } = await signIn();
    const expired = await agent.post("/api/v1/sales-orders").set(headers).send({ ...quotation(), quotationDate: "2047-02-01", validUntil: "2047-03-04" }).expect(201);
    await agent.post(`/api/v1/sales-orders/${expired.body.id}/confirm`).set(headers).send({ version: 1 })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("QUOTATION_EXPIRED"));
    // The last valid day still confirms.
    const lastDay = await agent.post("/api/v1/sales-orders").set(headers).send({ ...quotation(), validUntil: "2047-03-05" }).expect(201);
    await agent.post(`/api/v1/sales-orders/${lastDay.body.id}/confirm`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/sales-orders/${lastDay.body.id}/cancel`).set(headers).send({ version: 2, reason: "لم يعد مطلوبًا" }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "CANCELLED", cancelReason: "لم يعد مطلوبًا" }));

    const stocked = { ...quotation(), lines: [{ inventoryItemId: itemId.toString(), description: "صنف مخزني", quantity: "3", unitPrice: "8", discountAmount: "0", revenueAccountId: revenueId.toString() }] };
    await agent.post("/api/v1/sales-orders").set(headers).send(stocked)
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_WAREHOUSE"));
    const withWarehouse = await agent.post("/api/v1/sales-orders").set(headers).send({ ...stocked, warehouseId: warehouseId.toString() }).expect(201);
    expect(withWarehouse.body.warehouse).toMatchObject({ code: "IT-SO-WH" });
    await agent.get("/api/v1/sales-orders/999999999").expect(404);
  }, 30_000);

  it("records delivery notes within ordered quantities without limiting invoicing, and cancels one (ADR-080)", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/sales-orders").set(headers).send(quotation()).expect(201);
    const id = created.body.id as string;
    const deliver = (key: string, body: object) => agent.post(`/api/v1/sales-orders/${id}/deliveries`).set(headers).set("Idempotency-Key", key).send(body);
    const deliveryBody = { deliveryDate: "2047-03-06", receivedBy: "  مدير المستودع  ", notes: null, lines: [{ lineNumber: 1, quantity: "6" }] };
    await deliver("it-so-delivery-draft", deliveryBody).expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    await agent.post(`/api/v1/sales-orders/${id}/confirm`).set(headers).send({ version: 1 }).expect(200);

    const [first, retry] = await Promise.all([deliver("it-so-delivery-first", deliveryBody), deliver("it-so-delivery-first", deliveryBody)]);
    expect([first.status, retry.status], JSON.stringify([first.body, retry.body])).toEqual([201, 201]);
    expect(retry.body).toEqual(first.body);
    const delivery = first.body.order.deliveries[0];
    expect(delivery).toMatchObject({ status: "DELIVERED", deliveryDate: "2047-03-06", receivedBy: "مدير المستودع", version: 1, lines: [{ lineNumber: 1, quantity: "6.000000" }] });
    expect(delivery.code).toMatch(/^DN-\d{6}$/);
    expect(first.body.order.lines.map((line: { deliveredQuantity: string }) => line.deliveredQuantity)).toEqual(["6.000000", "0.000000"]);

    await deliver("it-so-delivery-too-much", { ...deliveryBody, lines: [{ lineNumber: 1, quantity: "5" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("DELIVERY_EXCEEDS_ORDER"));
    await deliver("it-so-delivery-early", { ...deliveryBody, deliveryDate: "2047-02-28" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_DATE"));
    await deliver("it-so-delivery-dup-line", { ...deliveryBody, lines: [{ lineNumber: 2, quantity: "1" }, { lineNumber: 2, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_LINE"));
    await deliver("it-so-delivery-first", { ...deliveryBody, deliveryDate: "2047-03-07" }).expect(409);

    // Invoicing is not limited by what was delivered: line 2 was never delivered.
    await agent.post(`/api/v1/sales-orders/${id}/invoices`).set(headers).set("Idempotency-Key", "it-so-delivery-invoice")
      .send({ fiscalPeriodId: periodId.toString(), documentDate: "2047-03-10", dueDate: "2047-04-10", exchangeRate: "1.00000000", lines: [{ lineNumber: 2, quantity: "4" }] })
      .expect(201);

    const cancel = (deliveryId: string, version: number) => agent.post(`/api/v1/sales-orders/${id}/deliveries/${deliveryId}/cancel`).set(headers).send({ version, reason: "سُجّل خطأً" });
    await cancel(delivery.id, 2).expect(409);
    await cancel("999999999", 1).expect(404).expect(({ body }) => expect(body.reason).toBe("DELIVERY_NOT_FOUND"));
    const cancelled = await cancel(delivery.id, 1).expect(200);
    expect(cancelled.body.deliveries[0]).toMatchObject({ status: "CANCELLED", cancelReason: "سُجّل خطأً", version: 2 });
    expect(cancelled.body.lines[0].deliveredQuantity).toBe("0.000000");
    await cancel(delivery.id, 2).expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const full = await deliver("it-so-delivery-full", { ...deliveryBody, lines: [{ lineNumber: 1, quantity: "10" }, { lineNumber: 2, quantity: "4" }] }).expect(201);
    expect(full.body.order.lines.map((line: { deliveredQuantity: string }) => line.deliveredQuantity)).toEqual(["10.000000", "4.000000"]);

    await agent.post(`/api/v1/sales-orders/${id}/close`).set(headers).send({ version: 2 }).expect(200);
    await deliver("it-so-delivery-closed", { ...deliveryBody, lines: [{ lineNumber: 1, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const audit = await prisma!.auditLog.findMany({ where: { companyId, entityType: "SALES_ORDER", entityId: id }, select: { action: true } });
    expect(audit.map((row) => row.action)).toEqual(expect.arrayContaining(["SALES_ORDER_DELIVERED", "SALES_DELIVERY_CANCELLED"]));
  }, 30_000);
});

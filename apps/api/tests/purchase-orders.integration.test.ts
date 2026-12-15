import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createPurchaseInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { PurchaseOrderService } from "../src/purchases/purchase-order-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("purchase orders drafting purchase invoices (ADR-033) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, yearId: bigint, periodId: bigint, currencyId: bigint;
  let apId: bigint, expenseId: bigint, supplierId: bigint;
  const operations = ["CREATE_PURCHASE_ORDER_INVOICE", "POST_PURCHASE_INVOICE"];

  async function removeOrders() {
    const where = { companyId, purchaseOrder: { supplier: { code: "IT-PO-SUP" } } };
    await prisma!.purchaseOrderInvoiceLine.deleteMany({ where: { companyId, orderInvoice: where } });
    await prisma!.purchaseOrderInvoice.deleteMany({ where });
    await prisma!.purchaseOrderLine.deleteMany({ where });
    await prisma!.purchaseOrder.deleteMany({ where: { companyId, supplier: { code: "IT-PO-SUP" } } });
  }

  async function removeYear(id: bigint) {
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    await prisma!.payableItem.deleteMany({ where: { companyId, purchaseInvoice: inYear } });
    await prisma!.purchaseInvoice.updateMany({ where: inYear, data: { apJournalLineId: null } });
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
    await prisma!.journalEntry.deleteMany({ where: inYear });
    await prisma!.purchaseInvoiceLine.deleteMany({ where: { companyId, purchaseInvoice: inYear } });
    await prisma!.purchaseInvoice.deleteMany({ where: inYear });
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
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-PO-2046" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.supplier.deleteMany({ where: { companyId, code: "IT-PO-SUP" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-PO-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    apId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-PO-AP", nameAr: "ذمم موردي أوامر الشراء", level: 1, allowsPosting: true } })).id;
    expenseId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.EXPENSE!, code: "IT-PO-EXP", nameAr: "مصروف أوامر الشراء", level: 1, allowsPosting: true } })).id;
    supplierId = (await prisma!.supplier.create({ data: { companyId, payableAccountId: apId, code: "IT-PO-SUP", nameAr: "مورد أوامر الشراء" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-PO-2046", startDate: new Date("2046-01-01T00:00:00.000Z"), endDate: new Date("2046-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة أوامر الشراء", startDate: new Date("2046-01-01T00:00:00.000Z"), endDate: new Date("2046-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const purchaseInvoices = createPurchaseInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, purchaseInvoices, purchaseOrders: new PurchaseOrderService(prisma!, purchaseInvoices) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["PURCHASE_ORDER", "PURCHASE_INVOICE"] } } });
    await removeOrders();
    if (yearId) await removeYear(yearId);
    if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
    await prisma.account.deleteMany({ where: { companyId, id: { in: [apId, expenseId].filter(Boolean) } } });
    await prisma.$disconnect();
  });

  it("approves an order, drafts invoices only within open quantities, and releases a cancelled draft", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const headers = { "X-CSRF-Token": login.body.csrfToken };
    const orderBody = {
      supplierId: supplierId.toString(),
      warehouseId: null,
      currencyId: currencyId.toString(),
      orderDate: "2046-03-01",
      expectedDate: "2046-03-15",
      notes: null,
      lines: [
        { description: "ورق طباعة", quantity: "10", unitPrice: "5", discountAmount: "0", debitAccountId: expenseId.toString() },
        { description: "حبر", quantity: "4", unitPrice: "25", discountAmount: "10", debitAccountId: expenseId.toString() },
      ],
    };
    const created = await agent.post("/api/v1/purchase-orders").set(headers).send(orderBody).expect(201);
    expect(created.body).toMatchObject({ status: "DRAFT", total: "140.0000", version: 1, supplierName: "مورد أوامر الشراء" });
    expect(created.body.code).toMatch(/^PO-\d{6}$/);
    const id = created.body.id as string;
    await agent.post("/api/v1/purchase-orders").set(headers).send({ ...orderBody, lines: [{ ...orderBody.lines[0], discountAmount: "60" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_DISCOUNT"));
    const updated = await agent.patch(`/api/v1/purchase-orders/${id}`).set(headers).send({ ...orderBody, version: 1, notes: "توريد شهري" }).expect(200);
    expect(updated.body).toMatchObject({ version: 2, notes: "توريد شهري" });
    await agent.patch(`/api/v1/purchase-orders/${id}`).set(headers).send({ ...orderBody, version: 1 }).expect(409);

    const invoiceBody = { fiscalPeriodId: periodId.toString(), documentDate: "2046-03-10", dueDate: "2046-04-10", exchangeRate: "1.00000000", supplierInvoiceNumber: "SUP-PO-1",
      lines: [{ lineNumber: 1, quantity: "4" }, { lineNumber: 2, quantity: "2" }] };
    const draftInvoice = (key: string, body: object = invoiceBody) => agent.post(`/api/v1/purchase-orders/${id}/invoices`).set(headers).set("Idempotency-Key", key).send(body);
    await draftInvoice("it-po-invoice-draft-state").expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    await agent.post(`/api/v1/purchase-orders/${id}/approve`).set(headers).send({ version: 2 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "APPROVED", version: 3 }));

    const [first, retry] = await Promise.all([draftInvoice("it-po-invoice-first"), draftInvoice("it-po-invoice-first")]);
    expect([first.status, retry.status], JSON.stringify([first.body, retry.body])).toEqual([201, 201]);
    expect(retry.body).toEqual(first.body);
    expect(first.body.order.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["4.000000", "2.000000"]);
    const invoice = await agent.get(`/api/v1/purchase-invoices/${first.body.purchaseInvoiceId}`).expect(200);
    // 4 × 5 + (2 × 25 − half of the 10 discount).
    expect(invoice.body).toMatchObject({ document: { status: "DRAFT" }, total: "65.0000", supplierInvoiceNumber: "SUP-PO-1" });
    await agent.post(`/api/v1/purchase-invoices/${first.body.purchaseInvoiceId}/post`).set(headers).set("Idempotency-Key", "it-po-post-first").send({ version: invoice.body.document.version }).expect(200);

    await draftInvoice("it-po-invoice-too-much", { ...invoiceBody, lines: [{ lineNumber: 1, quantity: "7" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVOICE_EXCEEDS_ORDER"));
    await draftInvoice("it-po-invoice-bad-line", { ...invoiceBody, lines: [{ lineNumber: 3, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_LINE"));
    const second = await draftInvoice("it-po-invoice-second", { ...invoiceBody, supplierInvoiceNumber: "SUP-PO-2", lines: [{ lineNumber: 1, quantity: "6" }, { lineNumber: 2, quantity: "2" }] }).expect(201);
    expect(second.body.order.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["10.000000", "4.000000"]);
    await agent.post(`/api/v1/purchase-orders/${id}/cancel`).set(headers).send({ version: 3, reason: "لم يعد مطلوبًا" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));

    const secondInvoice = await agent.get(`/api/v1/purchase-invoices/${second.body.purchaseInvoiceId}`).expect(200);
    await agent.post(`/api/v1/purchase-invoices/${second.body.purchaseInvoiceId}/cancel`).set(headers).send({ version: secondInvoice.body.document.version, reason: "فاتورة مورد مكررة" }).expect(200);
    const released = await agent.get(`/api/v1/purchase-orders/${id}`).expect(200);
    expect(released.body.lines.map((line: { invoicedQuantity: string }) => line.invoicedQuantity)).toEqual(["4.000000", "2.000000"]);
    expect(released.body.invoices.map((row: { status: string }) => row.status)).toEqual(["POSTED", "CANCELLED"]);

    await agent.post(`/api/v1/purchase-orders/${id}/close`).set(headers).send({ version: 3 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "CLOSED", version: 4 }));
    await draftInvoice("it-po-invoice-closed", { ...invoiceBody, lines: [{ lineNumber: 1, quantity: "1" }] })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const listed = await agent.get("/api/v1/purchase-orders").query({ status: "CLOSED", supplierId: supplierId.toString() }).expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([id]);

    const draft = await agent.post("/api/v1/purchase-orders").set(headers).send(orderBody).expect(201);
    await agent.post(`/api/v1/purchase-orders/${draft.body.id}/cancel`).set(headers).send({ version: 1, reason: "طلب مكرر" }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "CANCELLED", cancelReason: "طلب مكرر" }));
  }, 30_000);
});

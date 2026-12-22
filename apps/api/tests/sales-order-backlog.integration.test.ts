import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { createSalesInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { salesOrderBacklog } from "../src/sales/sales-order-backlog.js";
import { SalesOrderService } from "../src/sales/sales-order-service.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-083: the open sales-order backlog report and its export.
describe.runIf(enabled)("sales order backlog (ADR-083) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, periodId: bigint, yearId: bigint, currencyId: bigint;
  let arId: bigint, revenueId: bigint, customerId: bigint, warehouseId: bigint, headOfficeId: bigint, otherBranchId: bigint;
  let foreignCompanyId: bigint | undefined, scopedUserId: bigint | undefined;
  const operations = ["CREATE_SALES_ORDER_INVOICE", "CREATE_SALES_DELIVERY"];

  async function removeOrders() {
    const where = { companyId, salesOrder: { customer: { code: "IT-SOB-CUST" } } };
    await prisma!.salesOrderInvoiceLine.deleteMany({ where: { companyId, salesOrderInvoice: where } });
    await prisma!.salesOrderInvoice.deleteMany({ where });
    await prisma!.salesDeliveryLine.deleteMany({ where: { companyId, delivery: where } });
    await prisma!.salesDelivery.deleteMany({ where });
    await prisma!.salesOrderLine.deleteMany({ where });
    await prisma!.salesOrder.deleteMany({ where: { companyId, customer: { code: "IT-SOB-CUST" } } });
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
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-SOB-2048" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, action: "SALES_ORDER_BACKLOG_EXPORTED" } });
    await prisma!.customer.deleteMany({ where: { companyId, code: "IT-SOB-CUST" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-SOB-WH" } });
    await prisma!.branch.deleteMany({ where: { companyId, code: "IT-SOB-BR" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-SOB-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-SOB-AR", nameAr: "ذمم أوامر مفتوحة", level: 1, allowsPosting: true } })).id;
    revenueId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.REVENUE!, code: "IT-SOB-REV", nameAr: "إيراد أوامر مفتوحة", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-SOB-CUST", nameAr: "عميل الأوامر المفتوحة" } })).id;
    headOfficeId = await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId));
    otherBranchId = (await prisma!.branch.create({ data: { companyId, code: "IT-SOB-BR", nameAr: "فرع آخر" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: headOfficeId, code: "IT-SOB-WH", nameAr: "مستودع الأوامر المفتوحة" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-SOB-2048", startDate: new Date("2048-01-01T00:00:00.000Z"), endDate: new Date("2048-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة الأوامر المفتوحة", startDate: new Date("2048-01-01T00:00:00.000Z"), endDate: new Date("2048-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const salesInvoices = createSalesInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    const clock = () => new Date("2048-03-05T09:00:00.000Z");
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, salesInvoices, salesOrders: new SalesOrderService(prisma!, salesInvoices, clock) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["SALES_ORDER", "SALES_INVOICE", "REPORT"] } } });
    await removeOrders();
    if (foreignCompanyId) {
      await prisma.salesOrderLine.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.salesOrder.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.customer.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.account.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.companyCurrency.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.company.delete({ where: { id: foreignCompanyId } });
    }
    if (scopedUserId) {
      await prisma.userBranchAccess.deleteMany({ where: { companyId, userId: scopedUserId } });
      await prisma.userCompany.deleteMany({ where: { companyId, userId: scopedUserId } });
      await prisma.user.delete({ where: { id: scopedUserId } });
    }
    if (yearId) await removeYear(yearId);
    if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
    if (warehouseId) await prisma.warehouse.deleteMany({ where: { id: warehouseId, companyId } });
    if (otherBranchId) await prisma.branch.deleteMany({ where: { id: otherBranchId, companyId } });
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
    warehouseId: warehouseId.toString(),
    currencyId: currencyId.toString(),
    quotationDate: "2048-03-01",
    validUntil: "2048-03-31",
    notes: null,
    lines: [
      { description: "تصميم غلاف", quantity: "10", unitPrice: "50", discountAmount: "0", revenueAccountId: revenueId.toString() },
      { description: "تدقيق لغوي", quantity: "4", unitPrice: "25", discountAmount: "10", revenueAccountId: revenueId.toString() },
    ],
  });

  it("reports remaining delivery and invoice quantities and values, with filters, asOf and export", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/sales-orders").set(headers).send(quotation()).expect(201);
    const id = created.body.id as string;
    // A draft and a closed order stay out of the backlog.
    const draft = await agent.post("/api/v1/sales-orders").set(headers).send(quotation()).expect(201);
    const closed = await agent.post("/api/v1/sales-orders").set(headers).send(quotation()).expect(201);
    await agent.post(`/api/v1/sales-orders/${closed.body.id}/confirm`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/sales-orders/${closed.body.id}/close`).set(headers).send({ version: 2 }).expect(200);

    await agent.post(`/api/v1/sales-orders/${id}/confirm`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/sales-orders/${id}/deliveries`).set(headers).set("Idempotency-Key", "it-sob-delivery")
      .send({ deliveryDate: "2048-03-06", receivedBy: null, notes: null, lines: [{ lineNumber: 1, quantity: "6" }] }).expect(201);
    const cancelledDelivery = await agent.post(`/api/v1/sales-orders/${id}/deliveries`).set(headers).set("Idempotency-Key", "it-sob-delivery-cancelled")
      .send({ deliveryDate: "2048-03-07", receivedBy: null, notes: null, lines: [{ lineNumber: 2, quantity: "1" }] }).expect(201);
    const deliveryId = cancelledDelivery.body.order.deliveries[1].id as string;
    await agent.post(`/api/v1/sales-orders/${id}/deliveries/${deliveryId}/cancel`).set(headers).send({ version: 1, reason: "سُجّل خطأً" }).expect(200);
    await agent.post(`/api/v1/sales-orders/${id}/invoices`).set(headers).set("Idempotency-Key", "it-sob-invoice")
      .send({ fiscalPeriodId: periodId.toString(), documentDate: "2048-03-10", dueDate: "2048-04-10", exchangeRate: "1.00000000", lines: [{ lineNumber: 1, quantity: "4" }, { lineNumber: 2, quantity: "2" }] }).expect(201);

    const report = await agent.get("/api/v1/reports/sales-order-backlog").query({ customerId: customerId.toString() }).expect(200);
    expect(report.body.asOf).toBeNull();
    expect(report.body.rows.map((row: { orderId: string }) => row.orderId)).toEqual([id, id]);
    expect(report.body.rows[0]).toMatchObject({
      customerName: "عميل الأوامر المفتوحة", lineNumber: 1,
      orderedQuantity: "10.000000", deliveredQuantity: "6.000000", invoicedQuantity: "4.000000",
      remainingDeliveryQuantity: "4.000000", remainingInvoiceQuantity: "6.000000",
      remainingDeliveryValue: "200.0000", remainingValue: "300.0000",
    });
    // Line 2: net 90, nothing delivered (the note was cancelled), half invoiced.
    expect(report.body.rows[1]).toMatchObject({
      lineNumber: 2, deliveredQuantity: "0.000000", invoicedQuantity: "2.000000",
      remainingDeliveryQuantity: "4.000000", remainingInvoiceQuantity: "2.000000",
      remainingDeliveryValue: "90.0000", remainingValue: "45.0000",
    });
    expect(report.body.totalsByCurrency).toHaveLength(1);
    expect(report.body.totalsByCurrency[0]).toMatchObject({ orderCount: 1, lineCount: 2, remainingDeliveryValue: "290.0000", remainingValue: "345.0000" });
    expect(report.body.rows.map((row: { orderId: string }) => row.orderId)).not.toContain(draft.body.id);

    // asOf on the confirmation day: the order is in, later delivery/invoice are not.
    const asOf = await agent.get("/api/v1/reports/sales-order-backlog").query({ customerId: customerId.toString(), asOf: "2048-03-05" }).expect(200);
    expect(asOf.body.rows[0]).toMatchObject({ deliveredQuantity: "0.000000", invoicedQuantity: "0.000000", remainingValue: "500.0000" });
    const beforeConfirm = await agent.get("/api/v1/reports/sales-order-backlog").query({ customerId: customerId.toString(), asOf: "2048-03-04" }).expect(200);
    expect(beforeConfirm.body.rows).toEqual([]);

    // Branch filter follows the warehouse's branch; an unknown branch is not found.
    const byBranch = await agent.get("/api/v1/reports/sales-order-backlog").query({ customerId: customerId.toString(), branchId: headOfficeId.toString() }).expect(200);
    expect(byBranch.body.rows).toHaveLength(2);
    const otherBranch = await agent.get("/api/v1/reports/sales-order-backlog").query({ customerId: customerId.toString(), branchId: otherBranchId.toString() }).expect(200);
    expect(otherBranch.body.rows).toEqual([]);
    await agent.get("/api/v1/reports/sales-order-backlog").query({ branchId: "999999999" }).expect(404);

    // Export in all three formats, with the same figures and an audit row.
    const csv = await agent.get("/api/v1/reports/sales-order-backlog/export/csv").query({ customerId: customerId.toString() }).expect(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("تصميم غلاف");
    expect(csv.text).toContain("345.0000");
    const xlsx = await agent.get("/api/v1/reports/sales-order-backlog/export/xlsx").query({ customerId: customerId.toString() }).expect(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    const pdf = await agent.get("/api/v1/reports/sales-order-backlog/export/pdf").query({ customerId: customerId.toString() }).expect(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    const audit = await prisma!.auditLog.findMany({ where: { companyId, action: "SALES_ORDER_BACKLOG_EXPORTED" }, select: { details: true } });
    expect(audit).toHaveLength(3);
  }, 60_000);

  it("keeps other companies and out-of-scope branches out", async () => {
    const assignment = await prisma!.userCompany.findFirstOrThrow({ where: { userId, companyId }, include: { company: true } });
    const foreign = await prisma!.company.create({
      data: { organizationId: assignment.company.organizationId, baseCurrencyId: currencyId, name: `IT-SOB-FOREIGN-${Date.now()}`, timezone: "Asia/Riyadh" },
    });
    foreignCompanyId = foreign.id;
    await prisma!.companyCurrency.create({ data: { companyId: foreign.id, currencyId, isActive: true } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const foreignAr = await prisma!.account.create({ data: { companyId: foreign.id, accountTypeId: types.ASSET!, code: "IT-SOB-F-AR", nameAr: "ذمم أجنبية", level: 1, allowsPosting: true } });
    const foreignRevenue = await prisma!.account.create({ data: { companyId: foreign.id, accountTypeId: types.REVENUE!, code: "IT-SOB-F-REV", nameAr: "إيراد أجنبي", level: 1, allowsPosting: true } });
    const foreignCustomer = await prisma!.customer.create({ data: { companyId: foreign.id, receivableAccountId: foreignAr.id, code: "IT-SOB-F-CUST", nameAr: "عميل أجنبي" } });
    const foreignOrder = await prisma!.salesOrder.create({
      data: {
        companyId: foreign.id, quotationCode: "QT-FOREIGN", orderCode: "SO-FOREIGN", customerId: foreignCustomer.id,
        currencyId, quotationDate: new Date("2048-03-01T00:00:00.000Z"), status: "CONFIRMED",
        customerNameSnapshot: "عميل أجنبي", total: "100.0000", createdById: userId,
      },
    });
    await prisma!.salesOrderLine.create({
      data: { companyId: foreign.id, salesOrderId: foreignOrder.id, lineNumber: 1, description: "بند أجنبي", quantity: "1", unitPrice: "100", discountAmount: "0", netAmount: "100", revenueAccountId: foreignRevenue.id },
    });
    const mine = await salesOrderBacklog(prisma!, { companyId, userId }, { customerId });
    expect(mine.rows.map((row) => row.orderId)).not.toContain(foreignOrder.id.toString());
    const foreignReport = await salesOrderBacklog(prisma!, { companyId: foreign.id, userId }, {});
    expect(foreignReport.rows.map((row) => row.orderId)).toEqual([foreignOrder.id.toString()]);

    // A user limited to the other branch sees none of the head-office orders,
    // and asking for the head office by name is refused.
    const scoped = await prisma!.user.create({ data: { emailNormalized: "sob-scoped@mcap.local", displayName: "Backlog scoped" } });
    scopedUserId = scoped.id;
    await prisma!.userCompany.create({ data: { userId: scopedUserId, companyId } });
    await prisma!.userBranchAccess.create({ data: { companyId, userId: scopedUserId, branchId: otherBranchId } });
    const scopedReport = await salesOrderBacklog(prisma!, { companyId, userId: scopedUserId }, { customerId });
    expect(scopedReport.rows).toEqual([]);
    await expect(salesOrderBacklog(prisma!, { companyId, userId: scopedUserId }, { branchId: headOfficeId }))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  }, 60_000);
});

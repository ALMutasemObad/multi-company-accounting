import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { createPurchaseInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { purchaseOrderBacklog } from "../src/purchases/purchase-order-backlog.js";
import { PurchaseOrderService } from "../src/purchases/purchase-order-service.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

// ADR-084: the open purchase-order backlog report and its export.
describe.runIf(enabled)("purchase order backlog (ADR-084) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, periodId: bigint, yearId: bigint, currencyId: bigint;
  let apId: bigint, expenseId: bigint, supplierId: bigint, warehouseId: bigint, headOfficeId: bigint, otherBranchId: bigint;
  let foreignCompanyId: bigint | undefined, scopedUserId: bigint | undefined;
  const operations = ["CREATE_PURCHASE_ORDER_INVOICE", "CREATE_PURCHASE_RECEIPT"];

  async function removeOrders() {
    const where = { companyId, purchaseOrder: { supplier: { code: "IT-POB-SUP" } } };
    await prisma!.purchaseOrderInvoiceLine.deleteMany({ where: { companyId, orderInvoice: where } });
    await prisma!.purchaseOrderInvoice.deleteMany({ where });
    await prisma!.purchaseReceiptLine.deleteMany({ where: { companyId, receipt: where } });
    await prisma!.purchaseReceipt.deleteMany({ where });
    await prisma!.purchaseOrderLine.deleteMany({ where });
    await prisma!.purchaseOrder.deleteMany({ where: { companyId, supplier: { code: "IT-POB-SUP" } } });
  }

  async function removeYear(id: bigint) {
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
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
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-POB-2049" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, action: "PURCHASE_ORDER_BACKLOG_EXPORTED" } });
    await prisma!.supplier.deleteMany({ where: { companyId, code: "IT-POB-SUP" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-POB-WH" } });
    await prisma!.branch.deleteMany({ where: { companyId, code: "IT-POB-BR" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-POB-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    apId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-POB-AP", nameAr: "ذمم أوامر شراء مفتوحة", level: 1, allowsPosting: true } })).id;
    expenseId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.EXPENSE!, code: "IT-POB-EXP", nameAr: "مصروف أوامر شراء مفتوحة", level: 1, allowsPosting: true } })).id;
    supplierId = (await prisma!.supplier.create({ data: { companyId, payableAccountId: apId, code: "IT-POB-SUP", nameAr: "مورد الأوامر المفتوحة" } })).id;
    headOfficeId = await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId));
    otherBranchId = (await prisma!.branch.create({ data: { companyId, code: "IT-POB-BR", nameAr: "فرع آخر" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: headOfficeId, code: "IT-POB-WH", nameAr: "مستودع الأوامر المفتوحة" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-POB-2049", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة الأوامر المفتوحة", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const purchaseInvoices = createPurchaseInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, purchaseInvoices, purchaseOrders: new PurchaseOrderService(prisma!, purchaseInvoices) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["PURCHASE_ORDER", "PURCHASE_INVOICE", "REPORT"] } } });
    await removeOrders();
    if (foreignCompanyId) {
      await prisma.purchaseOrderLine.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.purchaseOrder.deleteMany({ where: { companyId: foreignCompanyId } });
      await prisma.supplier.deleteMany({ where: { companyId: foreignCompanyId } });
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
    if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
    if (warehouseId) await prisma.warehouse.deleteMany({ where: { id: warehouseId, companyId } });
    if (otherBranchId) await prisma.branch.deleteMany({ where: { id: otherBranchId, companyId } });
    await prisma.account.deleteMany({ where: { companyId, id: { in: [apId, expenseId].filter(Boolean) } } });
    await prisma.$disconnect();
  });

  async function signIn() {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    return { agent, headers: { "X-CSRF-Token": login.body.csrfToken } };
  }

  const orderBody = () => ({
    supplierId: supplierId.toString(),
    warehouseId: warehouseId.toString(),
    currencyId: currencyId.toString(),
    orderDate: "2049-03-01",
    expectedDate: "2049-03-15",
    notes: null,
    lines: [
      { description: "ورق طباعة فاخر", quantity: "10", unitPrice: "50", discountAmount: "0", debitAccountId: expenseId.toString() },
      { description: "أجور نقل", quantity: "4", unitPrice: "25", discountAmount: "10", debitAccountId: expenseId.toString() },
    ],
  });

  it("reports remaining receipt and invoice quantities and values, with filters, asOf and export", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/purchase-orders").set(headers).send(orderBody()).expect(201);
    const id = created.body.id as string;
    // A draft and a closed order stay out of the backlog.
    const draft = await agent.post("/api/v1/purchase-orders").set(headers).send(orderBody()).expect(201);
    const closed = await agent.post("/api/v1/purchase-orders").set(headers).send(orderBody()).expect(201);
    await agent.post(`/api/v1/purchase-orders/${closed.body.id}/approve`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/purchase-orders/${closed.body.id}/close`).set(headers).send({ version: 2 }).expect(200);

    await agent.post(`/api/v1/purchase-orders/${id}/approve`).set(headers).send({ version: 1 }).expect(200);
    await agent.post(`/api/v1/purchase-orders/${id}/receipts`).set(headers).set("Idempotency-Key", "it-pob-receipt")
      .send({ receiptDate: "2049-03-06", supplierDeliveryNote: "DN-POB-1", lines: [{ lineNumber: 1, quantity: "6" }] }).expect(201);
    const cancelledReceipt = await agent.post(`/api/v1/purchase-orders/${id}/receipts`).set(headers).set("Idempotency-Key", "it-pob-receipt-cancelled")
      .send({ receiptDate: "2049-03-07", lines: [{ lineNumber: 2, quantity: "1" }] }).expect(201);
    await agent.post(`/api/v1/purchase-orders/${id}/receipts/${cancelledReceipt.body.purchaseReceiptId}/cancel`).set(headers)
      .send({ version: 1, reason: "خطأ في العد" }).expect(200);
    await agent.post(`/api/v1/purchase-orders/${id}/invoices`).set(headers).set("Idempotency-Key", "it-pob-invoice")
      .send({ fiscalPeriodId: periodId.toString(), documentDate: "2049-03-10", dueDate: "2049-04-10", exchangeRate: "1.00000000", supplierInvoiceNumber: "SUP-POB-1", lines: [{ lineNumber: 1, quantity: "4" }, { lineNumber: 2, quantity: "2" }] }).expect(201);

    const report = await agent.get("/api/v1/reports/purchase-order-backlog").query({ supplierId: supplierId.toString() }).expect(200);
    expect(report.body.asOf).toBeNull();
    expect(report.body.rows.map((row: { orderId: string }) => row.orderId)).toEqual([id, id]);
    expect(report.body.rows[0]).toMatchObject({
      supplierName: "مورد الأوامر المفتوحة", lineNumber: 1, expectedDate: "2049-03-15",
      orderedQuantity: "10.000000", receivedQuantity: "6.000000", invoicedQuantity: "4.000000",
      remainingReceiptQuantity: "4.000000", remainingInvoiceQuantity: "6.000000",
      remainingReceiptValue: "200.0000", remainingValue: "300.0000",
    });
    // Line 2: net 90, nothing received (the receipt was cancelled), half invoiced.
    expect(report.body.rows[1]).toMatchObject({
      lineNumber: 2, receivedQuantity: "0.000000", invoicedQuantity: "2.000000",
      remainingReceiptQuantity: "4.000000", remainingInvoiceQuantity: "2.000000",
      remainingReceiptValue: "90.0000", remainingValue: "45.0000",
    });
    expect(report.body.totalsByCurrency).toHaveLength(1);
    expect(report.body.totalsByCurrency[0]).toMatchObject({ orderCount: 1, lineCount: 2, remainingReceiptValue: "290.0000", remainingValue: "345.0000" });
    expect(report.body.rows.map((row: { orderId: string }) => row.orderId)).not.toContain(draft.body.id);

    // asOf before the receipt and invoice dates: the order is in, they are not.
    const asOf = await agent.get("/api/v1/reports/purchase-order-backlog").query({ supplierId: supplierId.toString(), asOf: "2049-03-05" }).expect(200);
    expect(asOf.body.rows[0]).toMatchObject({ receivedQuantity: "0.000000", invoicedQuantity: "0.000000", remainingValue: "500.0000" });
    const beforeApproval = await agent.get("/api/v1/reports/purchase-order-backlog").query({ supplierId: supplierId.toString(), asOf: "2000-01-01" }).expect(200);
    expect(beforeApproval.body.rows).toEqual([]);

    // Branch filter follows the warehouse's branch; an unknown branch is not found.
    const byBranch = await agent.get("/api/v1/reports/purchase-order-backlog").query({ supplierId: supplierId.toString(), branchId: headOfficeId.toString() }).expect(200);
    expect(byBranch.body.rows).toHaveLength(2);
    const otherBranch = await agent.get("/api/v1/reports/purchase-order-backlog").query({ supplierId: supplierId.toString(), branchId: otherBranchId.toString() }).expect(200);
    expect(otherBranch.body.rows).toEqual([]);
    await agent.get("/api/v1/reports/purchase-order-backlog").query({ branchId: "999999999" }).expect(404);

    // Export in all three formats, with the same figures and an audit row.
    const csv = await agent.get("/api/v1/reports/purchase-order-backlog/export/csv").query({ supplierId: supplierId.toString() }).expect(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("ورق طباعة فاخر");
    expect(csv.text).toContain("345.0000");
    const xlsx = await agent.get("/api/v1/reports/purchase-order-backlog/export/xlsx").query({ supplierId: supplierId.toString() }).expect(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    const pdf = await agent.get("/api/v1/reports/purchase-order-backlog/export/pdf").query({ supplierId: supplierId.toString() }).expect(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    const audit = await prisma!.auditLog.findMany({ where: { companyId, action: "PURCHASE_ORDER_BACKLOG_EXPORTED" }, select: { details: true } });
    expect(audit).toHaveLength(3);
  }, 60_000);

  it("keeps other companies and out-of-scope branches out", async () => {
    const assignment = await prisma!.userCompany.findFirstOrThrow({ where: { userId, companyId }, include: { company: true } });
    const foreign = await prisma!.company.create({
      data: { organizationId: assignment.company.organizationId, baseCurrencyId: currencyId, name: `IT-POB-FOREIGN-${Date.now()}`, timezone: "Asia/Riyadh" },
    });
    foreignCompanyId = foreign.id;
    await prisma!.companyCurrency.create({ data: { companyId: foreign.id, currencyId, isActive: true } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const foreignAp = await prisma!.account.create({ data: { companyId: foreign.id, accountTypeId: types.LIABILITY!, code: "IT-POB-F-AP", nameAr: "ذمم أجنبية", level: 1, allowsPosting: true } });
    const foreignExpense = await prisma!.account.create({ data: { companyId: foreign.id, accountTypeId: types.EXPENSE!, code: "IT-POB-F-EXP", nameAr: "مصروف أجنبي", level: 1, allowsPosting: true } });
    const foreignSupplier = await prisma!.supplier.create({ data: { companyId: foreign.id, payableAccountId: foreignAp.id, code: "IT-POB-F-SUP", nameAr: "مورد أجنبي" } });
    const foreignOrder = await prisma!.purchaseOrder.create({
      data: {
        companyId: foreign.id, code: "PO-FOREIGN", supplierId: foreignSupplier.id,
        currencyId, orderDate: new Date("2049-03-01T00:00:00.000Z"), status: "APPROVED",
        supplierNameSnapshot: "مورد أجنبي", total: "100.0000", createdById: userId,
      },
    });
    await prisma!.purchaseOrderLine.create({
      data: { companyId: foreign.id, purchaseOrderId: foreignOrder.id, lineNumber: 1, description: "بند أجنبي", quantity: "1", unitPrice: "100", discountAmount: "0", netAmount: "100", debitAccountId: foreignExpense.id },
    });
    const mine = await purchaseOrderBacklog(prisma!, { companyId, userId }, { supplierId });
    expect(mine.rows.map((row) => row.orderId)).not.toContain(foreignOrder.id.toString());
    const foreignReport = await purchaseOrderBacklog(prisma!, { companyId: foreign.id, userId }, {});
    expect(foreignReport.rows.map((row) => row.orderId)).toEqual([foreignOrder.id.toString()]);

    const scoped = await prisma!.user.create({ data: { emailNormalized: "pob-scoped@mcap.local", displayName: "Backlog scoped" } });
    scopedUserId = scoped.id;
    await prisma!.userCompany.create({ data: { userId: scopedUserId, companyId } });
    await prisma!.userBranchAccess.create({ data: { companyId, userId: scopedUserId, branchId: otherBranchId } });
    const scopedReport = await purchaseOrderBacklog(prisma!, { companyId, userId: scopedUserId }, { supplierId });
    expect(scopedReport.rows).toEqual([]);
    await expect(purchaseOrderBacklog(prisma!, { companyId, userId: scopedUserId }, { branchId: headOfficeId }))
      .rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  }, 60_000);
});

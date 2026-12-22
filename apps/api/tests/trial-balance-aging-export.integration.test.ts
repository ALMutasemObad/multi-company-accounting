import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../src/database.js";
import { createPurchaseInvoiceRouter } from "../src/purchases/purchase-invoice-router.js";
import { PurchaseInvoiceService } from "../src/purchases/purchase-invoice-service.js";
import { createReportRouter } from "../src/reports/report-router.js";
import { ReportService } from "../src/reports/report-service.js";
import { createSalesInvoiceRouter } from "../src/sales/sales-invoice-router.js";
import { SalesInvoiceService } from "../src/sales/sales-invoice-service.js";

// Task 16: CSV/XLSX/PDF export of the trial balance and the receivables and
// payables aging reports, with the same figures as the screens, the export
// permission, a recordExport audit row and company isolation.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const PREFIX = "TB-AGING-EXPORT-IT-";

describe.runIf(enabled)("trial balance and aging exports with MariaDB", () => {
  let userId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let customerId: bigint;
  let supplierId: bigint;

  async function cleanupCompany(target: bigint) {
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.journalLine.deleteMany({ where: { companyId: target } });
    await prisma!.journalEntry.deleteMany({ where: { companyId: target } });
    await prisma!.salesInvoice.deleteMany({ where: { companyId: target } });
    await prisma!.purchaseInvoice.deleteMany({ where: { companyId: target } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId: target } });
    await prisma!.customer.deleteMany({ where: { companyId: target } });
    await prisma!.supplier.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } }); await prisma!.masterDataCodeSequence.deleteMany({ where: { companyId: target } }); await prisma!.company.delete({ where: { id: target } });
  }

  async function fixture(name: string, amount: string) {
    const seed = await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true }, include: { company: true } });
    const company = await prisma!.company.create({
      data: { organizationId: seed.company.organizationId, baseCurrencyId: seed.company.baseCurrencyId, name, timezone: "Asia/Riyadh" },
    });
    await prisma!.companyCurrency.create({ data: { companyId: company.id, currencyId: company.baseCurrencyId, isActive: true } });
    const [assetType, liabilityType, revenueType] = await Promise.all([
      prisma!.accountType.findUniqueOrThrow({ where: { code: "ASSET" } }),
      prisma!.accountType.findUniqueOrThrow({ where: { code: "LIABILITY" } }),
      prisma!.accountType.findUniqueOrThrow({ where: { code: "REVENUE" } }),
    ]);
    const [receivable, payable, revenue] = await Promise.all([
      prisma!.account.create({ data: { companyId: company.id, accountTypeId: assetType.id, code: "1110", nameAr: "ذمم العملاء", level: 1, allowsPosting: true } }),
      prisma!.account.create({ data: { companyId: company.id, accountTypeId: liabilityType.id, code: "2110", nameAr: "ذمم الموردين", level: 1, allowsPosting: true } }),
      prisma!.account.create({ data: { companyId: company.id, accountTypeId: revenueType.id, code: "4100", nameAr: "إيراد المبيعات", level: 1, allowsPosting: true } }),
    ]);
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId: company.id, name: "2058",
        startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "2058", startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z") } },
      },
      include: { periods: true },
    });
    const periodId = year.periods[0]!.id;
    const customer = await prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: receivable.id, code: "CUS-EXP", nameAr: "عميل التصدير" } });
    const supplier = await prisma!.supplier.create({ data: { companyId: company.id, payableAccountId: payable.id, code: "SUP-EXP", nameAr: "مورد التصدير" } });
    const headOfficeId = await ensureHeadOfficeBranch(prisma!, company.id);
    const document = (documentType: "SALES_INVOICE" | "PURCHASE_INVOICE" | "MANUAL_JOURNAL", number: string) =>
      prisma!.accountingDocument.create({
        data: { branchId: headOfficeId,
          companyId: company.id, fiscalPeriodId: periodId, documentType, documentNumber: number,
          documentDate: new Date("2058-05-01T00:00:00.000Z"), description: "مستند اختبار التصدير",
          status: "POSTED", createdBy: userId, postedBy: userId, postedAt: new Date(),
        },
      });
    const salesDocument = await document("SALES_INVOICE", "SI-EXP-1");
    await prisma!.salesInvoice.create({
      data: {
        companyId: company.id, accountingDocumentId: salesDocument.id, customerId: customer.id,
        currencyId: company.baseCurrencyId, exchangeRate: "1.00000000",
        dueDate: new Date("2058-05-31T00:00:00.000Z"),
        subtotal: amount, discountTotal: "0.0000", taxableTotal: amount, taxTotal: "0.0000",
        total: amount, baseTotal: amount, customerNameSnapshot: customer.nameAr,
      },
    });
    const purchaseDocument = await document("PURCHASE_INVOICE", "PI-EXP-1");
    await prisma!.purchaseInvoice.create({
      data: {
        companyId: company.id, accountingDocumentId: purchaseDocument.id, supplierId: supplier.id,
        currencyId: company.baseCurrencyId, exchangeRate: "1.00000000",
        dueDate: new Date("2058-05-31T00:00:00.000Z"),
        subtotal: amount, discountTotal: "0.0000", taxableTotal: amount, taxTotal: "0.0000",
        total: amount, baseTotal: amount, supplierNameSnapshot: supplier.nameAr,
      },
    });
    const journalDocument = await document("MANUAL_JOURNAL", "JV-EXP-1");
    const entry = await prisma!.journalEntry.create({
      data: { companyId: company.id, accountingDocumentId: journalDocument.id, entryNumber: 1, entryDate: journalDocument.documentDate, description: journalDocument.description },
    });
    await prisma!.journalLine.createMany({
      data: [
        { companyId: company.id, journalEntryId: entry.id, lineNumber: 1, accountId: receivable.id, currencyId: company.baseCurrencyId, exchangeRate: "1.00000000", debitAmount: amount, creditAmount: "0.0000", baseDebitAmount: amount, baseCreditAmount: "0.0000" },
        { companyId: company.id, journalEntryId: entry.id, lineNumber: 2, accountId: revenue.id, currencyId: company.baseCurrencyId, exchangeRate: "1.00000000", debitAmount: "0.0000", creditAmount: amount, baseDebitAmount: "0.0000", baseCreditAmount: amount },
      ],
    });
    return { companyId: company.id, customerId: customer.id, supplierId: supplier.id };
  }

  function appFor(targetCompanyId: bigint) {
    const authorize = vi.fn().mockResolvedValue({ userId, companyId: targetCompanyId });
    const reports = new ReportService(prisma!);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createReportRouter({ authorize } as any, reports));
    app.use("/api/v1", createSalesInvoiceRouter({ authorize } as any, new SalesInvoiceService(prisma!, {} as any), reports));
    app.use("/api/v1", createPurchaseInvoiceRouter({ authorize } as any, new PurchaseInvoiceService(prisma!, {} as any), reports));
    return { app, authorize };
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    const primary = await fixture(`${PREFIX}${Date.now()}`, "500.0000");
    companyId = primary.companyId;
    customerId = primary.customerId;
    supplierId = primary.supplierId;
    foreignCompanyId = (await fixture(`${PREFIX}FOREIGN-${Date.now()}`, "999.0000")).companyId;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.$disconnect();
  });

  it("exports the trial balance and both aging reports with audit rows", async () => {
    const { app, authorize } = appFor(companyId);
    const trialCsv = await request(app).get("/api/v1/reports/trial-balance/export/csv?dateFrom=2058-01-01&dateTo=2058-12-31").expect(200);
    expect(trialCsv.text).toContain("ميزان المراجعة");
    expect(trialCsv.text).toContain('"1110","ذمم العملاء","أصول","500.0000","0.0000","500.0000"');
    expect(trialCsv.text).not.toContain("999.0000");
    const receivablesCsv = await request(app).get(`/api/v1/reports/receivables-aging/export/csv?asOf=2058-07-31&customerId=${customerId}`).expect(200);
    expect(receivablesCsv.text).toContain('"CUS-EXP","عميل التصدير","1","0.0000","0.0000","0.0000","500.0000","0.0000","500.0000"');
    const payablesCsv = await request(app).get(`/api/v1/reports/payables-aging/export/csv?asOf=2058-07-31&supplierId=${supplierId}`).expect(200);
    expect(payablesCsv.text).toContain('"SUP-EXP","مورد التصدير","1","0.0000","0.0000","0.0000","500.0000","0.0000","500.0000"');
    for (const path of [
      "/api/v1/reports/trial-balance/export/xlsx?dateFrom=2058-01-01&dateTo=2058-12-31",
      "/api/v1/reports/trial-balance/export/pdf?dateFrom=2058-01-01&dateTo=2058-12-31",
      "/api/v1/reports/receivables-aging/export/xlsx?asOf=2058-07-31",
      "/api/v1/reports/receivables-aging/export/pdf?asOf=2058-07-31",
      "/api/v1/reports/payables-aging/export/xlsx?asOf=2058-07-31",
      "/api/v1/reports/payables-aging/export/pdf?asOf=2058-07-31",
    ]) {
      // Binary exports need an explicit buffer parse; supertest otherwise leaves body empty for XLSX.
      const exported = await request(app).get(path)
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect((exported.body as Buffer).length).toBeGreaterThan(100);
      expect((exported.body as Buffer).subarray(0, path.includes("/export/pdf") ? 4 : 2).toString()).toBe(path.includes("/export/pdf") ? "%PDF" : "PK");
    }
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_statements.export" }));
    const audits = await prisma!.auditLog.findMany({
      where: { companyId, action: "FINANCIAL_REPORT_EXPORTED" },
      orderBy: { id: "asc" },
    });
    expect(audits.map((row) => row.entityId)).toEqual([
      "TRIAL_BALANCE", "RECEIVABLES_AGING", "PAYABLES_AGING",
      "TRIAL_BALANCE", "TRIAL_BALANCE", "RECEIVABLES_AGING", "RECEIVABLES_AGING", "PAYABLES_AGING", "PAYABLES_AGING",
    ]);
    expect(audits.map((row) => (row.details as { format: string }).format)).toEqual([
      "CSV", "CSV", "CSV", "XLSX", "PDF", "XLSX", "PDF", "XLSX", "PDF",
    ]);
  });

  it("keeps another company's figures out of every export", async () => {
    const { app } = appFor(foreignCompanyId);
    const trialCsv = await request(app).get("/api/v1/reports/trial-balance/export/csv?dateFrom=2058-01-01&dateTo=2058-12-31").expect(200);
    expect(trialCsv.text).toContain("999.0000");
    expect(trialCsv.text).not.toContain("500.0000");
    const receivablesCsv = await request(app).get("/api/v1/reports/receivables-aging/export/csv?asOf=2058-07-31").expect(200);
    expect(receivablesCsv.text).toContain("999.0000");
    expect(receivablesCsv.text).not.toContain("500.0000");
  });
});

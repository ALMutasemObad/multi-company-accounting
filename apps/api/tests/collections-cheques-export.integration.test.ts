import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../src/database.js";
import { createCollectionFollowUpRouter } from "../src/sales/collection-follow-up-router.js";
import { CollectionFollowUpService } from "../src/sales/collection-follow-up-service.js";
import { createChequeRouter } from "../src/treasury/cheque-router.js";
import { ChequeService } from "../src/treasury/cheque-service.js";

// Task 17: CSV/XLSX/PDF export of the collections overview (ADR-078) and the
// cheque register (ADR-071) with the screen filters, the view permissions, an
// audit row per export and company isolation.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const PREFIX = "COL-CHQ-EXPORT-IT-";
const AS_OF = "2058-07-31";

describe.runIf(enabled)("collections and cheques exports with MariaDB", () => {
  let userId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;

  async function cleanupCompany(target: bigint) {
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.cheque.deleteMany({ where: { companyId: target } });
    await prisma!.receipt.deleteMany({ where: { companyId: target } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId: target } });
    await prisma!.customerCollectionFollowUp.deleteMany({ where: { companyId: target } });
    await prisma!.customer.deleteMany({ where: { companyId: target } });
    await prisma!.cashBankAccount.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } }); await prisma!.masterDataCodeSequence.deleteMany({ where: { companyId: target } }); await prisma!.company.delete({ where: { id: target } });
  }

  async function fixture(name: string, amount: string, chequeNumber: string) {
    const seed = await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true }, include: { company: true } });
    const company = await prisma!.company.create({
      data: { organizationId: seed.company.organizationId, baseCurrencyId: seed.company.baseCurrencyId, name, timezone: "Asia/Riyadh" },
    });
    await prisma!.companyCurrency.create({ data: { companyId: company.id, currencyId: company.baseCurrencyId, isActive: true } });
    const assetType = await prisma!.accountType.findUniqueOrThrow({ where: { code: "ASSET" } });
    const ledger = await prisma!.account.create({
      data: { companyId: company.id, accountTypeId: assetType.id, code: "1110", nameAr: "ذمم العملاء", level: 1, allowsPosting: true },
    });
    const holding = await prisma!.cashBankAccount.create({
      data: { companyId: company.id, ledgerAccountId: ledger.id, accountType: "CASH", code: "CHQ-HOLD", nameAr: "شيكات تحت التحصيل", holdsCheques: true },
    });
    const customer = await prisma!.customer.create({
      data: { companyId: company.id, receivableAccountId: ledger.id, code: "CUS-EXP", nameAr: "عميل التصدير" },
    });
    await prisma!.customerCollectionFollowUp.create({
      data: {
        companyId: company.id, customerId: customer.id,
        contactedOn: new Date("2058-07-10T00:00:00.000Z"), channel: "CALL", outcome: "PROMISED_TO_PAY",
        note: "وعد بالسداد نهاية الشهر",
        promisedPaymentDate: new Date("2058-07-20T00:00:00.000Z"), promisedAmount: "250.0000",
        nextFollowUpOn: new Date("2058-07-21T00:00:00.000Z"), createdById: userId,
      },
    });
    // An incoming cheque must hang off a receipt (cheques_source_chk).
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId: company.id, name: "2058",
        startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "2058", startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z") } },
      },
      include: { periods: true },
    });
    const document = await prisma!.accountingDocument.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, company.id),
        companyId: company.id, fiscalPeriodId: year.periods[0]!.id, documentType: "RECEIPT",
        documentNumber: `RC-${chequeNumber}`, documentDate: new Date("2058-07-15T00:00:00.000Z"),
        description: "سند قبض شيك اختبار التصدير", status: "POSTED",
        createdBy: userId, postedBy: userId, postedAt: new Date(),
      },
    });
    const receipt = await prisma!.receipt.create({
      data: {
        companyId: company.id, accountingDocumentId: document.id, customerId: customer.id,
        cashBankAccountId: holding.id,
        paymentMethodId: (await prisma!.paymentMethod.findFirstOrThrow({ where: { isActive: true } })).id,
        currencyId: company.baseCurrencyId, exchangeRate: "1.00000000",
        amount, baseAmount: amount, counterpartyNameSnapshot: customer.nameAr,
      },
    });
    await prisma!.cheque.create({
      data: {
        companyId: company.id, direction: "INCOMING", status: "PENDING", receiptId: receipt.id,
        chequeNumber, bankName: "بنك الاختبار",
        dueDate: new Date("2058-08-15T00:00:00.000Z"),
        currencyId: company.baseCurrencyId, exchangeRate: "1.00000000", amount,
        holdingCashBankAccountId: holding.id, createdBy: userId,
      },
    });
    return { companyId: company.id, customerId: customer.id };
  }

  function appFor(targetCompanyId: bigint, customerId: bigint, pastDue: string) {
    const authorize = vi.fn().mockResolvedValue({ userId, companyId: targetCompanyId });
    const collections = new CollectionFollowUpService(prisma!, async () => ({
      baseCurrency: { code: "SAR" },
      data: [{
        customerId: customerId.toString(), customerCode: "CUS-EXP", customerName: "عميل التصدير",
        current: "0.0000", total: pastDue,
        invoices: [{ ageDays: 61, dueDate: "2058-05-31", outstanding: pastDue }],
      }],
    }), () => AS_OF);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createCollectionFollowUpRouter({ authorize } as any, collections));
    app.use("/api/v1", createChequeRouter({ authorize } as any, new ChequeService(prisma!)));
    return { app, authorize };
  }

  let customerId: bigint;
  let foreignCustomerId: bigint;

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    const primary = await fixture(`${PREFIX}${Date.now()}`, "500.0000", "CHQ-EXP-1");
    companyId = primary.companyId;
    customerId = primary.customerId;
    const foreign = await fixture(`${PREFIX}FOREIGN-${Date.now()}`, "999.0000", "CHQ-EXP-9");
    foreignCompanyId = foreign.companyId;
    foreignCustomerId = foreign.customerId;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.$disconnect();
  });

  it("exports the overview and the register in every format with audit rows", async () => {
    const { app, authorize } = appFor(companyId, customerId, "500.0000");
    const overviewCsv = await request(app).get(`/api/v1/collections/overview/export/csv?asOf=${AS_OF}`).expect(200);
    expect(overviewCsv.text).toContain("نظرة التحصيل والمتأخرات");
    expect(overviewCsv.text).toContain('"CUS-EXP","عميل التصدير","500.0000","500.0000","1","61"');
    expect(overviewCsv.text).toContain("وعد بالسداد");
    expect(overviewCsv.text).not.toContain("999.0000");
    const chequesCsv = await request(app).get("/api/v1/cheques/export/csv?direction=INCOMING&status=PENDING").expect(200);
    expect(chequesCsv.text).toContain("سجل الشيكات الآجلة");
    expect(chequesCsv.text).toContain('"CHQ-EXP-1","وارد","قيد الانتظار","بنك الاختبار","2058-08-15"');
    expect(chequesCsv.text).toContain("500.0000");
    expect(chequesCsv.text).not.toContain("CHQ-EXP-9");
    const filteredOut = await request(app).get("/api/v1/cheques/export/csv?direction=OUTGOING").expect(200);
    expect(filteredOut.text).not.toContain("CHQ-EXP-1");
    for (const path of [
      `/api/v1/collections/overview/export/xlsx?asOf=${AS_OF}`,
      `/api/v1/collections/overview/export/pdf?asOf=${AS_OF}`,
      "/api/v1/cheques/export/xlsx",
      "/api/v1/cheques/export/pdf",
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
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "collections.view" }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "cheques.view" }));
    const audits = await prisma!.auditLog.findMany({
      where: { companyId, action: { in: ["COLLECTIONS_OVERVIEW_EXPORTED", "CHEQUE_REGISTER_EXPORTED"] } },
      orderBy: { id: "asc" },
    });
    expect(audits.map((row) => row.action)).toEqual([
      "COLLECTIONS_OVERVIEW_EXPORTED", "CHEQUE_REGISTER_EXPORTED", "CHEQUE_REGISTER_EXPORTED",
      "COLLECTIONS_OVERVIEW_EXPORTED", "COLLECTIONS_OVERVIEW_EXPORTED",
      "CHEQUE_REGISTER_EXPORTED", "CHEQUE_REGISTER_EXPORTED",
    ]);
    expect(audits.map((row) => (row.details as { format: string }).format)).toEqual([
      "CSV", "CSV", "CSV", "XLSX", "PDF", "XLSX", "PDF",
    ]);
  });

  it("keeps another company's figures out of both exports", async () => {
    const { app } = appFor(foreignCompanyId, foreignCustomerId, "999.0000");
    const chequesCsv = await request(app).get("/api/v1/cheques/export/csv").expect(200);
    expect(chequesCsv.text).toContain("CHQ-EXP-9");
    expect(chequesCsv.text).not.toContain("CHQ-EXP-1");
    const overviewCsv = await request(app).get(`/api/v1/collections/overview/export/csv?asOf=${AS_OF}`).expect(200);
    expect(overviewCsv.text).toContain("999.0000");
    expect(overviewCsv.text).not.toContain("500.0000");
  });
});

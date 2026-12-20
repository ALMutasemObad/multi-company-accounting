import { randomUUID } from "node:crypto";
import { verify } from "argon2";
import { Prisma } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PrismaAccountingAccountQueryAdapter } from "../src/accounts/prisma-account-query-adapter.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createPurchaseInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { FixedAssetAcquisitionService } from "../src/fixed-assets/fixed-asset-acquisition-service.js";
import { FixedAssetService } from "../src/fixed-assets/fixed-asset-service.js";
import { TaxService } from "../src/tax/tax-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-048: asset cards from a posted purchase invoice line. An acquisition
// date may not be in the future, so the invoices sit in a past fiscal year of
// the test's own (1987).
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-FAQ-1987";
const PREFIX = "IT-FAQ-";

describe.runIf(enabled)("Fixed assets from purchase invoice lines", () => {
  let agent: ReturnType<typeof request.agent>;
  let headers: Record<string, string> = {};
  let companyId: bigint;
  let currencyId: bigint;
  let periodId = "";
  let supplierId = "";
  let assetAccountId = "";
  let expenseAccountId = "";
  let categoryId = "";
  let otherCategoryId = "";

  async function cleanUp() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    const accounts = await prisma!.account.findMany({ where: { companyId, code: { startsWith: PREFIX } }, select: { id: true } });
    const categories = await prisma!.fixedAssetCategory.findMany({ where: { companyId, code: { startsWith: PREFIX } }, select: { id: true } });
    const assets = await prisma!.fixedAsset.findMany({ where: { companyId, categoryId: { in: categories.map(({ id }) => id) } }, select: { id: true } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "FIXED_ASSET", entityId: { in: assets.map(({ id }) => id.toString()) } } });
    await prisma!.fixedAsset.deleteMany({ where: { id: { in: assets.map(({ id }) => id) } } });
    if (year) {
      const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
      const invoices = await prisma!.purchaseInvoice.findMany({ where: inYear, select: { id: true } });
      await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "PURCHASE_INVOICE", entityId: { in: invoices.map(({ id }) => id.toString()) } } });
      await prisma!.payableItem.deleteMany({ where: { companyId, purchaseInvoice: inYear } });
      await prisma!.purchaseInvoice.updateMany({ where: inYear, data: { apJournalLineId: null } });
      await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
      await prisma!.journalEntry.updateMany({ where: inYear, data: { reversalOfJournalEntryId: null } });
      await prisma!.journalEntry.deleteMany({ where: inYear });
      await prisma!.purchaseInvoiceLine.deleteMany({ where: { companyId, purchaseInvoice: inYear } });
      await prisma!.purchaseInvoice.deleteMany({ where: inYear });
      await prisma!.accountingDocument.updateMany({
        where: { companyId, fiscalPeriod: { fiscalYearId: year.id }, status: "REVERSED" },
        data: { status: "CANCELLED", postedBy: null, postedAt: null, reversedByDocumentId: null },
      });
      await prisma!.documentPrintArchive.deleteMany({ where: inYear });
      await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: year.id } } });
      await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: year.id } });
      await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
      await prisma!.fiscalYear.delete({ where: { id: year.id } });
    }
    await prisma!.fixedAssetCategory.deleteMany({ where: { id: { in: categories.map(({ id }) => id) } } });
    await prisma!.supplierAddress.deleteMany({ where: { companyId, supplier: { code: `${PREFIX}SUP` } } });
    await prisma!.supplier.deleteMany({ where: { companyId, code: `${PREFIX}SUP` } });
    await prisma!.account.deleteMany({ where: { id: { in: accounts.map(({ id }) => id) } } });
  }

  async function postedInvoice(lines: Array<{ description: string; quantity: string; unitPrice: string; debitAccountId: string }>) {
    const created = await agent.post("/api/v1/purchase-invoices").set(headers).send({
      documentType: "PURCHASE_INVOICE",
      fiscalPeriodId: periodId,
      documentDate: "1987-03-15",
      dueDate: "1987-04-15",
      description: "شراء أصول اختبارية",
      supplierId,
      currencyId: currencyId.toString(),
      exchangeRate: "1.00000000",
      lines: lines.map((line) => ({ ...line, discountAmount: "0.0000", taxRateId: null })),
    }).expect(201);
    await agent.post(`/api/v1/purchase-invoices/${created.body.id}/post`).set(headers)
      .set("Idempotency-Key", `it-faq-${randomUUID()}`).send({ version: 0 }).expect(200);
    const invoice = await prisma!.purchaseInvoice.findUniqueOrThrow({
      where: { id: BigInt(created.body.id) },
      include: { lines: { orderBy: { lineNumber: "asc" } } },
    });
    return { id: created.body.id as string, lineIds: invoice.lines.map((line) => line.id.toString()) };
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: admin.id, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await cleanUp();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const account = async (code: string, type: string, nameAr: string) => (await prisma!.account.create({
      data: { companyId, accountTypeId: types[type]!, code: `${PREFIX}${code}`, nameAr, level: 1, allowsPosting: true },
    })).id;
    const payable = await account("AP", "LIABILITY", "ذمم موردين أصول اختبارية");
    assetAccountId = (await account("ASSET", "ASSET", "أجهزة اختبارية")).toString();
    const otherAsset = await account("ASSET2", "ASSET", "أثاث اختباري");
    expenseAccountId = (await account("EXP", "EXPENSE", "مصروف اختباري")).toString();
    supplierId = (await prisma!.supplier.create({
      data: { companyId, payableAccountId: payable, code: `${PREFIX}SUP`, nameAr: "مورد أجهزة اختباري" },
    })).id.toString();
    categoryId = (await prisma!.fixedAssetCategory.create({
      data: { companyId, code: `${PREFIX}CAT`, nameAr: "أجهزة حاسب اختبارية", assetAccountId: BigInt(assetAccountId), usefulLifeMonths: 36 },
    })).id.toString();
    otherCategoryId = (await prisma!.fixedAssetCategory.create({
      data: { companyId, code: `${PREFIX}CAT2`, nameAr: "أثاث اختباري", assetAccountId: otherAsset },
    })).id.toString();
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("1987-01-01"),
        endDate: new Date("1987-12-31"),
        periods: { create: [{ periodNumber: 1, name: "1987", startDate: new Date("1987-01-01"), endDate: new Date("1987-12-31") }] },
      },
      include: { periods: true },
    });
    periodId = year.periods[0]!.id.toString();

    const locks = new PrismaAccountReferenceLockAdapter();
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const taxes = new TaxService(prisma!, locks);
    const app = createApp({
      NODE_ENV: "test",
      PORT: 3000,
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_COOKIE_SECURE: false,
      PRE_AUTH_TTL_MINUTES: 10,
      SESSION_TTL_HOURS: 12,
      DATABASE_URL: databaseUrl,
    }, {
      auth,
      taxes,
      purchaseInvoices: createPurchaseInvoiceService(prisma!, { taxes }),
      fixedAssets: new FixedAssetService(prisma!, locks, new PrismaAccountingAccountQueryAdapter()),
      fixedAssetAcquisitions: new FixedAssetAcquisitionService(prisma!),
    });
    agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companies.body.data[0].id }).expect(204);
    headers = { "X-CSRF-Token": login.body.csrfToken };
  });

  afterAll(async () => {
    if (!prisma) return;
    await cleanUp();
    await prisma.$disconnect();
  });

  it("lists only posted asset lines and splits a line into one card per unit at the posted cost", async () => {
    const invoice = await postedInvoice([
      { description: "حاسب محمول", quantity: "3.000000", unitPrice: "333.3367", debitAccountId: assetAccountId },
      { description: "صيانة", quantity: "1.000000", unitPrice: "50.0000", debitAccountId: expenseAccountId },
    ]);
    const [laptops, service] = invoice.lineIds;

    const lines = await agent.get("/api/v1/fixed-assets/purchase-lines").query({ search: "حاسب محمول" }).expect(200);
    const listed = lines.body.data.find((line: { id: string }) => line.id === laptops);
    expect(listed).toMatchObject({ baseCost: "1000.0101", documentDate: "1987-03-15", quantity: "3.000000", liveCards: [] });
    expect(listed.categories.map((category: { id: string }) => category.id)).toEqual([categoryId]);
    expect(lines.body.data.some((line: { id: string }) => line.id === service)).toBe(false);

    await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: laptops, categoryId: otherCategoryId, split: "ONE_CARD" })
      .expect(422).expect((response) => expect(response.body.reason).toBe("CATEGORY_ACCOUNT_MISMATCH"));
    await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: service, categoryId, split: "ONE_CARD" })
      .expect(422).expect((response) => expect(response.body.reason).toBe("CATEGORY_ACCOUNT_MISMATCH"));

    const created = await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: laptops, categoryId, split: "PER_UNIT", serialNumbers: ["IT-FAQ-SN-1", "IT-FAQ-SN-2"] })
      .expect(201);
    expect(created.body.data).toHaveLength(3);
    expect(created.body.data.map((asset: { acquisitionCost: string }) => asset.acquisitionCost)).toEqual(["333.3367", "333.3367", "333.3367"]);
    expect(created.body.data.map((asset: { serialNumber: string | null }) => asset.serialNumber)).toEqual(["IT-FAQ-SN-1", "IT-FAQ-SN-2", null]);
    expect(created.body.data[0]).toMatchObject({
      nameAr: "حاسب محمول",
      acquisitionDate: "1987-03-15",
      status: "IN_USE",
      acquisitionSource: { purchaseInvoiceId: invoice.id, purchaseInvoiceLineId: laptops, lineNumber: 1, unitNumber: 1, unitCount: 3 },
    });
    const total = created.body.data.reduce((sum: Prisma.Decimal, asset: { acquisitionCost: string }) => sum.add(asset.acquisitionCost), new Prisma.Decimal(0));
    expect(total.toFixed(4)).toBe("1000.0101");

    await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: laptops, categoryId, split: "PER_UNIT" })
      .expect(409).expect((response) => expect(response.body.reason).toBe("LINE_ALREADY_CAPITALIZED"));
    await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: laptops, categoryId, split: "ONE_CARD" })
      .expect(409).expect((response) => expect(response.body.reason).toBe("LINE_ALREADY_CAPITALIZED"));
    const open = await agent.get("/api/v1/fixed-assets/purchase-lines").query({ search: "حاسب محمول" }).expect(200);
    expect(open.body.data.some((line: { id: string }) => line.id === laptops)).toBe(false);
  });

  it("refuses to reverse the invoice while a card lives, and makes a voided unit again at the same cost", async () => {
    const invoice = await postedInvoice([
      { description: "طابعة", quantity: "2.000000", unitPrice: "100.0050", debitAccountId: assetAccountId },
    ]);
    const [printers] = invoice.lineIds;
    const created = await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: printers, categoryId, split: "PER_UNIT", nameAr: "طابعة ليزر", location: "المكتب" })
      .expect(201);
    expect(created.body.data.map((asset: { acquisitionCost: string }) => asset.acquisitionCost)).toEqual(["100.0050", "100.0050"]);
    const [first, second] = created.body.data as Array<{ id: string; version: number }>;

    await agent.post(`/api/v1/purchase-invoices/${invoice.id}/reverse`).set(headers)
      .set("Idempotency-Key", `it-faq-${randomUUID()}`)
      .send({ version: 1, reversalDate: "1987-04-01", reason: "عكس اختباري" })
      .expect(409).expect((response) => expect(response.body.reason).toBe("FIXED_ASSET_LINKED"));

    await agent.post(`/api/v1/fixed-assets/${second!.id}/void`).set(headers)
      .send({ version: second!.version, reason: "إدخال خاطئ" }).expect(200);
    const all = await agent.get("/api/v1/fixed-assets/purchase-lines").query({ search: "طابعة", open: "false" }).expect(200);
    expect(all.body.data.find((line: { id: string }) => line.id === printers).liveCards).toEqual([
      expect.objectContaining({ id: first!.id, unitNumber: 1, unitCount: 2 }),
    ]);
    const again = await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: printers, categoryId, split: "PER_UNIT" })
      .expect(201);
    expect(again.body.data).toHaveLength(1);
    expect(again.body.data[0]).toMatchObject({ acquisitionCost: "100.0050", acquisitionSource: { unitNumber: 2, unitCount: 2 } });

    for (const asset of [first!, again.body.data[0] as { id: string; version: number }]) {
      await agent.post(`/api/v1/fixed-assets/${asset.id}/void`).set(headers)
        .send({ version: asset.version, reason: "عكس الفاتورة" }).expect(200);
    }
    await agent.post(`/api/v1/purchase-invoices/${invoice.id}/reverse`).set(headers)
      .set("Idempotency-Key", `it-faq-${randomUUID()}`)
      .send({ version: 1, reversalDate: "1987-04-01", reason: "عكس اختباري" })
      .expect(200);
    await agent.post("/api/v1/fixed-assets/from-purchase-line").set(headers)
      .send({ purchaseInvoiceLineId: printers, categoryId, split: "ONE_CARD" })
      .expect(422).expect((response) => expect(response.body.reason).toBe("PURCHASE_LINE_NOT_POSTED"));
  });
});

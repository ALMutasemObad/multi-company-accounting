import { verify } from "argon2";
import request from "supertest";
import { XMLParser } from "fast-xml-parser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createSalesInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createEInvoiceIssuer, createEInvoicingService } from "../src/composition/create-e-invoicing-service.js";
import { createDatabase } from "../src/database.js";
import { PrintService } from "../src/printing/print-service.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { decodeZatcaQr } from "../src/e-invoicing/zatca/tlv-qr.js";
import { ZATCA_INITIAL_PREVIOUS_HASH } from "../src/e-invoicing/zatca/zatca-identifiers.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-EINV-2045";

describe.runIf(enabled)("ZATCA e-invoicing with MariaDB (ADR-150)", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint;
  let periodId: bigint;
  let currencyId: bigint;
  let arId: bigint;
  let revenueId: bigint;
  let taxAccountId: bigint;
  let customerId: bigint;
  let businessCustomerId: bigint;
  let vatRateId: bigint;
  let zeroRateId: bigint;

  async function cleanup() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    await prisma!.eInvoiceDocument.deleteMany({ where: { companyId } });
    await prisma!.eInvoiceChain.deleteMany({ where: { companyId } });
    await prisma!.eInvoiceBuyerProfile.deleteMany({ where: { companyId } });
    await prisma!.eInvoiceTaxCategory.deleteMany({ where: { companyId } });
    await prisma!.eInvoicingSettings.deleteMany({ where: { companyId } });
    if (year) {
      const documents = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } };
      await prisma!.receivableItem.deleteMany({ where: { companyId, salesInvoice: documents } });
      await prisma!.salesInvoice.updateMany({ where: documents, data: { arJournalLineId: null } });
      await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: { accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } } } });
      await prisma!.journalEntry.updateMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } }, data: { reversalOfJournalEntryId: null } });
      await prisma!.journalEntry.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } } });
      await prisma!.salesInvoiceLine.deleteMany({ where: { companyId, salesInvoice: documents } });
      await prisma!.salesInvoice.deleteMany({ where: { ...documents, sourceInvoiceId: { not: null } } });
      await prisma!.salesInvoice.deleteMany({ where: documents });
      await prisma!.documentPrintArchive.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: year.id } } } });
      await prisma!.accountingDocument.updateMany({ where: { companyId, fiscalPeriod: { fiscalYearId: year.id } }, data: { reversedByDocumentId: null } });
      await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: year.id } } });
      await prisma!.documentSequence.deleteMany({ where: { companyId, fiscalYearId: year.id } });
      await prisma!.fiscalPeriod.deleteMany({ where: { companyId, fiscalYearId: year.id } });
      await prisma!.fiscalYear.deleteMany({ where: { id: year.id, companyId } });
    }
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: ["POST_SALES_INVOICE", "REVERSE_SALES_INVOICE"] } } });
    await prisma!.taxRate.deleteMany({ where: { companyId, code: { startsWith: "IT-EINV-" } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: { startsWith: "IT-EINV-" } } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-EINV-" } } });
  }

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await cleanup();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-EINV-AR", nameAr: "ذمم فوترة إلكترونية", level: 1, allowsPosting: true } })).id;
    revenueId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.REVENUE!, code: "IT-EINV-REV", nameAr: "إيراد فوترة إلكترونية", level: 1, allowsPosting: true } })).id;
    taxAccountId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-EINV-TAX", nameAr: "ضريبة مخرجات فوترة", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-EINV-CASH", nameAr: "عميل نقدي" } })).id;
    businessCustomerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-EINV-B2B", nameAr: "شركة المشتري" } })).id;
    vatRateId = (await prisma!.taxRate.create({ data: { companyId, outputTaxAccountId: taxAccountId, code: "IT-EINV-VAT15", nameAr: "ضريبة 15%", rate: "15.0000" } })).id;
    zeroRateId = (await prisma!.taxRate.create({ data: { companyId, outputTaxAccountId: taxAccountId, code: "IT-EINV-ZERO", nameAr: "صفرية للتصدير", rate: "0.0000" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: YEAR, startDate: new Date("2045-01-01T00:00:00.000Z"), endDate: new Date("2045-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة الفوترة", startDate: new Date("2045-01-01T00:00:00.000Z"), endDate: new Date("2045-12-31T00:00:00.000Z") } } }, include: { periods: true } });
    periodId = year.periods[0]!.id;

    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const taxes = new TaxService(prisma!, new PrismaAccountReferenceLockAdapter());
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl }, {
      auth,
      taxes,
      salesInvoices: createSalesInvoiceService(prisma!, { taxes, eInvoices: createEInvoiceIssuer() }),
      eInvoicing: createEInvoicingService(prisma!),
      printing: new PrintService(prisma!),
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["E_INVOICE_DOCUMENT", "E_INVOICING_SETTINGS"] } } });
    await cleanup();
    await prisma.$disconnect();
  });

  const signIn = async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companies.body.data[0].id }).expect(204);
    return { agent, headers: { "X-CSRF-Token": login.body.csrfToken } };
  };

  const invoiceBody = (overrides: Record<string, unknown> = {}) => ({
    documentType: "SALES_INVOICE", fiscalPeriodId: periodId.toString(), documentDate: "2045-01-10", dueDate: "2045-02-10", description: "فاتورة إلكترونية", customerId: customerId.toString(), currencyId: currencyId.toString(), exchangeRate: "1.00000000",
    lines: [
      { description: "كتاب", quantity: "2.0000", unitPrice: "50.0000", discountAmount: "0.0000", revenueAccountId: revenueId.toString(), taxRateId: vatRateId.toString() },
      { description: "دفتر", quantity: "3.0000", unitPrice: "10.0000", discountAmount: "2.0000", revenueAccountId: revenueId.toString(), taxRateId: vatRateId.toString() },
    ],
    ...overrides,
  });

  const settings = {
    isEnabled: true, invoiceTypeMode: "BY_BUYER", sellerName: "شركة الاختبار للنشر", vatNumber: "399999999900003", otherIdScheme: "CRN", otherIdValue: "1010010000",
    street: "طريق الملك فهد", buildingNumber: "1234", additionalNumber: null, district: "العليا", city: "الرياض", postalCode: "12211",
  };

  it("issues a chained simplified invoice and credit note inside posting, prints the QR and refuses reversal", async () => {
    const { agent, headers } = await signIn();
    // Off until saved: posting issues nothing.
    const before = await agent.get("/api/v1/e-invoicing/settings").expect(200);
    expect(before.body).toMatchObject({ settings: null, readiness: { currencySupported: true }, chain: { lastCounter: 0 } });
    expect(before.body.readiness.zeroRateTaxRatesWithoutCategory.map((rate: { code: string }) => rate.code)).toContain("IT-EINV-ZERO");

    await agent.put("/api/v1/e-invoicing/settings").set(headers).send({ ...settings, vatNumber: "399999999900004" }).expect(400);
    const saved = await agent.put("/api/v1/e-invoicing/settings").set(headers).send(settings).expect(200);
    expect(saved.body).toMatchObject({ isEnabled: true, version: 0, environment: "NONE" });
    await agent.put("/api/v1/e-invoicing/settings").set(headers).send({ ...settings, version: 5 }).expect(409);

    const draft = await agent.post("/api/v1/sales-invoices").set(headers).send(invoiceBody()).expect(201);
    expect(draft.body.total).toBe("147.2000");
    await agent.post(`/api/v1/sales-invoices/${draft.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-1").send({ version: 0 }).expect(200);

    const issued = await agent.get(`/api/v1/sales-invoices/${draft.body.id}/e-invoice`).expect(200);
    expect(issued.body).toMatchObject({ counter: 1, invoiceKind: "SIMPLIFIED", typeCode: "388", previousHash: ZATCA_INITIAL_PREVIOUS_HASH, payableAmount: "147.20", taxAmount: "19.20", sellerVatNumber: "399999999900003", submissionStatus: "NOT_SUBMITTED" });
    const qr = decodeZatcaQr(issued.body.qr);
    expect(qr.get(1)!.toString("utf8")).toBe("شركة الاختبار للنشر");
    expect(qr.get(4)!.toString()).toBe("147.20");
    expect(qr.get(5)!.toString()).toBe("19.20");

    const xml = await agent.get(`/api/v1/sales-invoices/${draft.body.id}/e-invoice.xml`).expect("Content-Type", /application\/xml/).expect(200);
    const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" }).parse(xml.text).Invoice;
    expect(parsed["cbc:ID"]).toBe(issued.body.documentNumber);
    expect(parsed["cbc:UUID"]).toBe(issued.body.uuid);

    const archive = await prisma!.documentPrintArchive.findFirstOrThrow({ where: { companyId, accountingDocumentId: BigInt(draft.body.document.id) } });
    expect((archive.snapshot as { eInvoice?: { kind: string; qr: string } }).eInvoice).toMatchObject({ kind: "SIMPLIFIED", qr: issued.body.qr });
    const pdf = await agent.get(`/api/v1/sales-invoices/${draft.body.id}/pdf`).expect("Content-Type", /application\/pdf/).expect(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");

    await agent.post(`/api/v1/sales-invoices/${draft.body.id}/reverse`).set(headers).set("Idempotency-Key", "it-einv-reverse-1").send({ version: 1, reversalDate: "2045-01-11", reason: "عكس فاتورة صدرت إلكترونيًا" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("EINVOICE_ISSUED_USE_CREDIT_NOTE"));

    const credit = await agent.post("/api/v1/sales-invoices").set(headers).send(invoiceBody({ documentType: "SALES_CREDIT_NOTE", sourceInvoiceId: draft.body.id, documentDate: "2045-01-12", dueDate: "2045-01-12", description: "إرجاع كتاب", lines: [invoiceBody().lines[0]] })).expect(201);
    await agent.post(`/api/v1/sales-invoices/${credit.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-credit").send({ version: 0 }).expect(200);
    const note = await agent.get(`/api/v1/sales-invoices/${credit.body.id}/e-invoice`).expect(200);
    expect(note.body).toMatchObject({ counter: 2, typeCode: "381", invoiceKind: "SIMPLIFIED", previousHash: issued.body.invoiceHash });
    const noteXml = await prisma!.eInvoiceDocument.findFirstOrThrow({ where: { companyId, salesInvoiceId: BigInt(credit.body.id) } });
    expect(noteXml.xml).toContain("<cbc:InstructionNote>إرجاع كتاب</cbc:InstructionNote>");

    const chain = await prisma!.eInvoiceChain.findUniqueOrThrow({ where: { companyId } });
    expect(chain).toMatchObject({ lastCounter: 2, lastHash: note.body.invoiceHash });
    const list = await agent.get("/api/v1/e-invoicing/documents").expect(200);
    expect(list.body.items.map((item: { counter: number }) => item.counter)).toEqual([2, 1]);
  }, 30_000);

  it("issues a standard invoice to a buyer with a profile and refuses unmapped zero-rate lines", async () => {
    const { agent, headers } = await signIn();
    await agent.put(`/api/v1/e-invoicing/buyer-profiles/${businessCustomerId}`).set(headers).send({ vatNumber: "300000000000003", street: "شارع العليا", buildingNumber: "4321", district: "الملز", city: "الرياض", postalCode: "12345", countryCode: "SA" }).expect(200);
    const standard = await agent.post("/api/v1/sales-invoices").set(headers).send(invoiceBody({ customerId: businessCustomerId.toString() })).expect(201);
    await agent.post(`/api/v1/sales-invoices/${standard.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-standard").send({ version: 0 }).expect(200);
    const issued = await agent.get(`/api/v1/sales-invoices/${standard.body.id}/e-invoice`).expect(200);
    expect(issued.body).toMatchObject({ invoiceKind: "STANDARD", counter: 3 });
    const document = await prisma!.eInvoiceDocument.findFirstOrThrow({ where: { companyId, salesInvoiceId: BigInt(standard.body.id) } });
    expect(document.xml).toContain('<cbc:InvoiceTypeCode name="0100000">388</cbc:InvoiceTypeCode>');
    expect(document.xml).toContain("<cbc:CompanyID>300000000000003</cbc:CompanyID>");

    const zero = await agent.post("/api/v1/sales-invoices").set(headers).send(invoiceBody({ lines: [{ description: "تصدير", quantity: "1.0000", unitPrice: "100.0000", discountAmount: "0.0000", revenueAccountId: revenueId.toString(), taxRateId: zeroRateId.toString() }] })).expect(201);
    await agent.post(`/api/v1/sales-invoices/${zero.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-zero-1").send({ version: 0 })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("EINVOICE_TAX_CATEGORY_MISSING"));
    // The refusal rolled the whole posting back: still a draft, no counter used.
    expect((await prisma!.eInvoiceChain.findUniqueOrThrow({ where: { companyId } })).lastCounter).toBe(3);

    await agent.put(`/api/v1/e-invoicing/tax-categories/${zeroRateId}`).set(headers).send({ category: "E", exemptionReasonCode: "VATEX-SA-32", exemptionReason: "تصدير سلع" }).expect(422);
    await agent.put(`/api/v1/e-invoicing/tax-categories/${zeroRateId}`).set(headers).send({ category: "Z", exemptionReasonCode: "VATEX-SA-32", exemptionReason: "تصدير سلع" }).expect(200);
    await agent.post(`/api/v1/sales-invoices/${zero.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-zero-2").send({ version: 0 }).expect(200);
    const zeroDocument = await prisma!.eInvoiceDocument.findFirstOrThrow({ where: { companyId, salesInvoiceId: BigInt(zero.body.id) } });
    expect(zeroDocument.counter).toBe(4);
    expect(zeroDocument.xml).toContain("<cbc:TaxExemptionReasonCode>VATEX-SA-32</cbc:TaxExemptionReasonCode>");

    // Switching off stops issuing; the chain keeps its place.
    const current = await agent.get("/api/v1/e-invoicing/settings").expect(200);
    await agent.put("/api/v1/e-invoicing/settings").set(headers).send({ ...settings, isEnabled: false, version: current.body.settings.version }).expect(200);
    const plain = await agent.post("/api/v1/sales-invoices").set(headers).send(invoiceBody()).expect(201);
    await agent.post(`/api/v1/sales-invoices/${plain.body.id}/post`).set(headers).set("Idempotency-Key", "it-einv-post-off").send({ version: 0 }).expect(200);
    await agent.get(`/api/v1/sales-invoices/${plain.body.id}/e-invoice`).expect(404);
  }, 30_000);
});

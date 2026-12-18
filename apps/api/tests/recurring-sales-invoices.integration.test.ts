import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createSalesInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { RecurringSalesInvoiceService } from "../src/sales/recurring-sales-invoice-service.js";
import { TaxService } from "../src/tax/tax-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("recurring sales invoice templates drafting sales invoices (ADR-079) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, yearId: bigint;
  let arId: bigint, revenueId: bigint, expenseId: bigint, taxAccountId: bigint, customerId: bigint, taxRateId: bigint;
  const operations = ["GENERATE_RECURRING_SALES_INVOICE"];

  async function removeTemplates() {
    const where = { companyId, template: { name: { startsWith: "IT-RSI-" } } };
    await prisma!.recurringSalesInvoiceRun.deleteMany({ where });
    await prisma!.recurringSalesInvoiceTemplateLine.deleteMany({ where });
    await prisma!.recurringSalesInvoiceTemplate.deleteMany({ where: { companyId, name: { startsWith: "IT-RSI-" } } });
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

  async function removeFixtures() {
    await removeTemplates();
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-RSI-2049" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.taxRate.deleteMany({ where: { companyId, code: "IT-RSI-VAT" } });
    await prisma!.customerAddress.deleteMany({ where: { companyId, customer: { code: "IT-RSI-CUST" } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: "IT-RSI-CUST" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-RSI-" } } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await removeFixtures();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-RSI-AR", nameAr: "ذمم عقود الصيانة", level: 1, allowsPosting: true } })).id;
    revenueId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.REVENUE!, code: "IT-RSI-REV", nameAr: "إيراد عقود الصيانة", level: 1, allowsPosting: true } })).id;
    expenseId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.EXPENSE!, code: "IT-RSI-EXP", nameAr: "مصروف لا يصلح إيرادًا", level: 1, allowsPosting: true } })).id;
    taxAccountId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-RSI-TAX", nameAr: "ضريبة مخرجات العقود", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-RSI-CUST", nameAr: "عميل عقد الصيانة الشهري", addresses: { create: { addressType: "BILLING", line1: "الرياض", isPrimary: true } } } })).id;
    taxRateId = (await prisma!.taxRate.create({ data: { companyId, outputTaxAccountId: taxAccountId, code: "IT-RSI-VAT", nameAr: "ضريبة 15% للعقود", rate: "15.0000" } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-RSI-2049", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة الفواتير المتكررة", startDate: new Date("2049-01-01T00:00:00.000Z"), endDate: new Date("2049-12-31T00:00:00.000Z") } } } });
    yearId = year.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const taxes = new TaxService(prisma!, new PrismaAccountReferenceLockAdapter());
    const salesInvoices = createSalesInvoiceService(prisma!, { taxes });
    // The clock sits in 2049 so that the January and February dates are due and March is not.
    const clock = () => new Date("2049-03-05T09:00:00.000Z");
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, salesInvoices, recurringSalesInvoices: new RecurringSalesInvoiceService(prisma!, salesInvoices, clock) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["RECURRING_SALES_INVOICE", "SALES_INVOICE"] }, actorUserId: userId, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
    await removeFixtures();
    await prisma.$disconnect();
  });

  async function signIn() {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    return { agent, headers: { "X-CSRF-Token": login.body.csrfToken } };
  }

  const template = (overrides: object = {}) => ({
    name: "IT-RSI-صيانة شهرية",
    customerId: customerId.toString(),
    description: "عقد صيانة المصاعد",
    notes: "يدفع خلال 15 يومًا",
    dueDays: 15,
    frequency: "MONTHLY",
    startDate: "2049-01-31",
    endDate: "2049-12-31",
    lines: [
      { description: "زيارة صيانة", quantity: "2.0000", unitPrice: "500.0000", discountAmount: "100.0000", revenueAccountId: revenueId.toString(), taxRateId: taxRateId.toString() },
      { description: "قطع استهلاكية", quantity: "1.0000", unitPrice: "100.0000", revenueAccountId: revenueId.toString() },
    ],
    ...overrides,
  });

  it("rejects templates that would not draft, before saving anything", async () => {
    const { agent, headers } = await signIn();
    await agent.post("/api/v1/recurring-sales-invoices").send(template()).expect(403);
    const reason = (body: object) => agent.post("/api/v1/recurring-sales-invoices").set(headers).send(template(body)).expect(422).then(({ body: answer }) => answer.reason);
    expect(await reason({ name: "IT-RSI-تاريخ", endDate: "2048-12-31" })).toBe("INVALID_DATE");
    expect(await reason({ name: "IT-RSI-خصم", lines: [{ ...template().lines[1], discountAmount: "100.0001" }] })).toBe("INVALID_LINE");
    expect(await reason({ name: "IT-RSI-حساب", lines: [{ ...template().lines[1], revenueAccountId: expenseId.toString() }] })).toBe("INVALID_ACCOUNT");
    expect(await reason({ name: "IT-RSI-عميل", customerId: "999999999999" })).toBe("INVALID_CUSTOMER");
    await agent.post("/api/v1/recurring-sales-invoices").set(headers).send(template({ name: "IT-RSI-أيام", dueDays: 400 })).expect(400);
    expect(await prisma!.recurringSalesInvoiceTemplate.count({ where: { companyId, name: { startsWith: "IT-RSI-" } } })).toBe(0);
  });

  it("drafts one sales invoice per due date, replays by key, and waits for the next date", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/recurring-sales-invoices").set(headers).send(template()).expect(201);
    expect(created.body).toMatchObject({ status: "ACTIVE", nextRunDate: "2049-01-31", due: true, runCount: 0, version: 0, subtotal: "1000.0000", dueDays: 15 });
    expect(() => parseOpenApiResponseBody("createRecurringSalesInvoice", 201, created.body)).not.toThrow();
    const id = created.body.id as string;
    await agent.post("/api/v1/recurring-sales-invoices").set(headers).send(template()).expect(409).expect(({ body }) => expect(body.reason).toBe("DUPLICATE_NAME"));
    await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set(headers).expect(400);

    const first = await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-jan" }).expect(201);
    expect(() => parseOpenApiResponseBody("generateRecurringSalesInvoice", 201, first.body)).not.toThrow();
    expect(first.body.template).toMatchObject({ runCount: 1, nextRunDate: "2049-02-28", version: 1 });
    const replay = await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-jan" }).expect(201);
    expect(replay.body.salesInvoiceId).toBe(first.body.salesInvoiceId);

    const invoice = await prisma!.salesInvoice.findFirstOrThrow({ where: { id: BigInt(first.body.salesInvoiceId), companyId }, include: { accountingDocument: true, lines: { orderBy: { lineNumber: "asc" } } } });
    expect(invoice.accountingDocument).toMatchObject({ status: "DRAFT", documentType: "SALES_INVOICE", description: "عقد صيانة المصاعد — 2049-01-31" });
    expect(invoice.accountingDocument.documentDate.toISOString().slice(0, 10)).toBe("2049-01-31");
    expect(invoice.dueDate.toISOString().slice(0, 10)).toBe("2049-02-15");
    expect(invoice.subtotal.toFixed(4)).toBe("1100.0000");
    expect(invoice.taxTotal.toFixed(4)).toBe("135.0000");
    expect(invoice.total.toFixed(4)).toBe("1135.0000");
    expect(invoice).toMatchObject({ customerId, currencyId: (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId, warehouseId: null, notes: "يدفع خلال 15 يومًا" });
    expect(invoice.lines.map((line) => line.description)).toEqual(["زيارة صيانة", "قطع استهلاكية"]);
    expect(await prisma!.journalEntry.count({ where: { companyId, accountingDocumentId: invoice.accountingDocumentId } })).toBe(0);
    expect(await prisma!.receivableItem.count({ where: { companyId, salesInvoiceId: invoice.id } })).toBe(0);

    const second = await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-feb" }).expect(201);
    expect(second.body.template).toMatchObject({ runCount: 2, nextRunDate: "2049-03-31", due: false });
    await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-mar" }).expect(422).expect(({ body }) => expect(body.reason).toBe("NOT_DUE"));

    const detail = await agent.get(`/api/v1/recurring-sales-invoices/${id}`).expect(200);
    expect(detail.body.runs.map((run: { runDate: string; status: string; total: string }) => [run.runDate, run.status, run.total])).toEqual([["2049-02-28", "DRAFT", "1135.0000"], ["2049-01-31", "DRAFT", "1135.0000"]]);
    expect(() => parseOpenApiResponseBody("getRecurringSalesInvoice", 200, detail.body)).not.toThrow();
    const audit = await prisma!.auditLog.findMany({ where: { companyId, entityType: "RECURRING_SALES_INVOICE", entityId: id }, orderBy: { id: "asc" } });
    expect(audit.map((row) => row.action)).toEqual(["RECURRING_SALES_INVOICE_CREATED", "RECURRING_SALES_INVOICE_GENERATED", "RECURRING_SALES_INVOICE_GENERATED"]);
  });

  it("keeps the schedule after the first run, checks versions, and moves through pause, resume and end", async () => {
    const { agent, headers } = await signIn();
    const listed = await agent.get("/api/v1/recurring-sales-invoices").query({ customerId: customerId.toString() }).expect(200);
    expect(() => parseOpenApiResponseBody("listRecurringSalesInvoices", 200, listed.body)).not.toThrow();
    const current = listed.body.data.find((row: { name: string }) => row.name === "IT-RSI-صيانة شهرية");
    const id = current.id as string;
    expect((await agent.get("/api/v1/recurring-sales-invoices").query({ dueOnly: "true" }).expect(200)).body.data.some((row: { id: string }) => row.id === id)).toBe(false);

    await agent.put(`/api/v1/recurring-sales-invoices/${id}`).set(headers).send({ ...template({ startDate: "2049-02-01" }), version: current.version }).expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const updated = await agent.put(`/api/v1/recurring-sales-invoices/${id}`).set(headers).send({ ...template({ dueDays: 30, lines: [template().lines[1]] }), version: current.version }).expect(200);
    expect(updated.body).toMatchObject({ dueDays: 30, subtotal: "100.0000", version: current.version + 1, nextRunDate: "2049-03-31" });
    await agent.put(`/api/v1/recurring-sales-invoices/${id}`).set(headers).send({ ...template(), version: current.version }).expect(409).expect(({ body }) => expect(body.reason).toBe("VERSION_CONFLICT"));

    const paused = await agent.post(`/api/v1/recurring-sales-invoices/${id}/pause`).set(headers).send({ version: updated.body.version }).expect(200);
    expect(paused.body.status).toBe("PAUSED");
    await agent.post(`/api/v1/recurring-sales-invoices/${id}/pause`).set(headers).send({ version: paused.body.version }).expect(422);
    const resumed = await agent.post(`/api/v1/recurring-sales-invoices/${id}/resume`).set(headers).send({ version: paused.body.version }).expect(200);
    const ended = await agent.post(`/api/v1/recurring-sales-invoices/${id}/end`).set(headers).send({ version: resumed.body.version }).expect(200);
    expect(ended.body).toMatchObject({ status: "ENDED", due: false });
    await agent.post(`/api/v1/recurring-sales-invoices/${id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-ended" }).expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    await agent.put(`/api/v1/recurring-sales-invoices/${id}`).set(headers).send({ ...template(), version: ended.body.version }).expect(422);
    await agent.get("/api/v1/recurring-sales-invoices/999999999999").expect(404);
  });

  it("ends a template on its own once the last due date has been drafted", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/recurring-sales-invoices").set(headers).send(template({ name: "IT-RSI-سنوي", frequency: "YEARLY", startDate: "2049-02-10", endDate: "2049-12-31", dueDays: 0 })).expect(201);
    const generated = await agent.post(`/api/v1/recurring-sales-invoices/${created.body.id}/generate`).set({ ...headers, "Idempotency-Key": "it-rsi-generate-yearly" }).expect(201);
    expect(generated.body.template).toMatchObject({ status: "ENDED", nextRunDate: null, runCount: 1 });
    const invoice = await prisma!.salesInvoice.findFirstOrThrow({ where: { id: BigInt(generated.body.salesInvoiceId), companyId } });
    expect(invoice.dueDate.toISOString().slice(0, 10)).toBe("2049-02-10");
  });
});

import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { verify } from "argon2";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import {
  CollectionFollowUpService,
  type ReceivablesAgingReader,
} from "../src/sales/collection-follow-up-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-078: a collector's follow-up log and the overdue-customer overview.
const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const PREFIX = "COLLECT-IT-";
const HTTP_CUSTOMER = "IT-COL-HTTP";
const TODAY = "2058-07-31";

describe.runIf(enabled)("customer collection follow-ups with MariaDB", () => {
  let userId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let customerA: bigint;
  let customerB: bigint;
  let customerC: bigint;
  let foreignCustomer: bigint;
  let postedInvoiceA: bigint;
  let draftInvoiceA: bigint;
  let postedInvoiceB: bigint;
  let foreignInvoice: bigint;
  let service: CollectionFollowUpService;
  let aging: Awaited<ReturnType<ReceivablesAgingReader>>["data"] = [];
  const context = () => ({ companyId, userId });
  const key = () => `it-col-${randomUUID()}`;

  async function cleanupCompany(target: bigint) {
    await prisma!.customerCollectionFollowUp.deleteMany({ where: { companyId: target } });
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId: target } });
    await prisma!.salesInvoice.deleteMany({ where: { companyId: target } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId: target } });
    await prisma!.customer.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } }); await prisma!.masterDataCodeSequence.deleteMany({ where: { companyId: target } }); await prisma!.company.delete({ where: { id: target } });
  }

  async function fixture(name: string) {
    const seed = await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true }, include: { company: true } });
    const company = await prisma!.company.create({
      data: { organizationId: seed.company.organizationId, baseCurrencyId: seed.company.baseCurrencyId, name, timezone: "Asia/Riyadh" },
    });
    await prisma!.companyCurrency.create({ data: { companyId: company.id, currencyId: company.baseCurrencyId, isActive: true } });
    const asset = await prisma!.accountType.findFirstOrThrow({ where: { code: "ASSET" } });
    const receivable = await prisma!.account.create({
      data: { companyId: company.id, accountTypeId: asset.id, code: "1110", nameAr: "ذمم العملاء", level: 1, allowsPosting: true },
    });
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId: company.id,
        name: "2058",
        startDate: new Date("2058-01-01T00:00:00.000Z"),
        endDate: new Date("2058-12-31T00:00:00.000Z"),
        periods: {
          create: { periodNumber: 1, name: "2058", startDate: new Date("2058-01-01T00:00:00.000Z"), endDate: new Date("2058-12-31T00:00:00.000Z") },
        },
      },
      include: { periods: true },
    });
    const customer = (code: string) =>
      prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: receivable.id, code, nameAr: `عميل ${code}` } });
    const invoice = async (customerId: bigint, number: string, status: "POSTED" | "DRAFT") => {
      const document = await prisma!.accountingDocument.create({
        data: { branchId: await ensureHeadOfficeBranch(prisma!, company.id),
          companyId: company.id,
          fiscalPeriodId: year.periods[0]!.id,
          documentType: "SALES_INVOICE",
          documentNumber: number,
          documentDate: new Date("2058-05-01T00:00:00.000Z"),
          description: "فاتورة اختبار التحصيل",
          status,
          createdBy: userId,
          ...(status === "POSTED" ? { postedBy: userId, postedAt: new Date() } : {}),
        },
      });
      return (
        await prisma!.salesInvoice.create({
          data: {
            companyId: company.id,
            accountingDocumentId: document.id,
            customerId,
            currencyId: company.baseCurrencyId,
            exchangeRate: "1.00000000",
            dueDate: new Date("2058-05-31T00:00:00.000Z"),
            subtotal: "500.0000",
            discountTotal: "0.0000",
            taxableTotal: "500.0000",
            taxTotal: "0.0000",
            total: "500.0000",
            baseTotal: "500.0000",
            customerNameSnapshot: "عميل",
          },
        })
      ).id;
    };
    return { companyId: company.id, customer, invoice };
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    const primary = await fixture(`${PREFIX}${Date.now()}`);
    companyId = primary.companyId;
    customerA = (await primary.customer("COL-A")).id;
    customerB = (await primary.customer("COL-B")).id;
    customerC = (await primary.customer("COL-C")).id;
    postedInvoiceA = await primary.invoice(customerA, "SI-COL-A1", "POSTED");
    draftInvoiceA = await primary.invoice(customerA, "SI-COL-A2", "DRAFT");
    postedInvoiceB = await primary.invoice(customerB, "SI-COL-B1", "POSTED");
    const foreign = await fixture(`${PREFIX}FOREIGN-${Date.now()}`);
    foreignCompanyId = foreign.companyId;
    foreignCustomer = (await foreign.customer("COL-X")).id;
    foreignInvoice = await foreign.invoice(foreignCustomer, "SI-COL-X1", "POSTED");
    service = new CollectionFollowUpService(
      prisma!,
      async () => ({ baseCurrency: { code: "SAR" }, data: aging }),
      () => TODAY,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    const seed = userId ? await prisma.userCompany.findFirst({ where: { userId, isActive: true } }) : null;
    if (seed) {
      const customer = await prisma.customer.findFirst({ where: { companyId: seed.companyId, code: HTTP_CUSTOMER } });
      if (customer) {
        const rows = await prisma.customerCollectionFollowUp.findMany({ where: { companyId: seed.companyId, customerId: customer.id }, select: { id: true } });
        await prisma.auditLog.deleteMany({
          where: { companyId: seed.companyId, entityType: "CUSTOMER_COLLECTION_FOLLOW_UP", entityId: { in: rows.map((row) => row.id.toString()) } },
        });
        await prisma.customerCollectionFollowUp.deleteMany({ where: { companyId: seed.companyId, customerId: customer.id } });
        await prisma.customer.delete({ where: { id: customer.id } });
      }
    }
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.$disconnect();
  });

  it("records a promise against a posted invoice, replays it and changes no ledger", async () => {
    const input = {
      salesInvoiceId: postedInvoiceA,
      contactedOn: "2058-07-10",
      channel: "CALL" as const,
      outcome: "PROMISED_TO_PAY" as const,
      note: "وعد بالسداد نهاية الشهر",
      promisedPaymentDate: "2058-07-20",
      promisedAmount: "250.00005",
      nextFollowUpOn: "2058-07-21",
    };
    const idempotencyKey = key();
    const created = await service.record(context(), customerA, input, idempotencyKey);
    expect(created).toMatchObject({
      customerId: customerA.toString(),
      salesInvoiceNumber: "SI-COL-A1",
      promisedAmount: "250.0001",
      status: "ACTIVE",
      version: 0,
    });
    expect(() => parseOpenApiResponseBody("recordCustomerCollectionFollowUp", 201, created)).not.toThrow();
    const replay = await service.record(context(), customerA, input, idempotencyKey);
    expect(replay.id).toBe(created.id);
    await expect(service.record(context(), customerA, { ...input, note: "نص آخر" }, idempotencyKey)).rejects.toMatchObject({
      reason: "IDEMPOTENCY_MISMATCH",
    });
    expect(await prisma!.customerCollectionFollowUp.count({ where: { companyId, customerId: customerA } })).toBe(1);
    expect(await prisma!.journalLine.count({ where: { companyId } })).toBe(0);
    expect(await prisma!.journalEntry.count({ where: { companyId } })).toBe(0);
    const audit = await prisma!.auditLog.count({
      where: { companyId, action: "COLLECTION_FOLLOW_UP_RECORDED", entityId: created.id },
    });
    expect(audit).toBe(1);
  });

  it("rejects future contact dates, bad promises and dates before the contact", async () => {
    const base = { contactedOn: "2058-07-15", channel: "EMAIL" as const, outcome: "NO_ANSWER" as const, note: "لم يرد" };
    const reject = (input: object, reason: string) =>
      expect(service.record(context(), customerA, { ...base, ...input }, key())).rejects.toMatchObject({ reason });
    await reject({ contactedOn: "2058-08-01" }, "CONTACT_DATE_IN_FUTURE");
    await reject({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-20" }, "PROMISE_REQUIRED");
    await reject({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-20", promisedAmount: "0.00004" }, "PROMISE_REQUIRED");
    await reject({ promisedAmount: "10" }, "PROMISE_NOT_ALLOWED");
    await reject({ outcome: "PROMISED_TO_PAY", promisedPaymentDate: "2058-07-14", promisedAmount: "10" }, "DATE_BEFORE_CONTACT");
    await reject({ nextFollowUpOn: "2058-07-01" }, "DATE_BEFORE_CONTACT");
  });

  it("checks the linked invoice and keeps companies apart", async () => {
    const base = { contactedOn: "2058-07-15", channel: "VISIT" as const, outcome: "DISPUTED" as const, note: "يعترض على الكمية" };
    await expect(service.record(context(), customerA, { ...base, salesInvoiceId: draftInvoiceA }, key())).rejects.toMatchObject({
      reason: "INVOICE_NOT_POSTED",
    });
    await expect(service.record(context(), customerA, { ...base, salesInvoiceId: postedInvoiceB }, key())).rejects.toMatchObject({
      reason: "INVOICE_CUSTOMER_MISMATCH",
    });
    await expect(service.record(context(), customerA, { ...base, salesInvoiceId: foreignInvoice }, key())).rejects.toMatchObject({
      reason: "INVOICE_NOT_FOUND",
    });
    await expect(service.record(context(), foreignCustomer, base, key())).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });
    await expect(service.list(context(), foreignCustomer, { page: 1, pageSize: 10 })).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });
    const foreignRow = await service.record({ companyId: foreignCompanyId, userId }, foreignCustomer, base, key());
    await expect(service.void(context(), BigInt(foreignRow.id), { version: 0, reason: "خطأ" }, key())).rejects.toMatchObject({
      reason: "NOT_FOUND",
    });
  });

  it("voids a follow-up once, with optimistic versions", async () => {
    const row = await service.record(
      context(),
      customerB,
      { contactedOn: "2058-07-12", channel: "MESSAGE", outcome: "PAYMENT_CLAIMED", note: "يقول إنه حوّل المبلغ" },
      key(),
    );
    await expect(service.void(context(), BigInt(row.id), { version: 7, reason: "سجل خطأ" }, key())).rejects.toMatchObject({
      reason: "VERSION_CONFLICT",
    });
    const voided = await service.void(context(), BigInt(row.id), { version: 0, reason: "سجل خطأ" }, key());
    expect(voided).toMatchObject({ status: "VOIDED", version: 1, voidReason: "سجل خطأ" });
    expect(voided.voidedBy?.id).toBe(userId.toString());
    await expect(service.void(context(), BigInt(row.id), { version: 1, reason: "مرة أخرى" }, key())).rejects.toMatchObject({
      reason: "ALREADY_VOIDED",
    });
    expect((await service.list(context(), customerB, { page: 1, pageSize: 10 })).total).toBe(0);
    expect((await service.list(context(), customerB, { page: 1, pageSize: 10, includeVoided: true })).total).toBe(1);
  });

  it("lists overdue customers with due follow-ups first and flags missed promises", async () => {
    aging = [
      {
        customerId: customerA.toString(),
        customerCode: "COL-A",
        customerName: "عميل COL-A",
        current: "0.0000",
        total: "500.0000",
        invoices: [{ ageDays: 61, dueDate: "2058-05-31", outstanding: "500.0000" }],
      },
      {
        customerId: customerB.toString(),
        customerCode: "COL-B",
        customerName: "عميل COL-B",
        current: "100.0000",
        total: "600.0000",
        invoices: [
          { ageDays: 30, dueDate: "2058-07-01", outstanding: "500.0000" },
          { ageDays: 0, dueDate: "2058-08-15", outstanding: "100.0000" },
        ],
      },
      {
        customerId: customerC.toString(),
        customerCode: "COL-C",
        customerName: "عميل COL-C",
        current: "300.0000",
        total: "300.0000",
        invoices: [{ ageDays: 0, dueDate: "2058-08-30", outstanding: "300.0000" }],
      },
    ];
    // Customer B has a fresh follow-up planned after the as-of date, so it is not due.
    await service.record(
      context(),
      customerB,
      { contactedOn: "2058-07-25", channel: "CALL", outcome: "OTHER", note: "سيراجع المحاسب", nextFollowUpOn: "2058-08-05" },
      key(),
    );

    const atPromise = await service.overview(context(), { asOf: "2058-07-20" });
    expect(atPromise.data.find((row) => row.customerId === customerA.toString())?.promise).toMatchObject({ status: "PENDING" });

    const report = await service.overview(context(), { asOf: TODAY });
    expect(() => parseOpenApiResponseBody("getCollectionsOverview", 200, report)).not.toThrow();
    expect(report.data.map((row) => row.customerCode)).toEqual(["COL-A", "COL-B"]);
    expect(report.data[0]).toMatchObject({
      pastDue: "500.0000",
      oldestDaysOverdue: 61,
      overdueInvoices: 1,
      followUpDue: true,
      nextFollowUpOn: "2058-07-21",
      lastFollowUp: { contactedOn: "2058-07-10", channel: "CALL", outcome: "PROMISED_TO_PAY" },
      promise: { date: "2058-07-20", amount: "250.0001", status: "MISSED" },
    });
    expect(report.data[1]).toMatchObject({ pastDue: "500.0000", followUpDue: false, nextFollowUpOn: "2058-08-05", promise: null });
    expect(report.totals).toEqual({ customers: 2, pastDue: "1000.0000", followUpsDue: 1, missedPromises: 1 });
  });

  it("serves the routes with permissions, CSRF and idempotency keys", async () => {
    const seed = await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } });
    const receivable = await prisma!.account.findFirstOrThrow({ where: { companyId: seed.companyId, allowsPosting: true } });
    const customer = await prisma!.customer.create({
      data: { companyId: seed.companyId, receivableAccountId: receivable.id, code: HTTP_CUSTOMER, nameAr: "عميل تحصيل HTTP" },
    });
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const app = createApp(
      {
        NODE_ENV: "test",
        PORT: 3000,
        WEB_ORIGIN: "http://localhost:5173",
        SESSION_COOKIE_SECURE: false,
        PRE_AUTH_TTL_MINUTES: 10,
        SESSION_TTL_HOURS: 12,
        DATABASE_URL: databaseUrl,
      },
      { auth, collections: new CollectionFollowUpService(prisma!, async () => ({ baseCurrency: { code: "SAR" }, data: [] })) },
    );
    const agent = request.agent(app);
    let csrf = (await agent.get("/api/v1/auth/csrf")).body.csrfToken;
    csrf = (await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf).send({ email: "admin@mcap.local", password }).expect(200)).body
      .csrfToken;
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", csrf).send({ companyId: seed.companyId.toString() }).expect(204);

    const path = `/api/v1/customers/${customer.id}/collection-follow-ups`;
    const body = { contactedOn: "2026-12-01", channel: "CALL", outcome: "NO_ANSWER", note: "لم يرد على الاتصال" };
    await agent.post(path).set("Idempotency-Key", key()).send(body).expect(403);
    await agent.post(path).set("X-CSRF-Token", csrf).send(body).expect(400);
    await agent.post(path).set("X-CSRF-Token", csrf).set("Idempotency-Key", key()).send({ ...body, channel: "FAX" }).expect(400);
    const idempotencyKey = key();
    const created = await agent.post(path).set("X-CSRF-Token", csrf).set("Idempotency-Key", idempotencyKey).send(body).expect(201);
    const replay = await agent.post(path).set("X-CSRF-Token", csrf).set("Idempotency-Key", idempotencyKey).send(body).expect(201);
    expect(replay.body.id).toBe(created.body.id);
    const list = await agent.get(path).expect(200);
    expect(list.body.meta).toMatchObject({ total: 1, page: 1 });
    await agent.get("/api/v1/customers/999999999/collection-follow-ups").expect(404);
    await agent
      .post(`/api/v1/collection-follow-ups/${created.body.id}/void`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", key())
      .send({ version: 0, reason: "أُدخل بالخطأ" })
      .expect(200)
      .expect(({ body: voided }) => expect(voided.status).toBe("VOIDED"));
    const overview = await agent.get("/api/v1/collections/overview?asOf=2026-12-18").expect(200);
    expect(overview.body).toMatchObject({ asOf: "2026-12-18", currency: "SAR", data: [] });
    await agent.get("/api/v1/collections/overview").expect(400);
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { PermanentOutboxError, PrismaOutboxAppender, type OutboxEnvelope } from "../src/outbox/outbox.js";
import { CollectionFollowUpService } from "../src/sales/collection-follow-up-service.js";
import { CollectionReminderHandler } from "../src/sales/collection-reminder-handler.js";
import {
  LogOnlyCollectionReminderMailer,
  PermanentReminderDeliveryError,
  type CollectionReminderEmail,
  type CollectionReminderMailer,
} from "../src/sales/collection-reminder-mailer.js";
import { COLLECTION_REMINDER_QUEUED, CollectionReminderService, type CompanyAgingReader } from "../src/sales/collection-reminder-service.js";

// ADR-140: scheduled and manual collection reminders against a real MariaDB.
const enabled = process.env.RUN_DB_TESTS === "true";
const prisma = enabled ? createDatabase(process.env.DATABASE_URL ?? "") : null;
const PREFIX = "REMIND-IT-";
const DAY_MS = 86_400_000;

type Invoice = { customerCode: string; number: string; dueDate: string; amount: string };

describe.runIf(enabled)("collection reminders with MariaDB", () => {
  let userId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  const customers = new Map<string, bigint>();
  let foreignCustomer: bigint;
  const paid = new Set<string>();
  const invoices: Invoice[] = [
    { customerCode: "RA", number: "SI-RA-1", dueDate: "2058-06-16", amount: "1000.0000" },
    { customerCode: "RA", number: "SI-RA-2", dueDate: "2058-08-20", amount: "250.0000" },
    { customerCode: "RB", number: "SI-RB-1", dueDate: "2058-07-28", amount: "400.0000" },
    { customerCode: "RC", number: "SI-RC-1", dueDate: "2058-06-01", amount: "300.0000" },
    { customerCode: "RD", number: "SI-RD-1", dueDate: "2058-06-01", amount: "300.0000" },
    { customerCode: "RE", number: "SI-RE-1", dueDate: "2058-06-01", amount: "300.0000" },
  ];
  const context = () => ({ companyId, userId });
  const key = () => `it-remind-${randomUUID()}`;
  let now = new Date("2058-07-31T09:00:00.000Z"); // 12:00 in Riyadh

  // The whole-company aging the reminder service reads, built from the fixture list.
  const aging: CompanyAgingReader = async (company, input) => {
    if (company !== companyId) return { baseCurrency: { code: "SAR" }, data: [] };
    const asOf = new Date(`${input.asOf}T00:00:00.000Z`).getTime();
    const rows = new Map<string, Awaited<ReturnType<CompanyAgingReader>>["data"][number]>();
    for (const invoice of invoices) {
      if (paid.has(invoice.customerCode)) continue;
      const id = customers.get(invoice.customerCode)!;
      if (input.customerId && input.customerId !== id) continue;
      const due = new Date(`${invoice.dueDate}T00:00:00.000Z`).getTime();
      const ageDays = Math.max(0, Math.floor((asOf - due) / DAY_MS));
      const row = rows.get(invoice.customerCode) ?? { customerId: id.toString(), customerCode: invoice.customerCode, customerName: `عميل ${invoice.customerCode}`, current: "0", total: "0", invoices: [] };
      row.total = (Number(row.total) + Number(invoice.amount)).toFixed(4);
      if (due >= asOf) row.current = (Number(row.current) + Number(invoice.amount)).toFixed(4);
      row.invoices.push({ id: "1", documentNumber: invoice.number, documentDate: "2058-05-01", dueDate: invoice.dueDate, total: invoice.amount, outstanding: invoice.amount, ageDays });
      rows.set(invoice.customerCode, row);
    }
    return { baseCurrency: { code: "SAR" }, data: [...rows.values()] };
  };

  const sent: CollectionReminderEmail[] = [];
  const emailMailer: CollectionReminderMailer = {
    mode: "EMAIL",
    async send(message) {
      sent.push(message);
      return { mode: "EMAIL", messageId: `msg-${sent.length}` };
    },
  };
  const refusingMailer: CollectionReminderMailer = {
    mode: "EMAIL",
    async send() { throw new PermanentReminderDeliveryError("COLLECTION_REMINDER_PROVIDER_422"); },
  };
  const service = (mailer: CollectionReminderMailer = new LogOnlyCollectionReminderMailer()) =>
    new CollectionReminderService(
      prisma!,
      new CollectionFollowUpService(prisma!, async () => ({ baseCurrency: { code: "SAR" }, data: [] })),
      aging,
      new PrismaOutboxAppender(5),
      mailer,
      () => now,
    );
  const envelope = async (publicId: string, attemptCount = 1): Promise<OutboxEnvelope> => {
    const event = await prisma!.outboxEvent.findFirstOrThrow({ where: { companyId, eventType: COLLECTION_REMINDER_QUEUED, aggregateId: publicId } });
    return { ...event, payload: event.payload, attemptCount, maxAttempts: 5 };
  };
  const reminderOf = (code: string) =>
    prisma!.collectionReminder.findFirstOrThrow({ where: { companyId, customerId: customers.get(code)! }, orderBy: { id: "desc" } });

  async function cleanupCompany(target: bigint) {
    await prisma!.outboxEvent.deleteMany({ where: { companyId: target } });
    await prisma!.collectionReminder.deleteMany({ where: { companyId: target } });
    await prisma!.collectionReminderOptOut.deleteMany({ where: { companyId: target } });
    await prisma!.collectionReminderPolicy.deleteMany({ where: { companyId: target } });
    await prisma!.customerCollectionFollowUp.deleteMany({ where: { companyId: target } });
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId: target } });
    await prisma!.customer.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.company.delete({ where: { id: target } });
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
    const customer = (code: string, email: string | null) =>
      prisma!.customer.create({ data: { companyId: company.id, receivableAccountId: receivable.id, code, nameAr: `عميل ${code}`, email } });
    return { companyId: company.id, customer };
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    const primary = await fixture(`${PREFIX}${Date.now()}`);
    companyId = primary.companyId;
    for (const [code, email] of [["RA", "ra@example.test"], ["RB", "rb@example.test"], ["RC", null], ["RD", "rd@example.test"], ["RE", "re@example.test"]] as const) {
      customers.set(code, (await primary.customer(code, email)).id);
    }
    await prisma!.customerCollectionFollowUp.create({
      data: {
        companyId, customerId: customers.get("RE")!, contactedOn: new Date("2058-07-25T00:00:00.000Z"), channel: "CALL", outcome: "PROMISED_TO_PAY",
        note: "وعد بالسداد", promisedPaymentDate: new Date("2058-08-05T00:00:00.000Z"), promisedAmount: "300.0000", createdById: userId,
      },
    });
    const foreign = await fixture(`${PREFIX}FOREIGN-${Date.now()}`);
    foreignCompanyId = foreign.companyId;
    foreignCustomer = (await foreign.customer("RX", "rx@example.test")).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.$disconnect();
  });

  it("returns defaults until saved, then saves with optimistic versions", async () => {
    const reminders = service();
    const defaults = await reminders.policy(context());
    expect(defaults).toMatchObject({ enabled: false, version: 0, deliveryMode: "LOG", timezone: "Asia/Riyadh", firstReminderDays: 7 });
    expect(() => parseOpenApiResponseBody("getCollectionReminderPolicy", 200, defaults)).not.toThrow();
    const input = {
      version: 0, enabled: true, firstReminderDays: 7, repeatEveryDays: 7, minPastDueAmount: null, pauseWhilePromised: true,
      sendHour: 9, subjectTemplate: defaults.subjectTemplate, bodyTemplate: defaults.bodyTemplate, replyToEmail: "ar@example.test",
    };
    await expect(reminders.savePolicy(context(), { ...input, bodyTemplate: "مرحبا {{iban}} يا عميل" })).rejects.toMatchObject({
      reason: "TEMPLATE_PLACEHOLDER_UNKNOWN",
    });
    const saved = await reminders.savePolicy(context(), input);
    expect(saved).toMatchObject({ enabled: true, version: 1, replyToEmail: "ar@example.test" });
    expect(() => parseOpenApiResponseBody("saveCollectionReminderPolicy", 200, saved)).not.toThrow();
    await expect(reminders.savePolicy(context(), input)).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    expect(await prisma!.auditLog.count({ where: { companyId, action: "COLLECTION_REMINDER_POLICY_SAVED" } })).toBe(1);
    expect((await reminders.policy({ companyId: foreignCompanyId, userId })).version).toBe(0);
  });

  it("excludes a customer once and lists it", async () => {
    const reminders = service();
    const row = await reminders.optOut(context(), customers.get("RD")!, "  طلب العميل عدم المراسلة  ");
    expect(row).toMatchObject({ customerCode: "RD", reason: "طلب العميل عدم المراسلة" });
    expect(() => parseOpenApiResponseBody("optOutCustomerCollectionReminders", 201, row)).not.toThrow();
    await expect(reminders.optOut(context(), customers.get("RD")!, "مرة أخرى")).rejects.toMatchObject({ reason: "CUSTOMER_ALREADY_OPTED_OUT" });
    await expect(reminders.optOut(context(), foreignCustomer, "من شركة أخرى")).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });
    await expect(reminders.optIn(context(), customers.get("RA")!)).rejects.toMatchObject({ reason: "CUSTOMER_NOT_OPTED_OUT" });
    const list = await reminders.optOuts(context());
    expect(list.data.map((item) => item.customerCode)).toEqual(["RD"]);
    expect(() => parseOpenApiResponseBody("listCollectionReminderOptOuts", 200, list)).not.toThrow();
  });

  it("waits for the send hour, then queues one company day once", async () => {
    now = new Date("2058-07-31T05:00:00.000Z"); // 08:00 in Riyadh, before the 9 o'clock send hour
    const reminders = service();
    expect(await reminders.runDue()).toBe(0);
    now = new Date("2058-07-31T09:00:00.000Z");
    // RA is 45 days overdue; RB only 3 days; RC has no email; RD is excluded; RE has a promise not yet due.
    expect(await reminders.runDue()).toBe(1);
    expect(await reminders.runDue()).toBe(0);
    expect(await reminders.runCompany(companyId, "2058-07-31")).toBe(0);
    const queued = await prisma!.collectionReminder.findMany({ where: { companyId } });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ customerId: customers.get("RA"), trigger: "SCHEDULED", status: "QUEUED", recipientEmail: "ra@example.test", overdueInvoices: 1, oldestDaysOverdue: 45, currencyCode: "SAR" });
    expect(queued[0]!.pastDue.toFixed(4)).toBe("1000.0000");
    expect(queued[0]!.totalOutstanding.toFixed(4)).toBe("1250.0000");
    expect(await prisma!.outboxEvent.count({ where: { companyId, eventType: COLLECTION_REMINDER_QUEUED } })).toBe(1);
    expect((await prisma!.collectionReminderPolicy.findFirstOrThrow({ where: { companyId } })).lastRunOn?.toISOString().slice(0, 10)).toBe("2058-07-31");
    expect(await prisma!.collectionReminder.count({ where: { companyId: foreignCompanyId } })).toBe(0);
  });

  it("simulates delivery in log mode, and a redelivered event changes nothing", async () => {
    const reminder = await reminderOf("RA");
    const handler = new CollectionReminderHandler(service());
    await handler.handle(await envelope(reminder.publicId), new AbortController().signal);
    const after = await reminderOf("RA");
    expect(after).toMatchObject({ status: "SIMULATED", providerMessageId: null });
    expect(after.processedAt).not.toBeNull();
    await handler.handle(await envelope(reminder.publicId, 2), new AbortController().signal);
    expect((await reminderOf("RA")).processedAt).toEqual(after.processedAt);
  });

  it("sends now once a day, and refuses excluded, unreachable and settled customers", async () => {
    const reminders = service(emailMailer);
    await expect(reminders.sendNow(context(), customers.get("RA")!, key())).rejects.toMatchObject({ reason: "ALREADY_REMINDED_TODAY" });
    await expect(reminders.sendNow(context(), customers.get("RC")!, key())).rejects.toMatchObject({ reason: "CUSTOMER_HAS_NO_EMAIL" });
    await expect(reminders.sendNow(context(), customers.get("RD")!, key())).rejects.toMatchObject({ reason: "CUSTOMER_OPTED_OUT" });
    await expect(reminders.sendNow(context(), foreignCustomer, key())).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });
    const idempotencyKey = key();
    const created = await reminders.sendNow(context(), customers.get("RB")!, idempotencyKey);
    expect(created).toMatchObject({ customerCode: "RB", trigger: "MANUAL", status: "QUEUED", requestedBy: { id: userId.toString() } });
    expect(() => parseOpenApiResponseBody("sendCustomerCollectionReminder", 201, created)).not.toThrow();
    expect((await reminders.sendNow(context(), customers.get("RB")!, idempotencyKey)).id).toBe(created.id);

    await new CollectionReminderHandler(reminders).handle(await envelope(created.id), new AbortController().signal);
    expect(await reminderOf("RB")).toMatchObject({ status: "SENT", providerMessageId: "msg-1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "rb@example.test", replyTo: "ar@example.test", reference: created.id });
    expect(sent[0]!.subject).toContain(`${PREFIX}`);
    expect(sent[0]!.html).toContain("SI-RB-1");
    expect(sent[0]!.attachment.content.subarray(0, 4).toString()).toBe("%PDF");
    expect(await prisma!.journalLine.count({ where: { companyId } })).toBe(0);
  });

  it("skips a reminder whose customer paid before it went out", async () => {
    now = new Date("2058-08-08T09:00:00.000Z");
    const reminders = service(emailMailer);
    // Seven days on: RA and RB were reminded Jul 31, and RE's promise of Aug 5 has passed.
    expect(await reminders.runCompany(companyId, "2058-08-08")).toBe(3);
    const reminder = await reminderOf("RA");
    paid.add("RA");
    await new CollectionReminderHandler(reminders).handle(await envelope(reminder.publicId), new AbortController().signal);
    expect(await reminderOf("RA")).toMatchObject({ status: "SKIPPED", failureCode: "CUSTOMER_NOT_OVERDUE" });
    expect(sent).toHaveLength(1);
    paid.delete("RA");
  });

  it("records a permanent provider refusal as FAILED and dead-letters the event", async () => {
    now = new Date("2058-08-09T09:00:00.000Z");
    const created = await service(emailMailer).sendNow(context(), customers.get("RE")!, key());
    const handler = new CollectionReminderHandler(service(refusingMailer));
    await expect(handler.handle(await envelope(created.id), new AbortController().signal)).rejects.toBeInstanceOf(PermanentOutboxError);
    expect(await reminderOf("RE")).toMatchObject({ status: "FAILED", failureCode: "COLLECTION_REMINDER_PROVIDER_422" });
  });

  it("shows the latest reminder, exclusions and missing emails on the overview and log", async () => {
    const reminders = service();
    const overview = await new CollectionFollowUpService(prisma!, async () => ({ baseCurrency: { code: "SAR" }, data: [] }))
      .summarize(companyId, "2058-08-09", await aging(companyId, { asOf: "2058-08-09" }));
    const byCode = new Map(overview.data.map((row) => [row.customerCode, row]));
    expect(byCode.get("RA")).toMatchObject({ lastReminder: { runDate: "2058-08-08", status: "SKIPPED", trigger: "SCHEDULED" }, reminderOptedOut: false, hasEmail: true });
    expect(byCode.get("RC")).toMatchObject({ lastReminder: null, hasEmail: false });
    expect(byCode.get("RD")).toMatchObject({ reminderOptedOut: true });
    expect(() => parseOpenApiResponseBody("getCollectionsOverview", 200, overview)).not.toThrow();

    const log = await reminders.list(context(), { page: 1, pageSize: 10 });
    expect(log.total).toBe(6);
    expect(log.data[0]).toMatchObject({ customerCode: "RE", status: "FAILED" });
    expect(() => parseOpenApiResponseBody("listCollectionReminders", 200, { data: log.data, meta: { page: 1, pageSize: 10, total: log.total, totalPages: 1 } })).not.toThrow();
    expect((await reminders.list(context(), { page: 1, pageSize: 10, status: "SENT" })).data.map((row) => row.customerCode)).toEqual(["RB"]);
    expect((await reminders.list({ companyId: foreignCompanyId, userId }, { page: 1, pageSize: 10 })).total).toBe(0);

    const preview = await reminders.preview(context(), customers.get("RC")!);
    expect(preview).toMatchObject({ recipientEmail: null, problem: "CUSTOMER_HAS_NO_EMAIL", deliveryMode: "LOG" });
    expect(() => parseOpenApiResponseBody("previewCustomerCollectionReminder", 200, preview)).not.toThrow();
    await expect(reminders.preview(context(), foreignCustomer)).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });

    await reminders.optIn(context(), customers.get("RD")!);
    expect((await reminders.optOuts(context())).data).toEqual([]);
    expect(await prisma!.auditLog.count({ where: { companyId, action: "COLLECTION_REMINDER_OPT_OUT_REMOVED" } })).toBe(1);
  });
});

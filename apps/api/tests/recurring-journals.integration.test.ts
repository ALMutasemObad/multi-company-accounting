import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { ManualJournalService } from "../src/journals/manual-journal-service.js";
import { companyToday, nextDueDate, RecurringJournalService, runDate } from "../src/journals/recurring-journal-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe("recurring journal schedule (ADR-076)", () => {
  it("counts every due date from the start date, keeping month ends without drift", () => {
    expect([0, 1, 2, 3].map((index) => runDate("2047-01-31", "MONTHLY", index))).toEqual(["2047-01-31", "2047-02-28", "2047-03-31", "2047-04-30"]);
    expect(runDate("2047-11-15", "QUARTERLY", 1)).toBe("2048-02-15");
    expect([1, 4].map((index) => runDate("2048-02-29", "YEARLY", index))).toEqual(["2049-02-28", "2052-02-29"]);
    expect(nextDueDate("2047-01-31", "2047-03-30", "MONTHLY", 2)).toBeNull();
    expect(nextDueDate("2047-01-31", null, "MONTHLY", 2)).toBe("2047-03-31");
  });

  it("reads today in the company's own time zone", () => {
    const now = new Date("2047-02-28T22:30:00.000Z");
    expect(companyToday(now, "UTC")).toBe("2047-02-28");
    expect(companyToday(now, "Asia/Riyadh")).toBe("2047-03-01");
  });
});

describe.runIf(enabled)("recurring journal templates drafting manual journals (ADR-076) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint, userId: bigint, yearId: bigint, expenseId: bigint, accruedId: bigint;
  const operations = ["GENERATE_RECURRING_JOURNAL"];

  async function removeTemplates() {
    const where = { companyId, template: { name: { startsWith: "IT-RJ-" } } };
    await prisma!.recurringJournalRun.deleteMany({ where });
    await prisma!.recurringJournalTemplateLine.deleteMany({ where });
    await prisma!.recurringJournalTemplate.deleteMany({ where: { companyId, name: { startsWith: "IT-RJ-" } } });
  }

  async function removeYear(id: bigint) {
    const inYear = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: inYear } });
    await prisma!.journalEntry.deleteMany({ where: inYear });
    await prisma!.documentPrintArchive.deleteMany({ where: inYear });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: id } } });
    await prisma!.documentSequence.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalYear.deleteMany({ where: { id, companyId } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await removeTemplates();
    const stale = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-RJ-2047" } });
    if (stale) await removeYear(stale.id);
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-RJ-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    expenseId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.EXPENSE!, code: "IT-RJ-RENT", nameAr: "مصروف إيجار متكرر", level: 1, allowsPosting: true } })).id;
    accruedId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-RJ-ACCR", nameAr: "إيجار مستحق", level: 1, allowsPosting: true } })).id;
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: "IT-RJ-2047", startDate: new Date("2047-01-01T00:00:00.000Z"), endDate: new Date("2047-12-31T00:00:00.000Z"), periods: { create: { periodNumber: 1, name: "سنة القيود المتكررة", startDate: new Date("2047-01-01T00:00:00.000Z"), endDate: new Date("2047-12-31T00:00:00.000Z") } } } });
    yearId = year.id;
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const journals = new ManualJournalService(prisma!, new PrismaAccountReferenceLockAdapter());
    // The clock sits in 2047 so that the January and February dates are due and March is not.
    const clock = () => new Date("2047-03-05T09:00:00.000Z");
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, journals, recurringJournals: new RecurringJournalService(prisma!, journals, clock) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["RECURRING_JOURNAL", "MANUAL_JOURNAL"] } } });
    await removeTemplates();
    if (yearId) await removeYear(yearId);
    await prisma.account.deleteMany({ where: { companyId, id: { in: [expenseId, accruedId].filter(Boolean) } } });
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
    name: "IT-RJ-إيجار المكتب",
    description: "استحقاق إيجار المكتب الشهري",
    frequency: "MONTHLY",
    startDate: "2047-01-31",
    endDate: "2047-12-31",
    lines: [
      { accountId: expenseId.toString(), debitAmount: "1000.0000", creditAmount: "0.0000", description: "إيجار" },
      { accountId: accruedId.toString(), debitAmount: "0.0000", creditAmount: "1000.0000" },
    ],
    ...overrides,
  });

  it("drafts one manual journal per due date, replays by key, and waits for the next date", async () => {
    const { agent, headers } = await signIn();
    await agent.post("/api/v1/recurring-journals").set(headers).send(template({ name: "IT-RJ-غير متوازن", lines: [template().lines[0], { ...template().lines[1], creditAmount: "900.0000" }] }))
      .expect(422).expect(({ body }) => expect(body.reason).toBe("UNBALANCED"));
    await agent.post("/api/v1/recurring-journals").set(headers).send(template({ name: "IT-RJ-طرفان", lines: [{ ...template().lines[0], creditAmount: "1000.0000" }, template().lines[1]] }))
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_LINE"));
    await agent.post("/api/v1/recurring-journals").set(headers).send(template({ name: "IT-RJ-تاريخ", endDate: "2046-12-31" }))
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_DATE"));

    const created = await agent.post("/api/v1/recurring-journals").set(headers).send(template()).expect(201);
    expect(created.body).toMatchObject({ status: "ACTIVE", nextRunDate: "2047-01-31", due: true, runCount: 0, version: 1, total: "1000.0000" });
    const id = created.body.id as string;
    await agent.post("/api/v1/recurring-journals").set(headers).send(template()).expect(409)
      .expect(({ body }) => expect(body.reason).toBe("DUPLICATE_NAME"));

    const generate = (key: string) => agent.post(`/api/v1/recurring-journals/${id}/generate`).set(headers).set("Idempotency-Key", key);
    const first = await generate("it-rj-generate-january").expect(201);
    expect(first.body.template).toMatchObject({ runCount: 1, nextRunDate: "2047-02-28", due: true, version: 2 });
    const replay = await generate("it-rj-generate-january").expect(201);
    expect(replay.body.manualJournalId).toBe(first.body.manualJournalId);

    const draft = await prisma!.accountingDocument.findUniqueOrThrow({ where: { id: BigInt(first.body.manualJournalId) }, include: { journalEntries: { include: { lines: { orderBy: { lineNumber: "asc" } } } } } });
    expect(draft).toMatchObject({ documentType: "MANUAL_JOURNAL", status: "DRAFT", description: "استحقاق إيجار المكتب الشهري — 2047-01-31" });
    expect(draft.documentDate.toISOString().slice(0, 10)).toBe("2047-01-31");
    expect(draft.journalEntries[0]!.lines.map((line) => [line.accountId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)]))
      .toEqual([[expenseId, "1000.0000", "0.0000"], [accruedId, "0.0000", "1000.0000"]]);
    expect(await prisma!.journalLine.count({ where: { companyId, journalEntry: { accountingDocumentId: draft.id }, accountId: expenseId } })).toBe(1);

    const second = await generate("it-rj-generate-february").expect(201);
    expect(second.body.template).toMatchObject({ runCount: 2, nextRunDate: "2047-03-31", due: false });
    expect(second.body.template.runs.map((run: { runDate: string }) => run.runDate)).toEqual(["2047-02-28", "2047-01-31"]);
    await generate("it-rj-generate-march").expect(422).expect(({ body }) => expect(body.reason).toBe("NOT_DUE"));

    // The schedule is fixed once a draft exists; lines and the end date can still change.
    await agent.put(`/api/v1/recurring-journals/${id}`).set(headers).send({ ...template({ frequency: "QUARTERLY" }), version: 3 })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    const changed = await agent.put(`/api/v1/recurring-journals/${id}`).set(headers)
      .send({ ...template({ endDate: "2047-03-30", lines: [{ ...template().lines[0], debitAmount: "1200.0000" }, { ...template().lines[1], creditAmount: "1200.0000" }] }), version: 3 }).expect(200);
    expect(changed.body).toMatchObject({ status: "ENDED", nextRunDate: null, total: "1200.0000", version: 4 });
    await agent.put(`/api/v1/recurring-journals/${id}`).set(headers).send({ ...template(), version: 4 })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    expect((await agent.get("/api/v1/recurring-journals?status=ENDED").expect(200)).body.data.map((row: { id: string }) => row.id)).toContain(id);
  });

  it("pauses, resumes and ends a template, and refuses a due date with no open period", async () => {
    const { agent, headers } = await signIn();
    const created = await agent.post("/api/v1/recurring-journals").set(headers)
      .send(template({ name: "IT-RJ-تأمين", frequency: "YEARLY", startDate: "2046-06-30", endDate: null })).expect(201);
    const id = created.body.id as string;
    const due = await agent.get("/api/v1/recurring-journals?dueOnly=true").expect(200);
    expect(due.body.data.map((row: { id: string }) => row.id)).toContain(id);

    await agent.post(`/api/v1/recurring-journals/${id}/pause`).set(headers).send({ version: 1 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "PAUSED", version: 2, due: false }));
    await agent.post(`/api/v1/recurring-journals/${id}/generate`).set(headers).set("Idempotency-Key", "it-rj-generate-paused")
      .expect(422).expect(({ body }) => expect(body.reason).toBe("INVALID_STATE"));
    await agent.post(`/api/v1/recurring-journals/${id}/pause`).set(headers).send({ version: 2 }).expect(422);
    await agent.post(`/api/v1/recurring-journals/${id}/resume`).set(headers).send({ version: 1 }).expect(409);
    await agent.post(`/api/v1/recurring-journals/${id}/resume`).set(headers).send({ version: 2 }).expect(200);
    await agent.post(`/api/v1/recurring-journals/${id}/generate`).set(headers).set("Idempotency-Key", "it-rj-generate-no-period")
      .expect(422).expect(({ body }) => expect(body.reason).toBe("NO_OPEN_PERIOD"));
    const ended = await agent.post(`/api/v1/recurring-journals/${id}/end`).set(headers).send({ version: 3 }).expect(200);
    expect(ended.body).toMatchObject({ status: "ENDED", runCount: 0 });
    await agent.post(`/api/v1/recurring-journals/${id}/resume`).set(headers).send({ version: 4 }).expect(422);
    expect(await prisma!.auditLog.count({ where: { companyId, entityType: "RECURRING_JOURNAL", entityId: id } })).toBe(4);
  });
});

import { verify } from "argon2";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { CashTransferService } from "../src/treasury/cash-transfer-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-070: internal transfers between the company's own cash and bank accounts.
const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-CTR-2066";
const CODES = ["IT-CTR-CASH", "IT-CTR-BANK", "IT-CTR-TWIN"];

describe.runIf(enabled)("internal cash transfers with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let periodId: bigint;
  let currencyId: bigint;
  let cashLedgerId: bigint;
  let bankLedgerId: bigint;
  let cashId: bigint;
  let bankId: bigint;
  let twinId: bigint;

  async function removeYear(id: bigint) {
    const scope = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    await prisma!.cashTransfer.deleteMany({ where: scope });
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.journalEntry.updateMany({ where: scope, data: { reversalOfJournalEntryId: null } });
    await prisma!.journalEntry.deleteMany({ where: scope });
    await prisma!.accountingDocument.updateMany({
      where: { companyId, fiscalPeriod: { fiscalYearId: id }, status: "REVERSED" },
      data: { status: "CANCELLED", postedBy: null, postedAt: null, reversedByDocumentId: null },
    });
    await prisma!.documentPrintArchive.deleteMany({ where: scope });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: id } } });
    await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: id } });
    await prisma!.fiscalYear.delete({ where: { id } });
  }

  async function cleanup() {
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (year) await removeYear(year.id);
    await prisma!.cashBankAccount.deleteMany({ where: { companyId, code: { in: CODES } } });
  }

  const payload = (overrides: Record<string, unknown> = {}) => ({
    fiscalPeriodId: periodId.toString(),
    documentDate: "2066-04-10",
    description: "Feed branch cash from bank",
    fromCashBankAccountId: bankId.toString(),
    toCashBankAccountId: cashId.toString(),
    currencyId: currencyId.toString(),
    exchangeRate: "1.00000000",
    amount: "300.0000",
    referenceNumber: "TRF-1",
    ...overrides,
  });

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await cleanup();
    const type = await prisma!.accountType.findFirstOrThrow();
    const ledger = async (code: string) =>
      (
        await prisma!.account.upsert({
          where: { companyId_code: { companyId, code } },
          update: { isActive: true, allowsPosting: true, version: { increment: 1 } },
          create: { companyId, accountTypeId: type.id, code, nameAr: "Test ledger", level: 1, allowsPosting: true },
        })
      ).id;
    cashLedgerId = await ledger("IT-CTR-CASH-GL");
    bankLedgerId = await ledger("IT-CTR-BANK-GL");
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2066-01-01"),
        endDate: new Date("2066-12-31"),
        periods: {
          create: [{ periodNumber: 1, name: "2066", startDate: new Date("2066-01-01"), endDate: new Date("2066-12-31") }],
        },
      },
      include: { periods: true },
    });
    periodId = year.periods[0]!.id;
    const account = async (code: string, ledgerAccountId: bigint, accountType: "CASH" | "BANK") =>
      (await prisma!.cashBankAccount.create({ data: { companyId, ledgerAccountId, accountType, code, nameAr: code } })).id;
    cashId = await account("IT-CTR-CASH", cashLedgerId, "CASH");
    bankId = await account("IT-CTR-BANK", bankLedgerId, "BANK");
    twinId = await account("IT-CTR-TWIN", cashLedgerId, "CASH");

    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    app = createApp(
      {
        NODE_ENV: "test",
        PORT: 3000,
        WEB_ORIGIN: "http://localhost:5173",
        SESSION_COOKIE_SECURE: false,
        PRE_AUTH_TTL_MINUTES: 10,
        SESSION_TTL_HOURS: 12,
        DATABASE_URL: databaseUrl,
      },
      { auth, cashTransfers: new CashTransferService(prisma!) },
    );
    agent = request.agent(app);
    csrf = (await agent.get("/api/v1/auth/csrf")).body.csrfToken;
    csrf = (
      await agent
        .post("/api/v1/auth/login")
        .set("X-CSRF-Token", csrf)
        .send({ email: "admin@mcap.local", password })
        .expect(200)
    ).body.csrfToken;
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    await agent
      .put("/api/v1/auth/context")
      .set("X-CSRF-Token", csrf)
      .send({ companyId: companies.body.data[0].id })
      .expect(204);
  });

  afterAll(async () => {
    if (companyId) await cleanup();
    await prisma?.$disconnect();
  });

  it("creates, posts and reverses a transfer as one balanced entry", async () => {
    const postKey = `it-ctr-post-${randomUUID()}`;
    const created = await agent.post("/api/v1/cash-transfers").set("X-CSRF-Token", csrf).send(payload()).expect(201);
    expect(created.body.document.documentType).toBe("CASH_TRANSFER");
    expect(created.body.document.status).toBe("DRAFT");
    expect(created.body.baseAmount).toBe("300.0000");
    const transferId = created.body.id as string;

    const posted = await agent
      .post(`/api/v1/cash-transfers/${transferId}/post`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", postKey)
      .send({ version: created.body.document.version })
      .expect(200);
    expect(posted.body.document.status).toBe("POSTED");
    const replay = await agent
      .post(`/api/v1/cash-transfers/${transferId}/post`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", postKey)
      .send({ version: created.body.document.version })
      .expect(200);
    expect(replay.body.generatedJournalEntryIds).toEqual(posted.body.generatedJournalEntryIds);

    const lines = await prisma!.journalLine.findMany({
      where: { companyId, journalEntry: { accountingDocumentId: BigInt(created.body.document.id) } },
      orderBy: { lineNumber: "asc" },
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.accountId).toBe(cashLedgerId);
    expect(lines[0]!.baseDebitAmount.toFixed(4)).toBe("300.0000");
    expect(lines[1]!.accountId).toBe(bankLedgerId);
    expect(lines[1]!.baseCreditAmount.toFixed(4)).toBe("300.0000");

    const reversed = await agent
      .post(`/api/v1/cash-transfers/${transferId}/reverse`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-ctr-reverse-${randomUUID()}`)
      .send({ version: posted.body.document.version, reversalDate: "2066-04-11", reason: "Entered twice" })
      .expect(200);
    expect(reversed.body.document.status).toBe("REVERSED");
    const net = await prisma!.journalLine.groupBy({
      by: ["accountId"],
      where: { companyId, accountId: { in: [cashLedgerId, bankLedgerId] }, journalEntry: { accountingDocument: { fiscalPeriodId: periodId } } },
      _sum: { baseDebitAmount: true, baseCreditAmount: true },
    });
    for (const row of net) {
      expect(row._sum.baseDebitAmount!.equals(row._sum.baseCreditAmount!)).toBe(true);
    }
  });

  it("refuses a transfer to the same account or to an account on the same ledger", async () => {
    const same = await agent
      .post("/api/v1/cash-transfers")
      .set("X-CSRF-Token", csrf)
      .send(payload({ toCashBankAccountId: bankId.toString() }))
      .expect(422);
    expect(same.body.reason).toBe("SAME_CASH_BANK_ACCOUNT");
    const twin = await agent
      .post("/api/v1/cash-transfers")
      .set("X-CSRF-Token", csrf)
      .send(payload({ fromCashBankAccountId: twinId.toString() }))
      .expect(422);
    expect(twin.body.reason).toBe("SAME_LEDGER_ACCOUNT");
    const rate = await agent
      .post("/api/v1/cash-transfers")
      .set("X-CSRF-Token", csrf)
      .send(payload({ exchangeRate: "2.00000000" }))
      .expect(422);
    expect(rate.body.reason).toBe("INVALID_CURRENCY");
  });

  it("updates a draft under its version and cancels it", async () => {
    const created = await agent.post("/api/v1/cash-transfers").set("X-CSRF-Token", csrf).send(payload()).expect(201);
    const id = created.body.id as string;
    const updated = await agent
      .patch(`/api/v1/cash-transfers/${id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.document.version, amount: "125.5000" })
      .expect(200);
    expect(updated.body.amount).toBe("125.5000");
    await agent
      .patch(`/api/v1/cash-transfers/${id}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.document.version, amount: "1.0000" })
      .expect(409);
    const cancelled = await agent
      .post(`/api/v1/cash-transfers/${id}/cancel`)
      .set("X-CSRF-Token", csrf)
      .send({ version: updated.body.document.version, reason: "Not needed" })
      .expect(200);
    expect(cancelled.body.document.status).toBe("CANCELLED");
    const list = await agent.get(`/api/v1/cash-transfers?cashBankAccountId=${cashId}`).expect(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(2);
  });
});

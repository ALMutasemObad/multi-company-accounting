import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { verify } from "argon2";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { CashTransferService } from "../src/treasury/cash-transfer-service.js";
import { ChequeService } from "../src/treasury/cheque-service.js";
import { TreasuryService } from "../src/treasury/treasury-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-071: post-dated cheques held in a "cheques under collection" account.
const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const YEAR = "IT-CHQ-2067";
const CODES = ["IT-CHQ-HOLD", "IT-CHQ-BANK", "IT-CHQ-PLAIN"];

describe.runIf(enabled)("post-dated cheques with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let agent: ReturnType<typeof request.agent>;
  let csrf = "";
  let companyId: bigint;
  let userId: bigint;
  let periodId: bigint;
  let currencyId: bigint;
  let paymentMethodId: bigint;
  let counterLedgerId: bigint;
  let holdId: bigint;
  let bankId: bigint;
  let plainId: bigint;
  let sequence = 0;

  async function cleanup() {
    await prisma!.cheque.deleteMany({ where: { companyId, chequeNumber: { startsWith: "IT-CHQ" } } });
    const year = await prisma!.fiscalYear.findFirst({ where: { companyId, name: YEAR } });
    if (year) {
      const id = year.id;
      const scope = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
      await prisma!.cashTransfer.deleteMany({ where: scope });
      await prisma!.receipt.deleteMany({ where: scope });
      await prisma!.payment.deleteMany({ where: scope });
      await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: scope } });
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
    await prisma!.cashBankAccount.deleteMany({ where: { companyId, code: { in: CODES } } });
  }

  // Receipts and payments are built directly: this suite covers the cheque
  // register, not the receipt engine, which has its own suites.
  async function source(kind: "RECEIPT" | "PAYMENT", cashBankAccountId: bigint, status: "DRAFT" | "POSTED") {
    sequence += 1;
    const document = await prisma!.accountingDocument.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId),
        companyId,
        fiscalPeriodId: periodId,
        documentType: kind,
        documentNumber: `IT-CHQ-${kind}-${sequence}-${randomUUID().slice(0, 8)}`,
        documentDate: new Date("2067-03-01"),
        description: "Cheque source",
        status,
        createdBy: userId,
        ...(status === "POSTED" ? { postedBy: userId, postedAt: new Date() } : {}),
      },
    });
    const data = {
      companyId,
      accountingDocumentId: document.id,
      counterAccountId: counterLedgerId,
      cashBankAccountId,
      paymentMethodId,
      currencyId,
      exchangeRate: "1.00000000",
      amount: "1250.0000",
      baseAmount: "1250.0000",
      counterpartyNameSnapshot: "Cheque counterparty",
    };
    const row = kind === "RECEIPT" ? await prisma!.receipt.create({ data }) : await prisma!.payment.create({ data });
    return { id: row.id, documentId: document.id };
  }

  const register = (body: Record<string, unknown>) =>
    agent.post("/api/v1/cheques").set("X-CSRF-Token", csrf).send({ dueDate: "2067-05-01", ...body });

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    userId = user.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    paymentMethodId = (await prisma!.paymentMethod.findFirstOrThrow({ where: { isActive: true } })).id;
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
    const holdLedger = await ledger("IT-CHQ-HOLD-GL");
    const bankLedger = await ledger("IT-CHQ-BANK-GL");
    counterLedgerId = await ledger("IT-CHQ-COUNTER-GL");
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: YEAR,
        startDate: new Date("2067-01-01"),
        endDate: new Date("2067-12-31"),
        periods: {
          create: [{ periodNumber: 1, name: "2067", startDate: new Date("2067-01-01"), endDate: new Date("2067-12-31") }],
        },
      },
      include: { periods: true },
    });
    periodId = year.periods[0]!.id;
    const account = async (code: string, ledgerAccountId: bigint, holdsCheques: boolean) =>
      (
        await prisma!.cashBankAccount.create({
          data: { companyId, ledgerAccountId, accountType: holdsCheques ? "CASH" : "BANK", code, nameAr: code, holdsCheques },
        })
      ).id;
    holdId = await account("IT-CHQ-HOLD", holdLedger, true);
    bankId = await account("IT-CHQ-BANK", bankLedger, false);
    plainId = await account("IT-CHQ-PLAIN", bankLedger, false);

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
      {
        auth,
        cashTransfers: new CashTransferService(prisma!),
        cheques: new ChequeService(prisma!),
        treasury: new TreasuryService(prisma!, new PrismaAccountReferenceLockAdapter()),
      },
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

  it("registers, deposits and clears an incoming cheque as one balanced transfer", async () => {
    const receipt = await source("RECEIPT", holdId, "POSTED");
    const created = await register({ direction: "INCOMING", receiptId: receipt.id.toString(), chequeNumber: "IT-CHQ-100", bankName: "Test bank" }).expect(201);
    expect(created.body).toMatchObject({ status: "PENDING", direction: "INCOMING", amount: "1250.0000" });
    expect(created.body.holdingCashBankAccountId).toBe(holdId.toString());

    await register({ direction: "INCOMING", receiptId: receipt.id.toString(), chequeNumber: "IT-CHQ-100B" })
      .expect(409)
      .expect(({ body }) => expect(body.reason).toBe("ALREADY_REGISTERED"));

    const id = created.body.id;
    await agent
      .post(`/api/v1/cheques/${id}/deposit`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.version, bankCashBankAccountId: holdId.toString(), depositDate: "2067-04-01" })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("INVALID_BANK_ACCOUNT"));
    const deposited = await agent
      .post(`/api/v1/cheques/${id}/deposit`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.version, bankCashBankAccountId: bankId.toString(), depositDate: "2067-04-01" })
      .expect(200);
    expect(deposited.body.status).toBe("DEPOSITED");

    await agent
      .patch(`/api/v1/cash-bank-accounts/${holdId}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 0, holdsCheques: false })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("CHEQUES_PENDING"));

    const key = `it-chq-clear-${randomUUID()}`;
    const clearBody = { version: deposited.body.version, clearDate: "2067-05-02" };
    const cleared = await agent
      .post(`/api/v1/cheques/${id}/clear`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", key)
      .send(clearBody)
      .expect(200);
    expect(cleared.body.cheque.status).toBe("CLEARED");
    expect(cleared.body.generatedJournalEntryIds).toHaveLength(1);
    const replay = await agent
      .post(`/api/v1/cheques/${id}/clear`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", key)
      .send(clearBody)
      .expect(200);
    expect(replay.body.generatedJournalEntryIds).toEqual(cleared.body.generatedJournalEntryIds);

    const cheque = await prisma!.cheque.findUniqueOrThrow({ where: { id: BigInt(id) }, include: { clearanceTransfer: { include: { accountingDocument: true } } } });
    expect(cheque.clearanceTransfer?.fromCashBankAccountId).toBe(holdId);
    expect(cheque.clearanceTransfer?.toCashBankAccountId).toBe(bankId);
    const lines = await prisma!.journalLine.findMany({
      where: { journalEntryId: BigInt(cleared.body.generatedJournalEntryIds[0]) },
    });
    const debit = lines.reduce((sum, line) => sum + Number(line.baseDebitAmount), 0);
    const credit = lines.reduce((sum, line) => sum + Number(line.baseCreditAmount), 0);
    expect(debit).toBe(1250);
    expect(credit).toBe(1250);

    await agent
      .post(`/api/v1/cash-transfers/${cheque.clearanceTransferId}/reverse`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-chq-rev-${randomUUID()}`)
      .send({ version: cheque.clearanceTransfer!.accountingDocument.version, reversalDate: "2067-05-03", reason: "test" })
      .expect(({ status, body }) => {
        expect(status).toBeGreaterThanOrEqual(409);
        expect(body.reason).toBe("CHEQUE_CLEARANCE");
      });

    await agent
      .patch(`/api/v1/cash-bank-accounts/${holdId}`)
      .set("X-CSRF-Token", csrf)
      .send({ version: 0, holdsCheques: false })
      .expect(200);
    await prisma!.cashBankAccount.update({ where: { id: holdId }, data: { holdsCheques: true } });
  });

  it("clears an outgoing cheque from the bank into the holding account", async () => {
    const payment = await source("PAYMENT", holdId, "POSTED");
    const created = await register({ direction: "OUTGOING", paymentId: payment.id.toString(), chequeNumber: "IT-CHQ-200" }).expect(201);
    await agent
      .post(`/api/v1/cheques/${created.body.id}/clear`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-chq-clear-${randomUUID()}`)
      .send({ version: created.body.version, clearDate: "2067-05-02" })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("BANK_ACCOUNT_REQUIRED"));
    const cleared = await agent
      .post(`/api/v1/cheques/${created.body.id}/clear`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-chq-clear-${randomUUID()}`)
      .send({ version: created.body.version, clearDate: "2067-05-02", bankCashBankAccountId: bankId.toString() })
      .expect(200);
    const transfer = await prisma!.cashTransfer.findUniqueOrThrow({
      where: { id: BigInt(cleared.body.cheque.clearanceTransferId) },
    });
    expect(transfer.fromCashBankAccountId).toBe(bankId);
    expect(transfer.toCashBankAccountId).toBe(holdId);
  });

  it("refuses cheques outside a holding account and wrong links", async () => {
    const plain = await source("RECEIPT", plainId, "POSTED");
    await register({ direction: "INCOMING", receiptId: plain.id.toString(), chequeNumber: "IT-CHQ-300" })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("HOLDING_ACCOUNT_REQUIRED"));
    const payment = await source("PAYMENT", holdId, "POSTED");
    await register({ direction: "INCOMING", paymentId: payment.id.toString(), chequeNumber: "IT-CHQ-301" })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("LINKED_DOCUMENT_INVALID"));
  });

  it("only returns a cheque once its receipt is no longer active", async () => {
    const receipt = await source("RECEIPT", holdId, "DRAFT");
    const created = await register({ direction: "INCOMING", receiptId: receipt.id.toString(), chequeNumber: "IT-CHQ-400" }).expect(201);
    await agent
      .post(`/api/v1/cheques/${created.body.id}/clear`)
      .set("X-CSRF-Token", csrf)
      .set("Idempotency-Key", `it-chq-clear-${randomUUID()}`)
      .send({ version: created.body.version, clearDate: "2067-05-02", bankCashBankAccountId: bankId.toString() })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("LINKED_DOCUMENT_NOT_POSTED"));
    await agent
      .post(`/api/v1/cheques/${created.body.id}/return`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.version, reason: "Insufficient funds" })
      .expect(422)
      .expect(({ body }) => expect(body.reason).toBe("LINKED_DOCUMENT_ACTIVE"));
    await prisma!.accountingDocument.update({ where: { id: receipt.documentId }, data: { status: "CANCELLED" } });
    const returned = await agent
      .post(`/api/v1/cheques/${created.body.id}/return`)
      .set("X-CSRF-Token", csrf)
      .send({ version: created.body.version, reason: "Insufficient funds" })
      .expect(200);
    expect(returned.body).toMatchObject({ status: "RETURNED", returnReason: "Insufficient funds" });

    const listed = await agent.get("/api/v1/cheques?status=RETURNED&search=IT-CHQ-400").expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toContain(created.body.id);
  });
});

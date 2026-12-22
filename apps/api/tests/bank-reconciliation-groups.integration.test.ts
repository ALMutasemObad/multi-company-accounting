import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { BankStatementParser } from "../src/treasury/reconciliation/bank-statement-parser.js";
import { PrismaReconciliationLedgerQueryAdapter } from "../src/treasury/reconciliation/adapters/prisma-reconciliation-ledger-query-adapter.js";
import {
  BankReconciliationError,
  BankReconciliationService,
  type BankStatementFileInput,
} from "../src/treasury/reconciliation/reconciliation-service.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const prisma = enabled ? createDatabase(process.env.DATABASE_URL ?? "") : null;

describe.runIf(enabled)("bank reconciliation group matches (ADR-077)", () => {
  let service: BankReconciliationService;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let userId: bigint;
  let currencyId: bigint;
  let currencyCode: string;
  let fiscalPeriodId: bigint;
  let bankLedgerAccountId: bigint;
  let counterAccountId: bigint;
  let cashBankAccountId: bigint;
  const context = () => ({ companyId, userId });

  const statement = (thirdAmount = "10.0000"): BankStatementFileInput => ({
    cashBankAccountId,
    format: "CSV",
    fileName: "synthetic-group-reconciliation.csv",
    contentBase64: Buffer.from([
      "booking_date,amount,currency,reference,description",
      "2053-03-01,300.0000,SAR,DEP-1,Synthetic deposit of two receipts",
      "2053-03-02,-40.0000,SAR,PAY-1A,Synthetic first instalment",
      "2053-03-03,-60.0000,SAR,PAY-1B,Synthetic second instalment",
      `2053-03-04,${thirdAmount},SAR,REF-10,Synthetic single receipt`,
    ].join("\n")).toString("base64"),
    csvProfile: {
      delimiter: ",",
      dateFormat: "YYYY-MM-DD",
      decimalSeparator: ".",
      defaultCurrency: "SAR",
      positiveAmountDirection: "CREDIT",
      columns: {
        bookingDate: "booking_date",
        amount: "amount",
        currency: "currency",
        reference: "reference",
        description: "description",
      },
    },
  });

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({
      where: { emailNormalized: "admin@mcap.local" },
    });
    userId = user.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({
      where: { userId, isActive: true },
    })).companyId;
    const company = await prisma!.company.findUniqueOrThrow({
      where: { id: companyId },
      include: { baseCurrency: true },
    });
    currencyId = company.baseCurrencyId;
    currencyCode = company.baseCurrency.code;
    if (currencyCode !== "SAR") throw new Error("The reconciliation integration fixture requires the synthetic SAR seed company");
    await prisma!.companyCurrency.upsert({
      where: { companyId_currencyId: { companyId, currencyId } },
      update: { isActive: true },
      create: { companyId, currencyId, isActive: true },
    });

    await cleanupFixture();
    const assetType = await prisma!.accountType.findUniqueOrThrow({ where: { code: "ASSET" } });
    const expenseType = await prisma!.accountType.findUniqueOrThrow({ where: { code: "EXPENSE" } });
    bankLedgerAccountId = (await prisma!.account.create({
      data: {
        companyId,
        accountTypeId: assetType.id,
        code: "IT-BRG-LEDGER",
        nameAr: "حساب بنك مطابقة اصطناعي",
        level: 1,
        allowsPosting: true,
      },
    })).id;
    counterAccountId = (await prisma!.account.create({
      data: {
        companyId,
        accountTypeId: expenseType.id,
        code: "IT-BRG-COUNTER",
        nameAr: "حساب مقابل مطابقة اصطناعي",
        level: 1,
        allowsPosting: true,
      },
    })).id;
    cashBankAccountId = (await prisma!.cashBankAccount.create({
      data: {
        companyId,
        ledgerAccountId: bankLedgerAccountId,
        accountType: "BANK",
        code: "IT-BRG",
        nameAr: "بنك مطابقة اصطناعي",
        bankName: "Synthetic Test Bank",
      },
    })).id;

    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: "IT-BRG-2053",
        startDate: new Date("2053-01-01T00:00:00.000Z"),
        endDate: new Date("2053-12-31T00:00:00.000Z"),
        periods: {
          create: {
            periodNumber: 1,
            name: "فترة مطابقة اصطناعية",
            startDate: new Date("2053-01-01T00:00:00.000Z"),
            endDate: new Date("2053-12-31T00:00:00.000Z"),
          },
        },
      },
      include: { periods: true },
    });
    fiscalPeriodId = year.periods[0]!.id;
    await createPostedMovement("IT-BRG-001", "2053-03-01", "RCPT-1", "100.0000", true);
    await createPostedMovement("IT-BRG-002", "2053-03-01", "RCPT-2", "200.0000", true);
    await createPostedMovement("IT-BRG-003", "2053-03-02", "PAY-1", "100.0000", false);
    await createPostedMovement("IT-BRG-004", "2053-03-04", "REF-10", "10.0000", true);

    foreignCompanyId = (await prisma!.company.create({
      data: {
        organizationId: company.organizationId,
        baseCurrencyId: currencyId,
        code: "IT-BRG-FOREIGN",
        name: "Synthetic Group Reconciliation Foreign Company",
        timezone: company.timezone,
      },
    })).id;
    service = new BankReconciliationService(
      prisma!,
      new BankStatementParser(),
      new PrismaReconciliationLedgerQueryAdapter(),
    );
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanupFixture();
    await prisma.$disconnect();
  }, 30_000);

  async function cleanupFixture() {
    if (!prisma || !companyId) return;
    await prisma.idempotencyRecord.deleteMany({
      where: { companyId, operation: { contains: "BANK_RECONCILIATION" } },
    });
    await prisma.idempotencyRecord.deleteMany({
      where: { companyId, operation: { contains: "BANK_STATEMENT" } },
    });
    await prisma.auditLog.deleteMany({
      where: {
        companyId,
        OR: [
          { entityType: { startsWith: "BANK_RECONCILIATION" } },
          { entityType: { startsWith: "BANK_STATEMENT" } },
        ],
      },
    });
    await prisma.bankReconciliationGroupMember.deleteMany({ where: { companyId } });
    await prisma.bankReconciliationGroup.deleteMany({ where: { companyId } });
    await prisma.bankReconciliationMatch.deleteMany({ where: { companyId } });
    await prisma.bankReconciliationSession.deleteMany({ where: { companyId } });
    await prisma.bankStatementLine.deleteMany({ where: { companyId } });
    await prisma.bankStatementImport.deleteMany({ where: { companyId } });
    await prisma.journalLine.deleteMany({
      where: { companyId, journalEntry: { accountingDocument: { documentNumber: { startsWith: "IT-BRG-" } } } },
    });
    await prisma.journalEntry.deleteMany({
      where: { companyId, accountingDocument: { documentNumber: { startsWith: "IT-BRG-" } } },
    });
    await prisma.accountingDocument.deleteMany({
      where: { companyId, documentNumber: { startsWith: "IT-BRG-" } },
    });
    await prisma.cashBankAccount.deleteMany({ where: { companyId, code: "IT-BRG" } });
    await prisma.account.deleteMany({
      where: { companyId, code: { in: ["IT-BRG-LEDGER", "IT-BRG-COUNTER"] } },
    });
    const years = await prisma.fiscalYear.findMany({ where: { companyId, name: "IT-BRG-2053" } });
    if (years.length) {
      await prisma.fiscalPeriod.deleteMany({ where: { fiscalYearId: { in: years.map((year) => year.id) } } });
      await prisma.fiscalYear.deleteMany({ where: { id: { in: years.map((year) => year.id) } } });
    }
    await prisma.company.deleteMany({ where: { code: "IT-BRG-FOREIGN" } });
  }

  async function createPostedMovement(
    documentNumber: string,
    date: string,
    reference: string,
    amount: string,
    incoming: boolean,
  ) {
    const document = await prisma!.accountingDocument.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId),
        companyId,
        fiscalPeriodId,
        documentType: "MANUAL_JOURNAL",
        documentNumber,
        documentDate: new Date(`${date}T00:00:00.000Z`),
        description: "Synthetic bank reconciliation ledger fact",
        status: "POSTED",
        createdBy: userId,
        postedBy: userId,
        postedAt: new Date(),
      },
    });
    const entry = await prisma!.journalEntry.create({
      data: {
        companyId,
        accountingDocumentId: document.id,
        entryNumber: 1,
        entryDate: new Date(`${date}T00:00:00.000Z`),
        description: reference,
      },
    });
    await prisma!.journalLine.createMany({
      data: [
        {
          companyId,
          journalEntryId: entry.id,
          lineNumber: 1,
          accountId: bankLedgerAccountId,
          description: reference,
          currencyId,
          exchangeRate: "1.00000000",
          debitAmount: incoming ? amount : "0.0000",
          creditAmount: incoming ? "0.0000" : amount,
          baseDebitAmount: incoming ? amount : "0.0000",
          baseCreditAmount: incoming ? "0.0000" : amount,
        },
        {
          companyId,
          journalEntryId: entry.id,
          lineNumber: 2,
          accountId: counterAccountId,
          description: reference,
          currencyId,
          exchangeRate: "1.00000000",
          debitAmount: incoming ? "0.0000" : amount,
          creditAmount: incoming ? amount : "0.0000",
          baseDebitAmount: incoming ? "0.0000" : amount,
          baseCreditAmount: incoming ? amount : "0.0000",
        },
      ],
    });
  }

  it("joins one deposit to two receipts and two instalments to one payment, then closes", async () => {
    const ledgerBefore = {
      entries: await prisma!.journalEntry.count({ where: { companyId } }),
      lines: await prisma!.journalLine.count({ where: { companyId } }),
    };
    const imported = await service.commitImport(context(), statement(), "it-brg-import-key");
    const session = await service.createSession(context(), {
      statementImportId: imported.id,
      dateFrom: "2053-03-01",
      dateTo: "2053-03-04",
    }, "it-brg-session-key");
    expect(session.difference).toBe("0.0000");
    let detail = await service.getSession(context(), session.id);
    expect(detail.groups).toEqual([]);
    const line = (reference: string) => BigInt(detail.lines.find((candidate) => candidate.reference === reference)!.id);
    const movements = await service.listBookMovements(context(), session.id);
    const documents: Record<string, string> = { "RCPT-1": "IT-BRG-001", "RCPT-2": "IT-BRG-002", "PAY-1": "IT-BRG-003", "REF-10": "IT-BRG-004" };
    const key = (reference: string) => movements.find((movement) => movement.documentNumber === documents[reference])!.key;

    await expect(service.createGroup(context(), session.id, {
      sessionVersion: 0,
      bankStatementLineIds: [line("REF-10")],
      bookMovementKeys: [key("REF-10")],
    }, "it-brg-too-small")).rejects.toEqual(new BankReconciliationError("GROUP_TOO_SMALL"));
    await expect(service.createGroup(context(), session.id, {
      sessionVersion: 0,
      bankStatementLineIds: [line("DEP-1")],
      bookMovementKeys: [key("RCPT-1"), key("REF-10")],
    }, "it-brg-unbalanced")).rejects.toEqual(new BankReconciliationError("GROUP_NOT_BALANCED"));

    const deposit = await service.createGroup(context(), session.id, {
      sessionVersion: 0,
      bankStatementLineIds: [line("DEP-1")],
      bookMovementKeys: [key("RCPT-1"), key("RCPT-2")],
      note: "Synthetic deposit of two receipts",
    }, "it-brg-deposit");
    expect(deposit).toMatchObject({ status: "APPROVED", sessionVersion: 1, groupVersion: 0 });
    expect(await service.createGroup(context(), session.id, {
      sessionVersion: 0,
      bankStatementLineIds: [line("DEP-1")],
      bookMovementKeys: [key("RCPT-1"), key("RCPT-2")],
      note: "Synthetic deposit of two receipts",
    }, "it-brg-deposit")).toEqual(deposit);

    await expect(service.classifyLine(context(), session.id, line("DEP-1"), {
      sessionVersion: 1,
      lineVersion: 0,
      classification: "BANK_ERROR",
      note: "Synthetic attempt to classify a grouped line",
    }, "it-brg-classify-grouped")).rejects.toEqual(new BankReconciliationError("LINE_ALREADY_MATCHED"));
    await expect(service.createGroup(context(), session.id, {
      sessionVersion: 1,
      bankStatementLineIds: [line("DEP-1"), line("REF-10")],
      bookMovementKeys: [key("RCPT-1"), key("RCPT-2"), key("REF-10")],
    }, "it-brg-overlap")).rejects.toEqual(new BankReconciliationError("LINE_ALREADY_MATCHED"));

    const payment = await service.createGroup(context(), session.id, {
      sessionVersion: 1,
      bankStatementLineIds: [line("PAY-1A"), line("PAY-1B")],
      bookMovementKeys: [key("PAY-1")],
    }, "it-brg-payment");
    expect(payment.sessionVersion).toBe(2);

    const availability = await service.listBookMovements(context(), session.id);
    expect(availability.filter((movement) => movement.matched).map((movement) => movement.documentNumber).sort())
      .toEqual(["IT-BRG-001", "IT-BRG-002", "IT-BRG-003"]);
    const suggested = await service.generateSuggestions(context(), session.id, {
      sessionVersion: 2,
      dateWindowDays: 3,
    }, "it-brg-suggestions");
    expect(suggested.proposalCount).toBe(1);
    detail = await service.getSession(context(), session.id);
    const proposal = detail.matches.find((match) => match.status === "PROPOSED")!;
    expect(proposal.bookMovement.documentNumber).toBe("IT-BRG-004");

    // Releasing frees the members; two racing re-groups yield one winner.
    const released = await service.releaseGroup(context(), session.id, BigInt(deposit.groupId), {
      sessionVersion: 3,
      groupVersion: 0,
      reason: "Synthetic correction before regrouping",
    }, "it-brg-release");
    expect(released).toMatchObject({ status: "RELEASED", groupVersion: 1, sessionVersion: 4 });
    expect(await prisma!.bankReconciliationGroupMember.count({
      where: { companyId, groupId: BigInt(deposit.groupId), activeBankStatementLineId: null, activeBookMovementKey: null },
    })).toBe(3);
    await expect(service.manualMatch(context(), session.id, {
      sessionVersion: 4,
      bankStatementLineId: line("PAY-1A"),
      bookMovementKey: key("RCPT-1"),
    }, "it-brg-manual-mismatch")).rejects.toEqual(new BankReconciliationError("AMOUNT_OR_CURRENCY_MISMATCH"));
    const raced = await Promise.allSettled(["a", "b"].map((suffix) => service.createGroup(context(), session.id, {
      sessionVersion: 4,
      bankStatementLineIds: [line("DEP-1")],
      bookMovementKeys: [key("RCPT-1"), key("RCPT-2")],
    }, `it-brg-regroup-${suffix}`)));
    expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await prisma!.bankReconciliationGroupMember.count({
      where: { companyId, activeBankStatementLineId: line("DEP-1") },
    })).toBe(1);

    await service.approveSuggestion(context(), session.id, BigInt(proposal.id), {
      sessionVersion: 5,
      matchVersion: 0,
    }, "it-brg-approve");
    detail = await service.getSession(context(), session.id);
    expect(detail.groups.map((group) => group.status)).toEqual(["RELEASED", "APPROVED", "APPROVED"]);
    expect(detail.groups[1]!.bookMovements).toHaveLength(1);
    expect(detail.groups[1]!.totalAmount).toBe("-100.0000");
    const closed = await service.closeSession(context(), session.id, { sessionVersion: 6 }, "it-brg-close");
    expect(closed).toMatchObject({ status: "CLOSED", difference: "0.0000" });

    await expect(service.getSession({ companyId: foreignCompanyId, userId }, session.id))
      .rejects.toEqual(new BankReconciliationError("NOT_FOUND"));
    expect({
      entries: await prisma!.journalEntry.count({ where: { companyId } }),
      lines: await prisma!.journalLine.count({ where: { companyId } }),
    }).toEqual(ledgerBefore);
  }, 60_000);

  it("refuses book movements that another session's group already holds", async () => {
    const sessions = await prisma!.bankReconciliationSession.findMany({ where: { companyId, status: "CLOSED" } });
    expect(sessions.length).toBeGreaterThan(0);
    const reopened = await service.createSession(context(), {
      statementImportId: (await service.commitImport(context(), statement("11.0000"), "it-brg-import-2")).id,
      dateFrom: "2053-03-01",
      dateTo: "2053-03-04",
    }, "it-brg-session-2");
    const detail = await service.getSession(context(), reopened.id);
    const movements = await service.listBookMovements(context(), reopened.id);
    // RCPT-1 and RCPT-2 are held by the first session's active group.
    await expect(service.createGroup(context(), reopened.id, {
      sessionVersion: 0,
      bankStatementLineIds: [BigInt(detail.lines.find((candidate) => candidate.reference === "DEP-1")!.id)],
      bookMovementKeys: movements.filter((movement) => ["IT-BRG-001", "IT-BRG-002"].includes(movement.documentNumber)).map((movement) => movement.key),
    }, "it-brg-cross-session")).rejects.toEqual(new BankReconciliationError("BOOK_MOVEMENT_ALREADY_MATCHED"));
    // PAY-1 is held by the first session's payment group.
    await expect(service.createGroup(context(), reopened.id, {
      sessionVersion: 0,
      bankStatementLineIds: [
        BigInt(detail.lines.find((candidate) => candidate.reference === "PAY-1A")!.id),
        BigInt(detail.lines.find((candidate) => candidate.reference === "PAY-1B")!.id),
      ],
      bookMovementKeys: movements.filter((movement) => movement.documentNumber === "IT-BRG-003").map((movement) => movement.key),
    }, "it-brg-cross-session-group")).rejects.toEqual(new BankReconciliationError("BOOK_MOVEMENT_ALREADY_MATCHED"));
  }, 60_000);
});

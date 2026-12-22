import { randomUUID } from "node:crypto";
import { Prisma, type AccountingDocument, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { branchDocumentSequence, resolveDocumentBranch } from "../branches/branch-reference.js";
import {
  lockAccountingDocument,
  PostingEngine,
  type PostingEntryPlan,
  type PostingFailureReason,
} from "../core-accounting/posting-engine.js";
import { FiscalService } from "../fiscal/fiscal-service.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";

/**
 * ADR-070: an internal transfer moves money between two of the company's own
 * cash or bank accounts. It is one balanced entry (debit the receiving
 * account's ledger, credit the sending account's ledger) posted through the
 * PostingEngine. It has no counterparty, no fees and no currency conversion.
 */
export type CashTransferErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "PERIOD_CLOSED"
  | "DATE_OUTSIDE_PERIOD"
  | "INVALID_ACCOUNT"
  | "INVALID_BRANCH"
  | "INVALID_CASH_BANK_ACCOUNT"
  | "SAME_CASH_BANK_ACCOUNT"
  | "SAME_LEDGER_ACCOUNT"
  | "INVALID_CURRENCY"
  | "INVALID_AMOUNT"
  | "ALREADY_REVERSED"
  | "CHEQUE_CLEARANCE"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class CashTransferError extends Error {
  constructor(public readonly reason: CashTransferErrorReason) {
    super(reason);
  }
}

export type CashTransferInput = {
  fiscalPeriodId: bigint;
  documentDate: string;
  description: string;
  fromCashBankAccountId: bigint;
  toCashBankAccountId: bigint;
  currencyId: bigint;
  exchangeRate: string;
  amount: string;
  referenceNumber?: string | null | undefined;
  notes?: string | null | undefined;
};
export type CashTransferUpdate = { version: number } & Partial<CashTransferInput>;

const DOCUMENT_TYPE = "CASH_TRANSFER" as const;
const date = (v: string) => new Date(`${v}T00:00:00.000Z`);
const isoDate = (v: Date) => v.toISOString().slice(0, 10);

const documentJson = (v: AccountingDocument) => ({
  branchId: v.branchId?.toString() ?? null,
  id: v.id.toString(),
  documentType: v.documentType,
  documentNumber: v.documentNumber,
  documentDate: isoDate(v.documentDate),
  description: v.description,
  status: v.status,
  fiscalPeriodId: v.fiscalPeriodId.toString(),
  version: v.version,
  createdBy: v.createdBy.toString(),
  createdAt: v.createdAt.toISOString(),
  postedBy: v.postedBy?.toString() ?? null,
  postedAt: v.postedAt?.toISOString() ?? null,
  reversedByDocumentId: v.reversedByDocumentId?.toString() ?? null,
});

const transferInclude = { accountingDocument: true } as const;
type CashTransferRecord = Prisma.CashTransferGetPayload<{ include: typeof transferInclude }>;

type PreparedSide = { cashBankAccountId: bigint; ledgerAccountId: bigint; branchId: bigint | null };
type PreparedTransfer = {
  data: {
    fromCashBankAccountId: bigint;
    toCashBankAccountId: bigint;
    currencyId: bigint;
    exchangeRate: Prisma.Decimal;
    amount: Prisma.Decimal;
    baseAmount: Prisma.Decimal;
    referenceNumber: string | null;
    notes: string | null;
  };
  from: PreparedSide;
  to: PreparedSide;
};

export class CashTransferService {
  private readonly fiscal: FiscalService;
  private readonly posting = new PostingEngine();
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.fiscal = new FiscalService(prisma);
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      status?: "DRAFT" | "POSTED" | "CANCELLED" | "REVERSED" | undefined;
      dateFrom?: string | undefined;
      dateTo?: string | undefined;
      cashBankAccountId?: bigint | undefined;
      search?: string | undefined;
    },
  ) {
    const where: Prisma.CashTransferWhereInput = {
      companyId: context.companyId,
      ...(input.cashBankAccountId
        ? {
            OR: [
              { fromCashBankAccountId: input.cashBankAccountId },
              { toCashBankAccountId: input.cashBankAccountId },
            ],
          }
        : {}),
      accountingDocument: {
        documentType: DOCUMENT_TYPE,
        ...(input.status ? { status: input.status } : {}),
        ...(input.dateFrom || input.dateTo
          ? {
              documentDate: {
                ...(input.dateFrom ? { gte: date(input.dateFrom) } : {}),
                ...(input.dateTo ? { lte: date(input.dateTo) } : {}),
              },
            }
          : {}),
        ...(input.search
          ? {
              OR: [
                { documentNumber: { contains: input.search } },
                { description: { contains: input.search } },
              ],
            }
          : {}),
      },
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.cashTransfer.findMany({
        where,
        include: transferInclude,
        orderBy: [{ accountingDocument: { documentDate: "desc" } }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.cashTransfer.count({ where }),
    }));
  }

  async get(context: ActorContext, id: bigint) {
    const value = await this.prisma.cashTransfer.findFirst({
      where: { id, companyId: context.companyId },
      include: transferInclude,
    });
    if (!value) throw new CashTransferError("NOT_FOUND");
    return value;
  }

  async create(context: ActorContext, input: CashTransferInput) {
    const period = await this.prisma.fiscalPeriod.findFirst({
      where: { id: input.fiscalPeriodId, companyId: context.companyId },
    });
    if (!period) throw new CashTransferError("NOT_FOUND");
    if (period.status === "CLOSED") throw new CashTransferError("PERIOD_CLOSED");
    this.validDate(period, input.documentDate);
    const branchId = await resolveDocumentBranch(this.prisma, context, {
      cashBankAccountIds: [input.fromCashBankAccountId],
    });
    const documentNumber = await this.fiscal.reserveDocumentNumber(
      context,
      period.fiscalYearId,
      DOCUMENT_TYPE,
      undefined,
      branchId,
    );
    return this.transactions.execute(
      { operation: "CREATE_CASH_TRANSFER", companyId: context.companyId },
      async (tx) => {
        const prepared = await this.prepare(tx, context.companyId, input);
        const currentPeriod = await tx.fiscalPeriod.findFirst({
          where: { id: input.fiscalPeriodId, companyId: context.companyId },
        });
        if (!currentPeriod || currentPeriod.status === "CLOSED")
          throw new CashTransferError("PERIOD_CLOSED");
        this.validDate(currentPeriod, input.documentDate);
        const document = await tx.accountingDocument.create({
          data: {
            branchId,
            companyId: context.companyId,
            fiscalPeriodId: input.fiscalPeriodId,
            documentType: DOCUMENT_TYPE,
            documentNumber,
            documentDate: date(input.documentDate),
            description: input.description,
            createdBy: context.userId,
          },
        });
        const transfer = await tx.cashTransfer.create({
          data: {
            companyId: context.companyId,
            accountingDocumentId: document.id,
            ...prepared.data,
          },
          include: transferInclude,
        });
        await this.audit(tx, context, "CASH_TRANSFER_CREATED", transfer.id);
        return transfer;
      },
    );
  }

  /**
   * ADR-071: create and post a transfer inside the caller's transaction, as
   * cheque clearance does. The period is the open one that holds the date;
   * the number comes from the same sequence a normal transfer uses.
   */
  async createPostedInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: Omit<CashTransferInput, "fiscalPeriodId">,
  ) {
    const day = date(input.documentDate);
    const period = await tx.fiscalPeriod.findFirst({
      where: { companyId: context.companyId, startDate: { lte: day }, endDate: { gte: day } },
      orderBy: { startDate: "desc" },
    });
    if (!period || period.status === "CLOSED") throw new CashTransferError("PERIOD_CLOSED");
    const full: CashTransferInput = { ...input, fiscalPeriodId: period.id };
    const prepared = await this.prepare(tx, context.companyId, full);
    const branchId = await resolveDocumentBranch(tx, context, {
      cashBankAccountIds: [input.fromCashBankAccountId],
    });
    const document = await tx.accountingDocument.create({
      data: {
        branchId,
        companyId: context.companyId,
        fiscalPeriodId: period.id,
        documentType: DOCUMENT_TYPE,
        documentNumber: await this.reserveInTransaction(tx, context.companyId, period.fiscalYearId, branchId),
        documentDate: day,
        description: input.description,
        createdBy: context.userId,
      },
    });
    const transfer = await tx.cashTransfer.create({
      data: { companyId: context.companyId, accountingDocumentId: document.id, ...prepared.data },
      include: transferInclude,
    });
    await this.audit(tx, context, "CASH_TRANSFER_CREATED", transfer.id);
    const result = await this.posting.postPlan(tx, {
      companyId: context.companyId,
      documentId: document.id,
      expectedVersion: document.version,
      actorUserId: context.userId,
      error: (reason) => this.postingError(reason),
      entries: [CashTransferService.postingEntry(transfer, prepared)],
    });
    await this.audit(tx, context, "POST_CASH_TRANSFER", transfer.id);
    return { transfer, document: result.document, entryIds: result.entries.map((entry) => entry.id.toString()) };
  }

  async update(context: ActorContext, id: bigint, input: CashTransferUpdate) {
    return this.prisma.$transaction(
      async (tx) => {
        const found = await tx.cashTransfer.findFirst({
          where: { id, companyId: context.companyId },
          select: { accountingDocumentId: true },
        });
        if (!found) throw new CashTransferError("NOT_FOUND");
        if (!(await lockAccountingDocument(tx, context.companyId, found.accountingDocumentId))) {
          throw new CashTransferError("NOT_FOUND");
        }
        const current = await tx.cashTransfer.findFirst({
          where: { id, companyId: context.companyId },
          include: transferInclude,
        });
        if (!current) throw new CashTransferError("NOT_FOUND");
        if (current.accountingDocument.status !== "DRAFT")
          throw new CashTransferError("INVALID_STATE");
        if (current.accountingDocument.version !== input.version)
          throw new CashTransferError("VERSION_CONFLICT");
        const base = this.inputFrom(current);
        const merged: CashTransferInput = {
          fiscalPeriodId: input.fiscalPeriodId ?? base.fiscalPeriodId,
          documentDate: input.documentDate ?? base.documentDate,
          description: input.description ?? base.description,
          fromCashBankAccountId: input.fromCashBankAccountId ?? base.fromCashBankAccountId,
          toCashBankAccountId: input.toCashBankAccountId ?? base.toCashBankAccountId,
          currencyId: input.currencyId ?? base.currencyId,
          exchangeRate: input.exchangeRate ?? base.exchangeRate,
          amount: input.amount ?? base.amount,
          referenceNumber:
            input.referenceNumber === undefined ? base.referenceNumber : input.referenceNumber,
          notes: input.notes === undefined ? base.notes : input.notes,
        };
        const period = await tx.fiscalPeriod.findFirst({
          where: { id: merged.fiscalPeriodId, companyId: context.companyId },
        });
        if (!period || period.status === "CLOSED")
          throw new CashTransferError("PERIOD_CLOSED");
        this.validDate(period, merged.documentDate);
        const prepared = await this.prepare(tx, context.companyId, merged);
        const branchId = await resolveDocumentBranch(tx, context, {
          cashBankAccountIds: [merged.fromCashBankAccountId],
        });
        const changed = await tx.accountingDocument.updateMany({
          where: {
            id: current.accountingDocumentId,
            companyId: context.companyId,
            status: "DRAFT",
            version: input.version,
          },
          data: {
            branchId,
            fiscalPeriodId: merged.fiscalPeriodId,
            documentDate: date(merged.documentDate),
            description: merged.description,
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new CashTransferError("VERSION_CONFLICT");
        await tx.cashTransfer.update({ where: { id, companyId: context.companyId }, data: prepared.data });
        await this.audit(tx, context, "CASH_TRANSFER_UPDATED", id);
        return tx.cashTransfer.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: transferInclude });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  post(context: ActorContext, id: bigint, version: number, key: string) {
    return this.command(
      context,
      id,
      "POST_CASH_TRANSFER",
      key,
      JSON.stringify({ id: id.toString(), version }),
      async (tx, transfer) => {
        const prepared = await this.prepare(tx, context.companyId, this.inputFrom(transfer));
        const result = await this.posting.postPlan(tx, {
          companyId: context.companyId,
          documentId: transfer.accountingDocumentId,
          expectedVersion: version,
          actorUserId: context.userId,
          error: (reason) => this.postingError(reason),
          entries: [CashTransferService.postingEntry(transfer, prepared)],
        });
        return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
      },
    );
  }

  async cancel(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const transfer = await tx.cashTransfer.findFirst({
        where: { id, companyId: context.companyId },
        include: transferInclude,
      });
      if (!transfer) throw new CashTransferError("NOT_FOUND");
      if (transfer.accountingDocument.status !== "DRAFT")
        throw new CashTransferError("INVALID_STATE");
      const changed = await tx.accountingDocument.updateMany({
        where: {
          id: transfer.accountingDocumentId,
          companyId: context.companyId,
          status: "DRAFT",
          version,
        },
        data: { status: "CANCELLED", version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new CashTransferError("VERSION_CONFLICT");
      await this.audit(tx, context, "CASH_TRANSFER_CANCELLED", id, { reason });
      return {
        document: await tx.accountingDocument.findUniqueOrThrow({
          where: { id: transfer.accountingDocumentId, companyId: context.companyId },
        }),
        ids: [] as string[],
        requestId: randomUUID(),
      };
    });
  }

  reverse(
    context: ActorContext,
    id: bigint,
    input: { version: number; reversalDate: string; reason: string },
    key: string,
  ) {
    return this.command(
      context,
      id,
      "REVERSE_CASH_TRANSFER",
      key,
      JSON.stringify({ id: id.toString(), ...input }),
      async (tx, transfer) => {
        // ADR-071: a cheque's clearance is undone only through the cheque register.
        if ((await tx.cheque.count({ where: { companyId: context.companyId, clearanceTransferId: transfer.id } })) > 0)
          throw new CashTransferError("CHEQUE_CLEARANCE");
        const result = await this.posting.reverse(tx, {
          companyId: context.companyId,
          documentId: transfer.accountingDocumentId,
          expectedVersion: input.version,
          actorUserId: context.userId,
          reversalDate: date(input.reversalDate),
          description: (original) => `عكس ${original.documentNumber}: ${input.reason}`,
          reserveDocumentNumber: (sequenceTx, period, _type, branchId) =>
            this.reserveInTransaction(sequenceTx, context.companyId, period.fiscalYearId, branchId),
          error: (reason) => this.postingError(reason),
        });
        return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
      },
    );
  }

  static json(v: CashTransferRecord) {
    return {
      id: v.id.toString(),
      document: documentJson(v.accountingDocument),
      fromCashBankAccountId: v.fromCashBankAccountId.toString(),
      toCashBankAccountId: v.toCashBankAccountId.toString(),
      currencyId: v.currencyId.toString(),
      exchangeRate: v.exchangeRate.toFixed(8),
      amount: v.amount.toFixed(4),
      baseAmount: v.baseAmount.toFixed(4),
      referenceNumber: v.referenceNumber,
      notes: v.notes,
    };
  }

  static commandJson(v: {
    document: AccountingDocument | ReturnType<typeof documentJson>;
    generatedJournalEntryIds?: string[];
    ids?: string[];
    requestId: string;
  }) {
    return {
      document: "companyId" in v.document ? documentJson(v.document) : v.document,
      generatedJournalEntryIds: v.generatedJournalEntryIds ?? v.ids ?? [],
      requestId: v.requestId,
    };
  }

  /**
   * One entry, two lines in the transfer currency. The receiving account is
   * debited and the sending account credited; each line carries its own cash
   * or bank account's branch, and a shared account (no branch) falls back to
   * the document's branch inside the PostingEngine.
   */
  static postingEntry(
    transfer: Pick<CashTransferRecord, "currencyId" | "exchangeRate" | "amount" | "baseAmount"> & {
      accountingDocument: Pick<AccountingDocument, "description" | "documentDate">;
    },
    prepared: Pick<PreparedTransfer, "from" | "to">,
  ): PostingEntryPlan {
    const zero = new Prisma.Decimal(0);
    const description = transfer.accountingDocument.description;
    return {
      entryNumber: 1,
      entryDate: transfer.accountingDocument.documentDate,
      description,
      lines: [
        {
          lineNumber: 1,
          accountId: prepared.to.ledgerAccountId,
          branchId: prepared.to.branchId,
          description,
          currencyId: transfer.currencyId,
          exchangeRate: transfer.exchangeRate,
          debitAmount: transfer.amount,
          creditAmount: zero,
          baseDebitAmount: transfer.baseAmount,
          baseCreditAmount: zero,
        },
        {
          lineNumber: 2,
          accountId: prepared.from.ledgerAccountId,
          branchId: prepared.from.branchId,
          description,
          currencyId: transfer.currencyId,
          exchangeRate: transfer.exchangeRate,
          debitAmount: zero,
          creditAmount: transfer.amount,
          baseDebitAmount: zero,
          baseCreditAmount: transfer.baseAmount,
        },
      ],
    };
  }

  private validDate(period: { startDate: Date; endDate: Date }, value: string) {
    const d = date(value);
    if (d < period.startDate || d > period.endDate)
      throw new CashTransferError("DATE_OUTSIDE_PERIOD");
  }

  private async side(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    cashBankAccountId: bigint,
  ): Promise<PreparedSide> {
    const cash = await tx.cashBankAccount.findFirst({
      where: { id: cashBankAccountId, companyId, isActive: true },
      include: {
        ledgerAccount: {
          select: {
            isActive: true,
            allowsPosting: true,
            _count: { select: { children: true } },
          },
        },
      },
    });
    if (
      !cash ||
      !cash.ledgerAccount.isActive ||
      !cash.ledgerAccount.allowsPosting ||
      cash.ledgerAccount._count.children > 0
    ) {
      throw new CashTransferError("INVALID_CASH_BANK_ACCOUNT");
    }
    return { cashBankAccountId: cash.id, ledgerAccountId: cash.ledgerAccountId, branchId: cash.branchId };
  }

  private async prepare(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    input: CashTransferInput,
  ): Promise<PreparedTransfer> {
    if (input.fromCashBankAccountId === input.toCashBankAccountId)
      throw new CashTransferError("SAME_CASH_BANK_ACCOUNT");
    const amount = new Prisma.Decimal(input.amount);
    const rate = new Prisma.Decimal(input.exchangeRate);
    if (amount.lte(0) || rate.lte(0)) throw new CashTransferError("INVALID_AMOUNT");
    const from = await this.side(tx, companyId, input.fromCashBankAccountId);
    const to = await this.side(tx, companyId, input.toCashBankAccountId);
    if (from.ledgerAccountId === to.ledgerAccountId)
      throw new CashTransferError("SAME_LEDGER_ACCOUNT");
    const currency = await tx.companyCurrency.findFirst({
      where: {
        companyId,
        currencyId: input.currencyId,
        isActive: true,
        currency: {
          isActive: true,
          OR: [
            { scope: "GLOBAL", ownerCompanyId: null },
            { scope: "COMPANY", ownerCompanyId: companyId },
          ],
        },
      },
    });
    if (!currency) throw new CashTransferError("INVALID_CURRENCY");
    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { baseCurrencyId: true },
    });
    if (input.currencyId === company.baseCurrencyId && !rate.equals(1))
      throw new CashTransferError("INVALID_CURRENCY");
    const baseAmount = amount.mul(rate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    if (baseAmount.lte(0)) throw new CashTransferError("INVALID_AMOUNT");
    return {
      data: {
        fromCashBankAccountId: input.fromCashBankAccountId,
        toCashBankAccountId: input.toCashBankAccountId,
        currencyId: input.currencyId,
        exchangeRate: rate,
        amount,
        baseAmount,
        referenceNumber: input.referenceNumber?.trim() || null,
        notes: input.notes?.trim() || null,
      },
      from,
      to,
    };
  }

  private inputFrom(v: CashTransferRecord): CashTransferInput {
    return {
      fiscalPeriodId: v.accountingDocument.fiscalPeriodId,
      documentDate: isoDate(v.accountingDocument.documentDate),
      description: v.accountingDocument.description,
      fromCashBankAccountId: v.fromCashBankAccountId,
      toCashBankAccountId: v.toCashBankAccountId,
      currencyId: v.currencyId,
      exchangeRate: v.exchangeRate.toFixed(8),
      amount: v.amount.toFixed(4),
      referenceNumber: v.referenceNumber,
      notes: v.notes,
    };
  }

  private async reserveInTransaction(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    fiscalYearId: bigint,
    branchId: bigint | null,
  ) {
    const year = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, companyId } });
    if (!year) throw new CashTransferError("NOT_FOUND");
    const { documentType, prefix } = await branchDocumentSequence(
      tx,
      companyId,
      branchId,
      DOCUMENT_TYPE,
      `${isoDate(year.startDate).replaceAll("-", "")}-${isoDate(year.endDate).replaceAll("-", "")}-`,
    );
    const sequence = await tx.documentSequence.upsert({
      where: { fiscalYearId_documentType: { fiscalYearId, documentType }, companyId },
      update: {},
      create: { companyId, fiscalYearId, documentType, prefix },
    });
    await tx.$executeRaw`UPDATE document_sequences SET next_number=LAST_INSERT_ID(next_number + 1), updated_at=CURRENT_TIMESTAMP(3) WHERE id=${sequence.id}`;
    const rows = await tx.$queryRaw<Array<{ value: bigint }>>`SELECT LAST_INSERT_ID() AS value`;
    return `${prefix}${(rows[0]!.value - 1n).toString().padStart(sequence.padding, "0")}`;
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    id: bigint,
    details?: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "CASH_TRANSFER",
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }

  private command(
    context: ActorContext,
    id: bigint,
    operation: string,
    key: string,
    fingerprint: string,
    execute: (
      tx: Prisma.TransactionClient,
      transfer: CashTransferRecord,
    ) => Promise<{ document: AccountingDocument; ids: string[] }>,
  ) {
    return this.commands.execute(
      {
        context,
        operation,
        key,
        fingerprint,
        errors: {
          mismatch: () => new CashTransferError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new CashTransferError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const transfer = await tx.cashTransfer.findFirst({
          where: { id, companyId: context.companyId },
          include: transferInclude,
        });
        if (!transfer) throw new CashTransferError("NOT_FOUND");
        const result = await execute(tx, transfer);
        await this.audit(tx, context, operation, id);
        return {
          document: documentJson(result.document),
          generatedJournalEntryIds: result.ids,
          requestId: randomUUID(),
        };
      },
    );
  }

  private postingError(reason: PostingFailureReason) {
    if (reason === "INVALID_LINE" || reason === "UNBALANCED")
      return new CashTransferError("INVALID_AMOUNT");
    if (reason === "INVALID_COST_CENTER") return new CashTransferError("INVALID_ACCOUNT");
    if (reason === "INVALID_CURRENCY") return new CashTransferError("INVALID_CURRENCY");
    return new CashTransferError(reason);
  }
}

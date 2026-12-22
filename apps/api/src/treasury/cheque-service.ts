import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { CashTransferError, type CashTransferErrorReason, CashTransferService } from "./cash-transfer-service.js";
import { tableToCsv, tableToPdf, tableToXlsx } from "../reports/financial-statement-exporter.js";

/**
 * ADR-071: a register of post-dated cheques. The receipt (incoming) or payment
 * (outgoing) that put the cheque into a cheque holding account owns the
 * receivable or payable effect. Clearing posts an internal transfer (ADR-070)
 * between that holding account and a bank; a return needs the receipt or
 * payment reversed or cancelled first, so the register never edits AR or AP.
 */
export type ChequeErrorReason =
  | CashTransferErrorReason
  | "LINKED_DOCUMENT_INVALID"
  | "LINKED_DOCUMENT_NOT_POSTED"
  | "LINKED_DOCUMENT_ACTIVE"
  | "HOLDING_ACCOUNT_REQUIRED"
  | "INVALID_BANK_ACCOUNT"
  | "BANK_ACCOUNT_REQUIRED"
  | "ALREADY_REGISTERED";

export class ChequeError extends Error {
  constructor(public readonly reason: ChequeErrorReason) {
    super(reason);
  }
}

type Direction = "INCOMING" | "OUTGOING";
type Status = "PENDING" | "DEPOSITED" | "CLEARED" | "RETURNED";
export type ChequeRegisterInput = {
  direction: Direction;
  receiptId?: bigint | undefined;
  paymentId?: bigint | undefined;
  chequeNumber: string;
  bankName?: string | null | undefined;
  dueDate: string;
  notes?: string | null | undefined;
};
export type ChequeUpdateInput = {
  version: number;
  chequeNumber?: string | undefined;
  bankName?: string | null | undefined;
  dueDate?: string | undefined;
  notes?: string | null | undefined;
};

const date = (v: string) => new Date(`${v}T00:00:00.000Z`);
const isoDate = (v: Date) => v.toISOString().slice(0, 10);
const OPEN: Status[] = ["PENDING", "DEPOSITED"];
const chequeInclude = {
  receipt: { select: { accountingDocument: { select: { documentNumber: true, status: true } }, counterpartyNameSnapshot: true } },
  payment: { select: { accountingDocument: { select: { documentNumber: true, status: true } }, counterpartyNameSnapshot: true } },
  clearanceTransfer: { select: { accountingDocument: { select: { documentNumber: true } } } },
} as const;
type ChequeRecord = Prisma.ChequeGetPayload<{ include: typeof chequeInclude }>;

export class ChequeService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;
  private readonly transfers: CashTransferService;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
    this.transfers = new CashTransferService(prisma);
  }

  async list(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      direction?: Direction | undefined;
      status?: Status | undefined;
      dueFrom?: string | undefined;
      dueTo?: string | undefined;
      search?: string | undefined;
    },
  ) {
    const where = this.listWhere(context, input);
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.cheque.findMany({
        where,
        include: chequeInclude,
        orderBy: [{ dueDate: "asc" }, { id: "asc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.cheque.count({ where }),
    }));
  }

  private listWhere(
    context: ActorContext,
    input: { direction?: Direction | undefined; status?: Status | undefined; dueFrom?: string | undefined; dueTo?: string | undefined; search?: string | undefined },
  ): Prisma.ChequeWhereInput {
    return {
      companyId: context.companyId,
      ...(input.direction ? { direction: input.direction } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.dueFrom || input.dueTo
        ? {
            dueDate: {
              ...(input.dueFrom ? { gte: date(input.dueFrom) } : {}),
              ...(input.dueTo ? { lte: date(input.dueTo) } : {}),
            },
          }
        : {}),
      ...(input.search
        ? { OR: [{ chequeNumber: { contains: input.search } }, { bankName: { contains: input.search } }] }
        : {}),
    };
  }

  /** CSV/XLSX/PDF of every cheque matching the screen filters, audited like the budget-variance export. */
  async exportRegister(
    context: ActorContext,
    input: { direction?: Direction | undefined; status?: Status | undefined; dueFrom?: string | undefined; dueTo?: string | undefined; search?: string | undefined },
    format: "csv" | "xlsx" | "pdf",
  ) {
    const [rows, company] = await Promise.all([
      this.prisma.cheque.findMany({
        where: this.listWhere(context, input),
        include: { ...chequeInclude, currency: { select: { code: true } } },
        orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      }),
      this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { name: true } }),
    ]);
    const status = (value: Status) => ({ PENDING: "قيد الانتظار", DEPOSITED: "مودع في البنك", CLEARED: "مُحصّل", RETURNED: "مرتجع" }[value]);
    const totals = new Map<string, Prisma.Decimal>();
    for (const row of rows) {
      const key = `${row.direction}:${row.currency.code}`;
      totals.set(key, (totals.get(key) ?? new Prisma.Decimal(0)).add(row.amount));
    }
    // The first three rows are the banner the shared PDF exporter reserves.
    const table = [
      [{ value: company.name, style: 1 }],
      [{ value: "سجل الشيكات الآجلة", style: 1 }],
      [{ value: `${rows.length} شيك` }],
      ["رقم الشيك", "الاتجاه", "الحالة", "البنك", "تاريخ الاستحقاق", "العملة", "المبلغ", "المستند المصدر", "الطرف المقابل", "مستند التحصيل", "تاريخ الإيداع", "تاريخ التحصيل", "سبب الإرجاع", "ملاحظات"].map((value) => ({ value, style: 2 })),
      ...rows.map((row) => {
        const json = ChequeService.json(row);
        return [
          { value: json.chequeNumber },
          { value: json.direction === "INCOMING" ? "وارد" : "صادر" },
          { value: status(json.status) },
          { value: json.bankName ?? "" },
          { value: json.dueDate },
          { value: row.currency.code },
          { value: json.amount, numeric: true, style: 4 },
          { value: json.sourceDocumentNumber ?? "" },
          { value: json.counterpartyName ?? "" },
          { value: json.clearanceDocumentNumber ?? "" },
          { value: json.depositedAt ?? "" },
          { value: json.clearedAt ?? "" },
          { value: json.returnReason ?? "" },
          { value: json.notes ?? "" },
        ];
      }),
      ...[...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, total]) => {
        const [direction, currency] = key.split(":");
        return [
          { value: `إجمالي ${direction === "INCOMING" ? "الوارد" : "الصادر"} (${currency})`, style: 3 },
          { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 }, { value: "", style: 3 },
          { value: currency!, style: 3 },
          { value: total.toFixed(4), numeric: true, style: 5 },
        ];
      }),
    ];
    const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "سجل الشيكات") : await tableToPdf(table, "سجل الشيكات الآجلة", company.name);
    await appendAudit(this.prisma, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action: "CHEQUE_REGISTER_EXPORTED",
        entityType: "CHEQUE_REGISTER",
        entityId: "export",
        details: {
          format: format.toUpperCase(),
          rows: rows.length,
          filters: {
            direction: input.direction ?? null,
            status: input.status ?? null,
            dueFrom: input.dueFrom ?? null,
            dueTo: input.dueTo ?? null,
            search: input.search ?? null,
          },
        },
      },
    });
    return { content, filename: `cheques.${format}`, rowCount: rows.length };
  }

  async get(context: ActorContext, id: bigint) {
    const value = await this.prisma.cheque.findFirst({
      where: { id, companyId: context.companyId },
      include: chequeInclude,
    });
    if (!value) throw new ChequeError("NOT_FOUND");
    return value;
  }

  async register(context: ActorContext, input: ChequeRegisterInput) {
    const incoming = input.direction === "INCOMING";
    if (incoming ? !input.receiptId || input.paymentId : !input.paymentId || input.receiptId)
      throw new ChequeError("LINKED_DOCUMENT_INVALID");
    try {
      return await this.transactions.execute(
        { operation: "REGISTER_CHEQUE", companyId: context.companyId },
        async (tx) => {
          const source = incoming
            ? await tx.receipt.findFirst({
                where: { id: input.receiptId!, companyId: context.companyId },
                include: { accountingDocument: true, cashBankAccount: true },
              })
            : await tx.payment.findFirst({
                where: { id: input.paymentId!, companyId: context.companyId },
                include: { accountingDocument: true, cashBankAccount: true },
              });
          if (!source || !["DRAFT", "POSTED"].includes(source.accountingDocument.status))
            throw new ChequeError("LINKED_DOCUMENT_INVALID");
          if (!source.cashBankAccount.holdsCheques) throw new ChequeError("HOLDING_ACCOUNT_REQUIRED");
          const cheque = await tx.cheque.create({
            data: {
              companyId: context.companyId,
              direction: input.direction,
              chequeNumber: input.chequeNumber.trim(),
              bankName: input.bankName?.trim() || null,
              dueDate: date(input.dueDate),
              currencyId: source.currencyId,
              exchangeRate: source.exchangeRate,
              amount: source.amount,
              ...(incoming ? { receiptId: source.id } : { paymentId: source.id }),
              holdingCashBankAccountId: source.cashBankAccountId,
              notes: input.notes?.trim() || null,
              createdBy: context.userId,
            },
            include: chequeInclude,
          });
          await this.audit(tx, context, "CHEQUE_REGISTERED", cheque.id);
          return cheque;
        },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        throw new ChequeError("ALREADY_REGISTERED");
      throw error;
    }
  }

  async update(context: ActorContext, id: bigint, input: ChequeUpdateInput) {
    return this.transactions.execute(
      { operation: "UPDATE_CHEQUE", companyId: context.companyId },
      async (tx) => {
        await this.guard(tx, context, id, input.version, ["PENDING"]);
        await tx.cheque.update({
          where: { id, companyId: context.companyId },
          data: {
            ...(input.chequeNumber === undefined ? {} : { chequeNumber: input.chequeNumber.trim() }),
            ...(input.bankName === undefined ? {} : { bankName: input.bankName?.trim() || null }),
            ...(input.dueDate === undefined ? {} : { dueDate: date(input.dueDate) }),
            ...(input.notes === undefined ? {} : { notes: input.notes?.trim() || null }),
          },
        });
        await this.audit(tx, context, "CHEQUE_UPDATED", id);
        return tx.cheque.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: chequeInclude });
      },
    );
  }

  /** Incoming only: the cheque was handed to a bank; no journal until it clears. */
  async deposit(
    context: ActorContext,
    id: bigint,
    input: { version: number; bankCashBankAccountId: bigint; depositDate: string },
  ) {
    return this.transactions.execute(
      { operation: "DEPOSIT_CHEQUE", companyId: context.companyId },
      async (tx) => {
        const cheque = await this.guard(tx, context, id, input.version, ["PENDING"]);
        if (cheque.direction !== "INCOMING") throw new ChequeError("INVALID_STATE");
        await this.bankAccount(tx, context.companyId, input.bankCashBankAccountId, cheque.holdingCashBankAccountId);
        await tx.cheque.update({
          where: { id, companyId: context.companyId },
          data: {
            status: "DEPOSITED",
            bankCashBankAccountId: input.bankCashBankAccountId,
            depositedAt: date(input.depositDate),
          },
        });
        await this.audit(tx, context, "CHEQUE_DEPOSITED", id);
        return tx.cheque.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: chequeInclude });
      },
    );
  }

  /**
   * Clears the cheque: posts a transfer at the cheque's own rate, so the
   * holding account empties in base currency too. Incoming moves holding to
   * bank; outgoing moves bank to holding.
   */
  clear(
    context: ActorContext,
    id: bigint,
    input: { version: number; clearDate: string; bankCashBankAccountId?: bigint | undefined },
    key: string,
  ) {
    return this.commands.execute(
      {
        context,
        operation: "CLEAR_CHEQUE",
        key,
        fingerprint: JSON.stringify({
          id: id.toString(),
          version: input.version,
          clearDate: input.clearDate,
          bankCashBankAccountId: input.bankCashBankAccountId?.toString() ?? null,
        }),
        errors: {
          mismatch: () => new ChequeError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new ChequeError("IDEMPOTENCY_IN_PROGRESS"),
        },
      },
      async (tx) => {
        const cheque = await this.guard(tx, context, id, input.version, OPEN);
        const linked = await this.linkedStatus(tx, cheque);
        if (linked !== "POSTED") throw new ChequeError("LINKED_DOCUMENT_NOT_POSTED");
        const bankId = input.bankCashBankAccountId ?? cheque.bankCashBankAccountId;
        if (!bankId) throw new ChequeError("BANK_ACCOUNT_REQUIRED");
        await this.bankAccount(tx, context.companyId, bankId, cheque.holdingCashBankAccountId);
        const incoming = cheque.direction === "INCOMING";
        let posted;
        try {
          posted = await this.transfers.createPostedInTransaction(tx, context, {
            documentDate: input.clearDate,
            description: `${incoming ? "تحصيل" : "صرف"} الشيك ${cheque.chequeNumber}`,
            fromCashBankAccountId: incoming ? cheque.holdingCashBankAccountId : bankId,
            toCashBankAccountId: incoming ? bankId : cheque.holdingCashBankAccountId,
            currencyId: cheque.currencyId,
            exchangeRate: cheque.exchangeRate.toFixed(8),
            amount: cheque.amount.toFixed(4),
            referenceNumber: cheque.chequeNumber,
            notes: null,
          });
        } catch (error) {
          if (error instanceof CashTransferError) throw new ChequeError(error.reason);
          throw error;
        }
        await tx.cheque.update({
          where: { id, companyId: context.companyId },
          data: {
            status: "CLEARED",
            bankCashBankAccountId: bankId,
            clearanceTransferId: posted.transfer.id,
            clearedAt: date(input.clearDate),
          },
        });
        await this.audit(tx, context, "CHEQUE_CLEARED", id, { cashTransferId: posted.transfer.id.toString() });
        const value = await tx.cheque.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: chequeInclude });
        return {
          cheque: ChequeService.json(value),
          generatedJournalEntryIds: posted.entryIds,
          requestId: randomUUID(),
        };
      },
    );
  }

  /**
   * A bounced (incoming) or stopped (outgoing) cheque. The receipt or payment
   * must already be reversed or cancelled, so the receivable or payable is
   * back where it was before this marks the cheque.
   */
  async markReturned(context: ActorContext, id: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "RETURN_CHEQUE", companyId: context.companyId },
      async (tx) => {
        const cheque = await this.guard(tx, context, id, input.version, OPEN);
        const linked = await this.linkedStatus(tx, cheque);
        if (linked !== "REVERSED" && linked !== "CANCELLED") throw new ChequeError("LINKED_DOCUMENT_ACTIVE");
        await tx.cheque.update({
          where: { id, companyId: context.companyId },
          data: { status: "RETURNED", returnedAt: new Date(), returnReason: input.reason.trim() },
        });
        await this.audit(tx, context, "CHEQUE_RETURNED", id, { reason: input.reason.trim() });
        return tx.cheque.findUniqueOrThrow({ where: { id, companyId: context.companyId }, include: chequeInclude });
      },
    );
  }

  static json(v: ChequeRecord) {
    const source = v.receipt ?? v.payment;
    return {
      id: v.id.toString(),
      direction: v.direction,
      status: v.status,
      chequeNumber: v.chequeNumber,
      bankName: v.bankName,
      dueDate: isoDate(v.dueDate),
      currencyId: v.currencyId.toString(),
      exchangeRate: v.exchangeRate.toFixed(8),
      amount: v.amount.toFixed(4),
      receiptId: v.receiptId?.toString() ?? null,
      paymentId: v.paymentId?.toString() ?? null,
      sourceDocumentNumber: source?.accountingDocument.documentNumber ?? null,
      sourceDocumentStatus: source?.accountingDocument.status ?? null,
      counterpartyName: source?.counterpartyNameSnapshot ?? null,
      holdingCashBankAccountId: v.holdingCashBankAccountId.toString(),
      bankCashBankAccountId: v.bankCashBankAccountId?.toString() ?? null,
      clearanceTransferId: v.clearanceTransferId?.toString() ?? null,
      clearanceDocumentNumber: v.clearanceTransfer?.accountingDocument.documentNumber ?? null,
      depositedAt: v.depositedAt ? isoDate(v.depositedAt) : null,
      clearedAt: v.clearedAt ? isoDate(v.clearedAt) : null,
      returnedAt: v.returnedAt?.toISOString() ?? null,
      returnReason: v.returnReason,
      notes: v.notes,
      version: v.version,
    };
  }

  /**
   * Takes the cheque's row lock first (after the idempotency record) by
   * bumping its version, so concurrent commands on one cheque serialize
   * before any transfer document, period or ledger lock.
   */
  private async guard(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    id: bigint,
    version: number,
    allowed: Status[],
  ) {
    const current = await tx.cheque.findFirst({ where: { id, companyId: context.companyId } });
    if (!current) throw new ChequeError("NOT_FOUND");
    if (!allowed.includes(current.status)) throw new ChequeError("INVALID_STATE");
    const changed = await tx.cheque.updateMany({
      where: { id, companyId: context.companyId, version, status: { in: allowed } },
      data: { version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new ChequeError("VERSION_CONFLICT");
    return tx.cheque.findUniqueOrThrow({ where: { id, companyId: context.companyId } });
  }

  private async linkedStatus(
    tx: Prisma.TransactionClient,
    cheque: { companyId: bigint; receiptId: bigint | null; paymentId: bigint | null },
  ) {
    const source = cheque.receiptId
      ? await tx.receipt.findFirst({
          where: { id: cheque.receiptId, companyId: cheque.companyId },
          select: { accountingDocument: { select: { status: true } } },
        })
      : await tx.payment.findFirst({
          where: { id: cheque.paymentId!, companyId: cheque.companyId },
          select: { accountingDocument: { select: { status: true } } },
        });
    return source?.accountingDocument.status ?? null;
  }

  /** The clearing bank: an active cash or bank account that is not a holding account. */
  private async bankAccount(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    bankId: bigint,
    holdingId: bigint,
  ) {
    const bank = await tx.cashBankAccount.findFirst({
      where: { id: bankId, companyId, isActive: true, holdsCheques: false },
      select: { id: true },
    });
    if (!bank || bankId === holdingId) throw new ChequeError("INVALID_BANK_ACCOUNT");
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
        entityType: "CHEQUE",
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }
}

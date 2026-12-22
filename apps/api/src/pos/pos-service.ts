import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { PosReceiptCheckoutPort, PosRefundPort } from "../receipts/receipt-service.js";
import type { PosSalesCheckoutPort, PosSalesReturnPort } from "../sales/sales-invoice-ports.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { PosCheckoutInput, PosReturnInput, PosSaleDetailQueryPort, PosSaleDetailView, PosSaleQueryPort, PosSaleView } from "./pos-types.js";
import { classifyPosCheckoutRejection, readPosCheckoutRejection } from "./checkout-rejection.js";
import { readPosRecoveryResult } from "./recovery-result.js";
import type { SourceAccrualFailure } from "../core-accounting/source-accruals/source-accrual-port.js";

export type PosErrorReason =
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "NOT_FOUND"
  | "RETURNS_UNAVAILABLE"
  | "SALE_NOT_RETURNABLE"
  | "INVALID_RETURN_LINE"
  | "RETURN_EXCEEDS_SALE"
  | "INVALID_SHIFT_AMOUNT"
  | "INVALID_SHIFT_CASH_ACCOUNT"
  | "SHIFT_ALREADY_OPEN"
  | "SHIFT_NOT_OPEN"
  | "SHIFT_HELD_BY_OTHER_CASHIER"
  | "SHIFT_VARIANCE_NOTE_REQUIRED"
  // ADR-105: the company sells and refunds cash only inside an open shift.
  | "SHIFT_REQUIRED"
  | "VERSION_CONFLICT"
  // ADR-091: the over/short journal could not be posted, so the shift stays open.
  | "INVALID_SHIFT_DATE"
  | `SHIFT_VARIANCE_${SourceAccrualFailure}`;

/** ADR-105: whether this cash account may only be used inside an open shift. */
export interface PosShiftRequirementPort {
  shiftRequired(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint): Promise<boolean>;
}

export class PosError extends Error {
  constructor(public readonly reason: PosErrorReason) {
    super(reason);
  }
}

const canonicalCheckoutFingerprint = (input: PosCheckoutInput) => JSON.stringify({
  fiscalPeriodId: input.fiscalPeriodId.toString(),
  documentDate: input.documentDate,
  description: input.description,
  customerId: input.customerId.toString(),
  warehouseId: input.warehouseId.toString(),
  currencyId: input.currencyId.toString(),
  exchangeRate: input.exchangeRate,
  cashBankAccountId: input.cashBankAccountId.toString(),
  paymentMethodId: input.paymentMethodId.toString(),
  referenceNumber: input.referenceNumber ?? null,
  customerAddress: input.customerAddress ?? null,
  notes: input.notes ?? null,
  lines: input.lines.map((line) => ({
    inventoryItemId: line.inventoryItemId?.toString() ?? null,
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    discountAmount: line.discountAmount,
    revenueAccountId: line.revenueAccountId.toString(),
    costCenterId: line.costCenterId?.toString() ?? null,
    taxRateId: line.taxRateId?.toString() ?? null,
  })),
});

const canonicalReturnFingerprint = (saleId: bigint, input: PosReturnInput) => JSON.stringify({
  saleId: saleId.toString(),
  fiscalPeriodId: input.fiscalPeriodId.toString(),
  documentDate: input.documentDate,
  cashBankAccountId: input.cashBankAccountId.toString(),
  paymentMethodId: input.paymentMethodId.toString(),
  referenceNumber: input.referenceNumber ?? null,
  reason: input.reason,
  lines: input.lines.map((line) => ({ sourceLineNumber: line.sourceLineNumber, quantity: line.quantity })),
});

export class PosService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    prisma: PrismaClient,
    private readonly sales: PosSalesCheckoutPort,
    private readonly receipts: PosReceiptCheckoutPort,
    private readonly query: PosSaleQueryPort,
    private readonly returns?: { credits: PosSalesReturnPort; refunds: PosRefundPort; detail: PosSaleDetailQueryPort },
    private readonly shiftRequirement?: PosShiftRequirementPort,
  ) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(
    context: ActorContext,
    input: { page: number; pageSize: number },
  ) {
    return this.query.list(context, input);
  }

  checkout(
    context: ActorContext,
    input: PosCheckoutInput,
    idempotencyKey: string,
  ) {
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "COMPLETE_POS_CHECKOUT",
        key: idempotencyKey,
        fingerprint: canonicalCheckoutFingerprint(input),
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        terminalRejection: {
          classify: classifyPosCheckoutRejection,
          decode: body => readPosCheckoutRejection(body) !== null,
          validateSuccess: body => readPosRecoveryResult(body) !== null,
        },
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        const shiftId = await this.shiftFor(tx, context, input.cashBankAccountId);
        const receiptReservation = await this.receipts.reserveCaptureInTransaction(
          tx,
          context,
          input.fiscalPeriodId,
          input.documentDate,
        );
        const invoice = await this.sales.checkoutInTransaction(tx, context, {
          documentType: "SALES_INVOICE",
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          dueDate: input.documentDate,
          description: input.description,
          customerId: input.customerId,
          warehouseId: input.warehouseId,
          currencyId: input.currencyId,
          exchangeRate: input.exchangeRate,
          ...(input.customerAddress !== undefined ? { customerAddress: input.customerAddress } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          lines: input.lines,
        });
        const receipt = await this.receipts.captureInTransaction(tx, context, {
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          description: `POS: ${input.description}`,
          customerId: input.customerId,
          cashBankAccountId: input.cashBankAccountId,
          paymentMethodId: input.paymentMethodId,
          currencyId: input.currencyId,
          exchangeRate: input.exchangeRate,
          amount: invoice.total.toFixed(4),
          ...(input.referenceNumber !== undefined ? { referenceNumber: input.referenceNumber } : {}),
          counterpartyName: invoice.customerName,
          ...(input.customerAddress !== undefined ? { counterpartyAddress: input.customerAddress } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          allocations: [{
            receivableItemId: invoice.receivableItemId,
            allocatedAmount: invoice.total.toFixed(4),
          }],
        }, receiptReservation);
        const sale = await tx.posSale.create({
          data: {
            companyId: context.companyId,
            salesInvoiceId: invoice.invoiceId,
            receiptId: receipt.receiptId,
            completedById: context.userId,
            shiftId,
          },
        });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "POS_SALE_COMPLETED",
            entityType: "POS_SALE",
            entityId: sale.id.toString(),
            details: {
              salesInvoiceId: invoice.invoiceId.toString(),
              receiptId: receipt.receiptId.toString(),
            },
          },
        });
        return {
          id: sale.id.toString(),
          completedAt: sale.completedAt.toISOString(),
          invoice: {
            id: invoice.invoiceId.toString(),
            documentNumber: invoice.documentNumber,
            status: invoice.documentStatus,
            customerName: invoice.customerName,
            total: invoice.total.toFixed(4),
            baseTotal: invoice.baseTotal.toFixed(4),
            generatedJournalEntryIds: invoice.journalEntryIds,
          },
          receipt: {
            id: receipt.receiptId.toString(),
            documentNumber: receipt.documentNumber,
            status: receipt.documentStatus,
            generatedJournalEntryIds: receipt.journalEntryIds,
          },
        };
      },
    );
  }

  async get(context: ActorContext, saleId: bigint) {
    if (!this.returns) throw new PosError("RETURNS_UNAVAILABLE");
    const sale = await this.returns.detail.get(context, saleId);
    if (!sale) throw new PosError("NOT_FOUND");
    return sale;
  }

  /**
   * ADR-031: one transaction creates the credit note draft, pays the cash back
   * (re-opening the settled receivable), then posts the credit note against it.
   */
  returnSale(
    context: ActorContext,
    saleId: bigint,
    input: PosReturnInput,
    idempotencyKey: string,
  ) {
    const returns = this.returns;
    if (!returns) throw new PosError("RETURNS_UNAVAILABLE");
    const deadlineAt = Date.now() + 15_000;
    return this.commands.execute(
      {
        context,
        operation: "COMPLETE_POS_RETURN",
        key: idempotencyKey,
        fingerprint: canonicalReturnFingerprint(saleId, input),
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
        transaction: { deadlineAt, maxWaitMs: 2_000, timeoutMs: 12_000 },
      },
      async (tx) => {
        const shiftId = await this.shiftFor(tx, context, input.cashBankAccountId);
        const locked = await tx.$queryRaw<Array<{ id: bigint }>>(
          Prisma.sql`SELECT id FROM pos_sales WHERE id=${saleId} AND company_id=${context.companyId} FOR UPDATE`,
        );
        if (locked.length !== 1) throw new PosError("NOT_FOUND");
        const sale = await tx.posSale.findUniqueOrThrow({
          where: { id_companyId: { id: saleId, companyId: context.companyId } },
          include: { returns: { include: { lines: true } } },
        });
        if (input.lines.length === 0 || new Set(input.lines.map((line) => line.sourceLineNumber)).size !== input.lines.length) {
          throw new PosError("INVALID_RETURN_LINE");
        }
        const sold = new Map((await returns.detail.soldLines(tx, context.companyId, sale.salesInvoiceId))
          .map((line) => [line.lineNumber, line.quantity]));
        for (const line of input.lines) {
          const soldQuantity = sold.get(line.sourceLineNumber);
          const quantity = new Prisma.Decimal(line.quantity);
          if (!soldQuantity || quantity.lte(0)) throw new PosError("INVALID_RETURN_LINE");
          const already = sale.returns.flatMap((item) => item.lines)
            .filter((row) => row.sourceLineNumber === line.sourceLineNumber)
            .reduce((sum, row) => sum.add(row.quantity), new Prisma.Decimal(0));
          if (already.add(quantity).gt(soldQuantity)) throw new PosError("RETURN_EXCEEDS_SALE");
        }
        const description = `POS return: ${input.reason}`;
        const credit = await returns.credits.prepareReturnCreditInTransaction(tx, context, {
          sourceInvoiceId: sale.salesInvoiceId,
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          description,
          lines: input.lines,
        });
        const refund = await returns.refunds.refundInTransaction(tx, context, {
          fiscalPeriodId: input.fiscalPeriodId,
          documentDate: input.documentDate,
          description,
          customerId: credit.customerId,
          sourceInvoiceId: sale.salesInvoiceId,
          currencyId: credit.currencyId,
          cashBankAccountId: input.cashBankAccountId,
          paymentMethodId: input.paymentMethodId,
          amount: credit.total.toFixed(4),
          referenceNumber: input.referenceNumber ?? null,
          counterpartyName: credit.customerName,
        });
        const posted = await returns.credits.postReturnCreditInTransaction(tx, context, credit.creditNoteId);
        const created = await tx.posReturn.create({
          data: {
            companyId: context.companyId,
            posSaleId: sale.id,
            creditNoteId: credit.creditNoteId,
            customerRefundId: refund.refundId,
            completedById: context.userId,
            reason: input.reason,
            shiftId,
          },
        });
        await tx.posReturnLine.createMany({
          data: input.lines.map((line) => ({
            companyId: context.companyId,
            posReturnId: created.id,
            sourceLineNumber: line.sourceLineNumber,
            quantity: new Prisma.Decimal(line.quantity),
          })),
        });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "POS_RETURN_COMPLETED",
            entityType: "POS_RETURN",
            entityId: created.id.toString(),
            details: {
              posSaleId: sale.id.toString(),
              creditNoteId: credit.creditNoteId.toString(),
              customerRefundId: refund.refundId.toString(),
              amount: credit.total.toFixed(4),
            },
          },
        });
        return {
          id: created.id.toString(),
          posSaleId: sale.id.toString(),
          completedAt: created.completedAt.toISOString(),
          creditNote: {
            id: credit.creditNoteId.toString(),
            documentNumber: posted.documentNumber,
            status: posted.documentStatus,
            total: credit.total.toFixed(4),
            generatedJournalEntryIds: posted.journalEntryIds,
          },
          refund: {
            id: refund.refundId.toString(),
            documentNumber: refund.documentNumber,
            status: refund.documentStatus,
            amount: credit.total.toFixed(4),
            generatedJournalEntryIds: refund.journalEntryIds,
          },
        };
      },
    );
  }

  /**
   * ADR-032: holds the cash account's open-shift slot in share mode right after the
   * idempotency record, so a closing shift waits for in-flight cash and never misses it.
   * No open shift is allowed unless the company requires one (ADR-105); another cashier's
   * shift refuses the sale.
   */
  private async shiftFor(tx: Prisma.TransactionClient, context: ActorContext, cashBankAccountId: bigint) {
    const rows = await tx.$queryRaw<Array<{ shift_id: bigint; opened_by_id: bigint }>>(Prisma.sql`
      SELECT o.shift_id, s.opened_by_id
      FROM pos_open_shifts o
      JOIN pos_shifts s ON s.id = o.shift_id AND s.company_id = o.company_id
      WHERE o.cash_bank_account_id = ${cashBankAccountId} AND o.company_id = ${context.companyId}
      LOCK IN SHARE MODE`);
    const open = rows[0];
    if (!open) {
      if (await this.shiftRequirement?.shiftRequired(tx, context.companyId, cashBankAccountId)) throw new PosError("SHIFT_REQUIRED");
      return null;
    }
    if (open.opened_by_id !== context.userId) throw new PosError("SHIFT_HELD_BY_OTHER_CASHIER");
    return open.shift_id;
  }

  static detailJson(value: PosSaleDetailView) {
    return {
      ...PosService.saleJson(value),
      lines: value.lines.map((line) => ({
        lineNumber: line.lineNumber,
        description: line.description,
        quantity: line.quantity.toFixed(6),
        unitPrice: line.unitPrice.toFixed(4),
        discountAmount: line.discountAmount.toFixed(4),
        taxAmount: line.taxAmount.toFixed(4),
        totalAmount: line.totalAmount.toFixed(4),
        returnedQuantity: line.returnedQuantity.toFixed(6),
      })),
      returns: value.returns.map((item) => ({
        id: item.id.toString(),
        completedAt: item.completedAt.toISOString(),
        reason: item.reason,
        creditNote: { id: item.creditNote.id.toString(), documentNumber: item.creditNote.documentNumber, status: item.creditNote.status, total: item.creditNote.total.toFixed(4) },
        refund: { id: item.refund.id.toString(), documentNumber: item.refund.documentNumber, status: item.refund.status, amount: item.refund.amount.toFixed(4) },
      })),
    };
  }

  static saleJson(value: PosSaleView) {
    return {
      id: value.id.toString(),
      completedAt: value.completedAt.toISOString(),
      completedBy: {
        id: value.completedBy.id.toString(),
        displayName: value.completedBy.displayName,
      },
      invoice: {
        id: value.invoice.id.toString(),
        documentNumber: value.invoice.documentNumber,
        documentDate: value.invoice.documentDate.toISOString().slice(0, 10),
        status: value.invoice.status,
        customerName: value.invoice.customerName,
        total: value.invoice.total.toFixed(4),
        baseTotal: value.invoice.baseTotal.toFixed(4),
      },
      receipt: {
        id: value.receipt.id.toString(),
        documentNumber: value.receipt.documentNumber,
        status: value.receipt.status,
      },
    };
  }
}

export { canonicalCheckoutFingerprint };

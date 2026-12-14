import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";
import { PaymentError, type PaymentService } from "./payment-service.js";
import { SourcePaymentDraftError, type SourcePaymentDraftInput, type SourcePaymentDraftPort, type SourcePaymentState } from "./source-payment-draft-port.js";

export class SourcePaymentDraftAdapter implements SourcePaymentDraftPort {
  constructor(private readonly payments: PaymentService) {}

  async createDraft(tx: Prisma.TransactionClient, context: ActorContext, input: SourcePaymentDraftInput): Promise<SourcePaymentState> {
    let payment: Awaited<ReturnType<PaymentService["createDraftInTransaction"]>>;
    try {
      payment = await this.payments.createDraftInTransaction(tx, context, {
      documentDate: input.documentDate,
      description: input.description,
      counterAccountId: input.counterAccountId,
      supplierId: null,
      cashBankAccountId: input.cashBankAccountId,
      paymentMethodId: input.paymentMethodId,
      amount: input.amount,
      referenceNumber: input.referenceNumber ?? null,
      counterpartyName: input.counterpartyName,
      notes: input.notes ?? null,
      });
    } catch (error) {
      if (error instanceof PaymentError) throw new SourcePaymentDraftError(error.reason);
      throw error;
    }
    return {
      paymentId: payment.id,
      documentNumber: payment.accountingDocument.documentNumber,
      status: payment.accountingDocument.status,
    };
  }

  async find(tx: Prisma.TransactionClient, companyId: bigint, paymentId: bigint): Promise<SourcePaymentState | null> {
    const payment = await tx.payment.findFirst({
      where: { id: paymentId, companyId },
      select: { id: true, accountingDocument: { select: { documentNumber: true, status: true } } },
    });
    return payment
      ? { paymentId: payment.id, documentNumber: payment.accountingDocument.documentNumber, status: payment.accountingDocument.status }
      : null;
  }
}

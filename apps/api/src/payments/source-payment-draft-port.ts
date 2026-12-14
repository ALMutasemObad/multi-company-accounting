import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/**
 * ADR-030: Payments-owned application port. A source context (Payroll, Employee
 * Expenses) asks Payments to prepare a DRAFT payment voucher that settles the
 * liability it accrued. Payments keeps ownership of the voucher, its posting,
 * cancellation and reversal; the source only stores the returned id.
 */
export type SourcePaymentDraftInput = {
  documentDate: string;
  description: string;
  counterAccountId: bigint;
  cashBankAccountId: bigint;
  paymentMethodId: bigint;
  amount: string;
  referenceNumber?: string | null;
  counterpartyName: string;
  notes?: string | null;
};

export type SourcePaymentState = {
  paymentId: bigint;
  documentNumber: string;
  status: "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED";
};

export interface SourcePaymentDraftPort {
  createDraft(tx: Prisma.TransactionClient, context: ActorContext, input: SourcePaymentDraftInput): Promise<SourcePaymentState>;
  find(tx: Prisma.TransactionClient, companyId: bigint, paymentId: bigint): Promise<SourcePaymentState | null>;
}

export class SourcePaymentDraftError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "SourcePaymentDraftError";
  }
}

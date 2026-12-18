import type { AccountingDefaultMappingKey, Prisma } from "@prisma/client";

/**
 * ADR-030: Core Accounting-owned application port for source contexts that
 * recognize an approved fact (payroll run, expense claim) as a liability.
 * Callers describe the accrual by mapping key; Core Accounting resolves the
 * accounts, reserves the document number and posts through PostingEngine.
 */
export type SourceAccrualDocumentType = "PAYROLL_ACCRUAL" | "EMPLOYEE_EXPENSE_ACCRUAL" | "POS_CASH_VARIANCE";

/**
 * A line names its account either by mapping key, or (ADR-091) by the ledger
 * account of a Treasury cash/bank account the source already references.
 */
export type SourceAccrualLine = (
  | { key: AccountingDefaultMappingKey; accountId?: never }
  | { accountId: bigint; key?: never }
) & {
  side: "DEBIT" | "CREDIT";
  /** Base-currency amount as a decimal string; must be positive. */
  amount: string;
  costCenterId?: bigint | null;
  description?: string | null;
};

export type SourceAccrualFailure =
  | "PERIOD_CLOSED"
  | "ACCOUNTING_DEFAULT_MAPPING_REQUIRED"
  | "ACCOUNTING_DEFAULT_MAPPING_INVALID"
  | "ACCOUNTING_DEFAULT_MAPPING_CHANGED"
  | "INVALID_COST_CENTER"
  | "UNBALANCED"
  | "INVALID_STATE"
  | "ALREADY_REVERSED"
  | "NOT_FOUND";

export class SourceAccrualError extends Error {
  constructor(public readonly reason: SourceAccrualFailure) {
    super(reason);
    this.name = "SourceAccrualError";
  }
}

export type SourceAccrualDocument = {
  documentId: bigint;
  documentNumber: string;
  status: "DRAFT" | "POSTED" | "REVERSED" | "CANCELLED";
  documentDate: string;
  /** The single credit account of the accrual: the liability a payment settles. */
  liabilityAccountId: bigint | null;
};

export interface SourceAccrualPort {
  post(tx: Prisma.TransactionClient, input: {
    companyId: bigint;
    actorUserId: bigint;
    documentType: SourceAccrualDocumentType;
    documentDate: Date;
    description: string;
    lines: SourceAccrualLine[];
  }): Promise<SourceAccrualDocument>;
  reverse(tx: Prisma.TransactionClient, input: {
    companyId: bigint;
    actorUserId: bigint;
    documentId: bigint;
    reversalDate: Date;
    description: string;
  }): Promise<{ reversalDocumentId: bigint; reversalDocumentNumber: string }>;
  find(tx: Prisma.TransactionClient, companyId: bigint, documentId: bigint): Promise<SourceAccrualDocument | null>;
}

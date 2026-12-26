import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

export type SalesInvoiceErrorReason =
  | "INVALID_BRANCH"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "PERIOD_CLOSED"
  | "DATE_OUTSIDE_PERIOD"
  | "INVALID_CUSTOMER"
  | "INVALID_ACCOUNT"
  | "INVALID_COST_CENTER"
  | "INVALID_TAX_RATE"
  | "INVALID_CURRENCY"
  | "WAREHOUSE_REQUIRED"
  | "INVALID_WAREHOUSE"
  | "INVALID_INVENTORY_ITEM"
  | "INVALID_QUANTITY_PRECISION"
  | "INSUFFICIENT_STOCK"
  | "INVENTORY_VALUATION_REQUIRED"
  | "INVENTORY_VALUE_MISMATCH"
  | "INVENTORY_ACCOUNTING_NOT_CONFIGURED"
  | "INVALID_LINE"
  | "INVALID_DISCOUNT"
  | "INVALID_TOTAL"
  | "SOURCE_INVOICE_REQUIRED"
  | "INVALID_SOURCE_INVOICE"
  | "CREDIT_EXCEEDS_INVOICE"
  | "HAS_SETTLEMENTS"
  | "ALREADY_REVERSED"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  | SalesEInvoiceRefusalReason;

/** ADR-150: why the e-invoicing context refused to issue (or reverse) a sales document. */
export type SalesEInvoiceRefusalReason =
  | "EINVOICE_SETTINGS_INCOMPLETE"
  | "EINVOICE_BUYER_INCOMPLETE"
  | "EINVOICE_TAX_CATEGORY_MISSING"
  | "EINVOICE_ROUNDING_MISMATCH"
  | "EINVOICE_CURRENCY_UNSUPPORTED"
  | "EINVOICE_ISSUED_USE_CREDIT_NOTE";

export class SalesEInvoiceRefusal extends Error {
  constructor(public readonly reason: SalesEInvoiceRefusalReason) {
    super(reason);
  }
}

/** ADR-150: what Sales hands to E-Invoicing when a sales invoice or credit note posts. */
export type SalesEInvoiceSource = {
  companyId: bigint;
  actorUserId: bigint;
  salesInvoiceId: bigint;
  accountingDocumentId: bigint;
  documentType: "SALES_INVOICE" | "SALES_CREDIT_NOTE";
  documentNumber: string;
  /** YYYY-MM-DD */
  documentDate: string;
  description: string;
  notes: string | null;
  channel: "POS" | "BACK_OFFICE";
  customerId: bigint;
  customerName: string;
  currencyId: bigint;
  exchangeRate: string;
  total: string;
  taxTotal: string;
  source: null | { salesInvoiceId: bigint; documentNumber: string };
  lines: Array<{
    description: string;
    quantity: string;
    unitPrice: string;
    discountAmount: string;
    taxRateId: bigint | null;
    taxRatePercent: string;
  }>;
};

/**
 * ADR-150: E-Invoicing issues the e-invoice inside the posting transaction and refuses to
 * reverse a document it issued. Both throw SalesEInvoiceRefusal for a business refusal.
 */
export interface SalesEInvoicePort {
  issueInTransaction(tx: Prisma.TransactionClient, source: SalesEInvoiceSource): Promise<void>;
  assertReversibleInTransaction(tx: Prisma.TransactionClient, companyId: bigint, salesInvoiceId: bigint): Promise<void>;
}

/** Companies without e-invoicing, and tests that build the service directly. */
export const noSalesEInvoices: SalesEInvoicePort = {
  issueInTransaction: async () => undefined,
  assertReversibleInTransaction: async () => undefined,
};

export class SalesInvoiceError extends Error {
  constructor(public readonly reason: SalesInvoiceErrorReason) {
    super(reason);
  }
}

export type SalesInvoiceLineInput = {
  inventoryItemId?: bigint | null;
  description: string;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  revenueAccountId: bigint;
  costCenterId?: bigint | null;
  taxRateId?: bigint | null;
};

export type SalesInvoiceInput = {
  documentType: "SALES_INVOICE" | "SALES_CREDIT_NOTE";
  fiscalPeriodId: bigint;
  documentDate: string;
  dueDate: string;
  description: string;
  customerId: bigint;
  warehouseId?: bigint | null;
  sourceInvoiceId?: bigint | null;
  currencyId: bigint;
  exchangeRate: string;
  customerAddress?: string | null;
  notes?: string | null;
  lines: SalesInvoiceLineInput[];
};

export type SalesInvoiceImportGroup = {
  key: string;
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
};

export type SalesInvoiceImportReference = { id: bigint };

export interface SalesInvoiceImportPort {
  resolveImportedDraft(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    group: SalesInvoiceImportGroup,
  ): Promise<SalesInvoiceInput>;
  createImportedDraft(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: SalesInvoiceInput,
    source?: "DATA_IMPORT" | "SALES_ORDER",
  ): Promise<SalesInvoiceImportReference>;
}

export type PosSalesCheckoutResult = {
  invoiceId: bigint;
  documentId: bigint;
  documentNumber: string;
  documentStatus: string;
  customerId: bigint;
  customerName: string;
  currencyId: bigint;
  total: Prisma.Decimal;
  baseTotal: Prisma.Decimal;
  receivableItemId: bigint;
  journalEntryIds: string[];
};

export type PosReturnCreditInput = {
  sourceInvoiceId: bigint;
  fiscalPeriodId: bigint;
  documentDate: string;
  description: string;
  lines: Array<{ sourceLineNumber: number; quantity: string }>;
};
export type PosReturnCreditDraft = {
  creditNoteId: bigint;
  customerId: bigint;
  customerName: string;
  currencyId: bigint;
  total: Prisma.Decimal;
};
export type PosReturnCreditResult = {
  documentNumber: string;
  documentStatus: string;
  journalEntryIds: string[];
};
export interface PosSalesCheckoutPort {
  checkoutInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: SalesInvoiceInput,
  ): Promise<PosSalesCheckoutResult>;
}
/** ADR-031 */
export interface PosSalesReturnPort {
  prepareReturnCreditInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    input: PosReturnCreditInput,
  ): Promise<PosReturnCreditDraft>;
  postReturnCreditInTransaction(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    creditNoteId: bigint,
  ): Promise<PosReturnCreditResult>;
}

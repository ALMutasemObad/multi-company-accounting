import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";
import type { SalesInvoiceLineInput } from "../sales/sales-invoice-ports.js";

export type PosCheckoutInput = {
  fiscalPeriodId: bigint;
  documentDate: string;
  description: string;
  customerId: bigint;
  warehouseId: bigint;
  currencyId: bigint;
  exchangeRate: string;
  cashBankAccountId: bigint;
  paymentMethodId: bigint;
  referenceNumber?: string | null;
  customerAddress?: string | null;
  notes?: string | null;
  lines: SalesInvoiceLineInput[];
};

export type PosSaleView = {
  id: bigint;
  completedAt: Date;
  completedBy: { id: bigint; displayName: string };
  invoice: {
    id: bigint;
    documentNumber: string;
    documentDate: Date;
    status: string;
    customerName: string;
    total: Prisma.Decimal;
    baseTotal: Prisma.Decimal;
  };
  receipt: {
    id: bigint;
    documentNumber: string;
    status: string;
  };
};

export interface PosSaleQueryPort {
  list(
    context: ActorContext,
    input: { page: number; pageSize: number },
  ): Promise<{ data: PosSaleView[]; total: number }>;
}

/** ADR-031: a cash return of chosen quantities from one POS sale. */
export type PosReturnInput = {
  fiscalPeriodId: bigint;
  documentDate: string;
  cashBankAccountId: bigint;
  paymentMethodId: bigint;
  referenceNumber?: string | null;
  reason: string;
  lines: Array<{ sourceLineNumber: number; quantity: string }>;
};

export type PosSaleLineView = {
  lineNumber: number;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  returnedQuantity: Prisma.Decimal;
};

export type PosReturnView = {
  id: bigint;
  completedAt: Date;
  reason: string;
  creditNote: { id: bigint; documentNumber: string; status: string; total: Prisma.Decimal };
  refund: { id: bigint; documentNumber: string; status: string; amount: Prisma.Decimal };
};

export type PosSaleDetailView = PosSaleView & {
  currencyId: bigint;
  lines: PosSaleLineView[];
  returns: PosReturnView[];
};

export interface PosSaleDetailQueryPort {
  get(context: ActorContext, saleId: bigint): Promise<PosSaleDetailView | null>;
  /** Sold quantity per source line, read inside the return transaction. */
  soldLines(tx: Prisma.TransactionClient, companyId: bigint, salesInvoiceId: bigint): Promise<Array<{ lineNumber: number; quantity: Prisma.Decimal }>>;
}

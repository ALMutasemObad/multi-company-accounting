import type { Prisma } from "@prisma/client";

/** ADR-150: what E-Invoicing reads from other contexts. One adapter, read-only. */
export interface EInvoicingReferencePort {
  company(client: Prisma.TransactionClient, companyId: bigint): Promise<{ timezone: string; baseCurrencyCode: string } | null>;
  currencyCode(client: Prisma.TransactionClient, currencyId: bigint): Promise<string | null>;
  customer(client: Prisma.TransactionClient, companyId: bigint, customerId: bigint): Promise<{ id: bigint; code: string; nameAr: string } | null>;
  /** Active and inactive tax rates of the company, for the zero-rate category screen. */
  taxRates(client: Prisma.TransactionClient, companyId: bigint): Promise<Array<{ id: bigint; code: string; nameAr: string; rate: Prisma.Decimal; isActive: boolean }>>;
}

export type EInvoicingErrorReason =
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "INVALID_VAT_NUMBER"
  | "INVALID_BUILDING_NUMBER"
  | "INVALID_POSTAL_CODE"
  | "INVALID_IDENTIFIER"
  | "INVALID_ADDRESS"
  | "INVALID_EXEMPTION_REASON"
  | "INVALID_TAX_RATE"
  | "INVALID_CUSTOMER"
  | "CURRENCY_UNSUPPORTED"
  | "SETTINGS_REQUIRED";

export class EInvoicingError extends Error {
  constructor(public readonly reason: EInvoicingErrorReason) {
    super(reason);
  }
}

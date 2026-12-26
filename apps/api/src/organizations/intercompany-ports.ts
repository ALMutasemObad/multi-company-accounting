/** ADR-120: ledger facts the intercompany view reads from Core Accounting. */
export type IntercompanyPartySelector = {
  companyId: bigint;
  customerId: bigint | null;
  supplierId: bigint | null;
};

export type IntercompanyPartyBalance = {
  companyId: bigint;
  /** Customer-tagged posted lines, debit minus credit, in the company's base currency. */
  receivableBase: string;
  /** Supplier-tagged posted lines, credit minus debit, in the company's base currency. */
  payableBase: string;
};

export interface IntercompanyLedgerBalanceQueryPort {
  /** One row per selector, in the same order. Counts POSTED and REVERSED documents up to and including asOf. */
  partyBalances(parties: readonly IntercompanyPartySelector[], asOf: Date): Promise<IntercompanyPartyBalance[]>;
}

export type IntercompanyErrorReason =
  | "ORGANIZATION_ACCESS_DENIED"
  | "ORGANIZATION_NOT_FOUND"
  | "INTERCOMPANY_COMPANY_NOT_AVAILABLE"
  | "INTERCOMPANY_SAME_COMPANY"
  | "INTERCOMPANY_PERMISSION_REQUIRED"
  | "INTERCOMPANY_PARTY_NOT_FOUND"
  | "INTERCOMPANY_PARTY_IN_USE"
  | "VERSION_CONFLICT";

export class IntercompanyError extends Error {
  constructor(public readonly reason: IntercompanyErrorReason) {
    super(reason);
  }
}

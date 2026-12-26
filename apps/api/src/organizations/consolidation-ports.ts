/** ADR-121: ledger facts the consolidated statements read from Core Accounting. */
export type ConsolidationAccountClass = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

export type ConsolidationRange = { from: Date | null; to: Date };

export type ConsolidationAccountBalance = {
  accountId: bigint;
  code: string;
  nameAr: string;
  nameEn: string | null;
  accountClass: ConsolidationAccountClass;
  /** Base-currency debit minus credit of posted and reversed lines in the range. */
  debitMinusCredit: string;
};

export type ConsolidationEliminationScope = {
  /** Customers and suppliers of the company that stand for another included group company. */
  customerIds: readonly bigint[];
  supplierIds: readonly bigint[];
  /**
   * BALANCES: the party lines themselves, whatever the account, plus revenue and
   * expense lines of entries holding such a line. INCOME: only the latter.
   */
  mode: "BALANCES" | "INCOME";
};

export interface ConsolidationLedgerQueryPort {
  /** Every account of the company with a non-zero movement in the range. */
  accountBalances(companyId: bigint, range: ConsolidationRange): Promise<ConsolidationAccountBalance[]>;
  /** The lines an intercompany elimination removes, summed per account. */
  eliminatedBalances(companyId: bigint, range: ConsolidationRange, scope: ConsolidationEliminationScope): Promise<ConsolidationAccountBalance[]>;
}

export type ConsolidationErrorReason =
  | "ORGANIZATION_ACCESS_DENIED"
  | "ORGANIZATION_NOT_FOUND"
  | "CONSOLIDATION_CURRENCY_NOT_AVAILABLE"
  | "CONSOLIDATION_INVALID_RANGE";

export class ConsolidationError extends Error {
  constructor(public readonly reason: ConsolidationErrorReason) {
    super(reason);
  }
}

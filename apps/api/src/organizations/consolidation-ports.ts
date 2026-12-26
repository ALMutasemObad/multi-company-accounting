/** ADR-121: ledger facts the consolidated statements read from Core Accounting. */
export type ConsolidationAccountClass = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

export type ConsolidationRange = {
  from: Date | null;
  to: Date;
  /**
   * ADR-124: one row per account and calendar year of the entry date, so revenue and expense can
   * be translated at each year's average rate. Rows are kept even when the year nets to zero.
   */
  byYear?: boolean | undefined;
};

export type ConsolidationAccountBalance = {
  accountId: bigint;
  code: string;
  nameAr: string;
  nameEn: string | null;
  accountClass: ConsolidationAccountClass;
  /** Base-currency debit minus credit of posted and reversed lines in the range. */
  debitMinusCredit: string;
  /** Calendar year of the entries when the range asks for rows by year; otherwise null. */
  year: number | null;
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

/** ADR-124: a dated rate: units of the reading company's base currency per one unit of the foreign currency. */
export type ConsolidationRatePoint = { rate: string; rateDate: Date };

/** ADR-124: rates read from the rate table of the group company whose base currency is the presentation currency. */
export interface ConsolidationRateQueryPort {
  /** The latest rate dated on or before `on`, or null when the company records none. */
  closingRate(companyId: bigint, currencyCode: string, on: Date): Promise<ConsolidationRatePoint | null>;
  /** The simple average of the rates dated within the range, and how many there are. */
  averageRate(companyId: bigint, currencyCode: string, from: Date, to: Date): Promise<{ rate: string; count: number } | null>;
}

export type ConsolidationErrorReason =
  | "ORGANIZATION_ACCESS_DENIED"
  | "ORGANIZATION_NOT_FOUND"
  | "CONSOLIDATION_CURRENCY_NOT_AVAILABLE"
  | "CONSOLIDATION_INVALID_RANGE"
  | "OWNERSHIP_COMPANY_NOT_AVAILABLE"
  | "OWNERSHIP_INVALID_PERCENT"
  | "VERSION_CONFLICT";

export class ConsolidationError extends Error {
  constructor(public readonly reason: ConsolidationErrorReason) {
    super(reason);
  }
}

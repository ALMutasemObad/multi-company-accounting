import type { Prisma } from "@prisma/client";

export type TreasuryLedgerAccountName = {
  id: bigint;
  code: string;
  nameAr: string;
  nameEn: string | null;
};

/**
 * ADR-133: what the treasury list needs from the ledger, read at request
 * time. Balances are in the company's base currency, from POSTED and
 * REVERSED documents dated on or before `asOf`; a non-null `branchIds`
 * limits the lines to those branches.
 */
export interface TreasuryLedgerBalanceQueryPort {
  baseCurrency(tx: Prisma.TransactionClient, companyId: bigint): Promise<{ code: string; timezone: string }>;
  accountNames(tx: Prisma.TransactionClient, companyId: bigint, accountIds: readonly bigint[]): Promise<Map<string, TreasuryLedgerAccountName>>;
  balances(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accountIds: readonly bigint[],
    asOf: Date,
    branchIds: readonly bigint[] | null,
  ): Promise<Map<string, Prisma.Decimal>>;
}

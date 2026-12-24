import { Prisma } from "@prisma/client";
import type { TreasuryLedgerAccountName, TreasuryLedgerBalanceQueryPort } from "./treasury-ledger-balance-port.js";

export class PrismaTreasuryLedgerBalanceAdapter implements TreasuryLedgerBalanceQueryPort {
  async baseCurrency(tx: Prisma.TransactionClient, companyId: bigint) {
    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { timezone: true, baseCurrency: { select: { code: true } } },
    });
    return { code: company.baseCurrency.code, timezone: company.timezone };
  }

  async accountNames(tx: Prisma.TransactionClient, companyId: bigint, accountIds: readonly bigint[]) {
    if (accountIds.length === 0) return new Map<string, TreasuryLedgerAccountName>();
    const accounts = await tx.account.findMany({
      where: { companyId, id: { in: [...accountIds] } },
      select: { id: true, code: true, nameAr: true, nameEn: true },
    });
    return new Map(accounts.map((account) => [account.id.toString(), account]));
  }

  async balances(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accountIds: readonly bigint[],
    asOf: Date,
    branchIds: readonly bigint[] | null,
  ) {
    const result = new Map<string, Prisma.Decimal>();
    if (accountIds.length === 0) return result;
    const rows = await tx.journalLine.groupBy({
      by: ["accountId"],
      where: {
        companyId,
        accountId: { in: [...accountIds] },
        ...(branchIds === null ? {} : { branchId: { in: [...branchIds] } }),
        journalEntry: { entryDate: { lte: asOf }, accountingDocument: { status: { in: ["POSTED", "REVERSED"] } } },
      },
      _sum: { baseDebitAmount: true, baseCreditAmount: true },
      orderBy: { accountId: "asc" },
    });
    for (const row of rows) {
      result.set(
        row.accountId.toString(),
        new Prisma.Decimal(row._sum.baseDebitAmount ?? 0).sub(new Prisma.Decimal(row._sum.baseCreditAmount ?? 0)),
      );
    }
    return result;
  }
}

import { Prisma } from "@prisma/client";
import type { PostingEntryPlan, PostingLinePlan } from "../core-accounting/posting-engine.js";

/**
 * ADR-047: what a disposal takes out of the books. The cost leaves the asset
 * account, the accumulated depreciation leaves its account, the proceeds come
 * in, and the difference between proceeds and net book value is the gain or
 * loss.
 */
export type DisposalFigures = {
  cost: Prisma.Decimal;
  accumulatedDepreciation: Prisma.Decimal;
  netBookValue: Prisma.Decimal;
  proceeds: Prisma.Decimal;
  /** Positive is a gain, negative a loss. */
  gainLoss: Prisma.Decimal;
};

export function disposalFigures(input: {
  cost: Prisma.Decimal.Value;
  accumulatedDepreciation: Prisma.Decimal.Value;
  proceeds: Prisma.Decimal.Value;
}): DisposalFigures {
  const cost = new Prisma.Decimal(input.cost);
  const accumulatedDepreciation = new Prisma.Decimal(input.accumulatedDepreciation);
  const proceeds = new Prisma.Decimal(input.proceeds);
  const netBookValue = cost.minus(accumulatedDepreciation);
  return { cost, accumulatedDepreciation, netBookValue, proceeds, gainLoss: proceeds.minus(netBookValue) };
}

export type DisposalAccounts = {
  assetAccountId: bigint;
  accumulatedAccountId: bigint | null;
  proceedsAccountId: bigint | null;
  gainLossAccountId: bigint;
};

export class DisposalPlanError extends Error {
  constructor(public readonly reason: "NO_ACCUMULATED_ACCOUNT" | "NO_PROCEEDS_ACCOUNT" | "NOTHING_TO_POST") {
    super(reason);
  }
}

/** One balanced entry in the base currency, every line on the asset's branch. */
export function disposalEntry(input: {
  figures: DisposalFigures;
  accounts: DisposalAccounts;
  branchId: bigint;
  currencyId: bigint;
  entryDate: Date;
  description: string;
}): PostingEntryPlan {
  const { figures, accounts } = input;
  const zero = new Prisma.Decimal(0);
  const lines: PostingLinePlan[] = [];
  const add = (accountId: bigint, debit: Prisma.Decimal, credit: Prisma.Decimal) => {
    lines.push({
      lineNumber: lines.length + 1,
      accountId,
      branchId: input.branchId,
      description: input.description,
      currencyId: input.currencyId,
      exchangeRate: 1,
      debitAmount: debit,
      creditAmount: credit,
      baseDebitAmount: debit,
      baseCreditAmount: credit,
    });
  };
  if (figures.accumulatedDepreciation.gt(0)) {
    if (accounts.accumulatedAccountId === null) throw new DisposalPlanError("NO_ACCUMULATED_ACCOUNT");
    add(accounts.accumulatedAccountId, figures.accumulatedDepreciation, zero);
  }
  if (figures.proceeds.gt(0)) {
    if (accounts.proceedsAccountId === null) throw new DisposalPlanError("NO_PROCEEDS_ACCOUNT");
    add(accounts.proceedsAccountId, figures.proceeds, zero);
  }
  if (figures.cost.gt(0)) add(accounts.assetAccountId, zero, figures.cost);
  if (figures.gainLoss.gt(0)) add(accounts.gainLossAccountId, zero, figures.gainLoss);
  if (figures.gainLoss.lt(0)) add(accounts.gainLossAccountId, figures.gainLoss.negated(), zero);
  if (lines.length < 2) throw new DisposalPlanError("NOTHING_TO_POST");
  return { entryNumber: 1, entryDate: input.entryDate, description: input.description, lines };
}

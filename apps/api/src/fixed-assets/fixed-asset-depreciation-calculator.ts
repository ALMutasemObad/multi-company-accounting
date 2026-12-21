import { Prisma } from "@prisma/client";

/**
 * ADR-046: monthly straight-line depreciation, a full month from the month that
 * holds the depreciation start date. The charge for a month is what is still to
 * be depreciated divided by the months still left of the useful life, so a
 * change of life, residual value or opening depreciation spreads over the months
 * that remain and never touches what is already posted.
 */
export type DepreciationSkipReason =
  | "NO_USEFUL_LIFE"
  | "NO_DEPRECIATION_ACCOUNTS"
  | "NOT_STARTED"
  | "FULLY_DEPRECIATED";

export type DepreciationInput = {
  acquisitionCost: Prisma.Decimal.Value;
  residualValue: Prisma.Decimal.Value;
  openingAccumulatedDepreciation: Prisma.Decimal.Value;
  postedDepreciation: Prisma.Decimal.Value;
  usefulLifeMonths: number | null;
  depreciationStartDate: Date;
  hasDepreciationAccounts: boolean;
  /** The month being depreciated, as `YYYY-MM`. */
  month: string;
};

export type DepreciationResult =
  | {
      eligible: true;
      amount: Prisma.Decimal;
      accumulatedBefore: Prisma.Decimal;
      remainingMonthsBefore: number;
    }
  | { eligible: false; reason: DepreciationSkipReason; accumulatedBefore: Prisma.Decimal };

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/u;

export function isDepreciationMonth(value: string) {
  return MONTH.test(value);
}

export function monthIndex(value: string) {
  const match = MONTH.exec(value);
  if (!match) throw new RangeError(`Not a month: ${value}`);
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

export function monthOf(date: Date) {
  return date.toISOString().slice(0, 7);
}

/** The last day of a `YYYY-MM` month, at UTC midnight. */
export function monthEnd(value: string) {
  const index = monthIndex(value) + 1;
  return new Date(Date.UTC(Math.floor(index / 12), index % 12, 0));
}

export function depreciableAmount(input: Pick<DepreciationInput, "acquisitionCost" | "residualValue">) {
  return new Prisma.Decimal(input.acquisitionCost).minus(input.residualValue);
}

export function calculateMonthlyDepreciation(input: DepreciationInput): DepreciationResult {
  const accumulatedBefore = new Prisma.Decimal(input.openingAccumulatedDepreciation).plus(input.postedDepreciation);
  if (!input.usefulLifeMonths || input.usefulLifeMonths <= 0) {
    return { eligible: false, reason: "NO_USEFUL_LIFE", accumulatedBefore };
  }
  if (!input.hasDepreciationAccounts) {
    return { eligible: false, reason: "NO_DEPRECIATION_ACCOUNTS", accumulatedBefore };
  }
  const elapsed = monthIndex(input.month) - monthIndex(monthOf(input.depreciationStartDate));
  if (elapsed < 0) return { eligible: false, reason: "NOT_STARTED", accumulatedBefore };
  const remaining = depreciableAmount(input).minus(accumulatedBefore);
  if (remaining.lte(0)) return { eligible: false, reason: "FULLY_DEPRECIATED", accumulatedBefore };
  // Past the end of the life (a shortened life, or opening figures that left
  // something behind), the whole remainder is charged in this month.
  const remainingMonthsBefore = Math.max(input.usefulLifeMonths - elapsed, 1);
  const amount = remainingMonthsBefore === 1
    ? remaining
    : Prisma.Decimal.min(
        remaining,
        remaining.div(remainingMonthsBefore).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP),
      );
  if (amount.lte(0)) return { eligible: false, reason: "FULLY_DEPRECIATED", accumulatedBefore };
  return { eligible: true, amount, accumulatedBefore, remainingMonthsBefore };
}

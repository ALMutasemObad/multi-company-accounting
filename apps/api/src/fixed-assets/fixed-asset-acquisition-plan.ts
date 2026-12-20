import { Prisma } from "@prisma/client";

// ADR-048: how a posted purchase invoice line becomes one or more asset cards.
// Pure functions, so the split and its rounding are tested without a database.

export const MAX_ACQUISITION_UNITS = 200;

export type AcquisitionSplit = "ONE_CARD" | "PER_UNIT";

export class AcquisitionPlanError extends Error {
  constructor(public readonly reason: "INVALID_SPLIT") {
    super(reason);
  }
}

/** The line's cost in the company's base currency, as the invoice posted it. */
export function lineBaseCost(netAmount: Prisma.Decimal.Value, exchangeRate: Prisma.Decimal.Value) {
  return new Prisma.Decimal(netAmount)
    .mul(exchangeRate)
    .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

/** How many cards the line makes: one, or one per whole unit bought. */
export function unitCount(split: AcquisitionSplit, quantity: Prisma.Decimal.Value) {
  if (split === "ONE_CARD") return 1;
  const value = new Prisma.Decimal(quantity);
  if (!value.isInteger() || value.lt(2) || value.gt(MAX_ACQUISITION_UNITS)) {
    throw new AcquisitionPlanError("INVALID_SPLIT");
  }
  return value.toNumber();
}

/**
 * The cost of unit `unit` of `count`. Every unit but the last takes the base
 * cost divided by the count, cut to four places; the last takes the rest, so
 * the cards add up to the line exactly. The same unit always gets the same
 * cost, so a unit whose card was voided can be created again.
 */
export function unitCost(baseCost: Prisma.Decimal.Value, count: number, unit: number) {
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(unit) || unit < 1 || unit > count) {
    throw new AcquisitionPlanError("INVALID_SPLIT");
  }
  const total = new Prisma.Decimal(baseCost);
  const share = total.div(count).toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
  return unit < count ? share : total.minus(share.mul(count - 1));
}

/** The units that have no live card yet, in order. */
export function missingUnits(count: number, liveUnits: readonly number[]) {
  const taken = new Set(liveUnits);
  return Array.from({ length: count }, (_, index) => index + 1).filter((unit) => !taken.has(unit));
}

import { Prisma } from "@prisma/client";

// ADR-062: the below-minimum rule, kept pure so it is unit-tested without a
// database. A row belongs in the report when the on-hand quantity is at or
// below the minimum; the suggested quantity is the configured reorder
// quantity when one is set, otherwise the shortage up to the minimum.

export type ReorderEvaluation = {
  belowMinimum: boolean;
  shortageQuantity: Prisma.Decimal;
  suggestedQuantity: Prisma.Decimal;
};

export function evaluateReorderLevel(input: {
  onHand: Prisma.Decimal;
  minimumQuantity: Prisma.Decimal;
  reorderQuantity: Prisma.Decimal | null;
}): ReorderEvaluation {
  const shortageQuantity = input.minimumQuantity.minus(input.onHand);
  return {
    belowMinimum: input.onHand.lessThanOrEqualTo(input.minimumQuantity),
    shortageQuantity,
    suggestedQuantity: input.reorderQuantity ?? shortageQuantity,
  };
}

/**
 * ADR-106: the quantity to put on a purchase request. The rule is the report's
 * own, applied to what is on hand plus what is already requested or ordered.
 * "COVERED" is an item the report lists but whose shortage is already on its
 * way, or whose suggested quantity is zero. The quantity is rounded up to the
 * unit's decimal places, so a request never asks for less than the shortage.
 */
export function replenishmentQuantity(input: {
  onHand: Prisma.Decimal;
  incoming: Prisma.Decimal;
  minimumQuantity: Prisma.Decimal;
  reorderQuantity: Prisma.Decimal | null;
  decimalPlaces: number;
}): Prisma.Decimal | "ENOUGH" | "COVERED" {
  const { minimumQuantity, reorderQuantity } = input;
  if (!evaluateReorderLevel({ onHand: input.onHand, minimumQuantity, reorderQuantity }).belowMinimum) return "ENOUGH";
  const position = evaluateReorderLevel({ onHand: input.onHand.add(input.incoming), minimumQuantity, reorderQuantity });
  if (!position.belowMinimum) return "COVERED";
  const quantity = position.suggestedQuantity.toDecimalPlaces(input.decimalPlaces, Prisma.Decimal.ROUND_UP);
  return quantity.greaterThan(0) ? quantity : "COVERED";
}

export const MAX_REORDER_REPORT_ROWS = 5_000;

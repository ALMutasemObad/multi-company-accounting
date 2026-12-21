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

export const MAX_REORDER_REPORT_ROWS = 5_000;

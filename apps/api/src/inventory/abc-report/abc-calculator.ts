import { Prisma } from "@prisma/client";

/**
 * ADR-104: ABC classification by outbound cost value. Items rank by value
 * descending (ties by item code, so the order is stable), each item's share
 * and cumulative share are percentages of the total outbound value, and the
 * class follows the cumulative thresholds: an item is A while the cumulative
 * share before it is still below `aPercent` (so A covers at least that
 * share, the crossing item included), B while it is below `bPercent`, else C.
 */

export type AbcClassification = "A" | "B" | "C";

export const MAX_ABC_REPORT_ITEMS = 20_000;

export type AbcInputRow = {
  code: string;
  outboundQuantity: Prisma.Decimal.Value;
  outboundValue: Prisma.Decimal.Value;
};

export type AbcClassifiedRow<T extends AbcInputRow> = T & {
  rank: number;
  sharePercent: Prisma.Decimal;
  cumulativePercent: Prisma.Decimal;
  classification: AbcClassification;
};

export function classifyAbc<T extends AbcInputRow>(
  rows: T[],
  aPercent: Prisma.Decimal.Value,
  bPercent: Prisma.Decimal.Value,
): { rows: Array<AbcClassifiedRow<T>>; totalOutboundValue: Prisma.Decimal } {
  const ranked = rows
    .filter((row) => new Prisma.Decimal(row.outboundValue).gt(0))
    .sort((a, b) => {
      const byValue = new Prisma.Decimal(b.outboundValue).comparedTo(a.outboundValue);
      return byValue !== 0 ? byValue : a.code.localeCompare(b.code);
    });
  const totalOutboundValue = ranked.reduce(
    (sum, row) => sum.plus(row.outboundValue),
    new Prisma.Decimal(0),
  );
  const a = new Prisma.Decimal(aPercent);
  const b = new Prisma.Decimal(bPercent);
  let cumulativeValue = new Prisma.Decimal(0);
  const classified = ranked.map((row, index) => {
    const value = new Prisma.Decimal(row.outboundValue);
    const cumulativeBefore = totalOutboundValue.isZero()
      ? new Prisma.Decimal(0)
      : cumulativeValue.div(totalOutboundValue).times(100);
    cumulativeValue = cumulativeValue.plus(value);
    const sharePercent = value.div(totalOutboundValue).times(100)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const cumulativePercent = cumulativeValue.div(totalOutboundValue).times(100)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const classification: AbcClassification = cumulativeBefore.lt(a)
      ? "A"
      : cumulativeBefore.lt(b)
        ? "B"
        : "C";
    return { ...row, rank: index + 1, sharePercent, cumulativePercent, classification };
  });
  return { rows: classified, totalOutboundValue };
}

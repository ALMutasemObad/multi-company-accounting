import { Prisma } from "@prisma/client";

/**
 * ADR-044: a counted line whose absolute quantity variance is above the
 * company's recount threshold needs a second count by another person, and
 * that second count confirms the line only while it equals the counted
 * quantity. A null threshold turns the control off.
 */
export type RecountLineFacts = {
  countedQuantity: Prisma.Decimal | null;
  varianceQuantity: Prisma.Decimal | null;
  countedById: bigint | null;
  recountQuantity: Prisma.Decimal | null;
  recountById: bigint | null;
};

export const lineNeedsRecount = (threshold: Prisma.Decimal | null, line: Pick<RecountLineFacts, "varianceQuantity">) =>
  threshold !== null && line.varianceQuantity !== null && line.varianceQuantity.abs().gt(threshold);

export const recountConfirmsLine = (line: RecountLineFacts) =>
  line.countedQuantity !== null &&
  line.recountQuantity !== null &&
  line.recountById !== null &&
  line.recountById !== line.countedById &&
  line.recountQuantity.eq(line.countedQuantity);

export const lineAwaitsRecount = (threshold: Prisma.Decimal | null, line: RecountLineFacts) =>
  lineNeedsRecount(threshold, line) && !recountConfirmsLine(line);

/** The same rule as lineAwaitsRecount, counted in SQL for a whole session. */
export const pendingRecountSql = (companyId: bigint, sessionId: bigint, threshold: Prisma.Decimal) => Prisma.sql`
  SELECT COUNT(*) AS pending FROM stock_count_lines
  WHERE company_id = ${companyId} AND session_id = ${sessionId}
    AND variance_quantity IS NOT NULL AND ABS(variance_quantity) > ${threshold.toFixed(6)}
    AND NOT (
      recount_quantity IS NOT NULL AND recount_by_id IS NOT NULL
      AND recount_quantity = counted_quantity
      AND NOT (recount_by_id <=> counted_by_id)
    )`;

export const parseRecountThreshold = (value: string | null): Prisma.Decimal | null | "INVALID" => {
  if (value === null) return null;
  if (!/^\d{1,13}(\.\d{1,6})?$/u.test(value)) return "INVALID";
  const threshold = new Prisma.Decimal(value);
  return threshold.lte(0) ? "INVALID" : threshold;
};

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";

/** ADR-042: one counted line as the variance control sees it. */
export type VarianceLine = {
  inventoryItemId: bigint;
  countedQuantity: Prisma.Decimal;
  variance: Prisma.Decimal;
  unitCostBase: Prisma.Decimal;
};

const byItem = (left: VarianceLine, right: VarianceLine) =>
  left.inventoryItemId < right.inventoryItemId ? -1 : left.inventoryItemId > right.inventoryItemId ? 1 : 0;

/** Absolute variance value in base currency: a surplus and a shortage never cancel out. */
export function varianceValueBase(lines: readonly VarianceLine[]): Prisma.Decimal {
  return lines.reduce(
    (total, line) => total.plus(line.variance.abs().times(line.unitCostBase)),
    new Prisma.Decimal(0),
  ).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Fingerprint of what an approver approves: every line's item, counted quantity,
 * variance and book cost, in item order, with the session and its value.
 */
export function varianceSnapshotHash(sessionId: bigint, lines: readonly VarianceLine[]): Buffer {
  const facts = {
    sessionId: sessionId.toString(),
    valueBase: varianceValueBase(lines).toFixed(4),
    lines: [...lines].sort(byItem).map((line) => [
      line.inventoryItemId.toString(),
      line.countedQuantity.toFixed(6),
      line.variance.toFixed(6),
      line.unitCostBase.toFixed(8),
    ]),
  };
  return createHash("sha256").update(JSON.stringify(facts), "utf8").digest();
}

/** True when the control is on and the value is above the threshold. */
export function varianceNeedsApproval(
  threshold: Prisma.Decimal | null,
  valueBase: Prisma.Decimal,
): boolean {
  return threshold !== null && valueBase.gt(threshold);
}

export type SettlementApprovalFacts = {
  threshold: Prisma.Decimal | null;
  settlementValueBase: Prisma.Decimal;
  approvalSnapshotHashSha256: Uint8Array | null;
  approvalVarianceValueBase: Prisma.Decimal | null;
  currentSnapshotHash: Buffer;
};

/**
 * ADR-042 settlement guard. Returns the refusal reason, or null when the
 * settlement may go ahead.
 */
export function settlementApprovalRefusal(
  facts: SettlementApprovalFacts,
): "VARIANCE_APPROVAL_REQUIRED" | "VARIANCE_CHANGED_SINCE_APPROVAL" | null {
  if (!varianceNeedsApproval(facts.threshold, facts.settlementValueBase)) return null;
  if (!facts.approvalSnapshotHashSha256 || !facts.approvalVarianceValueBase) return "VARIANCE_APPROVAL_REQUIRED";
  if (!facts.currentSnapshotHash.equals(Buffer.from(facts.approvalSnapshotHashSha256))) {
    return "VARIANCE_CHANGED_SINCE_APPROVAL";
  }
  const ceiling = Prisma.Decimal.max(facts.threshold!, facts.approvalVarianceValueBase);
  return facts.settlementValueBase.gt(ceiling) ? "VARIANCE_APPROVAL_REQUIRED" : null;
}

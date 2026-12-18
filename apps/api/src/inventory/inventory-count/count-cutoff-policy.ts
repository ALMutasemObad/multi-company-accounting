import { Prisma } from "@prisma/client";

/**
 * ADR-036: stock moves while a count is open. A counted line is compared with
 * the book quantity at the moment it was counted, not with the session snapshot.
 *
 * expectedAtCount = onHand visible at settlement − net of movements recorded
 * after the line's count cut-off. A movement recorded after the cut-off but dated
 * on an earlier business day is "late": it physically happened before the count,
 * so it stays inside the expected quantity and is reported for review.
 */
export type CutoffMovementLine = {
  inventoryItemId: bigint;
  fromWarehouseId: bigint | null;
  toWarehouseId: bigint | null;
  quantity: Prisma.Decimal;
  movementId: bigint;
  movementNumber: string;
  createdAt: Date;
  /** Date-only column, read as UTC midnight. */
  movementDate: Date;
};

export type LateMovement = {
  movementId: bigint;
  inventoryItemId: bigint;
  movementNumber: string;
  movementDate: string;
  recordedAt: Date;
  netQuantity: Prisma.Decimal;
};

export type CountCutoffResult = {
  expectedQuantity: Prisma.Decimal;
  netAfterCutoff: Prisma.Decimal;
  lateMovements: LateMovement[];
};

/** Calendar date (YYYY-MM-DD) of an instant in the company's time zone. */
export function businessDate(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function netForWarehouse(line: CutoffMovementLine, warehouseId: bigint): Prisma.Decimal {
  let net = new Prisma.Decimal(0);
  if (line.toWarehouseId === warehouseId) net = net.plus(line.quantity);
  if (line.fromWarehouseId === warehouseId) net = net.minus(line.quantity);
  return net;
}

export function expectedQuantityAtCount(input: {
  warehouseId: bigint;
  inventoryItemId: bigint;
  onHandNow: Prisma.Decimal;
  cutoffAt: Date;
  cutoffBusinessDate: string;
  movements: readonly CutoffMovementLine[];
}): CountCutoffResult {
  let netAfterCutoff = new Prisma.Decimal(0);
  const late = new Map<string, LateMovement>();
  for (const movement of input.movements) {
    if (movement.inventoryItemId !== input.inventoryItemId) continue;
    if (movement.createdAt.getTime() <= input.cutoffAt.getTime()) continue;
    const net = netForWarehouse(movement, input.warehouseId);
    if (net.isZero()) continue;
    const movementDay = movement.movementDate.toISOString().slice(0, 10);
    if (movementDay < input.cutoffBusinessDate) {
      const key = movement.movementId.toString();
      const existing = late.get(key);
      late.set(key, {
        movementId: movement.movementId,
        inventoryItemId: movement.inventoryItemId,
        movementNumber: movement.movementNumber,
        movementDate: movementDay,
        recordedAt: movement.createdAt,
        netQuantity: existing ? existing.netQuantity.plus(net) : net,
      });
      continue;
    }
    netAfterCutoff = netAfterCutoff.plus(net);
  }
  return {
    expectedQuantity: input.onHandNow.minus(netAfterCutoff),
    netAfterCutoff,
    lateMovements: [...late.values()].sort((left, right) => (left.movementId < right.movementId ? -1 : 1)),
  };
}

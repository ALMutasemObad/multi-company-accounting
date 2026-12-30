import { Prisma } from "@prisma/client";
import {
  INVENTORY_REORDER_POINT_REACHED,
  WAREHOUSE_AGGREGATE,
  type OutboxAppender,
} from "../../outbox/outbox.js";

/** The schema of the ADR-123 event payload. */
export const AUTO_REORDER_EVENT_SCHEMA_VERSION = 1;

export type StockDecrease = {
  warehouseId: bigint;
  inventoryItemId: bigint;
  onHand: Prisma.Decimal;
};

export type AutoReorderEventPayload = { warehouseId: string; reason: "STOCK_DECREASED" | "ENABLED" };

/**
 * ADR-123: called inside the stock movement's own transaction. For a company that
 * opted in, every warehouse where a decreased item is now at or below its minimum gets
 * one outbox event, so the purchase request is made only if the movement commits, and
 * after it, by the outbox worker. Companies that have it off pay one indexed read.
 */
export async function enqueueAutoReorderChecks(
  tx: Prisma.TransactionClient,
  outbox: OutboxAppender,
  companyId: bigint,
  decreases: readonly StockDecrease[],
) {
  if (decreases.length === 0) return 0;
  const enabled = await tx.inventoryAutoReorderSettings.findFirst({
    where: { companyId, enabled: true },
    select: { companyId: true },
  });
  if (!enabled) return 0;
  const levels = await tx.inventoryReorderLevel.findMany({
    where: {
      companyId,
      OR: decreases.map(({ warehouseId, inventoryItemId }) => ({ warehouseId, inventoryItemId })),
    },
    select: { warehouseId: true, inventoryItemId: true, minimumQuantity: true },
  });
  const minimum = new Map(levels.map((level) => [`${level.warehouseId}:${level.inventoryItemId}`, level.minimumQuantity]));
  const warehouses = new Set<bigint>();
  for (const decrease of decreases) {
    const level = minimum.get(`${decrease.warehouseId}:${decrease.inventoryItemId}`);
    if (level !== undefined && decrease.onHand.lessThanOrEqualTo(level)) warehouses.add(decrease.warehouseId);
  }
  for (const warehouseId of [...warehouses].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
    await appendAutoReorderEvent(tx, outbox, companyId, warehouseId, "STOCK_DECREASED");
  }
  return warehouses.size;
}

export function appendAutoReorderEvent(
  tx: Prisma.TransactionClient,
  outbox: OutboxAppender,
  companyId: bigint,
  warehouseId: bigint,
  reason: AutoReorderEventPayload["reason"],
) {
  const payload: AutoReorderEventPayload = { warehouseId: warehouseId.toString(), reason };
  return outbox.append(tx, {
    eventType: INVENTORY_REORDER_POINT_REACHED,
    schemaVersion: AUTO_REORDER_EVENT_SCHEMA_VERSION,
    aggregateType: WAREHOUSE_AGGREGATE,
    aggregateId: warehouseId.toString(),
    companyId,
    payload,
  });
}

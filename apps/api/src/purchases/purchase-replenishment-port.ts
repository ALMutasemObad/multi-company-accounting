import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/** One item that still needs buying once the quantities already on the way are counted. */
export type ReplenishmentItem = {
  inventoryItemId: bigint;
  description: string;
  quantity: Prisma.Decimal;
};

/**
 * ADR-106: Purchases knows what is already requested or ordered; Inventory owns the
 * balances and the reorder levels (ADR-062) and decides what is still short.
 * Null means the warehouse is missing, inactive or outside the user's branches.
 */
export interface PurchaseReplenishmentPort {
  shortItems(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    warehouseId: bigint,
    incoming: ReadonlyMap<bigint, Prisma.Decimal>,
  ): Promise<{ items: ReplenishmentItem[]; coveredItemCount: number } | null>;
}

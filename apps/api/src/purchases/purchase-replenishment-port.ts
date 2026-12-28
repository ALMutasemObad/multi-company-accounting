import type { Prisma } from "@prisma/client";
import type { ActorContext } from "../platform/actor-context.js";

/** One item that still needs buying once the quantities already on the way are counted. */
export type ReplenishmentItem = {
  inventoryItemId: bigint;
  description: string;
  quantity: Prisma.Decimal;
};

export type ReplenishmentShortage = { items: ReplenishmentItem[]; coveredItemCount: number };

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
  ): Promise<ReplenishmentShortage | null>;

  /**
   * ADR-123: the same rule for the system's own run, with no user and so no branch
   * scope. Null means the warehouse is missing or inactive.
   */
  companyShortItems(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    warehouseId: bigint,
    incoming: ReadonlyMap<bigint, Prisma.Decimal>,
  ): Promise<ReplenishmentShortage | null>;

  /**
   * ADR-123: who turned automatic reorder on, recorded as the requester of the
   * drafts the system makes. Null means the company has it off.
   */
  autoReorderRequester(tx: Prisma.TransactionClient, companyId: bigint): Promise<bigint | null>;
}

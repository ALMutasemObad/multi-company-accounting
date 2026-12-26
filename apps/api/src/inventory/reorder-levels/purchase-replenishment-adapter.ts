import { Prisma } from "@prisma/client";
import { userBranchScope } from "../../branches/branch-reference.js";
import type { ActorContext } from "../../platform/actor-context.js";
import type {
  PurchaseReplenishmentPort,
  ReplenishmentItem,
  ReplenishmentShortage,
} from "../../purchases/purchase-replenishment-port.js";
import { replenishmentQuantity } from "./reorder-level-calculator.js";

/** ADR-106: what one warehouse still needs to buy, from its balances and reorder levels. */
export class InventoryPurchaseReplenishmentAdapter implements PurchaseReplenishmentPort {
  async shortItems(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    warehouseId: bigint,
    incoming: ReadonlyMap<bigint, Prisma.Decimal>,
  ) {
    const { companyId } = context;
    const scope = await userBranchScope(tx, companyId, context.userId);
    return this.shortage(tx, companyId, warehouseId, incoming, scope);
  }

  companyShortItems(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    warehouseId: bigint,
    incoming: ReadonlyMap<bigint, Prisma.Decimal>,
  ) {
    return this.shortage(tx, companyId, warehouseId, incoming, null);
  }

  async autoReorderRequester(tx: Prisma.TransactionClient, companyId: bigint) {
    const settings = await tx.inventoryAutoReorderSettings.findFirst({
      where: { companyId, enabled: true },
      select: { updatedById: true },
    });
    return settings?.updatedById ?? null;
  }

  private async shortage(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    warehouseId: bigint,
    incoming: ReadonlyMap<bigint, Prisma.Decimal>,
    scope: bigint[] | null,
  ): Promise<ReplenishmentShortage | null> {
    const warehouse = await tx.warehouse.findFirst({
      where: { id: warehouseId, companyId, isActive: true, ...(scope === null ? {} : { branchId: { in: scope } }) },
      select: { id: true },
    });
    if (!warehouse) return null;
    const levels = await tx.inventoryReorderLevel.findMany({
      where: { companyId, warehouseId, inventoryItem: { isActive: true } },
      select: {
        inventoryItemId: true,
        minimumQuantity: true,
        reorderQuantity: true,
        inventoryItem: { select: { nameAr: true, unitOfMeasure: { select: { decimalPlaces: true } } } },
      },
      orderBy: [{ inventoryItem: { code: "asc" } }, { id: "asc" }],
    });
    const balances = await tx.inventoryBalance.findMany({
      where: { companyId, warehouseId },
      select: { inventoryItemId: true, onHand: true },
    });
    const onHand = new Map(balances.map((balance) => [balance.inventoryItemId, balance.onHand]));
    const items: ReplenishmentItem[] = [];
    let coveredItemCount = 0;
    for (const level of levels) {
      const result = replenishmentQuantity({
        onHand: onHand.get(level.inventoryItemId) ?? new Prisma.Decimal(0),
        incoming: incoming.get(level.inventoryItemId) ?? new Prisma.Decimal(0),
        minimumQuantity: level.minimumQuantity,
        reorderQuantity: level.reorderQuantity,
        decimalPlaces: level.inventoryItem.unitOfMeasure.decimalPlaces,
      });
      if (result === "ENOUGH") continue;
      if (result === "COVERED") {
        coveredItemCount += 1;
        continue;
      }
      items.push({ inventoryItemId: level.inventoryItemId, description: level.inventoryItem.nameAr, quantity: result });
    }
    return { items, coveredItemCount };
  }
}

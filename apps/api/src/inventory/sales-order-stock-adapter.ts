import { Prisma } from "@prisma/client";
import type { SalesOrderStockPort } from "../sales/sales-order-availability.js";

/** ADR-180: Inventory owns balances; Sales reads on-hand quantities through this adapter only. */
export class SalesOrderStockInventoryAdapter implements SalesOrderStockPort {
  async onHand(tx: Prisma.TransactionClient, companyId: bigint, warehouseId: bigint, itemIds: readonly bigint[]) {
    const rows = await tx.inventoryBalance.findMany({
      where: { companyId, warehouseId, inventoryItemId: { in: [...itemIds] } },
      select: { inventoryItemId: true, onHand: true },
    });
    return new Map(rows.map((row) => [row.inventoryItemId, new Prisma.Decimal(row.onHand)]));
  }
}

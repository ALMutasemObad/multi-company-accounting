import type { Prisma } from "@prisma/client";
import type { PosTerminalReferencePort } from "../pos-terminal-service.js";

/** ADR-107: read-only checks of the Inventory warehouse and Treasury drawer a terminal points at. */
export class PrismaPosTerminalReferenceAdapter implements PosTerminalReferencePort {
  warehouse(tx: Prisma.TransactionClient, companyId: bigint, warehouseId: bigint) {
    return tx.warehouse.findFirst({ where: { id: warehouseId, companyId }, select: { id: true, isActive: true, branchId: true } });
  }

  cashAccount(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint) {
    return tx.cashBankAccount.findFirst({ where: { id: cashBankAccountId, companyId }, select: { id: true, isActive: true, accountType: true, branchId: true } });
  }
}

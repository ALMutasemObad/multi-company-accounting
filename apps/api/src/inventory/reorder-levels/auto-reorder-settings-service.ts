import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import { PrismaOutboxAppender, type OutboxAppender } from "../../outbox/outbox.js";
import type { ActorContext } from "../../platform/actor-context.js";
import { TransactionExecutor } from "../../platform/transaction-executor.js";
import { appendAutoReorderEvent } from "./auto-reorder-trigger.js";

// ADR-123: a company's opt-in to automatic reorder. Off by default; no row means off.

export class AutoReorderSettingsError extends Error {
  constructor(public readonly reason: "VERSION_CONFLICT") {
    super(reason);
  }
}

const select = {
  enabled: true,
  version: true,
  updatedAt: true,
  updatedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.InventoryAutoReorderSettingsSelect;

type SettingsRow = Prisma.InventoryAutoReorderSettingsGetPayload<{ select: typeof select }>;

function settingsJson(row: SettingsRow | null) {
  return {
    enabled: row?.enabled ?? false,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row ? { id: row.updatedBy.id.toString(), displayName: row.updatedBy.displayName } : null,
  };
}

export class AutoReorderSettingsService {
  private readonly transactions: TransactionExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly outbox: OutboxAppender = new PrismaOutboxAppender(8),
  ) {
    this.transactions = new TransactionExecutor(prisma);
  }

  async get(context: ActorContext) {
    return settingsJson(await this.prisma.inventoryAutoReorderSettings.findFirst({ where: { companyId: context.companyId }, select }));
  }

  /**
   * Turning it on also queues one check per active warehouse that has reorder levels,
   * so items that are already short are picked up without waiting for the next sale.
   */
  async update(context: ActorContext, input: { enabled: boolean; version: number }) {
    const { companyId } = context;
    return this.transactions.execute({ operation: "UPDATE_INVENTORY_AUTO_REORDER_SETTINGS", companyId }, async (tx) => {
      const current = await tx.inventoryAutoReorderSettings.findFirst({ where: { companyId }, select: { enabled: true, version: true } });
      if ((current?.version ?? 0) !== input.version) throw new AutoReorderSettingsError("VERSION_CONFLICT");
      if (current) {
        const changed = await tx.inventoryAutoReorderSettings.updateMany({
          where: { companyId, version: input.version },
          data: { enabled: input.enabled, updatedById: context.userId, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new AutoReorderSettingsError("VERSION_CONFLICT");
      } else {
        await tx.inventoryAutoReorderSettings.create({
          data: { companyId, enabled: input.enabled, updatedById: context.userId, version: 1 },
        }).catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new AutoReorderSettingsError("VERSION_CONFLICT");
          }
          throw error;
        });
      }
      const wasEnabled = current?.enabled ?? false;
      let queuedWarehouseCount = 0;
      if (input.enabled && !wasEnabled) {
        const warehouses = await tx.inventoryReorderLevel.findMany({
          where: { companyId, warehouse: { isActive: true } },
          distinct: ["warehouseId"],
          select: { warehouseId: true },
          orderBy: { warehouseId: "asc" },
        });
        for (const { warehouseId } of warehouses) {
          await appendAutoReorderEvent(tx, this.outbox, companyId, warehouseId, "ENABLED");
        }
        queuedWarehouseCount = warehouses.length;
      }
      await appendAudit(tx, {
        data: {
          companyId,
          actorUserId: context.userId,
          action: "INVENTORY_AUTO_REORDER_SETTINGS_UPDATED",
          entityType: "INVENTORY_AUTO_REORDER_SETTINGS",
          entityId: companyId.toString(),
          details: { previousEnabled: wasEnabled, enabled: input.enabled, queuedWarehouseCount },
        },
      });
      return settingsJson(await tx.inventoryAutoReorderSettings.findFirst({ where: { companyId }, select }));
    });
  }
}

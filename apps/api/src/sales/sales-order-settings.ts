import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";

// ADR-181: a company's opt-in to refusing a confirmation that is short of stock. No row means off.

export class SalesOrderSettingsError extends Error {
  constructor(public readonly reason: "VERSION_CONFLICT") {
    super(reason);
  }
}

const select = {
  blockConfirmOnShortage: true,
  version: true,
  updatedAt: true,
  updatedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.SalesOrderSettingsSelect;

type SettingsRow = Prisma.SalesOrderSettingsGetPayload<{ select: typeof select }>;

function settingsJson(row: SettingsRow | null) {
  return {
    blockConfirmOnShortage: row?.blockConfirmOnShortage ?? false,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row ? { id: row.updatedBy.id.toString(), displayName: row.updatedBy.displayName } : null,
  };
}

const read = (tx: Prisma.TransactionClient, companyId: bigint) =>
  tx.salesOrderSettings.findFirst({ where: { companyId }, select });

export async function blocksConfirmOnShortage(tx: Prisma.TransactionClient, companyId: bigint) {
  return (await read(tx, companyId))?.blockConfirmOnShortage ?? false;
}

export async function getSalesOrderSettings(prisma: PrismaClient, context: ActorContext) {
  return settingsJson(await read(prisma, context.companyId));
}

export function updateSalesOrderSettings(
  prisma: PrismaClient,
  context: ActorContext,
  input: { blockConfirmOnShortage: boolean; version: number },
) {
  const { companyId } = context;
  return prisma.$transaction(async (tx) => {
    const current = await read(tx, companyId);
    if ((current?.version ?? 0) !== input.version) throw new SalesOrderSettingsError("VERSION_CONFLICT");
    const previous = current?.blockConfirmOnShortage ?? false;
    // Nothing changed: no new version and no audit entry for a change that did not happen.
    if (previous === input.blockConfirmOnShortage) return settingsJson(current);
    const data = { blockConfirmOnShortage: input.blockConfirmOnShortage, updatedById: context.userId };
    if (current) {
      const changed = await tx.salesOrderSettings.updateMany({
        where: { companyId, version: input.version },
        data: { ...data, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new SalesOrderSettingsError("VERSION_CONFLICT");
    } else {
      await tx.salesOrderSettings.create({ data: { companyId, ...data, version: 1 } }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new SalesOrderSettingsError("VERSION_CONFLICT");
        throw error;
      });
    }
    await appendAudit(tx, {
      data: {
        companyId,
        actorUserId: context.userId,
        action: "SALES_ORDER_SETTINGS_UPDATED",
        entityType: "SALES_ORDER_SETTINGS",
        entityId: companyId.toString(),
        details: { previousBlockConfirmOnShortage: previous, blockConfirmOnShortage: input.blockConfirmOnShortage },
      },
    });
    return settingsJson(await read(tx, companyId));
  });
}

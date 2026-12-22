import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { PosError, type PosShiftRequirementPort } from "./pos-service.js";
import type { PosShiftTreasuryReadPort } from "./shift-service.js";

export type PosSettingsInput = { requireOpenShift: boolean; version: number };

/** ADR-105: per-company POS policy. A company without a row keeps the defaults at version 0. */
export class PosSettingsService implements PosShiftRequirementPort {
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient, private readonly treasury: Pick<PosShiftTreasuryReadPort, "cashAccount">) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async get(context: ActorContext) {
    const row = await this.prisma.posSettings.findUnique({ where: { companyId: context.companyId } });
    return { requireOpenShift: row?.requireOpenShift ?? false, version: row?.version ?? 0 };
  }

  update(context: ActorContext, input: PosSettingsInput, idempotencyKey: string) {
    return this.commands.execute(
      {
        context,
        operation: "UPDATE_POS_SETTINGS",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ requireOpenShift: input.requireOpenShift, version: input.version }),
        errors: {
          mismatch: () => new PosError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new PosError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 200,
      },
      async (tx) => {
        const { requireOpenShift, version } = input;
        if (version === 0) {
          try {
            await tx.posSettings.create({ data: { companyId: context.companyId, requireOpenShift, updatedById: context.userId } });
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new PosError("VERSION_CONFLICT");
            throw error;
          }
        } else {
          const updated = await tx.posSettings.updateMany({
            where: { companyId: context.companyId, version },
            data: { requireOpenShift, updatedById: context.userId, version: { increment: 1 } },
          });
          if (updated.count !== 1) throw new PosError("VERSION_CONFLICT");
        }
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "POS_SETTINGS_UPDATED",
            entityType: "POS_SETTINGS",
            entityId: context.companyId.toString(),
            details: { requireOpenShift },
          },
        });
        return { requireOpenShift, version: version + 1 };
      },
    );
  }

  /** Shifts exist only on cash drawers, so bank and card accounts are never blocked. */
  async shiftRequired(tx: Prisma.TransactionClient, companyId: bigint, cashBankAccountId: bigint) {
    const settings = await tx.posSettings.findUnique({ where: { companyId }, select: { requireOpenShift: true } });
    if (!settings?.requireOpenShift) return false;
    const account = await this.treasury.cashAccount(tx, companyId, cashBankAccountId);
    return account?.accountType === "CASH";
  }
}

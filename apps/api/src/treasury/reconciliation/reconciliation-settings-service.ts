import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../../platform/actor-context.js";
import { TransactionExecutor } from "../../platform/transaction-executor.js";
import { BankReconciliationError } from "./reconciliation-service.js";
import type {
  BankReconciliationCompanyStagePort,
  BankReconciliationRolloutStage,
} from "./reconciliation-rollout.js";

export type BankReconciliationCompanySettingView = {
  stage: BankReconciliationRolloutStage;
  version: number;
  updatedAt: string | null;
};

/**
 * ADR-122: the company's own bank reconciliation stage. A company without a row is OFF,
 * so companies that existed before the setting stay OFF until a settings manager turns it on.
 */
export class BankReconciliationSettingsService implements BankReconciliationCompanyStagePort {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  async companyStage(companyId: bigint): Promise<BankReconciliationRolloutStage> {
    const setting = await this.prisma.bankReconciliationCompanySetting.findFirst({
      where: { companyId },
      select: { stage: true },
    });
    return setting?.stage ?? "OFF";
  }

  async get(context: ActorContext): Promise<BankReconciliationCompanySettingView> {
    const setting = await this.prisma.bankReconciliationCompanySetting.findFirst({
      where: { companyId: context.companyId },
      select: { stage: true, version: true, updatedAt: true },
    });
    return view(setting);
  }

  async update(
    context: ActorContext,
    input: { stage: BankReconciliationRolloutStage; expectedVersion: number },
  ): Promise<BankReconciliationCompanySettingView> {
    return this.transactions.execute(
      { operation: "UPDATE_BANK_RECONCILIATION_SETTING", companyId: context.companyId },
      async (tx) => {
        const current = await tx.bankReconciliationCompanySetting.findFirst({
          where: { companyId: context.companyId },
          select: { stage: true, version: true, updatedAt: true },
        });
        if ((current?.version ?? 0) !== input.expectedVersion) throw new BankReconciliationError("VERSION_CONFLICT");
        const previousStage = current?.stage ?? "OFF";
        if (previousStage === input.stage) return view(current);
        if (current) {
          const changed = await tx.bankReconciliationCompanySetting.updateMany({
            where: { companyId: context.companyId, version: input.expectedVersion },
            data: { stage: input.stage, updatedById: context.userId, version: { increment: 1 } },
          });
          if (changed.count !== 1) throw new BankReconciliationError("VERSION_CONFLICT");
        } else {
          await tx.bankReconciliationCompanySetting.create({
            data: { companyId: context.companyId, stage: input.stage, updatedById: context.userId, version: 1 },
          }).catch((error: unknown) => {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
              throw new BankReconciliationError("VERSION_CONFLICT");
            }
            throw error;
          });
        }
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "BANK_RECONCILIATION_SETTING_UPDATED",
            entityType: "BANK_RECONCILIATION_SETTING",
            entityId: context.companyId.toString(),
            details: { previousStage, stage: input.stage },
          },
        });
        const saved = await tx.bankReconciliationCompanySetting.findFirst({
          where: { companyId: context.companyId },
          select: { stage: true, version: true, updatedAt: true },
        });
        return view(saved);
      },
    );
  }
}

function view(
  setting: { stage: BankReconciliationRolloutStage; version: number; updatedAt: Date } | null,
): BankReconciliationCompanySettingView {
  return {
    stage: setting?.stage ?? "OFF",
    version: setting?.version ?? 0,
    updatedAt: setting?.updatedAt.toISOString() ?? null,
  };
}

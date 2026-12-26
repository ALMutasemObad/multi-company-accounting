import { BankReconciliationError } from "./reconciliation-service.js";

export type BankReconciliationRolloutStage = "OFF" | "SHADOW" | "REVIEW" | "CLOSE";

const stageRank: Record<BankReconciliationRolloutStage, number> = {
  OFF: 0,
  SHADOW: 1,
  REVIEW: 2,
  CLOSE: 3,
};

export function higherBankReconciliationStage(
  left: BankReconciliationRolloutStage,
  right: BankReconciliationRolloutStage,
): BankReconciliationRolloutStage {
  return stageRank[left] >= stageRank[right] ? left : right;
}

/**
 * ADR-122: the stage a company turned bank reconciliation on at in its own settings.
 * A company without a stored setting is OFF.
 */
export interface BankReconciliationCompanyStagePort {
  companyStage(companyId: bigint): Promise<BankReconciliationRolloutStage>;
}

export type BankReconciliationCapability = {
  enabled: boolean;
  stage: BankReconciliationRolloutStage;
};

export class BankReconciliationRolloutPolicy {
  private readonly companyIds: ReadonlySet<string>;
  private readonly allowAll: boolean;

  constructor(
    private readonly enabled: boolean,
    companyIds: string,
    private readonly stage: BankReconciliationRolloutStage,
    private readonly companyStages?: BankReconciliationCompanyStagePort,
  ) {
    this.allowAll = companyIds === "*";
    this.companyIds = new Set(companyIds.split(",").filter(Boolean));
  }

  /** The stage the environment rollout (flag, allowlist and stage) grants this company, unchanged by ADR-122. */
  environmentStage(companyId: bigint): BankReconciliationRolloutStage {
    const allowed = this.enabled
      && this.stage !== "OFF"
      && (this.allowAll || this.companyIds.has(companyId.toString()));
    return allowed ? this.stage : "OFF";
  }

  /** ADR-122: the effective stage is the higher of the environment stage and the company's own setting. */
  async capability(companyId: bigint): Promise<BankReconciliationCapability> {
    const environment = this.environmentStage(companyId);
    const company = environment === "CLOSE" || !this.companyStages
      ? "OFF"
      : await this.companyStages.companyStage(companyId);
    const stage = higherBankReconciliationStage(environment, company);
    return { enabled: stage !== "OFF", stage };
  }

  async require(companyId: bigint, minimum: Exclude<BankReconciliationRolloutStage, "OFF">) {
    const capability = await this.capability(companyId);
    if (!capability.enabled || stageRank[capability.stage] < stageRank[minimum]) {
      throw new BankReconciliationError("FEATURE_NOT_AVAILABLE");
    }
  }
}

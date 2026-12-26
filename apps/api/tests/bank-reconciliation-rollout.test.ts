import { describe, expect, it, vi } from "vitest";
import {
  BankReconciliationRolloutPolicy,
  higherBankReconciliationStage,
  type BankReconciliationRolloutStage,
} from "../src/treasury/reconciliation/reconciliation-rollout.js";

const companyStages = (stages: Record<string, BankReconciliationRolloutStage>) => ({
  companyStage: vi.fn(async (companyId: bigint) => stages[companyId.toString()] ?? "OFF"),
});

describe("bank reconciliation rollout policy", () => {
  it("keeps companies outside the allowlist disabled", async () => {
    const policy = new BankReconciliationRolloutPolicy(true, "7", "CLOSE");
    expect(await policy.capability(8n)).toEqual({ enabled: false, stage: "OFF" });
    await expect(policy.require(8n, "SHADOW")).rejects.toThrowError("FEATURE_NOT_AVAILABLE");
  });

  it("enforces shadow, review and close stages independently", async () => {
    const shadow = new BankReconciliationRolloutPolicy(true, "7", "SHADOW");
    expect(await shadow.capability(7n)).toEqual({ enabled: true, stage: "SHADOW" });
    await expect(shadow.require(7n, "SHADOW")).resolves.toBeUndefined();
    await expect(shadow.require(7n, "REVIEW")).rejects.toThrowError("FEATURE_NOT_AVAILABLE");

    const close = new BankReconciliationRolloutPolicy(true, "7", "CLOSE");
    await expect(close.require(7n, "CLOSE")).resolves.toBeUndefined();
  });

  it("allows wildcard rollout only when configuration has already permitted it", async () => {
    const policy = new BankReconciliationRolloutPolicy(true, "*", "REVIEW");
    expect(await policy.capability(999n)).toEqual({ enabled: true, stage: "REVIEW" });
  });

  it("ignores the stage and allowlist while the environment flag is off", () => {
    const policy = new BankReconciliationRolloutPolicy(false, "*", "CLOSE");
    expect(policy.environmentStage(7n)).toBe("OFF");
  });
});

describe("ADR-122: company bank reconciliation setting", () => {
  it("is off for a company without a stored stage when the environment is off", async () => {
    const stages = companyStages({});
    const policy = new BankReconciliationRolloutPolicy(false, "", "OFF", stages);
    expect(await policy.capability(7n)).toEqual({ enabled: false, stage: "OFF" });
    await expect(policy.require(7n, "SHADOW")).rejects.toThrowError("FEATURE_NOT_AVAILABLE");
    expect(stages.companyStage).toHaveBeenCalledWith(7n);
  });

  it("turns reconciliation on from the company setting alone", async () => {
    const policy = new BankReconciliationRolloutPolicy(false, "", "OFF", companyStages({ 7: "REVIEW" }));
    expect(policy.environmentStage(7n)).toBe("OFF");
    expect(await policy.capability(7n)).toEqual({ enabled: true, stage: "REVIEW" });
    await expect(policy.require(7n, "REVIEW")).resolves.toBeUndefined();
    await expect(policy.require(7n, "CLOSE")).rejects.toThrowError("FEATURE_NOT_AVAILABLE");
    expect(await policy.capability(8n)).toEqual({ enabled: false, stage: "OFF" });
  });

  it("uses the environment stage alone when the company stored nothing", async () => {
    const policy = new BankReconciliationRolloutPolicy(true, "7", "SHADOW", companyStages({}));
    expect(await policy.capability(7n)).toEqual({ enabled: true, stage: "SHADOW" });
  });

  it("takes the higher of the environment stage and the company stage", async () => {
    const policy = new BankReconciliationRolloutPolicy(
      true,
      "7,8",
      "REVIEW",
      companyStages({ 7: "SHADOW", 8: "CLOSE", 9: "SHADOW" }),
    );
    expect(await policy.capability(7n)).toEqual({ enabled: true, stage: "REVIEW" });
    expect(await policy.capability(8n)).toEqual({ enabled: true, stage: "CLOSE" });
    // Outside the allowlist the environment grants nothing; the company setting still counts.
    expect(await policy.capability(9n)).toEqual({ enabled: true, stage: "SHADOW" });
  });

  it("does not read the company stage when the environment already grants CLOSE", async () => {
    const stages = companyStages({ 7: "SHADOW" });
    const policy = new BankReconciliationRolloutPolicy(true, "*", "CLOSE", stages);
    expect(await policy.capability(7n)).toEqual({ enabled: true, stage: "CLOSE" });
    expect(stages.companyStage).not.toHaveBeenCalled();
  });

  it("orders the stages OFF < SHADOW < REVIEW < CLOSE", () => {
    expect(higherBankReconciliationStage("OFF", "SHADOW")).toBe("SHADOW");
    expect(higherBankReconciliationStage("REVIEW", "SHADOW")).toBe("REVIEW");
    expect(higherBankReconciliationStage("CLOSE", "REVIEW")).toBe("CLOSE");
    expect(higherBankReconciliationStage("OFF", "OFF")).toBe("OFF");
  });
});

import { describe, expect, it } from "vitest";
import {
  bankReconciliationSettingStages,
  environmentRaisesBankReconciliationStage,
} from "./BankReconciliationSettingsPanel";

describe("bank reconciliation company setting (ADR-122)", () => {
  it("offers the four stages in rollout order", () => {
    expect(bankReconciliationSettingStages).toEqual(["OFF", "SHADOW", "REVIEW", "CLOSE"]);
  });

  it("explains the environment stage only when it is higher than the company's", () => {
    expect(environmentRaisesBankReconciliationStage({ stage: "OFF", environmentStage: "SHADOW" })).toBe(true);
    expect(environmentRaisesBankReconciliationStage({ stage: "REVIEW", environmentStage: "SHADOW" })).toBe(false);
    expect(environmentRaisesBankReconciliationStage({ stage: "CLOSE", environmentStage: "CLOSE" })).toBe(false);
    expect(environmentRaisesBankReconciliationStage({ stage: "SHADOW", environmentStage: "OFF" })).toBe(false);
  });
});

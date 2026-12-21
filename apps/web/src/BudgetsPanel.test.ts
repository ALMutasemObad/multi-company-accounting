import { describe, expect, it } from "vitest";
import { budgetAmountValid, budgetGridLines, budgetPermissionPolicies, budgetVarianceExportPath, spreadAnnualAmount, sumAmounts } from "./BudgetsPanel";

// ADR-074: the budget grid's pure helpers.
describe("budget grid helpers", () => {
  it("accepts blank, zero and positive amounts with up to four decimals", () => {
    expect(["", " ", "0", "12", "12.5", "1250.0000", "999999999999999.9999"].every(budgetAmountValid)).toBe(true);
    expect(["-1", "1.00001", "abc", "01", "1,000"].some(budgetAmountValid)).toBe(false);
  });

  it("sends only non-zero cells as lines", () => {
    expect(budgetGridLines([
      { accountId: "1", amounts: { p1: "100", p2: "", p3: "0.0000" } },
      { accountId: "2", amounts: { p1: " 5.5 " } },
    ])).toEqual([
      { accountId: "1", fiscalPeriodId: "p1", amount: "100" },
      { accountId: "2", fiscalPeriodId: "p1", amount: "5.5" },
    ]);
  });

  it("spreads a yearly amount evenly and puts the remainder in the last period", () => {
    expect(spreadAnnualAmount("100", ["a", "b", "c"])).toEqual({ a: "33.3333", b: "33.3333", c: "33.3334" });
    expect(spreadAnnualAmount("-5", ["a"])).toBeNull();
    expect(spreadAnnualAmount("12", [])).toBeNull();
  });

  it("sums amounts exactly and skips what is not a valid amount", () => {
    expect(sumAmounts(["0.1", "0.2", "", "x"])).toBe("0.3000");
    expect(sumAmounts(["33.3333", "33.3333", "33.3334"])).toBe("100.0000");
  });

  it("builds the variance export path with the screen's through-period", () => {
    expect(budgetVarianceExportPath("7", "csv", "")).toBe("/budgets/7/variance/export/csv");
    expect(budgetVarianceExportPath("7", "xlsx", "3")).toBe("/budgets/7/variance/export/xlsx?throughPeriod=3");
    expect(budgetVarianceExportPath("7", "pdf", "12")).toBe("/budgets/7/variance/export/pdf?throughPeriod=12");
  });

  it("uses the three budget permissions", () => {
    expect(Object.values(budgetPermissionPolicies).map((policy) => policy.permission)).toEqual(["budgets.view", "budgets.manage", "budgets.approve"]);
  });
});

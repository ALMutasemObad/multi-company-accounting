import { describe, expect, it } from "vitest";
import { emptyForm, formToRequest, newLine } from "./costing-form";
import { buildScenarios, newScenario, percentChangeToMultiplier, withScenarios } from "./scenario-compare";

const label = (kind: string) => kind;

describe("costing scenario comparison", () => {
  it("converts signed percent changes to exact multipliers", () => {
    expect(["10", "-5", "0", "2.5", "-100", "150"].map(percentChangeToMultiplier))
      .toEqual(["1.1", "0.95", "1", "1.025", "0", "2.5"]);
    expect(percentChangeToMultiplier("-101")).toBeNull();
    expect(percentChangeToMultiplier("abc")).toBeNull();
  });

  it("builds adjustments with the multiplier field each kind needs", () => {
    const form = emptyForm("unit");
    form.lines = [
      { ...newLine("COMPONENT"), unitCost: "10" },
      { ...newLine("BATCH_FIXED"), amount: "1000" },
      { ...newLine("PERCENT_OF_DIRECT"), percent: "20" },
    ];
    const all = { ...newScenario("الكل +10%"), lineIndex: -1, percentChange: "10" };
    const one = { ...newScenario("مادة -5%"), lineIndex: 0, percentChange: "-5", outputQuantity: "200", pricingPercent: "30" };
    expect(buildScenarios(form, [all, one])).toEqual([
      {
        id: "S1", label: "الكل +10%",
        adjustments: [
          { clientLineId: "L1", unitCostMultiplier: "1.1" },
          { clientLineId: "L2", amountMultiplier: "1.1" },
          { clientLineId: "L3", percentageOfDirectRateMultiplier: "1.1" },
        ],
      },
      {
        id: "S2", label: "مادة -5%",
        adjustments: [{ clientLineId: "L1", unitCostMultiplier: "0.95" }],
        outputQuantity: "200", pricingRate: "0.3",
      },
    ]);
  });

  it("refuses malformed scenarios and attaches valid ones without mutating the request", () => {
    const form = emptyForm("unit");
    form.lines = [{ ...newLine("COMPONENT"), unitCost: "10" }];
    const request = formToRequest(form, label)!;
    expect(withScenarios(request, form, [{ ...newScenario("x"), lineIndex: 5 }])).toBeNull();
    expect(withScenarios(request, form, [{ ...newScenario("x"), percentChange: "-150" }])).toBeNull();
    const attached = withScenarios(request, form, [newScenario("ارتفاع")])!;
    expect(attached.sensitivity).toHaveLength(1);
    expect(request).not.toHaveProperty("sensitivity");
  });
});

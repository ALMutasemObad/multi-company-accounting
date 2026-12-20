import { describe, expect, it } from "vitest";
import { CostingCardService, type CostingPreviewRequest } from "../../src/costing/costing-card-service.js";

// Scenario comparison rides the existing sensitivity support in preview:
// the UI sends scenarios, the API returns full-cost/price/break-even diffs.
describe("costing scenario preview (existing sensitivity contract)", () => {
  it("returns full cost, price and break-even differences per scenario", () => {
    const request: CostingPreviewRequest = {
      calculationVersion: "costing-v1",
      objectKind: "PRODUCT",
      currencyCode: "SAR",
      outputQuantity: "100",
      outputUnitLabel: "وحدة",
      lines: [
        {
          clientLineId: "L1", label: "مادة", kind: "COMPONENT", traceability: "DIRECT",
          behavior: "VARIABLE", layer: "DIRECT", function: "MATERIAL",
          quantityPerOutput: "1", unitCost: "40",
        },
        {
          clientLineId: "L2", label: "تجهيز", kind: "BATCH_FIXED", traceability: "INDIRECT",
          behavior: "FIXED", layer: "FULL", function: "OPERATIONS", batchAmount: "1000",
        },
      ],
      pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.25", taxRate: "0.15" },
      breakEven: {},
      sensitivity: [
        { id: "S1", label: "مادة +10%", adjustments: [{ clientLineId: "L1", unitCostMultiplier: "1.1" }] },
      ],
    };
    const preview = new CostingCardService({} as never).preview(request);
    // Base full = 40 + 1000/100 = 50; scenario full = 44 + 10 = 54.
    expect(preview.layers.fullPerOutput).toBe("50.0000");
    expect(preview.sensitivity).toHaveLength(1);
    const scenario = preview.sensitivity[0]!;
    expect(scenario.fullPerOutput).toBe("54.0000");
    expect(scenario.fullPerOutputDifference).toBe("4.0000");
    expect(scenario.priceExTaxPerOutput).not.toBeNull();
    expect(scenario.priceDifference).not.toBeNull();
    expect(scenario.breakEvenUnits).not.toBeNull();
    expect(preview.persisted).toBe(false);
  });
});

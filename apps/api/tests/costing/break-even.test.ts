import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

describe("costing break-even", () => {
  it("computes break-even, target profit and margin of safety", () => {
    const result = calculateCosting(
      input(
        [
          line({
            id: "material",
            kind: "COMPONENT",
            quantityPerOutput: "1",
            unitCost: "40",
          }),
        ],
        {
          pricing: { method: "MARKUP_ON_COST", rate: "0.5" },
          breakEven: { fixedCostsForPeriod: "9000", targetProfit: "3000", expectedUnits: "1000" },
        },
      ),
    );

    // Price 60, variable 40, contribution 20 => 450 units; target 600.
    expect(result.breakEven).toMatchObject({
      contributionPerUnit: "20.0000",
      breakEvenUnits: "450.000000",
      breakEvenWholeUnits: "450",
      targetUnits: "600.000000",
      marginOfSafetyRate: "0.55000000",
    });
  });

  it("returns null with a reason when contribution is not positive", () => {
    const result = calculateCosting(
      input(
        [
          line({
            id: "material",
            kind: "COMPONENT",
            quantityPerOutput: "1",
            unitCost: "40",
          }),
        ],
        {
          breakEven: {
            netPricePerUnit: "40",
            variableCostPerUnit: "40",
            fixedCostsForPeriod: "9000",
          },
        },
      ),
    );

    expect(result.breakEven?.breakEvenUnits).toBeNull();
    expect(result.breakEven?.unavailableReason).toBe("NON_POSITIVE_CONTRIBUTION");
  });
});

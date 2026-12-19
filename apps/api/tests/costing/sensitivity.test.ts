import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

describe("costing sensitivity", () => {
  it("recalculates a full snapshot when a material cost rises", () => {
    const result = calculateCosting(
      input(
        [
          line({
            id: "material",
            kind: "COMPONENT",
            quantityPerOutput: "2",
            unitCost: "10",
          }),
          line({
            id: "indirect",
            kind: "PERCENT_OF_DIRECT",
            traceability: "INDIRECT",
            layer: "FULL",
            percentageOfDirectRate: "0.20",
          }),
        ],
        {
          pricing: { method: "GROSS_MARGIN_ON_PRICE", rate: "0.25" },
          sensitivity: [
            {
              id: "material-up",
              label: "Material +10%",
              adjustments: [{ lineId: "material", unitCostMultiplier: "1.10" }],
            },
            {
              id: "indirect-up",
              label: "Indirect rate x1.5",
              adjustments: [
                { lineId: "indirect", percentageOfDirectRateMultiplier: "1.5" },
              ],
            },
          ],
        },
      ),
    );

    // Base full cost 20 * 1.2 = 24; price 32.
    expect(result.layers.fullPerOutput).toBe("24.0000");
    // Material +10%: direct 22, full 26.4, price 35.2.
    expect(result.sensitivity[0]).toMatchObject({
      fullPerOutput: "26.4000",
      fullPerOutputDifference: "2.4000",
      priceExTaxPerOutput: "35.2000",
    });
    // Indirect 30% of direct: full 26.
    expect(result.sensitivity[1]?.fullPerOutput).toBe("26.0000");
  });
});

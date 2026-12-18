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

  it("splits a percentage line like its base layer", () => {
    // Material 10 variable, setup 1000 over 100 units (10 fixed), 20% of
    // direct as indirect, price 36. Variable 12, fixed 1200, break-even 50.
    const base = input(
      [
        line({ id: "material", kind: "COMPONENT", quantityPerOutput: "1", unitCost: "10" }),
        line({ id: "setup", kind: "BATCH_FIXED", behavior: "FIXED", batchAmount: "1000" }),
        line({
          id: "indirect-percent",
          kind: "PERCENT_OF_DIRECT",
          traceability: "INDIRECT",
          layer: "FULL",
          percentageOfDirectRate: "0.20",
        }),
      ],
      { outputQuantity: "100", breakEven: { netPricePerUnit: "36" } },
    );
    const result = calculateCosting(base);

    expect(result.lines.at(-1)).toMatchObject({
      amountPerOutput: "4.0000",
      variablePerOutput: "2.0000",
      fixedPerOutput: "2.0000",
      fixedAmountForPeriod: "200.0000",
    });
    expect(result.layers.variablePerOutput).toBe("12.0000");
    expect(result.breakEven).toMatchObject({
      variableCostPerUnit: "12.0000",
      fixedCostsForPeriod: "1200.0000",
      breakEvenUnits: "50.000000",
      breakEvenWholeUnits: "50",
    });

    // The same holds for PERCENT_OF_LAYER on a later layer.
    const ofLayer = calculateCosting({
      ...base,
      lines: base.lines.map((entry) =>
        entry.kind === "PERCENT_OF_DIRECT"
          ? line({
              id: entry.id,
              kind: "PERCENT_OF_LAYER",
              traceability: "INDIRECT",
              layer: "FULL",
              percentageOfLayerRate: "0.20",
              baseLayer: "DIRECT",
            })
          : entry,
      ),
    });
    expect(ofLayer.breakEven?.breakEvenUnits).toBe("50.000000");

    for (const behavior of ["FIXED", "STEP", "SEMI_VARIABLE"] as const) {
      expect(() =>
        calculateCosting({
          ...base,
          lines: base.lines.map((entry) =>
            entry.kind === "PERCENT_OF_DIRECT" ? { ...entry, behavior } : entry,
          ),
        }),
      ).toThrow(
        expect.objectContaining({
          code: "COSTING_INVALID_INPUT",
          context: { reason: "PERCENT_SPLIT_FOLLOWS_BASE_LAYER" },
        }),
      );
    }
  });
});

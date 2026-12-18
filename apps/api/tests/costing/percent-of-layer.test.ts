import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

describe("costing indirect as a percentage of a previous layer", () => {
  it("applies 20% of DIRECT through PERCENT_OF_DIRECT", () => {
    const result = calculateCosting(
      input([
        line({
          id: "material",
          kind: "COMPONENT",
          quantityPerOutput: "1",
          unitCost: "100",
        }),
        line({
          id: "indirect",
          kind: "PERCENT_OF_DIRECT",
          traceability: "INDIRECT",
          layer: "FULL",
          percentageOfDirectRate: "0.20",
        }),
      ]),
    );

    expect(result.lines[1]).toMatchObject({
      amountPerOutput: "20.0000",
      percentageOfDirectBasePerOutput: "100.0000",
      percentageOfLayerBasePerOutput: "100.0000",
      percentageBaseLayer: "DIRECT",
    });
    expect(result.layers.fullPerOutput).toBe("120.0000");
  });

  it("applies a percentage of the cumulative PRODUCTION layer", () => {
    const result = calculateCosting(
      input([
        line({
          id: "material",
          kind: "COMPONENT",
          quantityPerOutput: "1",
          unitCost: "100",
        }),
        line({
          id: "production-overhead",
          kind: "FIXED_PER_OUTPUT",
          traceability: "INDIRECT",
          layer: "PRODUCTION",
          amountPerOutput: "50",
        }),
        line({
          id: "admin",
          kind: "PERCENT_OF_LAYER",
          traceability: "INDIRECT",
          layer: "FULL",
          baseLayer: "PRODUCTION",
          percentageOfLayerRate: "0.10",
        }),
      ]),
    );

    // Production layer is cumulative 150; 10% => 15; full 165.
    expect(result.lines[2]).toMatchObject({
      amountPerOutput: "15.0000",
      percentageOfLayerBasePerOutput: "150.0000",
      percentageBaseLayer: "PRODUCTION",
    });
    expect(result.layers.productionOrDeliveryPerOutput).toBe("150.0000");
    expect(result.layers.fullPerOutput).toBe("165.0000");
  });

  it("rejects a base layer that is not previous to the line layer", () => {
    expect(() =>
      calculateCosting(
        input([
          line({
            id: "material",
            kind: "COMPONENT",
            quantityPerOutput: "1",
            unitCost: "100",
          }),
          line({
            id: "bad",
            kind: "PERCENT_OF_LAYER",
            traceability: "INDIRECT",
            layer: "PRODUCTION",
            baseLayer: "FULL",
            percentageOfLayerRate: "0.10",
          }),
        ]),
      ),
    ).toThrowError(expect.objectContaining({ code: "COSTING_INVALID_INPUT" }));
  });
});

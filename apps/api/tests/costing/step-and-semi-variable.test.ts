import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

describe("costing STEP and SEMI_VARIABLE costs", () => {
  it("charges whole steps by capacity and splits semi-variable cost", () => {
    const result = calculateCosting(
      input(
        [
          line({
            id: "semi",
            kind: "SEMI_VARIABLE",
            traceability: "INDIRECT",
            behavior: "SEMI_VARIABLE",
            layer: "PRODUCTION",
            fixedAmountForPeriod: "200",
            variableRatePerOutput: "3",
          }),
          line({
            id: "step",
            kind: "STEP",
            traceability: "INDIRECT",
            behavior: "STEP",
            layer: "FULL",
            stepAmount: "90",
            stepCapacityQuantity: "4",
          }),
        ],
        { outputQuantity: "10" },
      ),
    );

    // Semi-variable: 200/10 + 3 = 23. Step: ceil(10/4)=3 steps * 90 / 10 = 27.
    expect(result.lines[0]).toMatchObject({
      amountPerOutput: "23.0000",
      variablePerOutput: "3.0000",
      fixedPerOutput: "20.0000",
    });
    expect(result.lines[1]).toMatchObject({
      amountPerOutput: "27.0000",
      fixedAmountForPeriod: "270.0000",
    });
    expect(result.layers.fullPerOutput).toBe("50.0000");
    expect(result.batch.fixedAmountForPeriod).toBe("470.0000");
  });

  it("keeps one step until capacity is exceeded", () => {
    const atCapacity = calculateCosting(
      input(
        [
          line({
            id: "step",
            kind: "STEP",
            behavior: "STEP",
            stepAmount: "90",
            stepCapacityQuantity: "4",
          }),
        ],
        { outputQuantity: "4" },
      ),
    );
    const overCapacity = calculateCosting(
      input(
        [
          line({
            id: "step",
            kind: "STEP",
            behavior: "STEP",
            stepAmount: "90",
            stepCapacityQuantity: "4",
          }),
        ],
        { outputQuantity: "5" },
      ),
    );

    expect(atCapacity.lines[0]?.fixedAmountForPeriod).toBe("90.0000");
    expect(overCapacity.lines[0]?.fixedAmountForPeriod).toBe("180.0000");
  });
});

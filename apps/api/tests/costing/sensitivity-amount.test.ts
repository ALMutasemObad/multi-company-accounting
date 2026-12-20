import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

// ADR-061 sensitivity: an amount multiplier scales whichever money amount the
// line carries. It used to demand both a per-output and a batch amount, so it
// failed on every line; the scenario comparison screen applies it to all lines.
const lines = () => [
  line({ id: "wood", kind: "COMPONENT", function: "MATERIAL", quantityPerOutput: "1", unitCost: "40" }),
  line({ id: "setup", kind: "BATCH_FIXED", traceability: "INDIRECT", behavior: "FIXED", layer: "FULL", function: "OPERATIONS", batchAmount: "1000" }),
  line({ id: "pack", kind: "FIXED_PER_OUTPUT", traceability: "INDIRECT", behavior: "FIXED", layer: "FULL", function: "OPERATIONS", amountPerOutput: "5" }),
];

describe("costing sensitivity amount multiplier (ADR-061)", () => {
  it("scales a batch amount and a per-output amount", () => {
    const result = calculateCosting(input(lines(), {
      outputQuantity: "100",
      sensitivity: [{
        id: "S1",
        label: "fixed +10%",
        adjustments: [{ lineId: "setup", amountMultiplier: "1.1" }, { lineId: "pack", amountMultiplier: "1.1" }],
      }],
    }));
    // Base full = 40 + 1000/100 + 5 = 55; scenario = 40 + 11 + 5.5 = 56.5.
    expect(result.layers.fullPerOutput).toBe("55.0000");
    expect(result.sensitivity[0]?.fullPerOutput).toBe("56.5000");
  });

  it("still refuses an amount multiplier on a line that has no amount", () => {
    expect(() => calculateCosting(input(lines(), {
      outputQuantity: "100",
      sensitivity: [{ id: "S1", label: "x", adjustments: [{ lineId: "wood", amountMultiplier: "1.1" }] }],
    }))).toThrow(/amountMultiplier/u);
  });
});

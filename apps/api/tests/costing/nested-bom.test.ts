import { describe, expect, it } from "vitest";
import { calculateCosting } from "../../src/costing/calculation-engine.js";
import { input, line } from "./helpers.js";

describe("costing nested BOM", () => {
  it("rolls a sub-assembly child cost up through yield and conversion", () => {
    const result = calculateCosting(
      input([
        line({
          id: "subassembly",
          kind: "COMPONENT",
          referenceId: "subassembly",
          quantityPerOutput: "1",
          yieldRate: "0.5",
          conversionFactor: "2",
          childLines: [
            line({
              id: "child-material",
              kind: "COMPONENT",
              quantityPerOutput: "3",
              unitCost: "2",
            }),
            line({
              id: "child-labor",
              kind: "LABOR",
              quantityPerOutput: "0.5",
              unitCost: "8",
            }),
          ],
        }),
      ]),
    );

    // Child unit cost 3*2 + 0.5*8 = 10; input 1 / 0.5 * 2 = 4 => 40.
    expect(result.lines[0]).toMatchObject({
      inputQuantityPerOutput: "4.000000",
      amountPerOutput: "40.0000",
    });
    expect(result.lines[0]?.children).toHaveLength(2);
    expect(result.layers.directPerOutput).toBe("40.0000");
  });

  it("rejects a BOM cycle by reference identity", () => {
    expect(() =>
      calculateCosting(
        input([
          line({
            id: "a",
            kind: "COMPONENT",
            referenceId: "a",
            quantityPerOutput: "1",
            childLines: [
              line({
                id: "b",
                kind: "COMPONENT",
                referenceId: "a",
                quantityPerOutput: "1",
                unitCost: "1",
              }),
            ],
          }),
        ]),
      ),
    ).toThrowError(expect.objectContaining({ code: "COSTING_BOM_CYCLE" }));
  });
});

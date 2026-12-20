import { describe, expect, it } from "vitest";
import {
  AcquisitionPlanError,
  lineBaseCost,
  missingUnits,
  unitCost,
  unitCount,
} from "../src/fixed-assets/fixed-asset-acquisition-plan.js";

// ADR-048: the split of a purchase line into asset cards.
describe("fixed-asset acquisition plan", () => {
  it("takes the line's base cost the way the invoice posted it", () => {
    expect(lineBaseCost("1000.0000", "3.75000000").toFixed(4)).toBe("3750.0000");
    expect(lineBaseCost("10.0001", "0.50000000").toFixed(4)).toBe("5.0001");
  });

  it("makes one card, or one per whole unit from 2 to 200", () => {
    expect(unitCount("ONE_CARD", "2.500000")).toBe(1);
    expect(unitCount("PER_UNIT", "3.000000")).toBe(3);
    for (const quantity of ["1.000000", "2.500000", "201.000000"]) {
      expect(() => unitCount("PER_UNIT", quantity)).toThrow(AcquisitionPlanError);
    }
  });

  it("gives every unit the same share and the last unit the rest", () => {
    const costs = [1, 2, 3].map((unit) => unitCost("100.0000", 3, unit).toFixed(4));
    expect(costs).toEqual(["33.3333", "33.3333", "33.3334"]);
    expect(unitCost("100.0000", 1, 1).toFixed(4)).toBe("100.0000");
    expect(() => unitCost("100.0000", 3, 4)).toThrow(AcquisitionPlanError);
  });

  it("finds the units that have no live card", () => {
    expect(missingUnits(4, [1, 3])).toEqual([2, 4]);
    expect(missingUnits(2, [1, 2])).toEqual([]);
  });
});

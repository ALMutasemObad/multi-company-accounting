import { describe, expect, it } from "vitest";
import { remainingQuantity, returnQuantity } from "./PosReturnPanel";
import { shiftAmount } from "./PosShiftPanel";

describe("POS shift and return amounts", () => {
  it("normalises shift cash to four decimals and rejects anything else", () => {
    expect(shiftAmount(" 100 ")).toBe("100.0000");
    expect(shiftAmount("12.5")).toBe("12.5000");
    expect(shiftAmount("0")).toBe("0.0000");
    for (const value of ["", "-1", "1.23456", "01", "1e3", "1,5"]) expect(shiftAmount(value)).toBeNull();
  });

  it("keeps return quantities within what remains of the sold line", () => {
    expect(remainingQuantity({ quantity: "2.000000", returnedQuantity: "0.500000" })).toBe("1.500000");
    expect(remainingQuantity({ quantity: "1.000000", returnedQuantity: "1.000000" })).toBe("0.000000");
    expect(returnQuantity("1.5", "1.500000")).toBe("1.500000");
    expect(returnQuantity("1.6", "1.500000")).toBeNull();
    expect(returnQuantity("0", "1.500000")).toBeNull();
  });
});

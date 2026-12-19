import { describe, expect, it } from "vitest";
import { transferBaseAmount, transferSidesValid } from "./CashTransfersPanel";

describe("cash transfer base amount (ADR-070)", () => {
  it("multiplies amount by rate and rounds half up to four decimals", () => {
    expect(transferBaseAmount("100", "1.00000000")).toBe("100.0000");
    expect(transferBaseAmount("10.0001", "3.75000000")).toBe("37.5004");
    expect(transferBaseAmount("0.0001", "0.50000000")).toBe("0.0001");
    expect(transferBaseAmount("0.0001", "0.49999999")).toBe("0.0000");
  });

  it("refuses zero, negative or over-precise input", () => {
    expect(transferBaseAmount("0", "1")).toBeNull();
    expect(transferBaseAmount("-5", "1")).toBeNull();
    expect(transferBaseAmount("1.00001", "1")).toBeNull();
    expect(transferBaseAmount("1", "0")).toBeNull();
    expect(transferBaseAmount("abc", "1")).toBeNull();
  });
});

describe("cash transfer sides", () => {
  it("needs two different accounts", () => {
    expect(transferSidesValid("1", "2")).toBe(true);
    expect(transferSidesValid("1", "1")).toBe(false);
    expect(transferSidesValid("", "2")).toBe(false);
  });
});

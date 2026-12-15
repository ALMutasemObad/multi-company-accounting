import { describe, expect, it } from "vitest";
import { openQuantity } from "./PurchaseOrdersPanel";

describe("purchase order open quantity", () => {
  it("subtracts invoiced quantity in six decimals", () => {
    expect(openQuantity({ quantity: "10.000000", invoicedQuantity: "3.250000" })).toBe("6.750000");
    expect(openQuantity({ quantity: "2", invoicedQuantity: "0.5" })).toBe("1.500000");
  });

  it("never goes below zero", () => {
    expect(openQuantity({ quantity: "1.000000", invoicedQuantity: "1.000000" })).toBe("0.000000");
    expect(openQuantity({ quantity: "1.000000", invoicedQuantity: "2.000000" })).toBe("0.000000");
  });
});

import { describe, expect, it } from "vitest";
import { openSalesQuantity, quotationExpired, salesOrderLabel, undeliveredQuantity } from "./SalesOrdersPanel";

describe("sales order panel helpers (ADR-075)", () => {
  it("subtracts invoiced quantity in six decimals and never goes below zero", () => {
    expect(openSalesQuantity({ quantity: "10.000000", invoicedQuantity: "3.250000" })).toBe("6.750000");
    expect(openSalesQuantity({ quantity: "1", invoicedQuantity: "2" })).toBe("0.000000");
  });

  it("shows the order code once a quotation is confirmed", () => {
    expect(salesOrderLabel({ quotationCode: "QT-000004", orderCode: null })).toBe("QT-000004");
    expect(salesOrderLabel({ quotationCode: "QT-000004", orderCode: "SO-000002" })).toBe("SO-000002 (QT-000004)");
  });

  it("treats the last valid day as still open", () => {
    expect(quotationExpired({ status: "SENT", validUntil: "2047-03-05" }, "2047-03-05")).toBe(false);
    expect(quotationExpired({ status: "SENT", validUntil: "2047-03-04" }, "2047-03-05")).toBe(true);
    expect(quotationExpired({ status: "CONFIRMED", validUntil: "2047-03-04" }, "2047-03-05")).toBe(false);
    expect(quotationExpired({ status: "DRAFT", validUntil: null }, "2047-03-05")).toBe(false);
  });

  it("shows what is still to be delivered on a line (ADR-080)", () => {
    expect(undeliveredQuantity({ quantity: "10.000000", deliveredQuantity: "6.000000" })).toBe("4.000000");
    expect(undeliveredQuantity({ quantity: "4.000000", deliveredQuantity: "4.000000" })).toBe("0.000000");
  });
});

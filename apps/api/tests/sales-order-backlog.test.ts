import { describe, expect, it } from "vitest";
import { backlogLineFigures } from "../src/sales/sales-order-backlog.js";

// ADR-083: remaining quantities and values for one open sales-order line.
describe("sales order backlog line figures", () => {
  it("reports what remains to deliver and to invoice, valued after the line discount", () => {
    // 4 units, net 90 after a 10 discount: 2 delivered, 1 invoiced.
    expect(backlogLineFigures({ quantity: "4", netAmount: "90", deliveredQuantity: "2", invoicedQuantity: "1" })).toEqual({
      orderedQuantity: "4.000000",
      deliveredQuantity: "2.000000",
      invoicedQuantity: "1.000000",
      remainingDeliveryQuantity: "2.000000",
      remainingInvoiceQuantity: "3.000000",
      remainingDeliveryValue: "45.0000",
      remainingValue: "67.5000",
    });
  });

  it("rounds the proportional value half-up to four decimals", () => {
    // 100 over 3 units, 1 remaining: 33.33333... -> 33.3333; 2 remaining: 66.6667.
    const figures = backlogLineFigures({ quantity: "3", netAmount: "100", deliveredQuantity: "2", invoicedQuantity: "1" });
    expect(figures.remainingDeliveryValue).toBe("33.3333");
    expect(figures.remainingValue).toBe("66.6667");
    // An exact half rounds up, never to even: 0.00005 of value -> 0.0001.
    expect(backlogLineFigures({ quantity: "2", netAmount: "0.0001", deliveredQuantity: "1", invoicedQuantity: "1" }).remainingValue).toBe("0.0001");
  });

  it("never reports a negative remainder", () => {
    const figures = backlogLineFigures({ quantity: "5", netAmount: "50", deliveredQuantity: "5", invoicedQuantity: "6" });
    expect(figures.remainingDeliveryQuantity).toBe("0.000000");
    expect(figures.remainingInvoiceQuantity).toBe("0.000000");
    expect(figures.remainingDeliveryValue).toBe("0.0000");
    expect(figures.remainingValue).toBe("0.0000");
  });

  it("keeps fractional quantities at six decimals", () => {
    const figures = backlogLineFigures({ quantity: "2.5", netAmount: "25", deliveredQuantity: "0.125", invoicedQuantity: "0" });
    expect(figures.remainingDeliveryQuantity).toBe("2.375000");
    expect(figures.remainingDeliveryValue).toBe("23.7500");
    expect(figures.remainingValue).toBe("25.0000");
  });
});

import { describe, expect, it } from "vitest";
import { purchaseBacklogLineFigures } from "../src/purchases/purchase-order-backlog.js";

// ADR-084: remaining quantities and values for one open purchase-order line.
describe("purchase order backlog line figures", () => {
  it("reports what remains to receive and to invoice, valued after the line discount", () => {
    // 4 units, net 90 after a 10 discount: 3 received, 2 invoiced.
    expect(purchaseBacklogLineFigures({ quantity: "4", netAmount: "90", receivedQuantity: "3", invoicedQuantity: "2" })).toEqual({
      orderedQuantity: "4.000000",
      receivedQuantity: "3.000000",
      invoicedQuantity: "2.000000",
      remainingReceiptQuantity: "1.000000",
      remainingInvoiceQuantity: "2.000000",
      remainingReceiptValue: "22.5000",
      remainingValue: "45.0000",
    });
  });

  it("rounds the proportional value half-up to four decimals", () => {
    const figures = purchaseBacklogLineFigures({ quantity: "3", netAmount: "100", receivedQuantity: "2", invoicedQuantity: "1" });
    expect(figures.remainingReceiptValue).toBe("33.3333");
    expect(figures.remainingValue).toBe("66.6667");
    expect(purchaseBacklogLineFigures({ quantity: "2", netAmount: "0.0001", receivedQuantity: "1", invoicedQuantity: "1" }).remainingValue).toBe("0.0001");
  });

  it("never reports a negative remainder, and keeps fractional quantities", () => {
    const done = purchaseBacklogLineFigures({ quantity: "5", netAmount: "50", receivedQuantity: "5", invoicedQuantity: "5" });
    expect(done.remainingReceiptQuantity).toBe("0.000000");
    expect(done.remainingValue).toBe("0.0000");
    const fractional = purchaseBacklogLineFigures({ quantity: "2.5", netAmount: "25", receivedQuantity: "0.125", invoicedQuantity: "0" });
    expect(fractional.remainingReceiptQuantity).toBe("2.375000");
    expect(fractional.remainingReceiptValue).toBe("23.7500");
  });
});

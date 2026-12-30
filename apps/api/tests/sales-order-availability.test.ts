import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { allocateAvailability, withoutStockFigures } from "../src/sales/sales-order-availability.js";

const d = (value: string) => new Prisma.Decimal(value);

// ADR-180: allocation of on-hand stock to a sales order's lines.
describe("sales order availability allocation (ADR-180)", () => {
  it("subtracts other orders' reservations and shares one pool across lines of the same item", () => {
    const lines = allocateAvailability(
      [
        { lineNumber: 2, inventoryItemId: 7n, quantity: "4", postedInvoicedQuantity: "0" },
        { lineNumber: 1, inventoryItemId: 7n, quantity: "3", postedInvoicedQuantity: "0" },
        { lineNumber: 3, inventoryItemId: null, quantity: "2", postedInvoicedQuantity: "0" },
      ],
      new Map([[7n, d("10")]]),
      new Map([[7n, d("6")]]),
    );
    expect(lines.map((line) => [line.lineNumber, line.availableQuantity, line.shortageQuantity, line.status])).toEqual([
      [1, "4.000000", "0.000000", "AVAILABLE"],
      [2, "1.000000", "3.000000", "SHORT"],
      [3, null, "0.000000", "NOT_STOCKED"],
    ]);
    expect(lines[0]).toMatchObject({ onHandQuantity: "10.000000", reservedByOtherOrders: "6.000000", requiredQuantity: "3.000000" });
  });

  it("needs only what is not yet on a posted invoice, and never shows negative availability", () => {
    const [line] = allocateAvailability(
      [{ lineNumber: 1, inventoryItemId: 9n, quantity: "5", postedInvoicedQuantity: "2" }],
      new Map([[9n, d("1")]]),
      new Map([[9n, d("4")]]),
    );
    expect(line).toMatchObject({ requiredQuantity: "3.000000", availableQuantity: "0.000000", shortageQuantity: "3.000000", status: "SHORT" });
  });

  it("treats a fully invoiced line and an item with no balance row correctly", () => {
    const lines = allocateAvailability(
      [
        { lineNumber: 1, inventoryItemId: 3n, quantity: "5", postedInvoicedQuantity: "6" },
        { lineNumber: 2, inventoryItemId: 4n, quantity: "1", postedInvoicedQuantity: "0" },
      ],
      new Map(),
      new Map(),
    );
    expect(lines[0]).toMatchObject({ requiredQuantity: "0.000000", status: "AVAILABLE" });
    expect(lines[1]).toMatchObject({ onHandQuantity: "0.000000", shortageQuantity: "1.000000", status: "SHORT" });
  });

  it("hides stock figures from a user without inventory read rights, keeping the shortage", () => {
    const lines = allocateAvailability([{ lineNumber: 1, inventoryItemId: 1n, quantity: "5", postedInvoicedQuantity: "0" }], new Map([[1n, d("2")]]), new Map());
    const [line] = withoutStockFigures({ hasShortage: true, lines }).lines;
    expect(line).toMatchObject({ onHandQuantity: null, reservedByOtherOrders: null, availableQuantity: null, shortageQuantity: "3.000000", status: "SHORT" });
  });
});

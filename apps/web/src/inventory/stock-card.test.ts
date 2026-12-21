import { describe, expect, it } from "vitest";
import { inventoryStockCardCopy } from "../i18n/locales/inventory-stock-card";
import { stockCardQuery } from "./StockCardPanel";

// ADR-100: the stock-card modal's query and copy.
describe("inventory stock card modal", () => {
  it("builds the query, omitting the warehouse for all warehouses in scope", () => {
    expect(stockCardQuery({
      inventoryItemId: "7", warehouseId: "3", from: "2026-02-01", to: "2026-02-28",
    }).toString()).toBe("inventoryItemId=7&warehouseId=3&from=2026-02-01&to=2026-02-28");
    expect(stockCardQuery({
      inventoryItemId: "7", warehouseId: "", from: "2026-02-01", to: "2026-02-28",
    }).toString()).toBe("inventoryItemId=7&from=2026-02-01&to=2026-02-28");
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(inventoryStockCardCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(inventoryStockCardCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(inventoryStockCardCopy[locale][key as keyof typeof inventoryStockCardCopy.ar]).toBeTruthy();
      }
      expect(Object.keys(inventoryStockCardCopy[locale].types).sort())
        .toEqual(Object.keys(inventoryStockCardCopy.ar.types).sort());
      expect(Object.keys(inventoryStockCardCopy[locale].sources).sort())
        .toEqual(Object.keys(inventoryStockCardCopy.ar.sources).sort());
    }
  });
});

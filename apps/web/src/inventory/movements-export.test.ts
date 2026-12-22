import { describe, expect, it } from "vitest";
import { inventoryMovementsExportCopy } from "../i18n/locales/inventory-movements-export";
import { inventoryMovementsExportAccess, movementsExportQuery } from "./movements-export";

// The export button's query, access and copy.
describe("inventory movements export", () => {
  it("builds the query from the list filters only", () => {
    expect(movementsExportQuery({})).toBe("");
    expect(movementsExportQuery({ search: "IT-IME", movementType: "ISSUE" }))
      .toBe("search=IT-IME&movementType=ISSUE");
    expect(movementsExportQuery({
      dateFrom: "2072-01-01", dateTo: "2072-01-31", warehouseId: "3", inventoryItemId: "7",
    })).toBe("dateFrom=2072-01-01&dateTo=2072-01-31&warehouseId=3&inventoryItemId=7");
  });

  it("follows the movements view permission", () => {
    expect(inventoryMovementsExportAccess(new Set(["inventory_movements.view"]))).toEqual({ canView: true });
    expect(inventoryMovementsExportAccess(new Set(["inventory_movements.create"]))).toEqual({ canView: false });
    expect(inventoryMovementsExportAccess(new Set())).toEqual({ canView: false });
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(inventoryMovementsExportCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(inventoryMovementsExportCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(inventoryMovementsExportCopy[locale][key as keyof typeof inventoryMovementsExportCopy.ar]).toBeTruthy();
      }
    }
  });
});

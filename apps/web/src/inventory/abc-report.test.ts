import { describe, expect, it } from "vitest";
import { inventoryAbcReportCopy } from "../i18n/locales/inventory-abc-report";
import { abcReportQuery, inventoryAbcReportAccess } from "./AbcReportPanel";

// ADR-104: the ABC panel's query, access and copy.
describe("inventory ABC report panel", () => {
  it("builds the query from the chosen filters only", () => {
    expect(abcReportQuery({ from: "2071-01-01", to: "2071-01-31" }))
      .toBe("from=2071-01-01&to=2071-01-31");
    expect(abcReportQuery({
      from: "2071-01-01", to: "2071-01-31", warehouseId: "3", aPercent: 85, bPercent: 99,
    })).toBe("from=2071-01-01&to=2071-01-31&warehouseId=3&aPercent=85&bPercent=99");
    expect(abcReportQuery({ from: "2071-01-01", to: "2071-01-31", warehouseId: "" }))
      .toBe("from=2071-01-01&to=2071-01-31");
  });

  it("follows the movements view permission", () => {
    expect(inventoryAbcReportAccess(new Set(["inventory_movements.view"]))).toEqual({ canView: true });
    expect(inventoryAbcReportAccess(new Set(["inventory_catalog.view"]))).toEqual({ canView: false });
    expect(inventoryAbcReportAccess(new Set())).toEqual({ canView: false });
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(inventoryAbcReportCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(inventoryAbcReportCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(inventoryAbcReportCopy[locale][key as keyof typeof inventoryAbcReportCopy.ar]).toBeTruthy();
      }
    }
  });
});

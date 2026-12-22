import { describe, expect, it } from "vitest";
import { purchaseOrderBacklogCopy } from "./i18n/locales/purchase-order-backlog";
import { purchaseOrderBacklogExportPath, purchaseOrderBacklogQuery } from "./PurchaseOrderBacklogSection";

// ADR-084: the open purchase-order backlog screen and its export paths.
describe("purchase order backlog section", () => {
  it("builds the report query from the chosen filters only", () => {
    expect(purchaseOrderBacklogQuery({})).toBe("");
    expect(purchaseOrderBacklogQuery({ asOf: "2026-12-21" })).toBe("asOf=2026-12-21");
    expect(purchaseOrderBacklogQuery({ asOf: "2026-12-21", supplierId: "7", branchId: "3" }))
      .toBe("asOf=2026-12-21&supplierId=7&branchId=3");
  });

  it("exports with the same filters as the screen", () => {
    expect(purchaseOrderBacklogExportPath("csv", {})).toBe("/reports/purchase-order-backlog/export/csv");
    expect(purchaseOrderBacklogExportPath("xlsx", { supplierId: "7" })).toBe("/reports/purchase-order-backlog/export/xlsx?supplierId=7");
    expect(purchaseOrderBacklogExportPath("pdf", { asOf: "2026-12-21", branchId: "3" }))
      .toBe("/reports/purchase-order-backlog/export/pdf?asOf=2026-12-21&branchId=3");
  });

  it("carries the same copy keys in all four locales", () => {
    const keys = Object.keys(purchaseOrderBacklogCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(purchaseOrderBacklogCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(purchaseOrderBacklogCopy[locale][key as keyof typeof purchaseOrderBacklogCopy.ar]).toBeTruthy();
      }
    }
  });
});

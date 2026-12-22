import { describe, expect, it } from "vitest";
import { salesOrderBacklogCopy } from "./i18n/locales/sales-order-backlog";
import { salesOrderBacklogExportPath, salesOrderBacklogQuery } from "./SalesOrderBacklogSection";

// ADR-083: the open sales-order backlog screen and its export paths.
describe("sales order backlog section", () => {
  it("builds the report query from the chosen filters only", () => {
    expect(salesOrderBacklogQuery({})).toBe("");
    expect(salesOrderBacklogQuery({ asOf: "2026-12-21" })).toBe("asOf=2026-12-21");
    expect(salesOrderBacklogQuery({ asOf: "2026-12-21", customerId: "7", branchId: "3" }))
      .toBe("asOf=2026-12-21&customerId=7&branchId=3");
  });

  it("exports with the same filters as the screen", () => {
    expect(salesOrderBacklogExportPath("csv", {})).toBe("/reports/sales-order-backlog/export/csv");
    expect(salesOrderBacklogExportPath("xlsx", { customerId: "7" })).toBe("/reports/sales-order-backlog/export/xlsx?customerId=7");
    expect(salesOrderBacklogExportPath("pdf", { asOf: "2026-12-21", branchId: "3" }))
      .toBe("/reports/sales-order-backlog/export/pdf?asOf=2026-12-21&branchId=3");
  });

  it("carries the same copy keys in all four locales", () => {
    const keys = Object.keys(salesOrderBacklogCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(salesOrderBacklogCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(salesOrderBacklogCopy[locale][key as keyof typeof salesOrderBacklogCopy.ar]).toBeTruthy();
      }
    }
  });
});

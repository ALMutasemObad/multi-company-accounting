import { describe, expect, it } from "vitest";
import { fixedAssetRegisterReportCopy } from "../i18n/locales/fixed-asset-register-report";
import { fixedAssetRegisterReportAccess, registerReportQuery } from "./FixedAssetRegisterReportSection";

// ADR-049: the register report section's query, access and copy.
describe("fixed-asset register report section", () => {
  it("builds the query from the chosen filters only", () => {
    expect(registerReportQuery({ asOf: "2069-02-28" })).toBe("asOf=2069-02-28");
    expect(registerReportQuery({
      asOf: "2069-02-28", branchId: "3", categoryId: "7", status: "IN_STORAGE", page: 2, pageSize: 25,
    })).toBe("asOf=2069-02-28&branchId=3&categoryId=7&status=IN_STORAGE&page=2&pageSize=25");
    expect(registerReportQuery({ asOf: "2069-02-28", branchId: "", status: "" })).toBe("asOf=2069-02-28");
  });

  it("follows the register's view permission", () => {
    expect(fixedAssetRegisterReportAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true });
    expect(fixedAssetRegisterReportAccess(new Set(["fixed_assets.manage"]))).toEqual({ canView: false });
    expect(fixedAssetRegisterReportAccess(new Set())).toEqual({ canView: false });
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(fixedAssetRegisterReportCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(fixedAssetRegisterReportCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(fixedAssetRegisterReportCopy[locale][key as keyof typeof fixedAssetRegisterReportCopy.ar]).toBeTruthy();
      }
    }
  });
});

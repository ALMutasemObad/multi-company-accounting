import { describe, expect, it } from "vitest";
import { fixedAssetDepreciationForecastCopy } from "../i18n/locales/fixed-asset-depreciation-forecast";
import {
  depreciationForecastQuery,
  fixedAssetDepreciationForecastAccess,
} from "./FixedAssetDepreciationForecastSection";

// ADR-102: the forecast section's query, access and copy.
describe("fixed-asset depreciation forecast section", () => {
  it("builds the query from the chosen filters only", () => {
    expect(depreciationForecastQuery({ months: 12 })).toBe("months=12");
    expect(depreciationForecastQuery({
      fromMonth: "2070-03", months: 6, branchId: "3", categoryId: "7",
    })).toBe("fromMonth=2070-03&months=6&branchId=3&categoryId=7");
    expect(depreciationForecastQuery({ fromMonth: "", branchId: "" })).toBe("");
  });

  it("follows the register's view permission", () => {
    expect(fixedAssetDepreciationForecastAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true });
    expect(fixedAssetDepreciationForecastAccess(new Set(["fixed_assets.manage"]))).toEqual({ canView: false });
    expect(fixedAssetDepreciationForecastAccess(new Set())).toEqual({ canView: false });
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(fixedAssetDepreciationForecastCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(fixedAssetDepreciationForecastCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(fixedAssetDepreciationForecastCopy[locale][key as keyof typeof fixedAssetDepreciationForecastCopy.ar]).toBeTruthy();
      }
    }
  });
});

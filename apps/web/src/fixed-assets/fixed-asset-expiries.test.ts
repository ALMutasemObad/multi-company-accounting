import { describe, expect, it } from "vitest";
import { fixedAssetExpiriesCopy } from "../i18n/locales/fixed-asset-expiries";
import { expiriesQuery, fixedAssetExpiriesAccess } from "./FixedAssetExpiriesSection";

// ADR-103: the expiries section's query, access and copy.
describe("fixed-asset expiries section", () => {
  it("builds the query from the chosen filters only", () => {
    expect(expiriesQuery({ withinDays: 60 })).toBe("withinDays=60");
    expect(expiriesQuery({
      withinDays: 30, includeExpired: true, branchId: "3", categoryId: "7", page: 2, pageSize: 25,
    })).toBe("withinDays=30&includeExpired=true&branchId=3&categoryId=7&page=2&pageSize=25");
    expect(expiriesQuery({ withinDays: 0, includeExpired: false, branchId: "", categoryId: "" }))
      .toBe("withinDays=0");
  });

  it("follows the register's view permission", () => {
    expect(fixedAssetExpiriesAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true });
    expect(fixedAssetExpiriesAccess(new Set(["fixed_assets.manage"]))).toEqual({ canView: false });
    expect(fixedAssetExpiriesAccess(new Set())).toEqual({ canView: false });
  });

  it("speaks all four languages with the same keys", () => {
    const keys = Object.keys(fixedAssetExpiriesCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(Object.keys(fixedAssetExpiriesCopy[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(fixedAssetExpiriesCopy[locale][key as keyof typeof fixedAssetExpiriesCopy.ar]).toBeTruthy();
      }
    }
  });
});

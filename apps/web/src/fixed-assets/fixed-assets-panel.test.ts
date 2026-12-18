import { describe, expect, it } from "vitest";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { permissionModule } from "../module-entitlements";
import { fixedAssetAccess, fixedAssetPayload } from "./FixedAssetsPanel";

// ADR-037: the asset register screen.
describe("fixed-asset register screen", () => {
  it("needs view to see the register and both permissions to change it", () => {
    expect(fixedAssetAccess(new Set())).toEqual({ canView: false, canManage: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.manage"]))).toEqual({ canView: false, canManage: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true, canManage: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.view", "fixed_assets.manage"]))).toEqual({ canView: true, canManage: true });
  });

  it("belongs to the inventory module", () => {
    expect(permissionModule("fixed_assets.view")).toBe("INVENTORY");
    expect(permissionModule("fixed_assets.manage")).toBe("INVENTORY");
  });

  it("sends trimmed values, null for empty optional text and no branch when left on the default", () => {
    expect(fixedAssetPayload({
      categoryId: "4", branchId: "", nameAr: "  طابعة ", nameEn: " ", description: "", serialNumber: " SN-1 ",
      acquisitionDate: "2026-01-15", acquisitionCost: " 800.5 ", location: "", custodianName: "منى",
    })).toEqual({
      categoryId: "4", nameAr: "طابعة", nameEn: null, description: null, serialNumber: "SN-1",
      acquisitionDate: "2026-01-15", acquisitionCost: "800.5", location: null, custodianName: "منى",
    });
    expect(fixedAssetPayload({
      categoryId: "4", branchId: "7", nameAr: "a", nameEn: "", description: "", serialNumber: "",
      acquisitionDate: "2026-01-15", acquisitionCost: "1", location: "", custodianName: "",
    })).toMatchObject({ branchId: "7" });
  });

  it("has the same copy keys in all four locales", () => {
    const keys = Object.keys(fixedAssetsCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) expect(Object.keys(fixedAssetsCopy[locale]).sort()).toEqual(keys);
  });
});

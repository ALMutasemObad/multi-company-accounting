import { describe, expect, it } from "vitest";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { permissionModule } from "../module-entitlements";
import { fixedAssetAccess, fixedAssetLabelPath, fixedAssetPayload } from "./FixedAssetsPanel";

// ADR-037: the asset register screen.
describe("fixed-asset register screen", () => {
  it("needs view to see the register and both permissions to change it", () => {
    expect(fixedAssetAccess(new Set())).toEqual({ canView: false, canManage: false, canPrint: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.manage", "fixed_assets.print"]))).toEqual({ canView: false, canManage: false, canPrint: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true, canManage: false, canPrint: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.view", "fixed_assets.manage"]))).toEqual({ canView: true, canManage: true, canPrint: false });
    expect(fixedAssetAccess(new Set(["fixed_assets.view", "fixed_assets.print"]))).toEqual({ canView: true, canManage: false, canPrint: true });
  });

  it("belongs to the inventory module", () => {
    expect(permissionModule("fixed_assets.view")).toBe("INVENTORY");
    expect(permissionModule("fixed_assets.manage")).toBe("INVENTORY");
    expect(permissionModule("fixed_assets.print")).toBe("INVENTORY");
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

  // ADR-039: asset labels.
  it("prints labels for the list's filters or for one card, never for voided cards", () => {
    expect(fixedAssetLabelPath({})).toBe("/fixed-asset-labels.pdf");
    expect(fixedAssetLabelPath({ search: " طابعة ", branchId: "2", categoryId: "4", status: "IN_USE" }))
      .toBe(`/fixed-asset-labels.pdf?${new URLSearchParams({ search: "طابعة", branchId: "2", categoryId: "4", status: "IN_USE" })}`);
    expect(fixedAssetLabelPath({ status: "VOIDED" })).toBe("/fixed-asset-labels.pdf");
    expect(fixedAssetLabelPath({ assetIds: ["9", "12"], search: "" })).toBe("/fixed-asset-labels.pdf?assetIds=9%2C12");
  });
});

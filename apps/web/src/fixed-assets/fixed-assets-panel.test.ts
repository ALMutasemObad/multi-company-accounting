import { describe, expect, it } from "vitest";
import { fixedAssetsCopy } from "../i18n/locales/fixed-assets";
import { permissionModule } from "../module-entitlements";
import { fixedAssetDepreciationCopy } from "../i18n/locales/fixed-asset-depreciation";
import { fixedAssetDepreciationAccess, lastDayOfMonth, previousMonth } from "./FixedAssetDepreciationSection";
import { fixedAssetAccess, fixedAssetLabelPath, fixedAssetPayload, moneyText } from "./FixedAssetsPanel";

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
      acquisitionDate: "2026-01-15", acquisitionCost: "800.5000", location: null, custodianName: "منى",
    });
    expect(fixedAssetPayload({
      categoryId: "4", branchId: "7", nameAr: "a", nameEn: "", description: "", serialNumber: "",
      acquisitionDate: "2026-01-15", acquisitionCost: "1", location: "", custodianName: "",
    })).toMatchObject({ branchId: "7" });
  });

  it("sends amounts with four decimals, as the API takes them", () => {
    expect(moneyText(" 800.5 ")).toBe("800.5000");
    expect(moneyText("1200")).toBe("1200.0000");
    expect(moneyText("0")).toBe("0.0000");
    expect(moneyText("007.25")).toBe("7.2500");
    expect(moneyText("12.")).toBe("12.0000");
    expect(moneyText("1,200")).toBe("1,200");
  });

  // ADR-046: depreciation fields and the depreciation screen.
  it("sends the asset's depreciation figures, empty meaning the defaults", () => {
    const base = {
      categoryId: "4", branchId: "", nameAr: "سيارة", nameEn: "", description: "", serialNumber: "",
      acquisitionDate: "2026-01-15", acquisitionCost: "2600", location: "", custodianName: "",
    };
    expect(fixedAssetPayload({ ...base, depreciationStartDate: "2026-02-01", usefulLifeMonths: " 60 ", residualValue: "200", openingAccumulatedDepreciation: "" }))
      .toMatchObject({ depreciationStartDate: "2026-02-01", usefulLifeMonths: 60, residualValue: "200.0000", openingAccumulatedDepreciation: "0.0000" });
    expect(fixedAssetPayload({ ...base, depreciationStartDate: "", usefulLifeMonths: "", residualValue: "", openingAccumulatedDepreciation: "150.5" }))
      .toMatchObject({ depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "150.5000" });
    expect(fixedAssetPayload(base)).not.toHaveProperty("residualValue");
  });

  // ADR-103: warranty and insurance cover on the card form.
  it("sends the cover fields, empty meaning no warranty or policy", () => {
    const base = {
      categoryId: "4", branchId: "", nameAr: "خادم", nameEn: "", description: "", serialNumber: "",
      acquisitionDate: "2026-01-15", acquisitionCost: "2600", location: "", custodianName: "",
    };
    expect(fixedAssetPayload({
      ...base, warrantyEndDate: "2027-01-10", insurerName: " شركة التأمين ",
      insurancePolicyNumber: " POL-1 ", insuranceEndDate: "2026-12-31",
    })).toMatchObject({
      warrantyEndDate: "2027-01-10", insurerName: "شركة التأمين",
      insurancePolicyNumber: "POL-1", insuranceEndDate: "2026-12-31",
    });
    expect(fixedAssetPayload({ ...base, warrantyEndDate: "", insurerName: "", insurancePolicyNumber: "", insuranceEndDate: "" }))
      .toMatchObject({ warrantyEndDate: null, insurerName: null, insurancePolicyNumber: null, insuranceEndDate: null });
    expect(fixedAssetPayload(base)).not.toHaveProperty("warrantyEndDate");
  });

  it("needs its own permission to run depreciation", () => {
    expect(fixedAssetDepreciationAccess(new Set(["fixed_assets.view"]))).toEqual({ canView: true, canDepreciate: false });
    expect(fixedAssetDepreciationAccess(new Set(["fixed_assets.depreciate"]))).toEqual({ canView: false, canDepreciate: false });
    expect(fixedAssetDepreciationAccess(new Set(["fixed_assets.view", "fixed_assets.depreciate"]))).toEqual({ canView: true, canDepreciate: true });
    expect(permissionModule("fixed_assets.depreciate")).toBe("INVENTORY");
  });

  it("proposes last month and dates a reversal at the month's end", () => {
    expect(previousMonth(new Date("2026-12-20T10:00:00.000Z"))).toBe("2026-11");
    expect(previousMonth(new Date("2027-01-05T10:00:00.000Z"))).toBe("2026-12");
    expect(lastDayOfMonth("2026-02")).toBe("2026-02-28");
    expect(lastDayOfMonth("2028-02")).toBe("2028-02-29");
  });

  it("has the same depreciation copy keys in all four locales", () => {
    const keys = Object.keys(fixedAssetDepreciationCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) expect(Object.keys(fixedAssetDepreciationCopy[locale]).sort()).toEqual(keys);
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

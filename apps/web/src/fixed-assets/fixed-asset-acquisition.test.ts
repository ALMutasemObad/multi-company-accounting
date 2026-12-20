import { describe, expect, it } from "vitest";
import { fixedAssetAcquisitionCopy } from "../i18n/locales/fixed-asset-acquisition";
import { acquisitionPayload, fixedAssetAcquisitionAccess, perUnitCount } from "./FixedAssetAcquisitionSection";

// ADR-048: asset cards from posted purchase invoice lines.
describe("fixed-asset acquisition screen", () => {
  it("needs both the register and its management permission", () => {
    expect(fixedAssetAcquisitionAccess(new Set(["fixed_assets.view"]))).toEqual({ canAcquire: false });
    expect(fixedAssetAcquisitionAccess(new Set(["fixed_assets.view", "fixed_assets.manage"]))).toEqual({ canAcquire: true });
  });

  it("offers a card per unit only for a whole quantity from 2 to 200", () => {
    expect(perUnitCount("3.000000")).toBe(3);
    expect(perUnitCount("1.000000")).toBeNull();
    expect(perUnitCount("2.500000")).toBeNull();
    expect(perUnitCount("201.000000")).toBeNull();
  });

  it("sends serial numbers one per line and blanks as null", () => {
    expect(acquisitionPayload({
      purchaseInvoiceLineId: "5", categoryId: "2", split: "PER_UNIT", nameAr: " ", serialNumbers: "SN-1\n\n SN-2 ", location: "", custodianName: "سالم",
    })).toEqual({ purchaseInvoiceLineId: "5", categoryId: "2", split: "PER_UNIT", nameAr: null, serialNumbers: ["SN-1", "SN-2"], location: null, custodianName: "سالم" });
    expect(acquisitionPayload({
      purchaseInvoiceLineId: "5", categoryId: "2", split: "ONE_CARD", nameAr: "طابعة", serialNumbers: "", location: "", custodianName: "",
    })).not.toHaveProperty("serialNumbers");
  });

  it("has the same keys in every language", () => {
    const keys = Object.keys(fixedAssetAcquisitionCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) expect(Object.keys(fixedAssetAcquisitionCopy[locale]).sort()).toEqual(keys);
  });
});

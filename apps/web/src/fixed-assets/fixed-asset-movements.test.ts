import { describe, expect, it } from "vitest";
import { fixedAssetMovePayload } from "./FixedAssetMovementsSection";

const asset = {
  version: 3,
  branch: { id: "1", code: "BR-000001", nameAr: "الرئيسي", nameEn: null },
  location: "مكتب 12",
  custodianName: "محمد",
};

describe("fixed-asset move payload (ADR-064)", () => {
  it("sends only the place fields that changed", () => {
    expect(fixedAssetMovePayload(asset, {
      effectiveDate: "2026-12-21", branchId: "1", location: "مكتب 12",
      custodianName: "سارة", reason: " تغيير عهدة ",
    })).toEqual({
      version: 3, effectiveDate: "2026-12-21", toCustodianName: "سارة", reason: "تغيير عهدة",
    });
  });

  it("sends a cleared field as null and a new branch as its id", () => {
    expect(fixedAssetMovePayload(asset, {
      effectiveDate: "2026-12-21", branchId: "5", location: "",
      custodianName: "محمد", reason: "نقل فرع",
    })).toEqual({
      version: 3, effectiveDate: "2026-12-21", toBranchId: "5", toLocation: null, reason: "نقل فرع",
    });
  });
});

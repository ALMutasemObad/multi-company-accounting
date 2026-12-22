import { describe, expect, it } from "vitest";
import { fixedAssetCountsCopy } from "../i18n/locales/fixed-asset-counts";
import { permissionModule } from "../module-entitlements";
import type { FixedAssetCountLine } from "../types";
import { fixedAssetCountAccess, fixedAssetCountReportPath, fixedAssetScanPayload, visibleCountLines } from "./FixedAssetCountsSection";

const line = (id: string, result: FixedAssetCountLine["result"], inScope = true): FixedAssetCountLine => ({
  id, asset: null, inScope, expectedLocation: null, expectedCustodian: null, result,
  observedLocation: null, observedCustodian: null, unregisteredDescription: null, unregisteredSerial: null, note: null, scannedAt: null,
});

// ADR-038: the asset count screen.
describe("fixed-asset count screen", () => {
  it("needs the register's view permission, then enter to scan and manage to open or close", () => {
    expect(fixedAssetCountAccess(new Set(["fixed_asset_counts.enter", "fixed_asset_counts.manage"])))
      .toEqual({ canView: false, canEnter: false, canManage: false });
    expect(fixedAssetCountAccess(new Set(["fixed_assets.view", "fixed_asset_counts.enter"])))
      .toEqual({ canView: true, canEnter: true, canManage: false });
    expect(fixedAssetCountAccess(new Set(["fixed_assets.view", "fixed_asset_counts.manage"])))
      .toEqual({ canView: true, canEnter: false, canManage: true });
  });

  it("belongs to the inventory module", () => {
    expect(permissionModule("fixed_asset_counts.enter")).toBe("INVENTORY");
    expect(permissionModule("fixed_asset_counts.manage")).toBe("INVENTORY");
  });

  it("sends the scanned value trimmed and leaves out empty observations", () => {
    expect(fixedAssetScanPayload({ code: " FA-000007 ", observedLocation: " ", observedCustodian: "", note: "" })).toEqual({ code: "FA-000007" });
    expect(fixedAssetScanPayload({ code: "SN-1", observedLocation: " مكتب 3 ", observedCustodian: "منى", note: " مكسور " }))
      .toEqual({ code: "SN-1", observedLocation: "مكتب 3", observedCustodian: "منى", note: "مكسور" });
  });

  it("filters lines by result or by being outside the count", () => {
    const lines = [line("1", "FOUND"), line("2", "MISSING"), line("3", "FOUND_ELSEWHERE", false), line("4", "FOUND_ELSEWHERE")];
    expect(visibleCountLines(lines, "").map((row) => row.id)).toEqual(["1", "2", "3", "4"]);
    expect(visibleCountLines(lines, "FOUND_ELSEWHERE").map((row) => row.id)).toEqual(["3", "4"]);
    expect(visibleCountLines(lines, "OUT_OF_SCOPE").map((row) => row.id)).toEqual(["3"]);
  });

  it("downloads the count report in both forms (ADR-101)", () => {
    expect(fixedAssetCountReportPath("7", "xlsx")).toBe("/fixed-asset-counts/7/report.xlsx");
    expect(fixedAssetCountReportPath("7", "pdf")).toBe("/fixed-asset-counts/7/report.pdf");
    for (const locale of ["ar", "en", "ur", "hi"] as const) {
      expect(fixedAssetCountsCopy[locale].reportXlsx).toBeTruthy();
      expect(fixedAssetCountsCopy[locale].reportPdf).toBeTruthy();
    }
  });

  it("has the same copy keys in all four locales", () => {
    const keys = Object.keys(fixedAssetCountsCopy.ar).sort();
    for (const locale of ["en", "ur", "hi"] as const) expect(Object.keys(fixedAssetCountsCopy[locale]).sort()).toEqual(keys);
  });
});

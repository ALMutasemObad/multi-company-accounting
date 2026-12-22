import { describe, expect, it } from "vitest";
import {
  countReportTotals,
  fixedAssetCountReportPdf,
  fixedAssetCountReportXlsx,
  groupCountReportLines,
  type FixedAssetCountReport,
  type FixedAssetCountReportLine,
} from "../src/fixed-assets/fixed-asset-count-report-service.js";

function line(partial: Partial<FixedAssetCountReportLine>): FixedAssetCountReportLine {
  return {
    id: "1",
    result: "FOUND",
    inScope: true,
    asset: { id: "1", code: "FA-1", nameAr: "أصل", nameEn: null, serialNumber: null },
    expectedLocation: "مكتب 1",
    expectedCustodian: null,
    observedLocation: null,
    observedCustodian: null,
    netBookValue: "100.0000",
    unregistered: null,
    note: null,
    ...partial,
  };
}

const report: FixedAssetCountReport = {
  count: {
    id: "1",
    code: "FAK-000001",
    branch: { id: "1", code: "BR-1", nameAr: "الفرع", nameEn: null },
    category: null,
    locationFilter: null,
    status: "COMPLETED",
    openedAt: "2070-02-15T00:00:00.000Z",
    completedAt: "2070-02-16T00:00:00.000Z",
    cancelReason: null,
  },
  asOf: "2070-02-15",
  summary: { found: 1, foundElsewhere: 1, missing: 1, unregistered: 1, pending: 0 },
  groups: groupCountReportLines([
    line({ id: "1" }),
    line({ id: "2", result: "MISSING", expectedLocation: "مكتب 2", netBookValue: "1750.0000" }),
    line({ id: "3", result: "FOUND_ELSEWHERE", netBookValue: "1500.0000" }),
    line({
      id: "4",
      result: "UNREGISTERED",
      asset: null,
      expectedLocation: null,
      observedLocation: "مخزن",
      netBookValue: null,
      unregistered: { description: "كرسي بلا بطاقة", serialNumber: "SN-9" },
    }),
  ]),
  totals: { missingNetBookValue: "1750.0000", foundElsewhereNetBookValue: "1500.0000" },
};

describe("fixed-asset count report (ADR-101)", () => {
  it("groups by expected location with the no-location group last", () => {
    expect(report.groups.map((group) => group.expectedLocation))
      .toEqual(["مكتب 1", "مكتب 2", null]);
    expect(report.groups[2]!.lines[0]).toMatchObject({
      result: "UNREGISTERED",
      netBookValue: null,
      unregistered: { description: "كرسي بلا بطاقة", serialNumber: "SN-9" },
    });
  });

  it("totals net book value for missing and found-elsewhere only", () => {
    expect(countReportTotals(report.groups.flatMap((group) => group.lines))).toEqual({
      missingNetBookValue: "1750.0000",
      foundElsewhereNetBookValue: "1500.0000",
    });
    expect(countReportTotals([])).toEqual({
      missingNetBookValue: "0.0000",
      foundElsewhereNetBookValue: "0.0000",
    });
  });

  it("renders xlsx and pdf forms", async () => {
    const xlsx = fixedAssetCountReportXlsx(report);
    expect(xlsx.subarray(0, 2).toString()).toBe("PK");
    const pdf = await fixedAssetCountReportPdf(report, "شركة الاختبار");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.length).toBeGreaterThan(1_000);
  });
});

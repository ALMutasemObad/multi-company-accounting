import { describe, expect, it } from "vitest";
import {
  depreciationCutoffMonth,
  fixedAssetRegisterReportXlsx,
  isRegisterReportDate,
  registerMembership,
  registerRowFigures,
  type FixedAssetRegisterReport,
} from "../src/fixed-assets/fixed-asset-register-report-service.js";

// ADR-049: the register as of a date — cutoff month, figures and membership.
describe("fixed-asset register report", () => {
  it("counts a depreciation month only once it has ended", () => {
    expect(depreciationCutoffMonth("2069-01-31")).toBe("2069-01");
    expect(depreciationCutoffMonth("2069-01-30")).toBe("2068-12");
    expect(depreciationCutoffMonth("2069-02-28")).toBe("2069-02");
    expect(depreciationCutoffMonth("2068-02-29")).toBe("2068-02");
    expect(depreciationCutoffMonth("2069-03-01")).toBe("2069-02");
    expect(depreciationCutoffMonth("2069-12-31")).toBe("2069-12");
  });

  it("accepts only real calendar dates", () => {
    expect(isRegisterReportDate("2069-02-28")).toBe(true);
    expect(isRegisterReportDate("2069-02-30")).toBe(false);
    expect(isRegisterReportDate("2069-13-01")).toBe(false);
    expect(isRegisterReportDate("2069-1-01")).toBe(false);
    expect(isRegisterReportDate("")).toBe(false);
  });

  it("adds opening and posted depreciation and nets it against the cost", () => {
    expect(registerRowFigures({
      acquisitionCost: "12000.0000",
      openingAccumulatedDepreciation: "3000.0000",
      postedDepreciation: "1500.0000",
    })).toEqual({
      acquisitionCost: "12000.0000",
      openingAccumulatedDepreciation: "3000.0000",
      postedDepreciation: "1500.0000",
      accumulatedDepreciation: "4500.0000",
      netBookValue: "7500.0000",
    });
    expect(registerRowFigures({
      acquisitionCost: "100.5",
      openingAccumulatedDepreciation: 0,
      postedDepreciation: "0.0000",
    }).netBookValue).toBe("100.5000");
  });

  it("leaves voided cards out and takes a disposed card out from its disposal date", () => {
    const disposal = { disposalDate: "2069-04-15", previousStatus: "IN_STORAGE" as const };
    expect(registerMembership({ status: "VOIDED", asOf: "2069-01-31", postedDisposal: null }))
      .toEqual({ included: false, status: null });
    expect(registerMembership({ status: "DISPOSED", asOf: "2069-04-14", postedDisposal: disposal }))
      .toEqual({ included: true, status: "IN_STORAGE" });
    expect(registerMembership({ status: "DISPOSED", asOf: "2069-04-15", postedDisposal: disposal }))
      .toEqual({ included: false, status: null });
    expect(registerMembership({ status: "DISPOSED", asOf: "2069-04-30", postedDisposal: disposal }))
      .toEqual({ included: false, status: null });
    expect(registerMembership({ status: "IN_USE", asOf: "2069-04-30", postedDisposal: null }))
      .toEqual({ included: true, status: "IN_USE" });
  });

  it("exports an xlsx workbook", () => {
    const report: FixedAssetRegisterReport = {
      asOf: "2069-02-28",
      generatedAt: "2069-03-01T00:00:00.000Z",
      rows: [{
        id: "1",
        code: "FA-000001",
        nameAr: "خادم",
        nameEn: null,
        branch: { id: "1", code: "HQ", nameAr: "الرئيسي", nameEn: null },
        category: { id: "2", code: "FAC-000001", nameAr: "أجهزة", nameEn: null },
        status: "IN_USE",
        acquisitionDate: "2026-01-15",
        ...registerRowFigures({
          acquisitionCost: "12000.0000",
          openingAccumulatedDepreciation: "3000.0000",
          postedDepreciation: "1500.0000",
        }),
      }],
      totals: {
        rowCount: 1,
        acquisitionCost: "12000.0000",
        accumulatedDepreciation: "4500.0000",
        netBookValue: "7500.0000",
      },
    };
    const workbook = fixedAssetRegisterReportXlsx(report);
    // An xlsx file is a zip archive.
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
    expect(workbook.length).toBeGreaterThan(1_000);
  });
});

import { describe, expect, it } from "vitest";
import {
  fixedAssetDepreciationForecastXlsx,
  forecastAssetMonths,
  forecastMonthList,
  shiftMonth,
  type FixedAssetDepreciationForecast,
} from "../src/fixed-assets/fixed-asset-depreciation-forecast-service.js";

// ADR-102: the forecast reuses the ADR-046 calculator month by month.
const base = {
  acquisitionCost: "12000.0000",
  residualValue: "2000.0000",
  openingAccumulatedDepreciation: "3000.0000",
  postedDepreciation: "1500.0000",
  usefulLifeMonths: 12,
  depreciationStartDate: new Date("2070-01-01T00:00:00.000Z"),
  hasDepreciationAccounts: true,
};
const amounts = (value: ReturnType<typeof forecastAssetMonths>) =>
  value?.map((amount) => amount.toFixed(4));

describe("fixed-asset depreciation forecast", () => {
  it("shifts months across the year end", () => {
    expect(shiftMonth("2070-12", 1)).toBe("2071-01");
    expect(shiftMonth("2070-01", -1)).toBe("2069-12");
    expect(forecastMonthList("2070-11", 4)).toEqual(["2070-11", "2070-12", "2071-01", "2071-02"]);
  });

  it("projects the remaining depreciable amount over the months left", () => {
    // Depreciable 10,000, already 4,500, two months elapsed of twelve:
    // 5,500 over the ten months left is 550 a month.
    expect(amounts(forecastAssetMonths(base, forecastMonthList("2070-03", 3))))
      .toEqual(["550.0000", "550.0000", "550.0000"]);
  });

  it("stops at salvage value and charges zero after it", () => {
    const nearEnd = {
      ...base,
      acquisitionCost: "2400.0000",
      residualValue: "400.0000",
      openingAccumulatedDepreciation: "0.0000",
      postedDepreciation: "1600.0000",
      usefulLifeMonths: 10,
    };
    expect(amounts(forecastAssetMonths(nearEnd, forecastMonthList("2070-09", 4))))
      .toEqual(["200.0000", "200.0000", "0.0000", "0.0000"]);
  });

  it("charges zero before the depreciation start inside the range", () => {
    const later = {
      ...base,
      acquisitionCost: "1200.0000",
      residualValue: "0.0000",
      openingAccumulatedDepreciation: "0.0000",
      postedDepreciation: "0.0000",
      depreciationStartDate: new Date("2070-05-01T00:00:00.000Z"),
    };
    expect(amounts(forecastAssetMonths(later, forecastMonthList("2070-03", 4))))
      .toEqual(["0.0000", "0.0000", "100.0000", "100.0000"]);
  });

  it("leaves out cards that are not depreciable in the range", () => {
    const months = forecastMonthList("2070-03", 3);
    expect(forecastAssetMonths({ ...base, usefulLifeMonths: null }, months)).toBeNull();
    expect(forecastAssetMonths({ ...base, hasDepreciationAccounts: false }, months)).toBeNull();
    expect(forecastAssetMonths({ ...base, postedDepreciation: "7000.0000" }, months)).toBeNull();
    expect(forecastAssetMonths(
      { ...base, depreciationStartDate: new Date("2071-01-01T00:00:00.000Z") },
      months,
    )).toBeNull();
  });

  it("exports an xlsx workbook", () => {
    const report: FixedAssetDepreciationForecast = {
      fromMonth: "2070-03",
      months: 2,
      monthList: ["2070-03", "2070-04"],
      generatedAt: "2070-03-01T00:00:00.000Z",
      data: [{
        id: "1",
        code: "FA-000001",
        nameAr: "خادم",
        nameEn: null,
        branch: { id: "1", code: "HQ", nameAr: "الرئيسي", nameEn: null },
        category: { id: "2", code: "FAC-000001", nameAr: "أجهزة", nameEn: null },
        status: "IN_USE",
        residualValue: "2000.0000",
        netBookValueAtStart: "7500.0000",
        monthlyAmounts: ["550.0000", "550.0000"],
        totalForecast: "1100.0000",
        netBookValueAtEnd: "6400.0000",
      }],
      totals: {
        rowCount: 1,
        totalForecast: "1100.0000",
        byMonth: [
          { month: "2070-03", amount: "550.0000" },
          { month: "2070-04", amount: "550.0000" },
        ],
        byCategory: [{ category: { id: "2", code: "FAC-000001", nameAr: "أجهزة", nameEn: null }, amount: "1100.0000" }],
        byBranch: [{ branch: { id: "1", code: "HQ", nameAr: "الرئيسي", nameEn: null }, amount: "1100.0000" }],
      },
    };
    const workbook = fixedAssetDepreciationForecastXlsx(report);
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
    expect(workbook.length).toBeGreaterThan(1_000);
  });
});

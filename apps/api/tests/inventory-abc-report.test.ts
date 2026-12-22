import { describe, expect, it } from "vitest";
import { classifyAbc } from "../src/inventory/abc-report/abc-calculator.js";
import { isAbcReportDate } from "../src/inventory/abc-report/abc-report-router.js";
import { inventoryAbcReportXlsx } from "../src/inventory/abc-report/abc-report-xlsx.js";
import type { InventoryAbcReport } from "../src/inventory/abc-report/abc-report-service.js";

// ADR-104: ranking, shares, cumulative thresholds and the workbook.
describe("inventory ABC classification", () => {
  it("ranks by outbound value and classifies by the cumulative thresholds", () => {
    const { rows, totalOutboundValue } = classifyAbc([
      { code: "C-1", outboundQuantity: "1", outboundValue: "10.0000" },
      { code: "A-1", outboundQuantity: "8", outboundValue: "800.0000" },
      { code: "B-1", outboundQuantity: "4", outboundValue: "40.0000" },
      { code: "A-2", outboundQuantity: "3", outboundValue: "150.0000" },
      { code: "ZERO", outboundQuantity: "5", outboundValue: "0.0000" },
    ], 80, 95);
    expect(totalOutboundValue.toFixed(4)).toBe("1000.0000");
    expect(rows.map((row) => [
      row.code,
      row.rank,
      row.sharePercent.toFixed(4),
      row.cumulativePercent.toFixed(4),
      row.classification,
    ])).toEqual([
      ["A-1", 1, "80.0000", "80.0000", "A"],
      // The cumulative share before A-2 is exactly 80, so it lands in B.
      ["A-2", 2, "15.0000", "95.0000", "B"],
      ["B-1", 3, "4.0000", "99.0000", "C"],
      ["C-1", 4, "1.0000", "100.0000", "C"],
    ]);
  });

  it("puts the threshold-crossing item in the higher class", () => {
    const { rows } = classifyAbc([
      { code: "X", outboundQuantity: "1", outboundValue: "700.0000" },
      { code: "Y", outboundQuantity: "1", outboundValue: "200.0000" },
      { code: "Z", outboundQuantity: "1", outboundValue: "100.0000" },
    ], 80, 95);
    // Y crosses 80 (70 -> 90) and stays A; Z crosses 95 and stays B.
    expect(rows.map((row) => row.classification)).toEqual(["A", "A", "B"]);
  });

  it("breaks value ties by item code and handles an empty range", () => {
    const { rows } = classifyAbc([
      { code: "B", outboundQuantity: "1", outboundValue: "50.0000" },
      { code: "A", outboundQuantity: "1", outboundValue: "50.0000" },
    ], 80, 95);
    expect(rows.map((row) => row.code)).toEqual(["A", "B"]);
    expect(classifyAbc([], 80, 95).rows).toEqual([]);
    expect(classifyAbc([], 80, 95).totalOutboundValue.toFixed(4)).toBe("0.0000");
  });

  it("accepts only real calendar dates", () => {
    expect(isAbcReportDate("2071-01-31")).toBe(true);
    expect(isAbcReportDate("2071-02-30")).toBe(false);
    expect(isAbcReportDate("2071-13-01")).toBe(false);
    expect(isAbcReportDate("2071-1-01")).toBe(false);
  });

  it("exports an xlsx workbook", () => {
    const item = (id: string, code: string, nameAr: string) => ({
      id, code, primaryBarcode: null, nameAr, nameEn: null,
      unitOfMeasure: { id: "1", code: "PCS", nameAr: "حبة", nameEn: null, decimalPlaces: 0 },
    });
    const report: InventoryAbcReport = {
      from: "2071-01-01",
      to: "2071-01-31",
      aPercent: 80,
      bPercent: 95,
      generatedAt: "2071-02-01T00:00:00.000Z",
      rows: [{
        rank: 1,
        inventoryItem: item("1", "A-1", "صنف أ"),
        outboundQuantity: "8.000000",
        outboundValue: "800.0000",
        sharePercent: "80.0000",
        cumulativePercent: "80.0000",
        classification: "A",
      }],
      noMovement: [item("2", "D-1", "صنف بلا حركة")],
      totals: {
        totalOutboundValue: "800.0000",
        byClassification: [
          { classification: "A", itemCount: 1, outboundValue: "800.0000" },
          { classification: "B", itemCount: 0, outboundValue: "0.0000" },
          { classification: "C", itemCount: 0, outboundValue: "0.0000" },
        ],
      },
    };
    const workbook = inventoryAbcReportXlsx(report);
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
    expect(workbook.length).toBeGreaterThan(1_000);
  });
});

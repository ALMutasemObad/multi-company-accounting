import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { evaluateReorderLevel } from "../src/inventory/reorder-levels/reorder-level-calculator.js";
import { inventoryReorderReportXlsx } from "../src/inventory/reorder-levels/reorder-level-xlsx.js";

const decimal = (value: string) => new Prisma.Decimal(value);

describe("reorder level evaluation (ADR-062)", () => {
  it("includes stock exactly at the minimum", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("5"),
      minimumQuantity: decimal("5"),
      reorderQuantity: null,
    });
    expect(result.belowMinimum).toBe(true);
    expect(result.shortageQuantity.toFixed(6)).toBe("0.000000");
    expect(result.suggestedQuantity.toFixed(6)).toBe("0.000000");
  });

  it("excludes stock above the minimum", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("5.000001"),
      minimumQuantity: decimal("5"),
      reorderQuantity: decimal("20"),
    });
    expect(result.belowMinimum).toBe(false);
  });

  it("suggests the shortage when no reorder quantity is set", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("2.5"),
      minimumQuantity: decimal("10"),
      reorderQuantity: null,
    });
    expect(result.belowMinimum).toBe(true);
    expect(result.shortageQuantity.toFixed(6)).toBe("7.500000");
    expect(result.suggestedQuantity.toFixed(6)).toBe("7.500000");
  });

  it("suggests the configured reorder quantity over the shortage", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("0"),
      minimumQuantity: decimal("10"),
      reorderQuantity: decimal("50"),
    });
    expect(result.shortageQuantity.toFixed(6)).toBe("10.000000");
    expect(result.suggestedQuantity.toFixed(6)).toBe("50.000000");
  });

  it("treats a negative balance as below any non-negative minimum", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("-3"),
      minimumQuantity: decimal("0"),
      reorderQuantity: null,
    });
    expect(result.belowMinimum).toBe(true);
    expect(result.suggestedQuantity.toFixed(6)).toBe("3.000000");
  });

  it("keeps fractional quantities exact", () => {
    const result = evaluateReorderLevel({
      onHand: decimal("0.1"),
      minimumQuantity: decimal("0.3"),
      reorderQuantity: null,
    });
    expect(result.shortageQuantity.toFixed(6)).toBe("0.200000");
  });
});

describe("reorder report xlsx (ADR-062)", () => {
  it("renders a workbook with the report rows", () => {
    const buffer = inventoryReorderReportXlsx({
      generatedAt: "2026-12-21T00:00:00.000Z",
      basis: "CURRENT_BALANCE",
      rows: [{
        warehouse: { id: "1", code: "WH-1", nameAr: "المستودع الرئيسي", nameEn: null },
        inventoryItem: {
          id: "2",
          code: "IT-1",
          primaryBarcode: "9780000000001",
          nameAr: "كتاب",
          nameEn: null,
          unitOfMeasure: { id: "3", code: "EA", nameAr: "حبة", nameEn: null, decimalPlaces: 0 },
        },
        onHand: "2.000000",
        minimumQuantity: "10.000000",
        reorderQuantity: null,
        shortageQuantity: "8.000000",
        suggestedQuantity: "8.000000",
      }],
      totals: { rowCount: 1, warehouseCount: 1 },
    });
    // xlsx is a zip archive.
    expect(buffer.subarray(0, 2).toString()).toBe("PK");
    expect(buffer.length).toBeGreaterThan(1_000);
  });
});

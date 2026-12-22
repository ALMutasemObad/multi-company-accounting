import { describe, expect, it } from "vitest";
import { MAX_INVENTORY_MOVEMENTS_EXPORT_ROWS } from "../src/inventory/inventory-movement-service.js";
import { inventoryMovementsExportXlsx } from "../src/inventory/inventory-movements-export-xlsx.js";

// The movements export workbook and its row cap.
describe("inventory movements export", () => {
  it("caps the export at 20,000 rows", () => {
    expect(MAX_INVENTORY_MOVEMENTS_EXPORT_ROWS).toBe(20_000);
  });

  it("exports an xlsx workbook with one row per movement line", () => {
    const workbook = inventoryMovementsExportXlsx([{
      movementNumber: "IM-000001",
      movementDate: "2072-01-10",
      movementType: "ISSUE",
      status: "POSTED",
      description: "صرف اختبار",
      externalReference: null,
      sourceType: null,
      sourceDocumentNumber: null,
      lineNumber: 1,
      inventoryItemCode: "IT-IME-A1",
      inventoryItemName: "صنف أ",
      unitOfMeasureCode: "PCS",
      fromWarehouseCode: "IT-IME-W1",
      fromWarehouseName: "المستودع الأول",
      toWarehouseCode: null,
      toWarehouseName: null,
      quantity: "8.000000",
      unitCostBase: "100.00000000",
      totalCostBase: "800.0000",
      createdByName: "المسؤول",
    }]);
    expect(workbook.subarray(0, 2).toString()).toBe("PK");
    expect(workbook.length).toBeGreaterThan(1_000);
    expect(inventoryMovementsExportXlsx([]).subarray(0, 2).toString()).toBe("PK");
  });
});

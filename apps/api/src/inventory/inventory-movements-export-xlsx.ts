import { tableToXlsx } from "../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../document-output-kernel/model.js";
import type { InventoryMovementService } from "./inventory-movement-service.js";

type ExportRows = Awaited<ReturnType<InventoryMovementService["exportMovements"]>>;

const TYPE_LABELS: Record<string, string> = {
  OPENING_BALANCE: "رصيد افتتاحي",
  RECEIPT: "استلام",
  ISSUE: "صرف",
  TRANSFER: "تحويل",
  ADJUSTMENT_IN: "تسوية بالإدخال",
  ADJUSTMENT_OUT: "تسوية بالخصم",
};

const STATUS_LABELS: Record<string, string> = {
  POSTED: "مرحّلة",
  REVERSED: "معكوسة",
};

// One row per movement line, in the movements list's order.
export function inventoryMovementsExportXlsx(rows: ExportRows) {
  const sheet: TabularRows = [
    [{ value: "دفتر حركات المخزون", style: 1 }],
    [{ value: "عدد الأسطر", style: 3 }, { value: String(rows.length), numeric: true }],
    ["رقم الحركة", "التاريخ", "النوع", "الحالة", "الوصف", "المرجع الخارجي", "نوع المصدر", "رقم مستند المصدر", "السطر", "رمز الصنف", "الصنف", "الوحدة", "رمز مستودع الصرف", "مستودع الصرف", "رمز مستودع الاستلام", "مستودع الاستلام", "الكمية", "تكلفة الوحدة", "إجمالي التكلفة", "أنشأها"]
      .map((value) => ({ value, style: 2 })),
    ...rows.map((row) => [
      { value: row.movementNumber },
      { value: row.movementDate },
      { value: TYPE_LABELS[row.movementType] ?? row.movementType },
      { value: STATUS_LABELS[row.status] ?? row.status },
      { value: row.description },
      { value: row.externalReference ?? "" },
      { value: row.sourceType ?? "" },
      { value: row.sourceDocumentNumber ?? "" },
      { value: String(row.lineNumber), numeric: true },
      { value: row.inventoryItemCode },
      { value: row.inventoryItemName },
      { value: row.unitOfMeasureCode },
      { value: row.fromWarehouseCode ?? "" },
      { value: row.fromWarehouseName ?? "" },
      { value: row.toWarehouseCode ?? "" },
      { value: row.toWarehouseName ?? "" },
      { value: row.quantity, numeric: true },
      { value: row.unitCostBase, numeric: true },
      { value: row.totalCostBase, numeric: true },
      { value: row.createdByName },
    ]),
  ];
  return tableToXlsx(sheet, "حركات المخزون");
}

import { tableToXlsx } from "../../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../../document-output-kernel/model.js";
import type { InventoryReorderLevelService } from "./reorder-level-service.js";

type ReorderReport = Awaited<ReturnType<InventoryReorderLevelService["belowMinimumReport"]>>;

export function inventoryReorderReportXlsx(report: ReorderReport) {
  const rows: TabularRows = [
    [{ value: "تقرير الأصناف عند الحد الأدنى أو دونه", style: 1 }],
    [{ value: "وقت التوليد", style: 3 }, { value: report.generatedAt }],
    [{ value: "أساس التقرير", style: 3 }, { value: "الرصيد الحالي وقت التوليد (ليس تقريرًا تاريخيًا)" }],
    ["الردمك / الباركود", "رمز الصنف", "الصنف", "الوحدة", "رمز المستودع", "المستودع", "الكمية المتاحة", "الحد الأدنى", "كمية إعادة الطلب", "النقص عن الحد", "الكمية المقترحة"].map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.inventoryItem.primaryBarcode ?? "" },
      { value: row.inventoryItem.code },
      { value: row.inventoryItem.nameAr },
      { value: row.inventoryItem.unitOfMeasure.code },
      { value: row.warehouse.code },
      { value: row.warehouse.nameAr },
      { value: row.onHand, numeric: true },
      { value: row.minimumQuantity, numeric: true },
      { value: row.reorderQuantity ?? "", numeric: row.reorderQuantity !== null },
      { value: row.shortageQuantity, numeric: true },
      { value: row.suggestedQuantity, numeric: true },
    ]),
    [{ value: "عدد الأصناف دون الحد", style: 3 }, { value: String(report.totals.rowCount), numeric: true, style: 5 }],
  ];
  return tableToXlsx(rows, "ما دون الحد الأدنى");
}

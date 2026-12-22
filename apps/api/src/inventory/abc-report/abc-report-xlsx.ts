import { tableToXlsx } from "../../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../../document-output-kernel/model.js";
import type { InventoryAbcReport } from "./abc-report-service.js";

// ADR-104: the ABC report as a workbook, ranked rows then no-movement items.
export function inventoryAbcReportXlsx(report: InventoryAbcReport) {
  const rows: TabularRows = [
    [{ value: "تقرير تصنيف ABC للمخزون", style: 1 }],
    [{ value: "من", style: 3 }, { value: report.from }, { value: "إلى", style: 3 }, { value: report.to }],
    [{ value: "عتبة A ٪", style: 3 }, { value: String(report.aPercent) }, { value: "عتبة B ٪", style: 3 }, { value: String(report.bPercent) }],
    [{ value: "وقت التوليد", style: 3 }, { value: report.generatedAt }],
    ["الترتيب", "رمز الصنف", "الصنف", "الوحدة", "الكمية الصادرة", "قيمة الصادر", "الحصة ٪", "الحصة التراكمية ٪", "التصنيف"]
      .map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: String(row.rank), numeric: true },
      { value: row.inventoryItem.code },
      { value: row.inventoryItem.nameAr },
      { value: row.inventoryItem.unitOfMeasure.code },
      { value: row.outboundQuantity, numeric: true },
      { value: row.outboundValue, numeric: true },
      { value: row.sharePercent, numeric: true },
      { value: row.cumulativePercent, numeric: true },
      { value: row.classification },
    ]),
    [
      { value: "الإجمالي", style: 3 }, { value: "" }, { value: "" }, { value: "" }, { value: "" },
      { value: report.totals.totalOutboundValue, numeric: true, style: 5 },
      { value: "" }, { value: "" }, { value: "" },
    ],
    ...report.totals.byClassification.map((entry) => [
      { value: `تصنيف ${entry.classification}`, style: 3 },
      { value: `${entry.itemCount} صنف`, style: 3 },
      { value: "" }, { value: "" }, { value: "" },
      { value: entry.outboundValue, numeric: true, style: 5 },
      { value: "" }, { value: "" }, { value: entry.classification },
    ]),
    [{ value: "أصناف بلا حركة", style: 1 }],
    ...report.noMovement.map((item) => [
      { value: "" },
      { value: item.code },
      { value: item.nameAr },
      { value: item.unitOfMeasure.code },
      { value: "0.000000", numeric: true },
      { value: "0.0000", numeric: true },
      { value: "" }, { value: "" }, { value: "" },
    ]),
  ];
  return tableToXlsx(rows, "تصنيف ABC");
}

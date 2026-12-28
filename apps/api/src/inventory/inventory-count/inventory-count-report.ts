import { protectSpreadsheetFormula, tableToXlsx } from "../../document-output-kernel/tabular-profile.js";
import type { TabularRows } from "../../document-output-kernel/model.js";

export type InventoryCountReport = {
  session: {
    id: string; countDate: string; status: string; warehouse: { code: string; nameAr: string };
    /** ADR-160: null for a whole-warehouse count. */
    scope?: { location: string | null; shelf: string | null } | null;
    cutoff: { receiptNumber: string | null; issueNumber: string | null };
    committee: Array<{ name: string; role: string | null }>;
    approvedByName: string | null; approvedAt: string | null;
    summary: { total: number; counted: number; remaining: number; countedCopies: string };
    settlement: { date: string; surplusMovementId: string | null; shortageMovementId: string | null } | null;
  };
  rows: Array<{
    code: string; barcode: string | null; publicationIdentifier: string | null; title: string; unitCode: string; locationReference: string | null;
    bookQuantity: string; countedQuantity: string; varianceQuantity: string;
    unitCostBase: string; varianceValueBase: string; varianceReason: string; countedBy: string; notes: string[];
  }>;
};

const reasonLabel = (value: string) => {
  const [rawCode, ...details] = value.split(":");
  const code = rawCode ?? "";
  const labels: Record<string, string> = {
    DAMAGED: "تالف",
    MISSING: "مفقود",
    MISPLACED: "في موقع خاطئ",
    BOOK_ERROR: "خطأ في الرصيد الدفتري",
    UNRECORDED_RECEIPT: "استلام غير مسجل",
    UNRECORDED_ISSUE: "صرف غير مسجل",
    DUPLICATE_COUNT: "عد مكرر",
    OTHER: "أخرى",
  };
  const label = labels[code] ?? value;
  return code === "OTHER" && details.length ? `${label}: ${details.join(":").trim()}` : label;
};

/** ADR-160: how a count's scope reads on its printed and exported record. */
export function countScopeText(scope: InventoryCountReport["session"]["scope"]): string {
  if (!scope || (scope.location === null && scope.shelf === null)) return "المستودع كله";
  return [scope.location === null ? null : `الموقع: ${scope.location}`, scope.shelf === null ? null : `الرف: ${scope.shelf}`]
    .filter((part): part is string => part !== null).join(" · ");
}

export function inventoryCountReportXlsx(report: InventoryCountReport, selection: "counted" | "uncounted" = "counted") {
  const rows: TabularRows = [
    [{ value: selection === "counted" ? "محضر جرد وتسوية فروقات المخزون" : "الأصناف التي لم تُجرد بعد", style: 1 }],
    [{ value: "المستودع", style: 3 }, { value: `${report.session.warehouse.code} - ${report.session.warehouse.nameAr}` }],
    [{ value: "تاريخ الجرد", style: 3 }, { value: report.session.countDate }, { value: "الحالة", style: 3 }, { value: report.session.status }],
    [{ value: "نطاق الجرد", style: 3 }, { value: protectSpreadsheetFormula(countScopeText(report.session.scope)) }],
    [{ value: "العناوين المجرودة", style: 3 }, { value: String(report.session.summary.counted), numeric: true }, { value: "النسخ المجرودة", style: 3 }, { value: report.session.summary.countedCopies, numeric: true }],
    [{ value: "العناوين المتبقية", style: 3 }, { value: String(report.session.summary.remaining), numeric: true }, { value: "إجمالي العناوين", style: 3 }, { value: String(report.session.summary.total), numeric: true }],
    [{ value: "آخر سند إدخال حتى تاريخ الجرد", style: 3 }, { value: report.session.cutoff.receiptNumber ?? "لا يوجد" }, { value: "آخر سند صرف حتى تاريخ الجرد", style: 3 }, { value: report.session.cutoff.issueNumber ?? "لا يوجد" }],
    [{ value: "لجنة الجرد", style: 3 }, { value: report.session.committee.map((member) => member.role ? `${member.name} (${member.role})` : member.name).join("، ") || "غير مسجلة" }],
    [{ value: "الاعتماد", style: 3 }, { value: report.session.approvedByName ? `${report.session.approvedByName}${report.session.approvedAt ? ` - ${report.session.approvedAt}` : ""}` : "غير معتمد" }],
    [{ value: "التسوية", style: 3 }, { value: report.session.settlement ? `تاريخ ${report.session.settlement.date}؛ حركة الزيادة ${report.session.settlement.surplusMovementId ?? "لا يوجد"}؛ حركة النقص ${report.session.settlement.shortageMovementId ?? "لا يوجد"}` : "لم ترحّل" }],
    ["معرّف النشر ISBN/ISSN", "الباركود", "الصنف", "الوحدة", "مرجع الموقع/المجموعة", "الرصيد الدفتري", "الرصيد الفعلي", "فرق الكمية", "تكلفة الوحدة", "قيمة الفرق", "سبب الفرق", "آخر من أدخل", "ملاحظات دفعات العد"].map((value) => ({ value, style: 2 })),
    ...report.rows.map((row) => [
      { value: row.publicationIdentifier ?? "" }, { value: row.barcode ?? "" }, { value: row.title }, { value: row.unitCode }, { value: row.locationReference ?? "" },
      { value: row.bookQuantity, numeric: true }, { value: row.countedQuantity, numeric: Boolean(row.countedQuantity) },
      { value: row.varianceQuantity, numeric: Boolean(row.varianceQuantity) }, { value: row.unitCostBase, numeric: true },
      { value: row.varianceValueBase, numeric: Boolean(row.varianceValueBase) }, { value: reasonLabel(row.varianceReason) }, { value: row.countedBy },
      { value: protectSpreadsheetFormula(row.notes.join("\n")) },
    ]),
  ];
  return tableToXlsx(rows, selection === "counted" ? "محضر الجرد" : "غير المجرودة");
}

export type InventoryCountHistoryExportEntry = {
  code: string; title: string; publicationIdentifier: string | null; barcode: string | null;
  quantity: string; locationReference: string | null; note: string | null;
  counterName: string; createdAt: string; reversedAt: string | null; reversalReason: string | null;
};

export function inventoryCountHistoryXlsx(sessionId: string, entries: readonly InventoryCountHistoryExportEntry[]) {
  const safe = (value: string | null) => ({ value: protectSpreadsheetFormula(value ?? "") });
  const rows: TabularRows = [
    [{ value: `سجل العد — الجلسة ${sessionId}`, style: 1 }],
    ["العنوان", "معرّف النشر ISBN/ISSN", "الباركود", "رمز الصنف", "الكمية", "الموقع", "الملاحظة", "أدخل بواسطة", "وقت الإدخال", "الحالة", "سبب التراجع"].map((value) => ({ value, style: 2 })),
    ...entries.map((entry) => [
      safe(entry.title), safe(entry.publicationIdentifier), safe(entry.barcode), safe(entry.code),
      { value: entry.quantity, numeric: true }, safe(entry.locationReference), safe(entry.note),
      safe(entry.counterName), safe(entry.createdAt), { value: entry.reversedAt ? "أُلغيَت" : "فعالة" }, safe(entry.reversalReason),
    ]),
  ];
  return tableToXlsx(rows, "سجل العد");
}

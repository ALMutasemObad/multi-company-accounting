import { tableToXlsx } from "../platform/tabular-file-exporter.js";
import type { AttendanceService } from "./attendance-service.js";

/** ADR-051: the month summary exactly as the screen totals it. */
export function attendanceMonthXlsx(month: Awaited<ReturnType<AttendanceService["month"]>>) {
  const number = (value: number) => ({ value: String(value), numeric: true });
  return tableToXlsx([
    [{ value: "ملخص الحضور الشهري", style: 1 }],
    [{ value: "الشهر", style: 3 }, { value: month.month }],
    [{ value: "محسوب حتى", style: 3 }, { value: month.through ?? "" }],
    ...(month.closure ? [[{ value: "أُقفل في", style: 3 }, { value: month.closure.closedAt.slice(0, 10) }]] : []),
    ["رقم الموظف", "الموظف", "أيام العمل", "حضور", "منها متأخر", "غياب", "إجازة", "غير مسجل", "ساعات العمل"].map((value) => ({ value, style: 2 })),
    ...month.data.map((row) => [
      { value: row.employee.employeeNumber }, { value: row.employee.nameAr }, number(row.workdays), number(row.presentDays), number(row.lateDays),
      number(row.absentDays), number(row.leaveDays), number(row.unrecordedDays), { value: (row.workedMinutes / 60).toFixed(2), numeric: true },
    ]),
  ], "ملخص الحضور");
}
